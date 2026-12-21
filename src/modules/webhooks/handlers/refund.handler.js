import Refund from "../../../models/Refund.js";
import { syncRefundState, toRefundDto } from "../../payments/payment.service.js";
import { enqueuePaymentEvent } from "../../callbacks/callback.service.js";
import { isObjectId } from "../../../utils/ids.js";
import { findPayment } from "./payment.handler.js";
import { forwardLegacy } from "./legacy.js";

const TYPE = { pending: "refund.created", processed: "refund.processed", failed: "refund.failed" };

// refund.created | refund.processed | refund.failed
export const handleRefundUpdate = async (providerName, evt) => {
  const r = evt.refund;
  const type = TYPE[evt.status];

  const payment = await findPayment(providerName, {
    notes: evt.notes,
    paymentId: r.providerPaymentId,
    payment: evt.payment,
  });

  if (!payment) {
    await forwardLegacy(
      providerName,
      evt,
      type,
      { providerRefundId: r.providerRefundId, providerPaymentId: r.providerPaymentId, amount: r.amount, status: evt.status },
      `${type}:${r.providerRefundId}`
    );
    return;
  }

  // refund_ref (put in the provider notes by refundPayment) beats the provider id: the webhook
  // can arrive before the API call that created the refund has stored providerRefundId.
  let refund =
    (isObjectId(r.notes?.refund_ref) && (await Refund.findById(r.notes.refund_ref))) ||
    (await Refund.findOne({ provider: providerName, providerRefundId: r.providerRefundId }));

  if (!refund) {
    // refund started in the Razorpay dashboard / outside the gateway
    try {
      refund = await Refund.create({
        appId: payment.appId,
        paymentId: payment._id,
        provider: providerName,
        providerRefundId: r.providerRefundId,
        amount: r.amount,
        status: evt.status,
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
      refund = await Refund.findOne({ provider: providerName, providerRefundId: r.providerRefundId });
    }
  } else {
    // never move a settled refund back to pending (events can arrive out of order)
    const settled = refund.status === "processed" || refund.status === "failed";
    if (!(settled && evt.status === "pending")) {
      refund.status = evt.status;
      refund.providerRefundId = refund.providerRefundId || r.providerRefundId;
      if (evt.status === "failed") refund.lastError = refund.lastError || "Refund failed at the provider";
      await refund.save();
    }
  }

  const fresh = (await syncRefundState(payment._id)) || payment;
  await enqueuePaymentEvent(fresh, type, {
    dedupeKey: `${type}:${refund._id}`,
    extra: { refund: toRefundDto(refund) },
  });
};
