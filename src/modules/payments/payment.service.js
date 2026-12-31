import Payment, { PAYMENT_RANK, statusesBefore } from "../../models/Payment.js";
import Refund from "../../models/Refund.js";
import LinkedAccount from "../../models/LinkedAccount.js";
import { recordSubscription } from "../../models/SubscriptionRecord.js";
import { resolveProvider, getProvider } from "../../providers/index.js";
import { enqueuePaymentEvent, enqueueCallback } from "../callbacks/callback.service.js";
import { toPaymentDto } from "./payment.dto.js";
import { assertObjectId } from "../../utils/ids.js";
import { HttpError } from "../../utils/httpError.js";

const LOCK_MS = 60 * 1000;
export { toPaymentDto };

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const lock = async (doc) => {
  const now = new Date();
  const locked = await Payment.findOneAndUpdate(
    { _id: doc._id, $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] },
    { $set: { lockUntil: new Date(now.getTime() + LOCK_MS) } },
    { new: true }
  );
  if (!locked) throw new HttpError(409, "Another request is already processing this payment");
  return locked;
};
const unlock = (doc) => Payment.updateOne({ _id: doc._id }, { $set: { lockUntil: null } });

const findOwned = async (app, id) => {
  assertObjectId(id, "Payment");
  const p = await Payment.findOne({ _id: id, appId: app.appId });
  if (!p) throw new HttpError(404, "Payment not found");
  return p;
};

// Provider notes: app-supplied first, gateway keys last so they can never be overridden.
const buildNotes = (app, payment, extra) => ({
  ...(extra || {}),
  app: app.appId,
  gw_ref: String(payment._id),
  order_ref: String(payment.orderRef).slice(0, 256),
});

// ownerRef -> acc_xxx. A transfer to an account that is not activated would fail at the provider.
const resolveSplits = async (app, providerName, splits) => {
  const out = [];
  for (const s of splits) {
    const acct = await LinkedAccount.findOne({ appId: app.appId, ownerRef: s.ownerRef, provider: providerName });
    if (!acct?.accountId) throw new HttpError(422, `Recipient ${s.ownerRef} has no linked account`);
    if (acct.status !== "activated") {
      throw new HttpError(422, `Recipient ${s.ownerRef} is not payout-ready (status: ${acct.status})`);
    }
    out.push({ ownerRef: s.ownerRef, accountId: acct.accountId, amount: s.amount, onHold: !!s.onHold });
  }
  return out;
};

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------
// All in paise. payerAmount = receiverAmount + platformCharge
const buildBreakdown = (input) => {
  const receiverAmount = input.splits.reduce((n, s) => n + s.amount, 0);
  return {
    payerAmount: input.amount,
    receiverAmount,
    platformCharge: input.amount - receiverAmount,
  };
};

const findOrCreate = async (app, input, key) => {
  const filter = { appId: app.appId, idempotencyKey: key };
  // All in paise. With no splits, the platform keeps the whole amount.
  const receiverAmount = input.splits.reduce((n, s) => n + s.amount, 0);
  const res = await Payment.findOneAndUpdate(
    filter,
    {
      $setOnInsert: {
        provider: input.provider,
        kind: input.kind,
        orderRef: input.orderRef,
        amount: input.amount,
        currency: input.currency,
        payerAmount: input.amount,
        receiverAmount,
        platformCharge: input.platformCharge ?? input.amount - receiverAmount,
        description: input.description,
        customer: input.customer,
        metadata: input.metadata || {},
        breakdown: buildBreakdown(input),
      },
    },
    { upsert: true, new: true, includeResultMetadata: true }
  ).catch(async (err) => {
    if (err.code !== 11000) throw err;
    return { value: await Payment.findOne(filter), lastErrorObject: { updatedExisting: true } };
  });
  return { doc: res.value, existed: !!res.lastErrorObject?.updatedExisting };
};

