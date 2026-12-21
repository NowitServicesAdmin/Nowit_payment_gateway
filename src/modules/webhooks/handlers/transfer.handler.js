import Payment from "../../../models/Payment.js";
import { enqueuePaymentEvent } from "../../callbacks/callback.service.js";
import { findPayment } from "./payment.handler.js";

// transfer.processed | transfer.failed  (Route payouts to linked accounts)
export const handleTransferUpdate = async (providerName, evt) => {
  const t = evt.transfer;
  if (!t.source?.startsWith("pay_")) return; // account-to-account transfer, not one of ours

  const payment = await findPayment(providerName, { notes: evt.notes, paymentId: t.source });
  if (!payment) return; // transfer made outside the gateway

  const res = await Payment.updateOne(
    {
      _id: payment._id,
      splits: {
        $elemMatch: {
          accountId: t.recipient,
          amount: t.amount,
          $or: [{ transferId: { $exists: false } }, { transferId: t.id }],
        },
      },
    },
    { $set: { "splits.$.transferId": t.id, "splits.$.status": evt.status } }
  );
  if (!res.matchedCount) return;

  const fresh = await Payment.findById(payment._id);
  const split = fresh.splits.find((s) => s.transferId === t.id);
  await enqueuePaymentEvent(fresh, `transfer.${evt.status}`, {
    dedupeKey: `transfer.${evt.status}:${t.id}`,
    extra: { transfer: { id: t.id, ownerRef: split?.ownerRef, amount: t.amount, status: evt.status } },
  });
};
