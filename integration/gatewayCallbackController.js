//controllers/Razorpay-Controllers/gatewayCallbackController.js  (in the APP backend)
// Replaces bankAccountStatusWebhook. Receives events FROM the gateway.
//
// Mount with raw body, before express.json() and outside auth:
//   app.post("/api/gateway/callback",
//     express.raw({ type: "application/json" }), gatewayCallback);
import crypto from "crypto";
import KYC from "../../models/Kyc.js";

const TOLERANCE_MS = 5 * 60 * 1000;

const validSignature = (rawBody, timestamp, signature) => {
  const secret = process.env.PAYMENT_GATEWAY_CALLBACK_SECRET;
  if (!secret || !timestamp || !signature) return false;
  if (Math.abs(Date.now() - Number(timestamp)) > TOLERANCE_MS) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString("utf8")}`)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const gatewayCallback = async (req, res) => {
  try {
    const ok = validSignature(
      req.body,
      req.headers["x-gateway-timestamp"],
      req.headers["x-gateway-signature"]
    );
    if (!ok) return res.status(400).send("Invalid signature");

    const event = JSON.parse(req.body.toString());

    if (event.type === "linked_account.status_changed") {
      const { accountId, status } = event.data;
      const kyc = await KYC.findOne({ "razorpay.linked_account_id": accountId });
      if (!kyc) return res.status(200).send("KYC not found, ignoring"); // never 404: gateway would retry
      if (kyc.accountStatus !== status) {
        kyc.accountStatus = status;
        await kyc.save();
      }
    }
    // Phase 2: payment.captured, refund.processed, subscription.* ...

    res.status(200).send("ok"); // idempotent: safe if the gateway redelivers
  } catch (err) {
    console.error("Gateway callback error:", err.message);
    res.status(500).send("Internal Server Error"); // gateway retries with backoff
  }
};