/*
  Idempotent per (app, idempotencyKey || orderRef). Calling it again for the same
  key returns the same order / link (so a user can retry checkout); a different
  amount for the same key is a 409. Safe to retry after a provider failure.
*/
export const createPayment = async (app, input) => {
  const key = input.idempotencyKey || input.orderRef;
  const provider = resolveProvider(app, input.provider, "payments");
  const impl = provider.payments;

  const { doc: found, existed } = await findOrCreate(app, input, key);
  if (existed && (found.amount !== input.amount || found.currency !== input.currency || found.kind !== input.kind)) {
    throw new HttpError(409, "idempotencyKey already used with a different amount, currency or kind");
  }
  if (["authorized", "captured", "partially_refunded", "refunded"].includes(found.status)) {
    throw new HttpError(409, `Payment already ${found.status}`);
  }

  const doc = await lock(found);
  try {
    if (!doc.providerOrderId && !doc.providerLinkId) {
      const splits = await resolveSplits(app, input.provider, input.splits);
      const notes = buildNotes(app, doc, input.notes);

      if (input.kind === "order") {
        const { providerOrderId } = await impl.createOrder({
          amount: input.amount,
          currency: input.currency,
          receipt: String(doc._id),
          notes,
          splits: splits.map((s) => ({ ...s, notes: { app: app.appId, gw_ref: String(doc._id), owner_ref: s.ownerRef } })),
        });
        doc.providerOrderId = providerOrderId;
      } else {
        const { providerLinkId, shortUrl } = await impl.createPaymentLink({
          amount: input.amount,
          currency: input.currency,
          referenceId: String(doc._id),
          description: input.description,
          customer: input.customer,
          notes,
          link: input.link,
        });
        doc.providerLinkId = providerLinkId;
        doc.shortUrl = shortUrl;
        doc.linkStatus = "created";
      }
      doc.splits = splits;
    }
    doc.lastError = null;
    await doc.save();
    return { payment: doc, checkout: impl.checkout(doc) };
  } catch (err) {
    doc.lastError = err.message;
    await doc.save().catch(() => {});
    throw err;
  } finally {
    await unlock(doc);
  }
};

// ---------------------------------------------------------------------------
// status machine (shared by verify, refresh and webhooks)
// ---------------------------------------------------------------------------
/*
  Moves a payment forward and tells the app. Atomic: only a payment currently in an
  earlier status is updated, so payment.captured + order.paid + a verify call racing
  each other produce one transition. The callback is enqueued whenever the stored
  status equals the incoming one; its dedupeKey makes that safe, and it also repairs
  a crash between the update and the enqueue on the next provider retry.
*/
export const applyPaymentUpdate = async (payment, update) => {
  const next = update.status;
  if (PAYMENT_RANK[next] === undefined) return payment;

  const set = { status: next };
  if (update.providerPaymentId) set.providerPaymentId = update.providerPaymentId;
  if (update.providerOrderId && !payment.providerOrderId) set.providerOrderId = update.providerOrderId;
  if (update.method) set.method = update.method;
  if (update.amountRefunded !== undefined) set.amountRefunded = update.amountRefunded;
  if (next === "captured") set.capturedAt = update.capturedAt || new Date();
  if (next === "failed") set.failure = { code: update.errorCode || null, description: update.errorDescription || null };

  let doc = await Payment.findOneAndUpdate(
    { _id: payment._id, status: { $in: statusesBefore(next) } },
    { $set: set },
    { new: true }
  );
  if (!doc) {
    // Not moved: already at or past this status. Only fill in details that are still missing.
    doc = await Payment.findById(payment._id);
    const fill = {};
    if (!doc.method && update.method) fill.method = update.method;
    if (!doc.providerPaymentId && update.providerPaymentId && next !== "failed") fill.providerPaymentId = update.providerPaymentId;
    if (Object.keys(fill).length) doc = await Payment.findOneAndUpdate({ _id: doc._id }, { $set: fill }, { new: true });
  }

  if (doc.status === next) {
    if (next === "authorized" || next === "captured") {
      await enqueuePaymentEvent(doc, `payment.${next}`, { dedupeKey: `payment.${next}:${doc._id}` });
    } else if (next === "failed") {
      await enqueuePaymentEvent(doc, "payment.failed", {
        dedupeKey: `payment.failed:${update.providerPaymentId || doc._id}`,
      });
    }
    // A failed record must not fail verification: the money is already captured
    if (next === "captured") {
      await recordSubscription(doc).catch((err) =>
        console.error(`Subscription record failed for payment ${doc._id}:`, err.message)
      );
    }
  }
  return doc;
};

