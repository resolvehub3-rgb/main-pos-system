# 03 — Environment variables (names only, no values)

**No secrets are stored in this repository.** This file lists the variable
*names* the commerce API expects, where they live, and what each one does.
Values are entered only in the Vercel project settings (server-side) and —
for the publishable key only — in the Vercel **frontend** env vars once the
account UI is enabled (see the client section below).

Rules enforced in code (`api/_lib/env.ts`):

- Only the server process environment is read. `VITE_*` variables are
  **never** read by API code (Vite inlines those into the public bundle).
- Missing or invalid configuration ⇒ every endpoint returns
  **503 `commerce_not_configured`**, echoing only missing/invalid *names*.
- `MOOLRE_API_URL` defaults to `https://sandbox.moolre.com` unless
  `ALLOW_LIVE_PAYMENTS=true` — live payments (`https://api.moolre.com`) cannot be used by accident.
- Pasting a publishable/secret key into the wrong Supabase slot is detected and rejected.

## Server-side (Vercel project → Environment Variables)

| Name | Required | Used by | Purpose / validation |
| --- | --- | --- | --- |
| `SUPABASE_COMMERCE_URL` | yes | all DB endpoints | Base URL of the **dedicated commerce** Supabase project. Must be `https://` (localhost allowed for dev). No trailing slash needed. |
| `SUPABASE_COMMERCE_SERVICE_ROLE_KEY` | yes | all DB endpoints | Service-role key (bypasses RLS). Server-only; must be `sb_secret_…` or a JWT; a `sb_publishable_…` value is rejected. |
| `SUPABASE_AUTH_JWT_SECRET` | yes | `requireSession` | HS256 secret for verifying commerce-project access tokens (min 16 chars). |
| `MOOLRE_API_USER` | yes | checkout, verify | Moolre account username sent in `X-API-USER`. |
| `MOOLRE_API_KEY` | yes | checkout, verify | Moolre API key sent in `X-API-PUBKEY` (server-only). |
| `MOOLRE_ACCOUNT_NUMBER` | yes | checkout, verify | Moolre wallet/account number used in `/embed/link` and `/open/transact/status`. |
| `MOOLRE_WEBHOOK_SECRET` | webhook | webhook signature | Moolre wallet secret for `X-Moolre-Signature` HMAC-SHA256 verification. |
| `MOOLRE_API_URL` | no | checkout, verify | Override base URL (defaults to `https://sandbox.moolre.com` unless `ALLOW_LIVE_PAYMENTS=true`). |
| `APP_BASE_URL` | yes | checkout callback | Public site origin, e.g. `https://your-domain.example`. Used for Moolre `redirect` and `callback` URLs. |
| `INSTALLER_BUCKET` | no (default `installers`) | download | Private bucket name; validated `^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`. |
| `INSTALLER_OBJECT_PATH` | no (default `windows/SamTill-POS-Setup.exe`) | download | Path inside `INSTALLER_BUCKET` to the Windows NSIS `.exe` installer package. |
| `INSTALLER_DOWNLOAD_URL` | no | download | Optional hosted HTTPS release URL for `SamTill-POS-Setup.exe` (when set, skips signed Storage URL minting). |
| `INSTALLER_VERSION` | no (default `1.0.0`) | download | Version label returned with authorized `.exe` installer download metadata. |
| `DOWNLOAD_LINK_TTL_SECONDS` | no (default `300`) | download | Signed-URL lifetime; integer 60–3600. |
| `CHECKOUT_ENABLED` | **approval gate** | checkout | Literal `true` enables `POST /api/checkout` (defaults to `true`). |
| `PUBLISH_PRICES` | **approval gate** | plans | Literal `true` allows `GET /api/plans` to return prices (defaults to `true`). |
| `ALLOW_LIVE_PAYMENTS` | no (default off) | config validation | Must be explicitly `true` before `https://api.moolre.com` is used. Keep unset until live launch. |
| `AUDIT_HASH_SALT` | no | download, audit | Salt for `SHA-256(salt:ip)` in audit rows. If unset, `ip_hash` is stored as `null` (no IP recorded at all). |
| `DOWNLOAD_ACCESS_MODE` | no (default `verified_account`) | download | Who may download the Windows `.exe` installer. `verified_account` (default): email-verified and approved accounts. `entitlement`: requires an active paid subscription. Any other value fails config validation with 503. |
| `RESEND_API_KEY` | no (future) | not implemented | Reserved for renewal/OTP emails when email sending is approved and built. |
| `EMAIL_FROM` | no (future) | not implemented | Sender address for the above. |

## Client-side (Vercel → Environment Variables, inlined into the JS bundle)

These are the **only** variables the browser bundle may contain. Both are
publishable, never secret. While `accountEnabled`/`downloadEnabled` are `false`
in `src/config/commerce.ts` these are not needed at all — leave them unset.

| Name | Required | Used by | Purpose / validation |
| --- | --- | --- | --- |
| `VITE_COMMERCE_SUPABASE_URL` | yes, once accounts are enabled | `src/lib/supabaseAdapter.ts` | Base URL of the **dedicated commerce** Supabase project (never the POS project). Must be `https://` (localhost allowed for dev). |
| `VITE_COMMERCE_SUPABASE_ANON_KEY` | yes, once accounts are enabled | `src/lib/supabaseAdapter.ts` | The commerce project's **anon / publishable** key (`sb_publishable_…` or JWT). The service-role key must never be given to the client. |
| `VITE_COMMERCE_API_BASE` | no (default `''`) | `src/lib/commerceClient.ts` | Origin of the serverless API when the site and the API are **not** on the same host. `''` (or unset) = same origin, which is the normal Vercel setup where `/api/*` is served beside the site. Set it only if the API is deployed elsewhere, e.g. `https://api.example.com` — no trailing slash, no path. |

Missing client config is handled gracefully: account pages show a
"not available" notice instead of crashing, and the API keeps working.

## Preview vs production

| | Preview (`vercel dev` / preview deployments) | Production |
| --- | --- | --- |
| Moolre mode | Sandbox (`https://sandbox.moolre.com`, default while `ALLOW_LIVE_PAYMENTS` is unset) | Live (`https://api.moolre.com` when `ALLOW_LIVE_PAYMENTS=true`) |
| `CHECKOUT_ENABLED` / `PUBLISH_PRICES` | enabled or test toggle | `true` |
| `DOWNLOAD_ACCESS_MODE` | unset (defaults to `entitlement`) | `verified_account` only if SamTill enables account-gated downloads (doc 01 §6) |
| Supabase project | a **scratch** commerce project (never the POS project) | the dedicated `samtill-commerce` project |
| `VITE_COMMERCE_*` | scratch project's URL + anon key | `samtill-commerce` URL + anon key, set only when accounts go live |
| Webhook URL | not registered | `https://<your-domain>/api/webhooks/moolre` (Moolre dashboard) |

## What must never happen

- Copying any variable from the POS application's `.env` into this project.
- Prefixing a secret with `VITE_` (it would be embedded in the JS bundle).
- Committing a `.env` file — `.gitignore` excludes env files; there are none.
- Printing values in logs or API responses (the API only ever echoes
  variable *names* of missing/invalid config, via `/api/status`).
