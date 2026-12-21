import mongoose from "mongoose";

export const SUBSCRIPTION_STATUSES = [
  "created",
  "authenticated",
  "active",
  "pending",
  "halted",
  "paused",
  "cancelled",
  "completed",
  "expired",
];

const SubscriptionSchema = new mongoose.Schema(
  {
    appId: { type: String, required: true },
    provider: { type: String, required: true },
    subscriptionRef: { type: String, required: true }, // the app's own subscription id
    ownerRef: String, // the app's own user id (payer)
    planId: { type: String, required: true }, // provider plan id (plan_xxx)

    providerSubscriptionId: String,
    status: { type: String, enum: SUBSCRIPTION_STATUSES, default: "created" },
    totalCount: Number,
    paidCount: { type: Number, default: 0 },
    quantity: { type: Number, default: 1 },
    shortUrl: String,
    currentStart: Date,
    currentEnd: Date,
    chargeAt: Date,

    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    lastError: { type: String, default: null },
    lockUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

SubscriptionSchema.index({ appId: 1, subscriptionRef: 1 }, { unique: true });
SubscriptionSchema.index(
  { provider: 1, providerSubscriptionId: 1 },
  { unique: true, partialFilterExpression: { providerSubscriptionId: { $type: "string" } } }
);

export default mongoose.model("Subscription", SubscriptionSchema);
