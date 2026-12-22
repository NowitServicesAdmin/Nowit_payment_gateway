//controllers/Razorpay-Controllers/gatewayCallbackController.js  (WonPet backend)
/*
  |--------------------------------------------------------------------------
  | RAZORPAY WEBHOOKS ARE NOT HANDLED IN THIS REPO.
  |
  | The only Razorpay webhook lives in the payment-gateway repo:
  |   https://payment.nowitservices.com/webhooks/razorpay
  | It verifies Razorpay's signature, de-duplicates, updates its own records,
  | and then calls THIS endpoint with a normalized, signed event:
  |   POST /api/gateway/callback
  |
  | So WonPet never receives, verifies or parses Razorpay payloads.
  | Do NOT add Razorpay webhook routes or RZP_* webhook secrets here.
  | To react to a new event, add a handler below (and, if the gateway does not
  | emit it yet, map the Razorpay event in payment-gateway/src/providers/razorpay/webhook.js).
  |
  | Mount with raw body, before express.json() and outside auth:
  |   app.post("/api/gateway/callback", express.raw({ type: "application/json" }), gatewayCallback);
  |
  | Envelope: { id, type, appId, occurredAt, data }. Reply 2xx = delivered; anything else
  | is retried (30s, 1m, 5m, 15m, 1h, 3h, 6h, 12h). Every handler MUST be idempotent.
  |
  | Only secret needed here: PAYMENT_GATEWAY_CALLBACK_SECRET (not a Razorpay secret).
*/
import crypto from "crypto";
import KYC from "../../models/Kyc.js";
import ConsultationPayment from "../../models/ConsultationPayment.js";
import { settlePayment } from "./consultationPaymentController.js";

const TOLERANCE_MS = 5 * 60 * 1000;

const validSignature = (rawBody, timestamp, signature) => {
  const secret = process.env.PAYMENT_GATEWAY_CALLBACK_SECRET;
  if (!secret || !timestamp || !signature) return false;
  if (!(Math.abs(Date.now() - Number(timestamp)) <= TOLERANCE_MS)) return false; // also rejects NaN

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString("utf8")}`)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ---------------------------------------------------------------------------
// handlers, one per callback type
// ---------------------------------------------------------------------------
const handlers = {
  // Razorpay Route linked account status
  "linked_account.status_changed": async ({ ownerRef, accountId, status }) => {
    let kyc = accountId ? await KYC.findOne({ "razorpay.linked_account_id": accountId }) : null;

    // The account id may never have been saved here: fall back to the user id.
    if (!kyc && ownerRef) kyc = await KYC.findOne({ user_id: ownerRef });
    if (!kyc) return console.warn("Gateway callback: KYC not found", { ownerRef, accountId });

    const savedId = kyc.razorpay?.linked_account_id;
    if (savedId && accountId && savedId !== accountId) {
      return console.warn("Gateway callback: account id mismatch", { ownerRef, accountId, savedId });
    }

    if (!savedId && accountId) kyc.set("razorpay.linked_account_id", accountId);
    if (status) kyc.accountStatus = status;
    if (kyc.isModified()) await kyc.save();
  },

  // Money received.
  //  - created through the gateway:  data.orderRef = consultationPayment._id
  //  - created by the old app code:  data.legacy = true, id in data.notes.consultation_payment_id
  // Fulfil ONLY from payment.captured (payment_link.paid / order.paid never reach you as separate events).
  "payment.captured": async (data) => {
    const id = data.legacy ? data.notes?.consultation_payment_id : data.orderRef;
    if (!id) return;
    const consultationPayment = await ConsultationPayment.findById(id);
    if (!consultationPayment) return console.error("Gateway callback: consultation payment not found", id);
    await settlePayment(consultationPayment, { paymentId: data.providerPaymentId }); // idempotent
  },

  // Add as billing moves over.
  "payment.failed": async () => {},
  "payment.authorized": async () => {},
  "payment_link.expired": async () => {},
  "payment_link.cancelled": async () => {},
  "refund.created": async () => {},
  "refund.processed": async () => {},
  "refund.failed": async () => {},
  "transfer.processed": async () => {},
  "transfer.failed": async (data) => console.error("Payout transfer failed:", data.orderRef, data.ownerRef, data.error),
  "subscription.status_changed": async () => {},
  "subscription.charged": async () => {},
};

export const gatewayCallback = async (req, res) => {
  try {
    const ok = validSignature(req.body, req.headers["x-gateway-timestamp"], req.headers["x-gateway-signature"]);
    if (!ok) return res.status(400).send("Invalid signature");

    const event = JSON.parse(req.body.toString());
    console.log("[GW-CALLBACK] received", event.type, event.id);
    const handler = handlers[event.type];
    if (handler) await handler(event.data, event);

    res.status(200).send("ok"); // unknown types are acknowledged too, so new gateway events never block delivery
  } catch (err) {
    console.error("Gateway callback error:", err.message);
    res.status(500).send("Internal Server Error"); // gateway retries with backoff
  }
};