/**
 * POST /api/download — issue an authorized SamTill POS Windows (.exe) installer
 * download link for a registered/approved user (or active subscriber when
 * `DOWNLOAD_ACCESS_MODE=entitlement`).
 *
 * SECURITY INVARIANTS
 *  - Fails closed with 503 when database/auth config or the installer package
 *    is not yet provisioned.
 *  - Requires a validated user session (`requireSession`).
 *  - Authoritatively checks email verification (via Auth Admin API) and account
 *    approval (`profiles.approval_status`) or entitlement status server-side.
 *  - Uses Supabase service role ONLY on the server to mint short-lived signed
 *    URLs from the private `installers` bucket (or returns configured HTTPS
 *    release URL from server env).
 *  - Records `download_granted` / `download_denied` rows to `audit_logs`.
 */

import {writeAudit} from './_lib/audit.ts';
import {isEmailConfirmed} from './_lib/auth-admin.ts';
import {loadEntitlementsForUser} from './_lib/context.ts';
import {
  decideVerifiedAccountDownload,
  evaluateDownloadAccess,
  toDownloadEventResult,
} from './_lib/entitlement.ts';
import {getDatabaseConfig, type CommerceConfig} from './_lib/env.ts';
import {
  apiError,
  clientIp,
  json,
  methodGuard,
  notConfigured,
  rateLimited,
  sha256Hex,
} from './_lib/http.ts';
import {checkRateLimit, sharedBuckets} from './_lib/rate-limit.ts';
import {requireSession} from './_lib/session.ts';
import {BackendError, selectRows} from './_lib/supabase.ts';
import {createSignedObjectUrl} from './_lib/supabase.ts';

export const INSTALLER_FILE_NAME = 'SamTill-POS-Setup.exe';

const DOWNLOAD_RATE_RULE = {
  limit: 20,
  windowMs: 10 * 60 * 1000,
} as const;

interface ProfileApprovalRow {
  approval_status?: string | null;
}

export interface ApprovalGateOutcome {
  allowed: boolean;
  code?: 'account_pending_approval' | 'account_rejected' | 'approval_unknown';
  message?: string;
}

/** Pure policy check for `profiles.approval_status`. */
export function evaluateProfileApproval(status: unknown): ApprovalGateOutcome {
  if (status === 'approved') {
    return {allowed: true};
  }
  if (status === 'rejected') {
    return {
      allowed: false,
      code: 'account_rejected',
      message: 'Your account registration was not approved for desktop installer downloads.',
    };
  }
  if (status === 'pending') {
    return {
      allowed: false,
      code: 'account_pending_approval',
      message:
        'Your account is waiting for approval. Once approved by SamTeck Digital, you can download the Windows (.exe) installer.',
    };
  }
  return {
    allowed: false,
    code: 'approval_unknown',
    message: 'Could not verify your account approval status right now.',
  };
}

async function computeIpHash(config: CommerceConfig, request: Request): Promise<string | null> {
  if (!config.auditHashSalt) return null;
  const ip = clientIp(request);
  if (!ip) return null;
  return sha256Hex(`${config.auditHashSalt}:${ip}`);
}