// ---------------------------------------------------------------------------
// transfers (Route splits)
// ---------------------------------------------------------------------------
/*
  Order payments: the transfers were sent with the order, so Razorpay creates them.
  This only reads them back and records their ids. It never creates a transfer.
*/
const syncOrderTransfers = async (doc) => {
  if (!doc.providerPaymentId || !doc.splits.some((s) => !s.transferId)) return doc;

  const existing = await getProvider(doc.provider).payments.listTransfers(doc.providerPaymentId);
  const used = new Set(doc.splits.map((s) => s.transferId).filter(Boolean));

  for (const s of doc.splits) {
    if (s.transferId) continue;
    const t = existing.find((x) => x.recipient === s.accountId && x.amount === s.amount && !used.has(x.id));
    if (!t) continue;
    used.add(t.id);
    // Targeted update, so a webhook writing at the same time is not overwritten
    await Payment.updateOne(
      { _id: doc._id },
      {
        $set: {
          "splits.$[f].transferId": t.id,
          "splits.$[f].status": t.status === "processed" ? "processed" : "created",
        },
      },
      { arrayFilters: [{ "f.accountId": s.accountId, "f.amount": s.amount, "f.transferId": null }] }
    );
  }
  return Payment.findById(doc._id);
};

const needsPostCaptureTransfer = (p) =>
  p.kind === "payment_link" && p.status !== "created" && p.splits.some((s) => !s.transferId);

/*
  Payment-link payments (and their retries) move money to linked accounts after capture.
  Reconciles with what the provider already has first, so a retry never double-pays.
  Never throws: failures are stored on the split and reported with a transfer.failed
  callback; POST /v1/payments/:id/transfers/retry re-runs this.
*/
const moveSplits = async (payment) => {
  const doc = await Payment.findById(payment._id);
  if (!doc?.providerPaymentId || !doc.splits.some((s) => !s.transferId)) return doc;

  const impl = getProvider(doc.provider).payments;
  const splits = doc.splits.map((s) => s.toObject());
  const pending = splits.filter((s) => !s.transferId);
  const claimed = new Set(splits.map((s) => s.transferId).filter(Boolean));

  try {
    // If this lookup fails we must not create anything, or a transfer could be paid twice
    const existing = await impl.listTransfers(doc.providerPaymentId);
    const toCreate = [];
    for (const s of pending) {
      const hit = existing.find((t) => t.recipient === s.accountId && t.amount === s.amount && !claimed.has(t.id));
      if (hit) {
        claimed.add(hit.id);
        s.transferId = hit.id;
        s.status = hit.status === "processed" ? "processed" : "created";
        s.error = undefined;
      } else {
        toCreate.push(s);
      }
    }

    if (toCreate.length) {
      const created = await impl.createTransfers({
        providerPaymentId: doc.providerPaymentId,
        currency: doc.currency,
        splits: toCreate.map((s) => ({
          ...s,
          notes: { app: doc.appId, gw_ref: String(doc._id), owner_ref: s.ownerRef },
        })),
      });
      for (const s of toCreate) {
        const t = created.find((c) => c.recipient === s.accountId && c.amount === s.amount && !claimed.has(c.id));
        if (!t) continue;
        claimed.add(t.id);
        s.transferId = t.id;
        s.status = t.status === "processed" ? "processed" : "created";
        s.error = undefined;
      }
    }
  } catch (err) {
    for (const s of pending) {
      if (!s.transferId) {
        s.status = "failed";
        s.error = err.message;
      }
    }
    console.error(`transferSplits failed for payment ${doc._id}:`, err.message);
  }

  await Payment.updateOne({ _id: doc._id }, { $set: { splits } });
  const fresh = await Payment.findById(doc._id);

  for (const s of fresh.splits.filter((x) => x.status === "failed")) {
    await enqueueCallback(
      fresh.appId,
      "transfer.failed",
      { paymentId: String(fresh._id), orderRef: fresh.orderRef, ownerRef: s.ownerRef, amount: s.amount, error: s.error },
      { dedupeKey: `transfer.failed:${fresh._id}:${s.ownerRef}:${s.amount}` }
    );
  }
  return fresh;
};

