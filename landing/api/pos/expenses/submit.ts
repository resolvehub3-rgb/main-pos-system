import {
  asPosDbCfg,
  broadcastExpenseSubmitted,
  verifyExpenseQrToken,
} from '../../_lib/expense-qr.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../../_lib/http.ts';
import {isUuid} from '../../_lib/sms-auth.ts';
import {getSmsBaseConfig} from '../../_lib/sms-env.ts';
import {BackendError, insertRow, selectRows} from '../../_lib/supabase.ts';

const VALID_PAYMENT_METHODS = new Set(['cash', 'mobile_money', 'bank_transfer']);
const RECEIPT_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const MAX_RECEIPT_DATA_URL_BYTES = 750_000;

interface BranchRow {
  id: string;
}

export async function GET(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'GET');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  let token = '';
  try {
    token = new URL(request.url, 'http://localhost').searchParams.get('token')?.trim() ?? '';
  } catch {
    token = '';
  }

  if (!token) {
    return apiError(400, 'missing_token', 'Scan the Expense QR code on the till to continue.');
  }

  const claims = await verifyExpenseQrToken(cfgRes.config, token);
  if (!claims) {
    return apiError(
      401,
      'expired_qr_token',
      'This Expense QR link has expired or is invalid. Generate a fresh QR code from the cashier till.',
    );
  }

  return json({
    ok: true,
    shopName: claims.shop_name,
    cashierName: claims.cashier_name,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
  });
}

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);
  const cfg = cfgRes.config;
  const dbCfg = asPosDbCfg(cfg);

  // Allow up to 1 MB JSON body for compressed camera receipt photos
  const parsed = await readJsonBody<Record<string, unknown>>(request, 1024 * 1024);
  if (!parsed.ok) return parsed.response;
  const input = parsed.value;

  const token = typeof input.token === 'string' ? input.token.trim() : '';
  const claims = token ? await verifyExpenseQrToken(cfg, token) : null;
  if (!claims) {
    return apiError(
      401,
      'expired_qr_token',
      'This Expense QR link has expired or is invalid. Scan a fresh QR code from the cashier till.',
    );
  }

  const category = typeof input.category === 'string' ? input.category.trim() : '';
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const paymentMethodRaw = typeof input.paymentMethod === 'string' ? input.paymentMethod.trim() : 'cash';
  const amount = typeof input.amount === 'number' ? input.amount : Number(input.amount);
  const receiptPhotoDataUrl =
    typeof input.receiptPhotoDataUrl === 'string' ? input.receiptPhotoDataUrl.trim() : '';

  if (!category || category.length > 80) {
    return apiError(400, 'invalid_category', 'Select an expense category.');
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
    return apiError(400, 'invalid_amount', 'Enter a valid expense amount greater than 0.');
  }
  if (!VALID_PAYMENT_METHODS.has(paymentMethodRaw)) {
    return apiError(400, 'invalid_payment_method', 'Select a valid payment source.');
  }
  if (description.length < 2 || description.length > 300) {
    return apiError(400, 'invalid_description', 'Enter a short description of the expense.');
  }
  if (
    !receiptPhotoDataUrl ||
    !RECEIPT_DATA_URL_RE.test(receiptPhotoDataUrl) ||
    receiptPhotoDataUrl.length > MAX_RECEIPT_DATA_URL_BYTES
  ) {
    return apiError(
      400,
      'receipt_photo_required',
      'Capture a live photo of the expense receipt with your camera before submitting.',
    );
  }

  let branchId: string | null = null;
  try {
    const branches = await selectRows<BranchRow>(
      dbCfg,
      'branches',
      `select=id&tenant_id=eq.${encodeURIComponent(claims.tenant_id)}&limit=1`,
    );
    if (branches[0]?.id && isUuid(branches[0].id)) {
      branchId = branches[0].id;
    }
  } catch {
    branchId = null;
  }

  const nowIso = new Date().toISOString();
  const expenseDate = nowIso.slice(0, 10);
  const expenseId = crypto.randomUUID();
  const roundedAmount = Math.round(amount * 100) / 100;

  const baseRow: Record<string, unknown> = {
    id: expenseId,
    tenant_id: claims.tenant_id,
    branch_id: branchId,
    shift_id: claims.shift_id,
    payment_method: paymentMethodRaw,
    category,
    amount: roundedAmount,
    description,
    recorded_by: isUuid(claims.user_id) ? claims.user_id : null,
    expense_date: expenseDate,
    created_at: nowIso,
  };

  const extendedRow: Record<string, unknown> = {
    ...baseRow,
    receipt_image_url: receiptPhotoDataUrl,
    recorded_by_name: claims.cashier_name,
  };

  let persistedExtended = false;
  try {
    await insertRow(dbCfg, 'expenses', extendedRow);
    persistedExtended = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const missingOptionalColumn =
      err instanceof BackendError &&
      err.status === 400 &&
      /(?:receipt_image_url|recorded_by_name|PGRST204|column)/i.test(msg);

    if (!missingOptionalColumn) {
      console.error('mobile-expense: insert failed:', msg);
      return apiError(502, 'expense_save_failed', 'Could not record the expense right now. Please retry.');
    }

    // Fallback when optional receipt columns have not been migrated yet:
    // insert base expense row and archive the receipt photo in audit_logs.
    try {
      await insertRow(dbCfg, 'expenses', baseRow);
    } catch (baseErr) {
      const baseMsg = baseErr instanceof Error ? baseErr.message : String(baseErr);
      console.error('mobile-expense: base insert failed:', baseMsg);
      return apiError(502, 'expense_save_failed', 'Could not record the expense right now. Please retry.');
    }
  }

  if (!persistedExtended) {
    try {
      await insertRow(dbCfg, 'audit_logs', {
        tenant_id: claims.tenant_id,
        user_id: isUuid(claims.user_id) ? claims.user_id : null,
        action: 'expense.receipt_photo',
        entity: 'expenses',
        entity_id: expenseId,
        details: {
          receipt_image_url: receiptPhotoDataUrl,
          recorded_by_name: claims.cashier_name,
          source: 'mobile_qr',
        },
        created_at: nowIso,
      });
    } catch (auditErr) {
      console.warn(
        'mobile-expense: could not store fallback receipt photo in audit_logs:',
        auditErr instanceof Error ? auditErr.message : String(auditErr),
      );
    }
  }

  const responseExpense = {
    id: expenseId,
    tenant_id: claims.tenant_id,
    branch_id: branchId || 'branch-main',
    shift_id: claims.shift_id ?? undefined,
    payment_method: paymentMethodRaw,
    category,
    amount: roundedAmount,
    description,
    expense_date: expenseDate,
    receipt_image_url: receiptPhotoDataUrl,
    recorded_by_name: claims.cashier_name,
    created_at: nowIso,
  };

  await broadcastExpenseSubmitted(cfg, claims.tenant_id, responseExpense);

  return json({ok: true, expense: responseExpense}, 201);
}
