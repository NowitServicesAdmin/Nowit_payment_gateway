# payment-gateway

Central payments service for all Won* apps. Phase 1: Razorpay Route linked accounts only.
Phase 2: orders, payments, refunds, transfers, subscriptions across Razorpay / PhonePe / GPay.

## Layout
```
src/
  app.js, server.js
  config/          env (validated at boot), db
  middleware/      appAuth (x-app-id + x-api-key + optional IP allowlist), error
  models/          App, LinkedAccount, WebhookEvent (dedupe), CallbackDelivery (outbox)
  providers/       one folder per provider, same contract (see providers/index.js)
    razorpay/      client, linkedAccounts, webhook
    phonepe/ gpay/ stubs
  modules/
    linked-accounts/  routes, zod schemas, service (idempotent, resumable, locked)
    webhooks/         POST /webhooks/:provider  (verify -> normalize -> dedupe -> dispatch)
    callbacks/        outbox enqueue + worker (signed, retried with backoff)
    payments/         (Phase 2)
scripts/create-app.js   register an app, prints API key + callback secret once
integration/            files to drop into the APP backends
```

## Flow
```
App backend --x-app-id/x-api-key--> POST /v1/linked-accounts --> provider API
Razorpay --webhook--> POST /webhooks/razorpay --> LinkedAccount.status
                                              --> outbox --> signed POST to app.callbackUrl
```

## API (app -> gateway)
| Method | Path | Purpose |
|---|---|---|
| POST | /v1/linked-accounts | create or resume onboarding (account, stakeholder, route product, optional bank) |
| PUT | /v1/linked-accounts/:ownerRef/bank | update settlement bank details |
| GET | /v1/linked-accounts/:ownerRef?provider=razorpay&refresh=true | status, optionally synced from Razorpay |
| POST | /v1/linked-accounts/import | register accounts that existed before the gateway |

## Callback (gateway -> app)
POST to App.callbackUrl, JSON `{ id, type, appId, occurredAt, data }`.
Headers: `x-gateway-event-id`, `x-gateway-timestamp`, `x-gateway-signature`
(HMAC-SHA256 of `${timestamp}.${rawBody}` with the app's callback secret). App must reply 2xx;
retried at 30s, 1m, 5m, 15m, 1h, 3h, 6h, 12h (max 10 attempts).

## Setup
1. `cp .env.example .env`, fill values, `npm i`
2. `npm run create-app -- PET_PRO "WonPet" https://<app-api>/api/gateway/callback --category=<c> --subcategory=<s>`
3. Put the printed values into the app's `.env`
4. Razorpay Dashboard -> Webhooks: point the **account/Route events** webhook at
   `https://<gateway>/webhooks/razorpay` and put its secret in `RAZORPAY_WEBHOOK_SECRETS`.
   Keep the **payment** webhook on the app until Phase 2.
5. In each app run `integration/import-existing.js` once.

## Deploy
- Static IP on the server; HTTPS via nginx (`proxy_pass http://127.0.0.1:4000`), `TRUST_PROXY=1`
- `pm2 start src/server.js --name payment-gateway`
- Send Razorpay the server's static IP only if they ask for it
- Lock inbound traffic to your app IPs (security group) or set `allowedIps` on each App

## Phase 2 plan
- `providers/<name>/payments`: createOrder, verifyPayment, refund, transfer
- `models/Payment`: appId, orderRef, provider, providerOrderId, providerPaymentId, amount, status,
  splits[{ownerRef, amount}], unique(appId, idempotencyKey)
- `POST /v1/payments` -> returns provider checkout payload; webhook -> update Payment ->
  `enqueueCallback(appId, "payment.captured", ...)`. Apps fulfil orders/subscriptions from the callback.
- Splits resolve ownerRef -> LinkedAccount.accountId inside the gateway, so apps never handle `acc_` ids.
- Subscriptions: gateway forwards `subscription.charged` etc. through the same outbox.
