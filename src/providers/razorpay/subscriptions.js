import { rzp } from "./client.js";
import { env } from "../../config/env.js";
import { normalizeSubscription } from "./normalize.js";

export const checkout = (s) => ({ keyId: env.razorpay.key, subscriptionId: s.providerSubscriptionId, shortUrl: s.shortUrl });

export const create = async ({ planId, totalCount, quantity, customerNotify, startAt, expireBy, notes }) => {
  const body = { plan_id: planId, total_count: totalCount, quantity, customer_notify: customerNotify ? 1 : 0, notes };
  if (startAt) body.start_at = startAt;
  if (expireBy) body.expire_by = expireBy;
  return normalizeSubscription(await rzp("POST", "/v1/subscriptions", body, "Razorpay createSubscription error"));
};

export const fetch = async (providerSubscriptionId) =>
  normalizeSubscription(await rzp("GET", `/v1/subscriptions/${providerSubscriptionId}`, undefined, "Razorpay fetchSubscription error"));

export const cancel = async (providerSubscriptionId, atCycleEnd) =>
  normalizeSubscription(
    await rzp(
      "POST",
      `/v1/subscriptions/${providerSubscriptionId}/cancel`,
      { cancel_at_cycle_end: atCycleEnd ? 1 : 0 },
      "Razorpay cancelSubscription error"
    )
  );
