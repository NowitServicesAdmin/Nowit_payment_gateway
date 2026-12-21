//payment-gateway/gatewayClient.js  (in the APP backend, e.g. WonPet)
// The only file an app needs to talk to the gateway. Existing exports
// (gatewayOnboard, gatewayUpdateBank, gatewayGetAccount, refreshKycStatus) are unchanged.
import axios from "axios";

// Read lazily so dotenv order never matters
const client = () =>
  axios.create({
    baseURL: process.env.PAYMENT_GATEWAY_URL, // https://gateway.yourdomain.com
    timeout: 45000,
    headers: {
      "x-app-id": process.env.PAYMENT_GATEWAY_APP_ID,
      "x-api-key": process.env.PAYMENT_GATEWAY_API_KEY,
    },
  });

// Turns a gateway/axios error into a clean Error (no headers/keys inside).
const clean = (err, label) => {
  const status = err?.response?.status;
  const message =
    err?.response?.data?.error ||
    (err?.code === "ECONNABORTED" ? "Payment gateway timed out" : err?.message) ||
    label;
  console.error(`${label}:`, { status, message });
  const e = new Error(typeof message === "string" ? message : label);
  e.status = status;
  e.details = err?.response?.data?.details;
  return e;
};

const call = async (label, fn) => {
  try {
    return (await fn(client())).data;
  } catch (err) {
    throw clean(err, label);
  }
};

// ------------------------------------------------------------------ linked accounts (unchanged)
export const gatewayOnboard = ({ ownerRef, role, kyc, bank }) =>
  call("Gateway onboard failed", (c) =>
    c.post("/v1/linked-accounts", { provider: "razorpay", ownerRef: String(ownerRef), role, kyc, bank })
  );

export const gatewayUpdateBank = (ownerRef, bank) =>
  call("Gateway bank update failed", (c) =>
    c.put(`/v1/linked-accounts/${ownerRef}/bank`, { provider: "razorpay", bank })
  );

export const gatewayGetAccount = (ownerRef, { refresh = false } = {}) =>
  call("Gateway status fetch failed", (c) =>
    c.get(`/v1/linked-accounts/${ownerRef}`, { params: { provider: "razorpay", refresh } })
  );

// Drop-in replacement for the old refreshKycStatus(kyc). Never throws.
export const refreshKycStatus = async (kyc) => {
  if (!kyc?.razorpay?.linked_account_id) return kyc;
  try {
    const acct = await gatewayGetAccount(kyc.user_id, { refresh: true });
    if (acct.status && acct.status !== kyc.accountStatus) {
      kyc.accountStatus = acct.status;
      await kyc.save();
    }
  } catch (err) {
    console.error("refreshKycStatus (gateway) failed:", err.message);
  }
  return kyc;
};

// ------------------------------------------------------------------ payments
/*
  amount is in PAISE (integer). splits[].ownerRef is the same user id you onboarded with
  gatewayOnboard (e.g. the doctor's _id); the gateway resolves it to the linked account.

  Returns { id, status, checkout, ... }
    kind "order"        -> checkout = { keyId, orderId, amount, currency }  (open Razorpay Checkout)
    kind "payment_link" -> checkout = { shortUrl }
  Calling again with the same orderRef returns the same order, so a user can retry checkout.
*/
export const gatewayCreatePayment = ({
  orderRef,
  amount,
  kind = "order",
  currency = "INR",
  description,
  customer,
  splits = [],
  notes,
  metadata,
  link,
  idempotencyKey,
}) =>
  call("Gateway create payment failed", (c) =>
    c.post("/v1/payments", {
      provider: "razorpay",
      orderRef: String(orderRef),
      amount,
      kind,
      currency,
      description,
      customer,
      splits: splits.map((s) => ({ ...s, ownerRef: String(s.ownerRef) })),
      notes,
      metadata,
      link,
      idempotencyKey,
    })
  );

// After Razorpay Checkout succeeds: forward razorpay_payment_id + razorpay_signature.
export const gatewayVerifyPayment = (paymentId, { razorpay_payment_id, razorpay_signature }) =>
  call("Gateway verify payment failed", (c) =>
    c.post(`/v1/payments/${paymentId}/verify`, {
      providerPaymentId: razorpay_payment_id,
      signature: razorpay_signature,
    })
  );

export const gatewayGetPayment = (paymentId, { refresh = false } = {}) =>
  call("Gateway get payment failed", (c) => c.get(`/v1/payments/${paymentId}`, { params: { refresh } }));

export const gatewayGetPaymentByRef = (orderRef, { refresh = false } = {}) =>
  call("Gateway get payment failed", (c) =>
    c.get(`/v1/payments/by-ref/${encodeURIComponent(orderRef)}`, { params: { refresh } })
  );

// idempotencyKey is required: a retried request must never refund twice.
export const gatewayRefund = (paymentId, { idempotencyKey, amount, reason, reverseTransfers }) =>
  call("Gateway refund failed", (c) =>
    c.post(`/v1/payments/${paymentId}/refunds`, { idempotencyKey, amount, reason, reverseTransfers })
  );

export const gatewayRetryTransfers = (paymentId) =>
  call("Gateway transfer retry failed", (c) => c.post(`/v1/payments/${paymentId}/transfers/retry`));

// ------------------------------------------------------------------ subscriptions (billing)
export const gatewayCreateSubscription = ({ subscriptionRef, ownerRef, planId, totalCount, quantity, startAt, notes, metadata }) =>
  call("Gateway create subscription failed", (c) =>
    c.post("/v1/subscriptions", {
      provider: "razorpay",
      subscriptionRef: String(subscriptionRef),
      ownerRef: ownerRef ? String(ownerRef) : undefined,
      planId,
      totalCount,
      quantity,
      startAt,
      notes,
      metadata,
    })
  );

export const gatewayGetSubscription = (id, { refresh = false } = {}) =>
  call("Gateway get subscription failed", (c) => c.get(`/v1/subscriptions/${id}`, { params: { refresh } }));

export const gatewayCancelSubscription = (id, { atCycleEnd = false } = {}) =>
  call("Gateway cancel subscription failed", (c) => c.post(`/v1/subscriptions/${id}/cancel`, { atCycleEnd }));
