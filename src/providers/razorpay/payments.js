import { rzp } from "./client.js";
import { env } from "../../config/env.js";
import { hmacHex, safeEqual } from "../../utils/crypto.js";
import { HttpError } from "../../utils/httpError.js";
import { normalizePayment } from "./normalize.js";

const compact = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== ""));

// What the app's frontend needs to open Razorpay Checkout / the link.
export const checkout = (p) =>
  p.kind === "payment_link"
    ? { shortUrl: p.shortUrl }
    : { keyId: env.razorpay.key, orderId: p.providerOrderId, amount: p.amount, currency: p.currency };

// Order with optional inline Route transfers (money is split at capture time).
export const createOrder = async ({ amount, currency, receipt, notes, splits }) => {
  const body = { amount, currency, receipt, notes };
  if (splits?.length) {
    body.transfers = splits.map((s) => ({
      account: s.accountId,
      amount: s.amount,
      currency,
      notes: s.notes,
      on_hold: s.onHold ? 1 : 0,
    }));
  }
  const o = await rzp("POST", "/v1/orders", body, "Razorpay createOrder error");
  return { providerOrderId: o.id };
};

// Payment links cannot carry transfers, so splits are applied after capture.
export const createPaymentLink = async ({ amount, currency, referenceId, description, customer, notes, link = {} }) => {
  const body = {
    amount,
    currency,
    reference_id: referenceId,
    description,
    customer: compact(customer),
    notes,
    accept_partial: false,
    notify: { sms: !!link.notify?.sms, email: !!link.notify?.email },
    reminder_enable: false,
  };
  if (link.expireBy) body.expire_by = link.expireBy; // unix seconds, >= 15 min ahead
  if (link.callbackUrl) {
    body.callback_url = link.callbackUrl;
    body.callback_method = "get";
  }
  const l = await rzp("POST", "/v1/payment_links", body, "Razorpay createPaymentLink error");
  return { providerLinkId: l.id, shortUrl: l.short_url };
};

export const cancelPaymentLink = (providerLinkId) =>
  rzp("POST", `/v1/payment_links/${providerLinkId}/cancel`, undefined, "Razorpay cancelPaymentLink error");

// Checkout success signature: HMAC_SHA256(order_id|payment_id, key_secret)
export const verifyCheckoutSignature = ({ orderId, paymentId, signature }) => {
  if (!orderId || !paymentId || !signature) return false;
  return safeEqual(hmacHex(env.razorpay.secret, `${orderId}|${paymentId}`), signature);
};

export const fetchPayment = async (providerPaymentId) =>
  normalizePayment(await rzp("GET", `/v1/payments/${providerPaymentId}`, undefined, "Razorpay fetchPayment error"));

export const capturePayment = async (providerPaymentId, amount, currency) =>
  normalizePayment(
    await rzp("POST", `/v1/payments/${providerPaymentId}/capture`, { amount, currency }, "Razorpay capturePayment error")
  );

export const refund = async ({ providerPaymentId, amount, notes, receipt, reverseTransfers }) => {
  const body = { amount, speed: "normal", notes, receipt };
  if (reverseTransfers) body.reverse_all = 1;
  const r = await rzp("POST", `/v1/payments/${providerPaymentId}/refund`, body, "Razorpay refund error");
  return { providerRefundId: r.id, status: r.status || "pending", amount: r.amount };
};

// Route transfers made after capture (payment-link path, or retries).
export const createTransfers = async ({ providerPaymentId, currency, splits }) => {
  const body = {
    transfers: splits.map((s) => ({
      account: s.accountId,
      amount: s.amount,
      currency,
      notes: s.notes,
      on_hold: s.onHold ? 1 : 0,
    })),
  };
  const res = await rzp("POST", `/v1/payments/${providerPaymentId}/transfers`, body, "Razorpay createTransfers error");
  const items = res?.items || [];
  if (!items.length) throw new HttpError(502, "Razorpay returned no transfers");
  return items.map((t) => ({ id: t.id, recipient: t.recipient, amount: t.amount, status: t.status }));
};

export const listTransfers = async (providerPaymentId) => {
  const res = await rzp("GET", `/v1/payments/${providerPaymentId}/transfers`, undefined, "Razorpay listTransfers error");
  return (res?.items || []).map((t) => ({ id: t.id, recipient: t.recipient, amount: t.amount, status: t.status }));
};
