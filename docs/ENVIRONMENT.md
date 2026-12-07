# 00 — Environment & secrets matrix (all three deployables)

Every variable SamTill reads, where it belongs, and whether it is a secret.
**No values are stored in this repository.** The detailed validation rules for
the commerce API live in `landing/docs/03-environment-variables.md`.

There are **three separate deployables** plus per-till local software. Each has
its own environment — never copy a value between rows marked "keep apart".

---

## A. Commerce site — Vercel project (`landing/`, site + `/api/*`)

### Server-side (Vercel → Environment Variables — never in the bundle)

| Name | Required | Secret | Purpose |
| --- | --- | --- | --- |
| `SUPABASE_COMMERCE_URL` | yes | no | Dedicated commerce Supabase project base URL |
| `SUPABASE_COMMERCE_SERVICE_ROLE_KEY` | yes | **yes** | Service-role key (bypasses RLS); server only |
| `SUPABASE_AUTH_JWT_SECRET` | yes | **yes** | HS256 secret used to verify commerce access tokens |
| `MOOLRE_API_USER` | yes | **yes** | Moolre API username (`X-API-USER`) |
| `MOOLRE_API_KEY` | yes | **yes** | Moolre API public/access key (`X-API-PUBKEY`) |
| `MOOLRE_ACCOUNT_NUMBER` | yes | no | Moolre wallet/account number for Web POS & status checks |
| `MOOLRE_WEBHOOK_SECRET` | recommended | **yes** | HMAC-SHA256 wallet secret for `X-Moolre-Signature` webhooks |
| `MOOLRE_API_URL` | no | no | Override API origin (defaults to `https://sandbox.moolre.com` unless `ALLOW_LIVE_PAYMENTS=true`) |
| `APP_BASE_URL` | yes | no | Public site origin → Moolre `redirect` & `callback` URLs |
| `CHECKOUT_ENABLED` | launch gate | no | Literal `true` enables `POST /api/checkout` |
| `PUBLISH_PRICES` | launch gate | no | Literal `true` enables `GET /api/plans` |
| `ALLOW_LIVE_PAYMENTS` | live switch | no | Must be `true` before `https://api.moolre.com` is used |
| `RESEND_API_KEY` | Phase 5 | **yes** | Reserved — transactional email not built yet |
| `EMAIL_FROM` | Phase 5 | no | Reserved — sender address |

### Client-side (Vercel → Environment Variables, inlined into JS)

| Name | Required | Secret | Purpose |
| --- | --- | --- | --- |
| `VITE_COMMERCE_SUPABASE_URL` | yes, once accounts are on | no | Commerce project URL (never the POS project) |
| `VITE_COMMERCE_SUPABASE_ANON_KEY` | yes, once accounts are on | no | Publishable/anon key — safe by design, guarded by RLS |
| `VITE_COMMERCE_API_BASE` | no (default same origin) | no | API origin when the API is hosted separately |

---

## B. POS web app — static host (`/dist` build of the repo root)

| Name | Required | Secret | Purpose |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | yes | no | **POS** Supabase project (keep apart from commerce) |
| `VITE_SUPABASE_ANON_KEY` | yes | no | POS anon key — currently powerful; see Phase 2 RLS lockdown |
| `VITE_PRINT_BRIDGE_URL` | no (default `http://127.0.0.1:9210`) | no | Local receipt-print bridge on the till machine |

> There are intentionally **no** `VITE_SUPER_ADMIN_*` variables. `VITE_` values
> are compiled into the public bundle, so they can never hold a secret; the
> first super admin is provisioned server-side via the Supabase Admin API
> (see `docs/SECURITY.md`).

Variables that exist in legacy docs (`PORT`, `NODE_ENV`, `APP_URL`, `VITE_API_URL`) are ignored by Vercel serverless routes; `render.yaml` is legacy container configuration.

---

## C. Print bridge — each till machine only (`.env` next to the bridge)

`PRINT_BRIDGE_PORT`, `PRINT_BRIDGE_HOST`, `PRINT_BRIDGE_ORIGINS`,
`PRINT_BRIDGE_TOKEN`, `PRINT_TRANSPORT`, `PRINT_PRINTER`,
`PRINT_NETWORK_HOST`, `PRINT_NETWORK_PORT`, `PRINT_SPOOL_DIR` — all read by
`pnpm print-bridge`, never by the browser. The bridge binds to `127.0.0.1`.

---

## D. Configuration outside the codebase (dashboards)

| Where | What must be set |
| --- | --- |
| Moolre dashboard | Account & wallet active; redirect URL `https://<domain>/?checkout=return`; webhook `https://<domain>/api/webhooks/moolre` + wallet secret; sandbox mode until `ALLOW_LIVE_PAYMENTS=true` |
| Commerce Supabase | Site URL + redirect URLs for `<domain>`; Auth SMTP sender (Phase 1); row-level security verified against the anon key |
| POS Supabase | Site URL; backups enabled (Phase 5) |
| DNS | `<domain>` A/CNAME → hosting; must resolve before Supabase redirects or Moolre callbacks work |

---

## Hard rules

1. **Never** copy a POS credential into the commerce project or vice versa —
   they are different Supabase projects by design (see `landing/docs/02`).
2. **Never** prefix a secret with `VITE_` — Vite inlines those into the public
   bundle that every visitor downloads.
3. Never commit `.env` files (`.gitignore` covers them; the repo tracks only
   `.env.example` with placeholders).
4. Rotate anything that has ever been printed in a log, a screenshot or a chat.

---

## Automated SMS Financial Reporting (SasuSync) — Server-Only

| Variable | Purpose |
| --- | --- |
| `SASUSYNC_API_KEY` | SasuSync v1 `X-API-Key` secret (never prefix with `VITE_`). |
| `SASUSYNC_API_URL` | SasuSync base URL (`https://sms.sasusync.com`). |
| `SASUSYNC_SENDER_ID` | Registered sender ID (`SamTillPOS`, max 11 chars). |
| `SASUSYNC_SANDBOX` | `true` routes sends to `/smssandbox/v1/send`; `false` sends live SMS. |
| `SASUSYNC_WEBHOOK_SECRET` | HMAC-SHA256 secret verifying `X-Webhook-Signature` on `/api/sms/webhook`. |
| `CRON_SECRET` | Bearer / `x-cron-secret` authorizing `/api/cron/sms-reports` scheduler runs. |
