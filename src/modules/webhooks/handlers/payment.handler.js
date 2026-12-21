import Payment from "../../../models/Payment.js";
import { applyPaymentUpdate, afterCaptured } from "../../payments/payment.service.js";
import { enqueuePaymentEvent } from "../../callbacks/callback.service.js";
import { isObjectId } from "../../../utils/ids.js";
import { forwardLegacy } from "./legacy.js";

/*
  Find the gateway Payment an event belongs to. gw_ref (stamped into the provider
  notes by the gateway) is the primary key; provider ids are the fallback.
  A payment is never matched across apps: if the notes name another app, no match.
*/
export const findPayment = async (providerName, { notes = {}, payment, linkId, paymentId }) => {
  const tries = [];
  if (isObjectId(notes.gw_ref)) tries.push({ _id: notes.gw_ref });
  const pid = paymentId || payment?.providerPaymentId;
  if (pid) tries.push({ providerPaymentId: pid });
  if (payment?.providerOrderId) tries.push({ providerOrderId: payment.providerOrderId });
  if (linkId) tries.push({ providerLinkId: linkId });

  for (const q of tries) {
    const doc = await Payment.findOne({ provider: providerName, ...q });
    if (doc) return notes.app && notes.app !== doc.appId ? null : doc;
  }
  return null;
};

const updateFrom = (status, p) => ({
  status,
  providerPaymentId: p.providerPaymentId,
  providerOrderId: p.providerOrderId,
  method: p.method,
  amountRefunded: p.amountRefunded,
  errorCode: p.errorCode,
  errorDescription: p.errorDescription,
});

// payment.authorized | payment.captured | payment.failed | order.paid
export const handlePaymentUpdate = async (providerName, evt) => {
  const payment = await findPayment(providerName, evt);

  if (!payment) {
    const p = evt.payment;
    await forwardLegacy(
      providerName,
      evt,
      `payment.${evt.status}`,
      {
        status: evt.status,
        providerPaymentId: p.providerPaymentId,
        providerOrderId: p.providerOrderId,
        amount: p.amount,
        currency: p.currency,
        method: p.method,
        errorCode: p.errorCode,
        errorDescription: p.errorDescription,
      },
      `payment.${evt.status}:${p.providerPaymentId}` // payment.captured + order.paid -> one callback
    );
    return;
  }

  const doc = await applyPaymentUpdate(payment, updateFrom(evt.status, evt.payment));
  if (doc.status === "captured") await afterCaptured(doc);
};

// payment_link.paid | partially_paid | expired | cancelled
export const handlePaymentLinkUpdate = async (providerName, evt) => {
  const payment = await findPayment(providerName, {
    notes: evt.notes,
    payment: evt.payment,
    linkId: evt.link.providerLinkId,
  });

  if (!payment) {
    // "paid" is forwarded through the payment.captured event of the same payment
    if (evt.status === "expired" || evt.status === "cancelled") {
      await forwardLegacy(
        providerName,
        evt,
        `payment_link.${evt.status}`,
        { providerLinkId: evt.link.providerLinkId },
        `payment_link.${evt.status}:${evt.link.providerLinkId}`
      );
    }
    return;
  }

  if (evt.status === "paid") {
    await Payment.updateOne({ _id: payment._id }, { $set: { linkStatus: "paid" } });
    if (evt.payment) {
      const doc = await applyPaymentUpdate(payment, updateFrom("captured", evt.payment));
      if (doc.status === "captured") await afterCaptured(doc);
    }
    return;
  }

  if (evt.status === "expired" || evt.status === "cancelled") {
    const doc = await Payment.findOneAndUpdate(
      { _id: payment._id },
      { $set: { linkStatus: evt.status } },
      { new: true }
    );
    await enqueuePaymentEvent(doc, `payment_link.${evt.status}`, { dedupeKey: `payment_link.${evt.status}:${doc._id}` });
  }
  // partially_paid: links are created with accept_partial=false, nothing to do
};