// Verify, webhook and refresh can overlap: only one may create transfers at a time.
export const transferSplits = async (payment) => {
  let locked;
  try {
    locked = await lock(payment);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return Payment.findById(payment._id); // another request is transferring
  }
  try {
    return await moveSplits(locked);
  } finally {
    await unlock(locked);
  }
};

// Call after a payment reaches "captured" (verify, refresh, webhook).
export const afterCaptured = async (payment) => {
  const doc = await Payment.findById(payment._id);
  if (doc.kind === "order") {
    // A failed lookup must not fail verification: the money is already captured
    return syncOrderTransfers(doc).catch((err) => {
      console.error(`Transfer sync failed for payment ${doc._id}:`, err.message);
      return doc;
    });
  }
  return needsPostCaptureTransfer(doc) ? transferSplits(doc) : doc;
};

export const retryTransfers = async (app, id) => {
  const p = await findOwned(app, id);
  if (!["captured", "partially_refunded"].includes(p.status)) throw new HttpError(409, "Payment is not captured");
  if (p.kind === "order") return syncOrderTransfers(p);
  // a failed split may be retried: clear its failed mark first
  await Payment.updateOne({ _id: p._id }, { $set: { "splits.$[f].status": "pending" } }, { arrayFilters: [{ "f.status": "failed", "f.transferId": null }] });
  return transferSplits(p);
};

// ---------------------------------------------------------------------------
// read / verify
// ---------------------------------------------------------------------------
const syncFromProvider = async (payment) => {
  if (!payment.providerPaymentId) return payment;
  const impl = getProvider(payment.provider).payments;
  const live = await impl.fetchPayment(payment.providerPaymentId);
  const doc = await applyPaymentUpdate(payment, {
    status: live.status,
    providerPaymentId: live.providerPaymentId,
    providerOrderId: live.providerOrderId,
    method: live.method,
    amountRefunded: live.amountRefunded,
    errorCode: live.errorCode,
    errorDescription: live.errorDescription,
  });
  return ["captured", "partially_refunded"].includes(doc.status) ? afterCaptured(doc) : doc;
};

export const getPayment = async (app, { id, orderRef, refresh }) => {
  let p;
  if (id) p = await findOwned(app, id);
  else {
    p = await Payment.findOne({ appId: app.appId, orderRef: String(orderRef) }).sort({ createdAt: -1 });
    if (!p) throw new HttpError(404, "Payment not found");
  }
  if (refresh) p = await syncFromProvider(p);
  return p;
};

/*
  Checkout path: the app's frontend got { razorpay_payment_id, razorpay_signature } from
  Razorpay Checkout and forwards them. We verify the signature against the order WE stored,
  confirm with Razorpay, capture if the account is manual-capture, and move the status.
  The webhook is the backup for users who close the page before this call.
*/
export const verifyPayment = async (app, id, { providerPaymentId, signature }) => {
  const payment = await findOwned(app, id);
  if (payment.kind !== "order" || !payment.providerOrderId) throw new HttpError(400, "Only order payments can be verified");
  const impl = resolveProvider(app, payment.provider, "payments").payments;

  if (!impl.verifyCheckoutSignature({ orderId: payment.providerOrderId, paymentId: providerPaymentId, signature })) {
    throw new HttpError(400, "Invalid payment signature");
  }

  let live = await impl.fetchPayment(providerPaymentId);
  if (live.providerOrderId !== payment.providerOrderId || live.amount !== payment.amount) {
    throw new HttpError(400, "Payment does not match this order");
  }
  if (live.status === "authorized") live = await impl.capturePayment(providerPaymentId, payment.amount, payment.currency);

  const doc = await applyPaymentUpdate(payment, {
    status: live.status,
    providerPaymentId,
    providerOrderId: live.providerOrderId,
    method: live.method,
    amountRefunded: live.amountRefunded,
    errorCode: live.errorCode,
    errorDescription: live.errorDescription,
  });
  return doc.status === "captured" ? afterCaptured(doc) : doc;
};

