import Subscription from "../../../models/Subscription.js";
import Payment from "../../../models/Payment.js";
import { enqueueCallback, enqueuePaymentEvent } from "../../callbacks/callback.service.js";
import { toSubscriptionDto } from "../../subscriptions/subscription.service.js";
import { isObjectId } from "../../../utils/ids.js";
import { forwardLegacy } from "./legacy.js";

const EARLY = ["created", "authenticated"];

const findSubscription = async (providerName, evt) => {
  const { notes = {}, subscription: s } = evt;
  if (isObjectId(notes.gw_ref)) {
    const doc = await Subscription.findOne({ _id: notes.gw_ref, provider: providerName });
    if (doc) return notes.app && notes.app !== doc.appId ? null : doc;
  }
  return Subscription.findOne({ provider: providerName, providerSubscriptionId: s.providerSubscriptionId });
};

// Every successful charge is also a Payment (kind subscription_charge) so it can be refunded like any other.
const recordCharge = async (sub, evt) => {
  const p = evt.payment;
  const filter = { appId: sub.appId, idempotencyKey: `sub:${p.providerPaymentId}` };
  const doc = {
    provider: sub.provider,
    kind: "subscription_charge",
    orderRef: `${sub.subscriptionRef}:${evt.subscription.paidCount}`,
    subscriptionRef: sub.subscriptionRef,
    amount: p.amount,
    currency: p.currency,
    status: "captured",
    providerPaymentId: p.providerPaymentId,
    providerOrderId: p.providerOrderId || undefined,
    method: p.method || undefined,
    capturedAt: new Date(),
    metadata: sub.metadata || {},
  };
  try {
    return await Payment.findOneAndUpdate(filter, { $setOnInsert: doc }, { upsert: true, new: true });
  } catch (err) {
    if (err.code !== 11000) throw err;
    return Payment.findOne(filter);
  }
};

// subscription.* events
export const handleSubscriptionUpdate = async (providerName, evt) => {
  const s = evt.subscription;
  const sub = await findSubscription(providerName, evt);

  if (!sub) {
    if (evt.charged && evt.payment) {
      await forwardLegacy(
        providerName,
        evt,
        "subscription.charged",
        {
          providerSubscriptionId: s.providerSubscriptionId,
          providerPaymentId: evt.payment.providerPaymentId,
          amount: evt.payment.amount,
          currency: evt.payment.currency,
          paidCount: s.paidCount,
        },
        `subscription.charged:${evt.payment.providerPaymentId}`
      );
    } else {
      await forwardLegacy(
        providerName,
        evt,
        "subscription.status_changed",
        { providerSubscriptionId: s.providerSubscriptionId, status: s.status, paidCount: s.paidCount },
        `subscription.status:${s.providerSubscriptionId}:${evt.eventId}`
      );
    }
    return;
  }

  // authenticated/created arriving after the subscription moved on must not roll it back
  const ignoreStatus = EARLY.includes(s.status) && !EARLY.includes(sub.status);
  const set = {
    currentStart: s.currentStart,
    currentEnd: s.currentEnd,
    chargeAt: s.chargeAt,
    shortUrl: s.shortUrl || sub.shortUrl,
    providerSubscriptionId: sub.providerSubscriptionId || s.providerSubscriptionId,
  };
  if (!ignoreStatus) set.status = s.status;

  const before = await Subscription.findOneAndUpdate(
    { _id: sub._id },
    { $set: set, $max: { paidCount: s.paidCount || 0 } },
    { new: false }
  );
  const fresh = await Subscription.findById(sub._id);

  if (evt.charged && evt.payment) {
    const payment = await recordCharge(fresh, evt);
    await enqueuePaymentEvent(payment, "subscription.charged", {
      dedupeKey: `subscription.charged:${evt.payment.providerPaymentId}`,
      extra: { subscription: toSubscriptionDto(fresh) },
    });
    return;
  }

  if (!ignoreStatus && before.status !== s.status) {
    await enqueueCallback(
      fresh.appId,
      "subscription.status_changed",
      { ...toSubscriptionDto(fresh), previousStatus: before.status },
      { dedupeKey: `subscription.status:${fresh._id}:${evt.eventId}` }
    );
  }
};
