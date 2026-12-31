// gateway: models/SubscriptionRecord.js
// One-time plan purchases, stored in the "subscriptions" collection.
// Separate from models/Subscription.js (Razorpay auto-pay), which stays unchanged.
import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    appId: { type: String, required: true },
    appName: String,
    subscriptionRef: { type: String, required: true }, // the payment's orderRef
    ownerRef: String, // the app's user id
    user: {
      ref: String,
      name: String,
      email: String,
      contact: String,
    },
    role: String,
    planName: String,
    billingCycle: String,
    amount: Number, // paise
    currency: String,
    provider: String,
    paymentId: String, // gateway payment _id
    providerPaymentId: String,
    status: { type: String, default: "paid" },
    paidAt: Date,
  },
  { collection: "subscriptions", timestamps: true }
);

schema.index({ appId: 1, subscriptionRef: 1 }, { unique: true });

const SubscriptionRecord = mongoose.model("SubscriptionRecord", schema);

// Safe to call many times for the same payment: it inserts only once.
export const recordSubscription = async (payment) => {
  const meta = payment.metadata || {};
  if (meta.purpose !== "subscription") return;

  const app = await mongoose.models.App?.findOne({ appId: payment.appId }).lean();

  await SubscriptionRecord.updateOne(
    { appId: payment.appId, subscriptionRef: payment.orderRef },
    {
      $setOnInsert: {
        appName: app?.name || payment.appId,
        ownerRef: meta.payer?.ref,
        user: meta.payer,
        role: meta.role,
        planName: meta.planName,
        billingCycle: meta.billingCycle,
        amount: payment.amount,
        currency: payment.currency,
        provider: payment.provider,
        paymentId: String(payment._id),
        providerPaymentId: payment.providerPaymentId,
        status: "paid",
        paidAt: payment.capturedAt || new Date(),
      },
    },
    { upsert: true }
  );
};

export default SubscriptionRecord;