// ---------------------------------------------------------------------------
// refunds
// ---------------------------------------------------------------------------
// amountRefunded / status follow the processed refunds (the source of truth).
export const syncRefundState = async (paymentId) => {
  const [row] = await Refund.aggregate([
    { $match: { paymentId, status: "processed" } },
    { $group: { _id: null, total: { $sum: "$amount" } } },
  ]);
  const total = row?.total || 0;
  const payment = await Payment.findById(paymentId);
  if (!payment || !["captured", "partially_refunded", "refunded"].includes(payment.status)) return payment;
  const status = total >= payment.amount ? "refunded" : total > 0 ? "partially_refunded" : "captured";
  return Payment.findOneAndUpdate({ _id: paymentId }, { $set: { amountRefunded: total, status } }, { new: true });
};

export const refundPayment = async (app, id, input) => {
  const payment = await findOwned(app, id);
  const prior = await Refund.findOne({ appId: app.appId, idempotencyKey: input.idempotencyKey });
  if (prior) {
    if (String(prior.paymentId) !== String(payment._id)) {
      throw new HttpError(409, "idempotencyKey already used for another payment");
    }
    return { payment, refund: prior };
  }

  if (!["captured", "partially_refunded"].includes(payment.status)) {
    throw new HttpError(409, `Cannot refund a payment in status ${payment.status}`);
  }

  // refundable = amount - (pending + processed refunds)
  const [row] = await Refund.aggregate([
    { $match: { paymentId: payment._id, status: { $in: ["pending", "processed"] } } },
    { $group: { _id: null, total: { $sum: "$amount" } } },
  ]);
  const refundable = payment.amount - (row?.total || 0);
  const amount = input.amount ?? refundable;
  if (amount <= 0 || amount > refundable) throw new HttpError(422, `Refundable amount is ${refundable}`);

  let refund;
  try {
    refund = await Refund.create({
      appId: app.appId,
      paymentId: payment._id,
      provider: payment.provider,
      idempotencyKey: input.idempotencyKey,
      amount,
      reason: input.reason,
      reverseTransfers: input.reverseTransfers ?? payment.splits.length > 0,
    });
  } catch (err) {
    if (err.code === 11000) return { payment, refund: await Refund.findOne({ appId: app.appId, idempotencyKey: input.idempotencyKey }) };
    throw err;
  }

  const impl = resolveProvider(app, payment.provider, "payments").payments;
  try {
    const r = await impl.refund({
      providerPaymentId: payment.providerPaymentId,
      amount,
      receipt: String(refund._id),
      notes: { app: app.appId, gw_ref: String(payment._id), refund_ref: String(refund._id), reason: (input.reason || "").slice(0, 200) },
      reverseTransfers: refund.reverseTransfers,
    });
    refund.providerRefundId = r.providerRefundId;
    refund.status = r.status === "processed" ? "processed" : "pending";
    await refund.save();
  } catch (err) {
    refund.status = "failed";
    refund.lastError = err.message;
    await refund.save().catch(() => {});
    throw err;
  }

  const fresh = await syncRefundState(payment._id);
  return { payment: fresh || payment, refund };
};

export const toRefundDto = (r) => ({
  id: String(r._id),
  paymentId: String(r.paymentId),
  status: r.status,
  amount: r.amount,
  reason: r.reason || null,
  reverseTransfers: r.reverseTransfers,
  idempotencyKey: r.idempotencyKey || null,
  lastError: r.lastError || null,
  updatedAt: r.updatedAt,
});