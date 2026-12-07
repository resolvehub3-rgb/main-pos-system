# SamTill POS - Ghana Payment Integrations

## Supported Payment Rails
1. **Cash**: Immediate cashier register handling with cash tendered and change calculation.
2. **Mobile Money (MTN MoMo, Telecel Cash, AT Money)**:
   - Cashiers can record verified USSD reference numbers directly.
   - For online SamTill subscription checkout, the backend initializes hosted Moolre Web POS links (`POST /embed/link`) supporting Mobile Money and Card payments.
3. **Card (Visa, Mastercard, Gh-Link)**:
   - Physical POS terminal reference in-store or hosted Moolre Web POS card checkout online.
4. **Split Payments**:
   - Allows combination (e.g. GH₵ 50.00 Cash + GH₵ 8.00 Mobile Money). Validated server-side to equal total due.

## Moolre Subscription Checkout Credentials Needed (Server-Only)
- `MOOLRE_API_USER`: Moolre account username (`X-API-USER` header).
- `MOOLRE_API_KEY`: Moolre API key (`X-API-PUBKEY` header).
- `MOOLRE_ACCOUNT_NUMBER`: Moolre wallet/account number.
- `MOOLRE_WEBHOOK_SECRET`: Moolre wallet secret for `X-Moolre-Signature` HMAC-SHA256 verification.
- Webhook URL registered at: `https://<domain>/api/webhooks/moolre`
