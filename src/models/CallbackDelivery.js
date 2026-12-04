import mongoose from "mongoose";

// Outbox: every message the gateway must deliver to an app's backend.
const CallbackDeliverySchema = new mongoose.Schema(
  {
    appId: { type: String, required: true },
    eventId: { type: String, required: true, unique: true },
    type: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ["pending", "sending", "delivered", "failed"],
      default: "pending",
    },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    lockedAt: Date,
    lastError: String,
    lastHttpStatus: Number,
    deliveredAt: Date,
  },
  { timestamps: true }
);

CallbackDeliverySchema.index({ status: 1, nextAttemptAt: 1 });

export default mongoose.model("CallbackDelivery", CallbackDeliverySchema);
