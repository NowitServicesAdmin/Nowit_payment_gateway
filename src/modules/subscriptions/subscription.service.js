import Subscription from "../../models/Subscription.js";
import { resolveProvider } from "../../providers/index.js";
import { assertObjectId } from "../../utils/ids.js";
import { HttpError } from "../../utils/httpError.js";

const LOCK_MS = 60 * 1000;

export const toSubscriptionDto = (s) => ({
  id: String(s._id),
  provider: s.provider,
  subscriptionRef: s.subscriptionRef,
  ownerRef: s.ownerRef || null,
  planId: s.planId,
  providerSubscriptionId: s.providerSubscriptionId || null,
  status: s.status,
  totalCount: s.totalCount ?? null,
  paidCount: s.paidCount || 0,
  quantity: s.quantity,
  shortUrl: s.shortUrl || null,
  currentStart: s.currentStart || null,
  currentEnd: s.currentEnd || null,
  chargeAt: s.chargeAt || null,
  metadata: s.metadata || {},
  lastError: s.lastError || null,
  updatedAt: s.updatedAt,
});

const lock = async (doc) => {
  const now = new Date();
  const locked = await Subscription.findOneAndUpdate(
    { _id: doc._id, $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] },
    { $set: { lockUntil: new Date(now.getTime() + LOCK_MS) } },
    { new: true }
  );
  if (!locked) throw new HttpError(409, "Another request is already processing this subscription");
  return locked;
};
const unlock = (doc) => Subscription.updateOne({ _id: doc._id }, { $set: { lockUntil: null } });

const findOwned = async (app, id) => {
  assertObjectId(id, "Subscription");
  const s = await Subscription.findOne({ _id: id, appId: app.appId });
  if (!s) throw new HttpError(404, "Subscription not found");
  return s;
};

const applyLive = (doc, live) => {
  doc.status = live.status || doc.status;
  doc.paidCount = Math.max(doc.paidCount || 0, live.paidCount || 0);
  doc.shortUrl = live.shortUrl || doc.shortUrl;
  doc.currentStart = live.currentStart || doc.currentStart;
  doc.currentEnd = live.currentEnd || doc.currentEnd;
  doc.chargeAt = live.chargeAt || doc.chargeAt;
};

// Idempotent per (app, subscriptionRef); safe to retry after a provider failure.
export const createSubscription = async (app, input) => {
  const provider = resolveProvider(app, input.provider, "subscriptions");
  const impl = provider.subscriptions;

  const filter = { appId: app.appId, subscriptionRef: input.subscriptionRef, };
  let found;
  try {
    found = await Subscription.findOneAndUpdate(
      filter,
      {
        $setOnInsert: {
          provider: input.provider,
          ownerRef: input.ownerRef,
          planId: input.planId,
          totalCount: input.totalCount,
          quantity: input.quantity,
          metadata: input.metadata || {},
        },
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    if (err.code !== 11000) throw err;
    found = await Subscription.findOne(filter);
  }
  if (found.planId !== input.planId) throw new HttpError(409, "subscriptionRef already used with a different plan");

  const doc = await lock(found);
  try {
    if (!doc.providerSubscriptionId) {
      const live = await impl.create({
        planId: input.planId,
        totalCount: input.totalCount,
        quantity: input.quantity,
        customerNotify: input.customerNotify,
        startAt: input.startAt,
        expireBy: input.expireBy,
        notes: { ...(input.notes || {}), app: app.appId, gw_ref: String(doc._id), subscription_ref: doc.subscriptionRef },
      });
      doc.providerSubscriptionId = live.providerSubscriptionId;
      applyLive(doc, live);
    }
    doc.lastError = null;
    await doc.save();
    return { subscription: doc, checkout: impl.checkout(doc) };
  } catch (err) {
    doc.lastError = err.message;
    await doc.save().catch(() => {});
    throw err;
  } finally {
    await unlock(doc);
  }
};

export const getSubscription = async (app, { id, refresh }) => {
  const doc = await findOwned(app, id);
  if (refresh && doc.providerSubscriptionId) {
    const live = await resolveProvider(app, doc.provider, "subscriptions").subscriptions.fetch(doc.providerSubscriptionId);
    applyLive(doc, live);
    await doc.save();
  }
  return doc;
};

// The status callback still arrives through the webhook (subscription.cancelled etc.).
export const cancelSubscription = async (app, id, { atCycleEnd }) => {
  const doc = await findOwned(app, id);
  if (!doc.providerSubscriptionId) throw new HttpError(409, "Subscription was never created at the provider");
  const live = await resolveProvider(app, doc.provider, "subscriptions").subscriptions.cancel(doc.providerSubscriptionId, atCycleEnd);
  applyLive(doc, live);
  await doc.save();
  return doc;
};
