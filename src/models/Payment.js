import mongoose from "mongoose";

/*
  One document per money-in attempt group (an order, a payment link, or one
  subscription charge). Status only ever moves forward (see PAYMENT_RANK),
  except "failed" which is a retryable state: a Razorpay order can be paid
  again after a failed attempt.
*/
export const PAYMENT_STATUSES = [
  "created",
  "failed",
  "authorized",
  "captured",
  "partially_refunded",
  "refunded",
];

export const PAYMENT_RANK = Object.fromEntries(PAYMENT_STATUSES.map((s, i) => [s, i]));

// Statuses a payment may be in right before moving to `next`.
export const statusesBefore = (next) =>
  next === "failed"
    ? ["created", "failed"]
    : PAYMENT_STATUSES.filter((s) => PAYMENT_RANK[s] < PAYMENT_RANK[next]);

const splitSchema = new mongoose.Schema(
  {
    ownerRef: { type: String, required: true }, // the app's own user id (maps to LinkedAccount)
    accountId: { type: String, required: true }, // acc_xxx, resolved by the gateway
    amount: { type: Number, required: true }, // paise
    onHold: { type: Boolean, default: false },
    transferId: String,
    status: {
      type: String,
      enum: ["pending", "created", "processed", "failed", "reversed"],
      default: "pending",
    },
    error: String,
  },
  { _id: false }
);

const PaymentSchema = new mongoose.Schema(
  {
    appId: { type: String, required: true },
    provider: { type: String, required: true },
    kind: { type: String, enum: ["order", "payment_link", "subscription_charge"], required: true },

    orderRef: { type: String, required: true }, // the app's own reference (e.g. consultationPayment._id)
    idempotencyKey: { type: String, required: true },

    amount: { type: Number, required: true }, // paise
    currency: { type: String, default: "INR" },
    amountRefunded: { type: Number, default: 0 },
    status: { type: String, enum: PAYMENT_STATUSES, default: "created" },
    breakdown: { payerAmount: Number, receiverAmount: Number, platformCharge: Number },
    providerOrderId: String,
    providerLinkId: String,
    providerPaymentId: String, // latest attempt; the captured one once paid
    subscriptionRef: String, // subscription_charge only
    shortUrl: String,
    linkStatus: String, // payment_link only: created | expired | cancelled | paid
    method: String,

    customer: { name: String, email: String, contact: String },
    description: String,
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} }, // opaque, returned to the app in callbacks
    splits: { type: [splitSchema], default: [] },

    failure: { code: String, description: String },
    capturedAt: Date,
    lastError: { type: String, default: null },
    lockUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

PaymentSchema.index({ appId: 1, idempotencyKey: 1 }, { unique: true });
PaymentSchema.index({ appId: 1, orderRef: 1 });
PaymentSchema.index(
  { provider: 1, providerPaymentId: 1 },
  { unique: true, partialFilterExpression: { providerPaymentId: { $type: "string" } } }
);
PaymentSchema.index(
  { provider: 1, providerOrderId: 1 },
  { partialFilterExpression: { providerOrderId: { $type: "string" } } }
);
PaymentSchema.index(
  { provider: 1, providerLinkId: 1 },
  { partialFilterExpression: { providerLinkId: { $type: "string" } } }
);

export default mongoose.model("Payment", PaymentSchema);