export async function POST(request: Request): Promise<Response> {
  const guard = methodGuard(request, 'POST');
  if (guard) return guard;

  const configResult = getDatabaseConfig(request);
  if (!configResult.ok) {
    return notConfigured(configResult.missing, configResult.invalid);
  }
  const config = configResult.config;

  const session = await requireSession(request, config);
  if (!session.ok) return session.response;

  const userId = session.user.userId;
  const rate = checkRateLimit(sharedBuckets, `download:${userId}`, DOWNLOAD_RATE_RULE, Date.now());
  if (!rate.allowed) {
    return rateLimited(rate.retryAfterSeconds);
  }

  const ipHash = await computeIpHash(config, request);

  if (config.downloadAccessMode === 'verified_account') {
    const emailConfirmed = await isEmailConfirmed(config, userId);
    if (emailConfirmed === null) {
      return apiError(
        502,
        'backend_unavailable',
        'Could not verify your email confirmation status right now.',
      );
    }

    const emailDecision = decideVerifiedAccountDownload(emailConfirmed);
    if (!emailDecision.allowed) {
      await writeAudit(config, {
        actorUserId: userId,
        actorSystem: 'authenticated',
        action: 'download_denied',
        entity: 'installer',
        entityId: INSTALLER_FILE_NAME,
        metadata: {reason: toDownloadEventResult(emailDecision), mode: 'verified_account'},
        ipHash,
      });
      return apiError(
        403,
        'email_unverified',
        'Please confirm your email address first before downloading the Windows (.exe) installer.',
      );
    }

    try {
      const profiles = await selectRows<ProfileApprovalRow>(
        config,
        'profiles',
        `id=eq.${encodeURIComponent(userId)}&select=approval_status&limit=1`,
      );
      if (profiles.length > 0) {
        const approvalOutcome = evaluateProfileApproval(profiles[0]?.approval_status);
        if (!approvalOutcome.allowed) {
          await writeAudit(config, {
            actorUserId: userId,
            actorSystem: 'authenticated',
            action: 'download_denied',
            entity: 'installer',
            entityId: INSTALLER_FILE_NAME,
            metadata: {reason: approvalOutcome.code, mode: 'verified_account'},
            ipHash,
          });
          return apiError(
            403,
            approvalOutcome.code ?? 'account_pending_approval',
            approvalOutcome.message,
          );
        }
      }
    } catch (cause) {
      // Standalone commerce schemas without a `profiles` approval table still allow
      // email-verified users; any other backend failure fails closed.
      if (!(cause instanceof BackendError && cause.status === 404)) {
        console.error(`commerce: profile approval lookup failed: ${String(cause)}`);
        return apiError(502, 'backend_unavailable', 'Could not verify your account status right now.');
      }
    }
  } else {
    let entitlements;
    try {
      entitlements = await loadEntitlementsForUser(config, userId);
    } catch (cause) {
      console.error(`commerce: entitlement lookup failed for download: ${String(cause)}`);
      return apiError(502, 'backend_unavailable', 'Could not verify your subscription right now.');
    }

    const decision = evaluateDownloadAccess(entitlements, {now: new Date()});
    if (!decision.allowed) {
      await writeAudit(config, {
        actorUserId: userId,
        actorSystem: 'authenticated',
        action: 'download_denied',
        entity: 'installer',
        entityId: INSTALLER_FILE_NAME,
        metadata: {reason: toDownloadEventResult(decision), mode: 'entitlement'},
        ipHash,
      });

      const messages: Record<string, string> = {
        no_entitlement: 'An active SamTill POS subscription is required to download the Windows installer.',
        wrong_product: 'Your subscription does not cover SamTill POS.',
        inactive_status: 'Your SamTill POS subscription is inactive.',
        not_yet_active: 'Your SamTill POS subscription is not active yet.',
        expired: 'Your SamTill POS subscription has expired. Renew to continue downloading updates.',
      };
      return apiError(
        403,
        decision.reason,
        messages[decision.reason] ?? 'Download access denied for this account.',
      );
    }
  }

  const version = config.installerVersion ?? '1.0.0';

  if (config.installerDownloadUrl) {
    await writeAudit(config, {
      actorUserId: userId,
      actorSystem: 'authenticated',
      action: 'download_granted',
      entity: 'installer',
      entityId: INSTALLER_FILE_NAME,
      metadata: {version, source: 'release_url', mode: config.downloadAccessMode},
      ipHash,
    });

    return json({
      ok: true,
      downloadUrl: config.installerDownloadUrl,
      fileName: INSTALLER_FILE_NAME,
      version,
      expiresInSeconds: null,
      source: 'release_url',
    });
  }

  const objectPath = config.installerObjectPath ?? 'windows/SamTill-POS-Setup.exe';
  try {
    const signedUrl = await createSignedObjectUrl(
      config,
      config.installerBucket,
      objectPath,
      config.downloadLinkTtlSeconds,
    );

    await writeAudit(config, {
      actorUserId: userId,
      actorSystem: 'authenticated',
      action: 'download_granted',
      entity: 'installer',
      entityId: INSTALLER_FILE_NAME,
      metadata: {version, source: 'signed_storage', mode: config.downloadAccessMode},
      ipHash,
    });

    return json({
      ok: true,
      downloadUrl: signedUrl,
      fileName: INSTALLER_FILE_NAME,
      version,
      expiresInSeconds: config.downloadLinkTtlSeconds,
      source: 'signed_storage',
    });
  } catch (cause) {
    if (cause instanceof BackendError && (cause.status === 400 || cause.status === 404)) {
      return apiError(
        503,
        'installer_not_uploaded',
        'The Windows (.exe) installer package is not uploaded yet. Upload SamTill-POS-Setup.exe to the private installers bucket or set INSTALLER_DOWNLOAD_URL.',
      );
    }
    console.error(`commerce: signed installer URL failed: ${String(cause)}`);
    return apiError(502, 'backend_unavailable', 'Could not generate a download link right now.');
  }
}
