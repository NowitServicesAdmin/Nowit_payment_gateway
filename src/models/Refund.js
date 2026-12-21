import mongoose from "mongoose";

const RefundSchema = new mongoose.Schema(
  {
    appId: { type: String, required: true },
    paymentId: { type: mongoose.Schema.Types.ObjectId, ref: "Payment", required: true },
    provider: { type: String, required: true },
    providerRefundId: String,
    idempotencyKey: String, // required for refunds started through the API
    amount: { type: Number, required: true }, // paise
    status: { type: String, enum: ["pending", "processed", "failed"], default: "pending" },
    reason: String,
    reverseTransfers: { type: Boolean, default: false },
    lastError: String,
  },
  { timestamps: true }
);

RefundSchema.index(
  { appId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);
RefundSchema.index(
  { provider: 1, providerRefundId: 1 },
  { unique: true, partialFilterExpression: { providerRefundId: { $type: "string" } } }
);
RefundSchema.index({ paymentId: 1, status: 1 });

export default mongoose.model("Refund", RefundSchema);
