# SamTill POS - API & Integration Endpoints

All endpoints are versioned under `/api/v1`.

### Endpoints
- `POST /api/v1/sales/checkout`: Authoritative server checkout with stock decrement and idempotency.
- `GET /api/v1/products`: List tenant products with search by name or barcode.
- `POST /api/v1/products`: Create new product and barcode entry.
- `POST /api/v1/shifts/open`: Open cashier shift with initial cash float.
- `POST /api/v1/shifts/close`: Close shift with actual cash count and variance report.
- `POST /api/checkout`: Initialize Moolre Web POS Mobile Money/Card subscription payment (`/embed/link`).
- `POST /api/verify`: Server-side Moolre transaction status verification (`/open/transact/status`).
- `POST /api/webhooks/moolre`: Cryptographically verified webhook (`X-Moolre-Signature`) for MoMo/card confirmation.
- `GET /api/v1/reports/dashboard`: Summary KPIs (Net Sales, Gross Profit, Orders, Low Stock).
- `GET /api/v1/health`: Service health check for container probes.

### Automated SMS Reporting Endpoints (`/api/sms/*`)
All routes verify Supabase Auth JWTs server-side and enforce tenant ownership/roles via `tenant_memberships`.
- `GET /api/sms/settings` / `PUT /api/sms/settings`: Owner-only configuration (`recipient_phone`, toggles for Shift Closing / Daily Summary / Monthly Report, `daily_report_time`, `timezone`).
- `GET /api/sms/history`: Owner-only audit & delivery status history (`?status=failed&refresh=true`).
- `POST /api/sms/test`: Owner-only live SasuSync test message verification.
- `POST /api/sms/shift-close`: Dispatches idempotent cashier shift-closing financial report after shift closure is saved (`cashier`, `shop_owner`, or `super_admin`).
- `GET /api/sms/run-scheduled` / `POST /api/sms/run-scheduled` / `/api/cron/sms-reports`: Automated daily, monthly, and failed-retry runner protected by `CRON_SECRET` (`Authorization: Bearer <CRON_SECRET>` or `x-cron-secret`).
- `POST /api/sms/webhook`: SasuSync delivery receipt webhook verified via HMAC-SHA256 `X-Webhook-Signature` using `SASUSYNC_WEBHOOK_SECRET`.
