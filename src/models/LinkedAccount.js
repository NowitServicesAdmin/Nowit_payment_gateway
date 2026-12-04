import mongoose from "mongoose";

export const STATUSES = [
  "created",
  "needs_clarification",
  "under_review",
  "activated",
  "rejected",
  "suspended",
];

const LinkedAccountSchema = new mongoose.Schema(
  {
    appId: { type: String, required: true },
    ownerRef: { type: String, required: true }, // the app's own user id
    provider: { type: String, required: true },
    role: String,

    accountId: String, // provider account id (Razorpay: acc_xxx)
    stakeholderId: String,
    productId: String,

    status: { type: String, enum: STATUSES, default: "created" },
    steps: {
      account: { type: Boolean, default: false },
      stakeholder: { type: Boolean, default: false },
      product: { type: Boolean, default: false },
      settlement: { type: Boolean, default: false },
    },

    // Only non-sensitive bank info is kept here
    bank: { last4: String, ifsc: String, beneficiary: String },
    requirements: { type: Array, default: [] },
    lastError: { type: String, default: null },
    lockUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

LinkedAccountSchema.index({ appId: 1, ownerRef: 1, provider: 1 }, { unique: true });
LinkedAccountSchema.index(
  { provider: 1, accountId: 1 },
  { unique: true, partialFilterExpression: { accountId: { $type: "string" } } }
);

export default mongoose.model("LinkedAccount", LinkedAccountSchema);
