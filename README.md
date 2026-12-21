# payment-gateway

Central payments service for all Won* apps. Razorpay first; PhonePe / GPay plug in through the same provider contract.

Apps never talk to Razorpay. They call this service, and this service calls them back.

## Architecture

```
                         +------------------ payment-gateway ------------------+
 App backend             |                                                     |        Razorpay
 (WonPet, WonEvents...)  |  /v1/linked-accounts  --> linked-accounts module ---+--API-->
   x-app-id/x-api-key -->|  /v1/payments         --> payments module ----------+--API-->
                         |  /v1/subscriptions    --> subscriptions module -----+--API-->
                         |                                                     |
                         |  POST /webhooks/razorpay  (the ONE webhook) <-------+--webhook--
                         |     verify -> parse -> dedupe -> handler by kind    |
                         |                         |                           |
                         |                  state change (Mongo)               |
                         |                         v                           |
 App /api/gateway/callback <-- signed, retried <-- outbox (CallbackDelivery)    |
                         +-----------------------------------------------------+
```

Three rules keep this simple:

1. **One inbound door.** Razorpay has one webhook, `POST /webhooks/razorpay`. Its parser turns every event into a normalized `kind`; `modules/webhooks/handlers/` has one handler per kind.
2. **One outbound door.** Every message to an app goes through `enqueueCallback` (outbox, signed, retried, de-duplicated by `dedupeKey`).
3. **Notes route events to apps.** The gateway stamps `notes.app` and `notes.gw_ref` (the Payment/Subscription id) on every Razorpay object it creates. A webhook finds its record by `gw_ref`, falls back to provider ids, and is never matched across apps.

```
src/
  app.js, server.js
  config/          env (validated at boot), db
  middleware/      appAuth (x-app-id + x-api-key + optional IP allowlist), error
  models/          App, LinkedAccount, Payment, Refund, Subscription,
                   WebhookEvent (dedupe), CallbackDelivery (outbox)
  providers/       one folder per provider, same contract (see providers/index.js)
    razorpay/      client, linkedAccounts, payments, subscriptions, webhook, normalize
    phonepe/ gpay/ stubs
  modules/
    linked-accounts/  onboarding (idempotent, resumable, locked)         <- unchanged
    payments/         orders, payment links, verify, refunds, Route splits
    subscriptions/    create / get / cancel
    webhooks/         POST /webhooks/:provider  + handlers/ (one per event kind)
    callbacks/        outbox enqueue + worker
scripts/create-app.js   register an app, prints API key + callback secret once
integration/            files to drop into the APP backends
test/e2e.js             end-to-end test (fake Razorpay + fake app + Mongo)
```

## Payment status machine

`created -> authorized -> captured -> partially_refunded -> refunded`, plus `failed`.

Status only moves forward, atomically. `payment.captured`, `order.paid`, `payment_link.paid` and the app's own `/verify` call can all arrive for the same payment, in any order, more than once: the payment is captured once and the app gets **one** `payment.captured` callback. `failed` is retryable (an order can be paid again) and never overrides `captured`.

## API (app -> gateway)

Amounts are integers in **paise**. `ownerRef` is the app's own user id.

| Method | Path | Purpose |
|---|---|---|
| POST | /v1/linked-accounts | create or resume Route onboarding |
| PUT | /v1/linked-accounts/:ownerRef/bank | update settlement bank details |
| GET | /v1/linked-accounts/:ownerRef?refresh=true | status, optionally synced from Razorpay |
| POST | /v1/linked-accounts/import | register accounts that existed before the gateway |
| POST | /v1/payments | create an order (`kind: "order"`) or payment link (`kind: "payment_link"`), with optional `splits` |
| GET | /v1/payments/:id?refresh=true | read a payment (refresh syncs from Razorpay) |
| GET | /v1/payments/by-ref/:orderRef | latest payment for your own reference |
| POST | /v1/payments/:id/verify | checkout success: `{ providerPaymentId, signature }` |
| POST | /v1/payments/:id/refunds | `{ idempotencyKey (required), amount?, reason?, reverseTransfers? }` |
| POST | /v1/payments/:id/transfers/retry | re-run failed Route transfers |
| POST | /v1/subscriptions | `{ subscriptionRef, planId, totalCount, ... }` |
| GET | /v1/subscriptions/:id | read (refresh optional) |
| POST | /v1/subscriptions/:id/cancel | `{ atCycleEnd }` |

`POST /v1/payments` is idempotent per `idempotencyKey` (default `orderRef`): calling it again returns the same order so a user can retry checkout. The same key with a different amount is a 409.

