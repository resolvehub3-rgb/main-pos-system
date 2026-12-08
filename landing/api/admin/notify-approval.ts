/**
 * POST /api/admin/notify-approval — sends an SMS to the approved shop owner's
 * registered phone number containing their "My Account" sign-in link so they
 * can log in, download SamTill-POS-Setup.exe (on their PC or cashier counter PC),
 * install/open the app, and access the owner dashboard.
 *
 * Security:
 *  - Requires a valid Supabase session (`requireSession`).
 *  - Verifies caller holds Super-Admin authority (`verifyIsSuperAdmin`).
 *  - Reads target owner phone from `profiles` / `auth.users` server-side.
 *  - Verifies account approval status is `'approved'` when column exists.
 */

import {
  dispatchOwnerApprovalAlert,
  fetchAuthUserDetail,
  verifyIsSuperAdmin,
} from '../_lib/account-sms.ts';
import {writeAudit} from '../_lib/audit.ts';
import {getDatabaseConfig} from '../_lib/env.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../_lib/http.ts';
import {requireSession} from '../_lib/session.ts';
import {isUuid} from '../_lib/sms-auth.ts';
import {BackendError, selectRows} from '../_lib/supabase.ts';

interface TargetProfileRow {
  id: string;
  email?: string;
  full_name?: string | null;
  phone?: string | null;
  approval_status?: string | null;
}

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);
  const cfg = cfgRes.config;

  const session = await requireSession(request, cfg);
  if (!session.ok) return session.response;

  const callerIsAdmin = await verifyIsSuperAdmin(cfg, session.user.userId);
  if (!callerIsAdmin) {
    return apiError(403, 'not_admin', 'Only a super-admin can trigger approval notifications.');
  }

  const parsed = await readJsonBody<Record<string, unknown>>(request, 8 * 1024);
  if (!parsed.ok) return parsed.response;

  const targetUserId = typeof parsed.value.userId === 'string' ? parsed.value.userId.trim() : '';
  if (!isUuid(targetUserId)) {
    return apiError(400, 'invalid_user_id', 'A valid userId UUID is required.');
  }

  let profile: TargetProfileRow | null = null;
  try {
    const rows = await selectRows<TargetProfileRow>(
      cfg,
      'profiles',
      `select=id,email,full_name,phone,approval_status&id=eq.${encodeURIComponent(
        targetUserId,
      )}&limit=1`,
    );
    profile = rows[0] ?? null;
  } catch (err) {
    if (err instanceof BackendError && err.status === 400) {
      // Fallback for unified schemas without `approval_status` column on profiles.
      const rows = await selectRows<TargetProfileRow>(
        cfg,
        'profiles',
        `select=id,email,full_name,phone&id=eq.${encodeURIComponent(targetUserId)}&limit=1`,
      );
      profile = rows[0] ?? null;
    } else if (!(err instanceof BackendError && err.status === 404)) {
      return apiError(502, 'backend_unavailable', 'Could not look up the approved customer profile.');
    }
  }

  if (
    profile?.approval_status &&
    profile.approval_status !== 'approved'
  ) {
    return apiError(
      409,
      'account_not_approved',
      'This account is not marked approved yet.',
    );
  }

  const authDetail = await fetchAuthUserDetail(cfg, targetUserId);
  const ownerPhoneRaw = (profile?.phone || authDetail?.phone || '').trim();
  const fullName = (profile?.full_name || authDetail?.fullName || '').trim() || undefined;
  const shopName = authDetail?.shopName;

  if (!ownerPhoneRaw) {
    return json({
      ok: true,
      smsSent: false,
      reason: 'owner_phone_missing',
    });
  }

  const result = await dispatchOwnerApprovalAlert({
    cfg,
    ownerPhoneRaw,
    userId: targetUserId,
    fullName,
    shopName,
  });

  await writeAudit(cfg, {
    actorUserId: session.user.userId,
    actorSystem: 'authenticated',
    action: result.smsSent ? 'approval_sms_sent' : 'approval_sms_skipped',
    entity: 'profile',
    entityId: targetUserId,
    metadata: {
      sms_sent: result.smsSent,
      reason: result.reason ?? null,
    },
  });

  return json({ok: true, ...result});
}
