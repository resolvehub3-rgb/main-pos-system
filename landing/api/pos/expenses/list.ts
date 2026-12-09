import {asPosDbCfg} from '../../_lib/expense-qr.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
} from '../../_lib/http.ts';
import {authorizePosMomoAccess} from '../../_lib/pos-momo-auth.ts';
import {getSmsBaseConfig} from '../../_lib/sms-env.ts';
import {selectRows} from '../../_lib/supabase.ts';

interface RawExpenseRow {
  id: string;
  tenant_id: string;
  branch_id?: string | null;
  shift_id?: string | null;
  payment_method?: string | null;
  category: string;
  amount: number | string;
  description?: string | null;
  expense_date: string;
  receipt_image_url?: string | null;
  recorded_by_name?: string | null;
  created_at: string;
}

interface ReceiptAuditRow {
  entity_id?: string | null;
  details?: {
    receipt_image_url?: unknown;
    recorded_by_name?: unknown;
  } | null;
}

export async function GET(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'GET');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);
  const dbCfg = asPosDbCfg(cfgRes.config);

  let requestedTenantId: string | null = null;
  try {
    requestedTenantId = new URL(request.url, 'http://localhost').searchParams.get('tenantId');
  } catch {
    requestedTenantId = null;
  }

  const auth = await authorizePosMomoAccess(request, dbCfg, {
    requestedTenantId,
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  const tenantId = auth.context.tenantId;

  let rows: RawExpenseRow[] = [];
  try {
    rows = await selectRows<RawExpenseRow>(
      dbCfg,
      'expenses',
      `select=*&tenant_id=eq.${encodeURIComponent(tenantId)}&order=created_at.desc&limit=200`,
    );
  } catch (err) {
    console.error('expenses/list: select expenses failed:', err instanceof Error ? err.message : String(err));
    return apiError(502, 'expenses_unavailable', 'Could not load shop expenses.');
  }

  // Merge any receipt photos archived in audit_logs when optional expense columns were absent
  const auditReceipts = new Map<string, {receipt_image_url?: string; recorded_by_name?: string}>();
  try {
    const audits = await selectRows<ReceiptAuditRow>(
      dbCfg,
      'audit_logs',
      `select=entity_id,details&tenant_id=eq.${encodeURIComponent(tenantId)}&action=eq.expense.receipt_photo&order=created_at.desc&limit=200`,
    );
    for (const row of audits) {
      if (!row.entity_id || !row.details || auditReceipts.has(row.entity_id)) continue;
      const receipt =
        typeof row.details.receipt_image_url === 'string' && row.details.receipt_image_url
          ? row.details.receipt_image_url
          : undefined;
      const byName =
        typeof row.details.recorded_by_name === 'string' && row.details.recorded_by_name
          ? row.details.recorded_by_name
          : undefined;
      if (receipt || byName) {
        auditReceipts.set(row.entity_id, {
          receipt_image_url: receipt,
          recorded_by_name: byName,
        });
      }
    }
  } catch {
    // Non-fatal: expense rows still return cleanly
  }

  const expenses = rows.map((row) => {
    const fallback = auditReceipts.get(row.id);
    return {
      id: row.id,
      tenant_id: row.tenant_id,
      branch_id: row.branch_id || 'branch-main',
      shift_id: row.shift_id || undefined,
      payment_method: row.payment_method || 'cash',
      category: row.category,
      amount: Number(row.amount) || 0,
      description: row.description || '',
      expense_date: row.expense_date,
      receipt_image_url: row.receipt_image_url || fallback?.receipt_image_url,
      recorded_by_name: row.recorded_by_name || fallback?.recorded_by_name,
      created_at: row.created_at,
    };
  });

  return json({expenses});
}