**Splits (Route).** `splits: [{ ownerRef, amount, onHold? }]`. The gateway resolves `ownerRef` to the linked account and requires it to be `activated`. For orders the transfers are part of the Razorpay order (money moves at capture). Payment links cannot carry transfers, so the gateway creates them right after capture, reconciling with what Razorpay already has so a retry never pays twice.

## Callbacks (gateway -> app)

`POST App.callbackUrl`, JSON `{ id, type, appId, occurredAt, data }`.
Headers `x-gateway-event-id`, `x-gateway-timestamp`, `x-gateway-signature` (HMAC-SHA256 of `${timestamp}.${rawBody}` with the app's callback secret). Reply 2xx. Retried at 30s, 1m, 5m, 15m, 1h, 3h, 6h, 12h (max 10 attempts). Handlers must be idempotent.

| type | when | `data` |
|---|---|---|
| linked_account.status_changed | Route account status changed | provider, ownerRef, accountId, status, previousStatus, requirements |
| payment.authorized / payment.captured / payment.failed | payment status | payment (see below) |
| payment_link.expired / payment_link.cancelled | link ended unpaid | payment |
| refund.created / refund.processed / refund.failed | refund progress | payment + `refund` |
| transfer.processed / transfer.failed | Route payout to a linked account | payment + `transfer` (failed from the post-capture path: paymentId, ownerRef, amount, error) |
| subscription.status_changed | subscription status | subscription + previousStatus |
| subscription.charged | a billing cycle was paid | payment (kind `subscription_charge`) + `subscription` |

`payment` = `{ id, orderRef, status, amount, currency, amountRefunded, providerPaymentId, providerOrderId, splits[], metadata, ... }`.
**Fulfil orders only from `payment.captured`.** `order.paid` and `payment_link.paid` are folded into it.

Payments an app created itself (before it moved to `/v1/payments`) arrive with the same types and `data.legacy = true`, `data.notes = { app, ...your own notes }`, `data.providerPaymentId`, `data.amount`. See below.

## Razorpay dashboard: ONE webhook

Webhooks -> Add: URL `https://<gateway>/webhooks/razorpay`, set a secret, tick:

- account / Route: `account.activated|rejected|under_review|needs_clarification|suspended`, `product.route.activated|rejected|under_review|needs_clarification`
- payments: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`
- payment links: `payment_link.paid|partially_paid|expired|cancelled`
- refunds: `refund.created|processed|failed`
- Route: `transfer.processed|failed`
- subscriptions: `subscription.authenticated|activated|charged|pending|halted|paused|resumed|cancelled|completed|updated`

Put the secret in `RAZORPAY_WEBHOOK_SECRETS` (comma separated, so old and new secrets can overlap during a rotation).

## Setup

1. `cp .env.example .env`, fill values, `npm i`
2. `npm run create-app -- PET_PRO "WonPet" https://<app-api>/api/gateway/callback --category=<c> --subcategory=<s>`
3. Put the printed values into the app's `.env`; copy `integration/gatewayClient.js` and `integration/gatewayCallbackController.js` into the app
4. Create the Razorpay webhook above
5. In each app run `integration/import-existing.js` once (registers accounts created before the gateway)

## Migrating an app (no big bang)

The Razorpay account is shared by all apps, and every app's old webhook receives every app's events, which is why they filter on `notes.app`. Moving to one webhook:

1. Deploy the gateway; create the single webhook (old app webhooks stay on).
2. Deploy the app's `gatewayCallbackController` and route `/api/gateway/callback`. Old-style payments now reach the app twice (old webhook + `legacy` callback); `settlePayment` is idempotent, so that is harmless.
3. Confirm legacy callbacks arrive, then delete the app's two old Razorpay webhooks in the dashboard and their routes.
4. Move payment creation to `gatewayCreatePayment` per feature (consultations, then events, then billing). Each feature becomes a normal `payment.captured` handler. Nothing else changes.
5. Linked-account creation is untouched throughout.

## Deploy

- Static IP on the server; HTTPS via nginx (`proxy_pass http://127.0.0.1:4000`), `TRUST_PROXY=1`
- `pm2 start src/server.js --name payment-gateway`
- Send Razorpay the server's static IP only if they ask for it
- Lock inbound traffic to your app IPs (security group) or set `allowedIps` on each App

## Test

`npm test` runs `test/e2e.js` against a fake Razorpay API, a fake app, and a **test** Mongo (`MONGO_URI` must contain `test`; the database is dropped).

## Adding a provider / a new event

- Provider: create `providers/<name>/` exporting the shape in `providers/index.js`. Webhook `parse()` emits the same normalized kinds, so handlers, outbox and apps need no change.
- New Razorpay event: map it in `providers/razorpay/webhook.js` to an existing kind (or add a kind + handler in `modules/webhooks/handlers/`).
