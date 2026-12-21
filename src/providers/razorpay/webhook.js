import { env } from "../../config/env.js";
import { hmacHex, safeEqual, sha256 } from "../../utils/crypto.js";
import {
  cleanNotes,
  normalizePayment,
  normalizeSubscription,
  normalizeRefund,
  normalizeTransfer,
  normalizeLink,
} from "./normalize.js";

/*
  ONE Razorpay webhook (POST /webhooks/razorpay) carries every event for every app.
  parse() turns each Razorpay event into a normalized event with a `kind`;
  the gateway dispatches on `kind` (modules/webhooks/handlers).

  Dashboard -> Webhooks -> active events to tick:
    account/route : account.activated|rejected|under_review|needs_clarification|suspended,
                    product.route.activated|rejected|under_review|needs_clarification
    payments      : payment.authorized, payment.captured, payment.failed, order.paid
    payment links : payment_link.paid, payment_link.partially_paid, payment_link.expired, payment_link.cancelled
    refunds       : refund.created, refund.processed, refund.failed
    route         : transfer.processed, transfer.failed
    subscriptions : subscription.authenticated|activated|charged|pending|halted|paused|resumed|cancelled|completed|updated
*/

const ACCOUNT_STATUS_BY_EVENT = {
  "product.route.activated": "activated",
  "account.activated": "activated",
  "product.route.rejected": "rejected",
  "account.rejected": "rejected",
  "product.route.under_review": "under_review",
  "account.under_review": "under_review",
  "product.route.needs_clarification": "needs_clarification",
  "account.needs_clarification": "needs_clarification",
  "account.suspended": "suspended",
};

const PAYMENT_STATUS_BY_EVENT = {
  "payment.authorized": "authorized",
  "payment.captured": "captured",
  "payment.failed": "failed",
  "order.paid": "captured",
};

const LINK_STATUS_BY_EVENT = {
  "payment_link.paid": "paid",
  "payment_link.partially_paid": "partially_paid",
  "payment_link.expired": "expired",
  "payment_link.cancelled": "cancelled",
};

const REFUND_STATUS_BY_EVENT = {
  "refund.created": "pending",
  "refund.processed": "processed",
  "refund.failed": "failed",
};

const TRANSFER_STATUS_BY_EVENT = {
  "transfer.processed": "processed",
  "transfer.failed": "failed",
};

// Constant-time check against every configured webhook secret.
export const verify = (rawBody, headers) => {
  const signature = headers["x-razorpay-signature"];
  if (!signature || !rawBody?.length) return false;
  return env.razorpay.webhookSecrets.some((secret) => safeEqual(hmacHex(secret, rawBody), signature));
};

const entityOf = (body, key) => body.payload?.[key]?.entity;

export const parse = (rawBody, headers) => {
  const body = JSON.parse(rawBody.toString("utf8"));
  const eventId = headers["x-razorpay-event-id"] || sha256(rawBody);
  const event = body.event;
  const base = { eventId, event };

  // --- linked accounts (Route) -------------------------------------------
  if (ACCOUNT_STATUS_BY_EVENT[event]) {
    // Account events carry an account entity, product events a product entity
    // (account_id inside). Collect every candidate id and let the DB match.
    const entities = Object.values(body.payload || {}).map((v) => v?.entity).filter(Boolean);
    const candidates = new Set();
    for (const e of entities) {
      if (e.account_id) candidates.add(e.account_id);
      if (typeof e.id === "string" && e.id.startsWith("acc_")) candidates.add(e.id);
    }
    if (body.account_id) candidates.add(body.account_id);
    return {
      ...base,
      kind: "linked_account.status",
      status: ACCOUNT_STATUS_BY_EVENT[event],
      accountCandidates: [...candidates],
    };
  }

  // --- payments ----------------------------------------------------------
  if (PAYMENT_STATUS_BY_EVENT[event]) {
    const payment = normalizePayment(entityOf(body, "payment"));
    if (!payment) return { ...base, kind: "unhandled" };
    return {
      ...base,
      kind: "payment.update",
      status: PAYMENT_STATUS_BY_EVENT[event],
      payment,
      notes: payment.notes,
    };
  }

  // --- payment links -----------------------------------------------------
  if (LINK_STATUS_BY_EVENT[event]) {
    const link = normalizeLink(entityOf(body, "payment_link"));
    if (!link) return { ...base, kind: "unhandled" };
    const payment = normalizePayment(entityOf(body, "payment"));
    return {
      ...base,
      kind: "payment_link.update",
      status: LINK_STATUS_BY_EVENT[event],
      link,
      payment,
      notes: link.notes,
    };
  }

  // --- refunds -----------------------------------------------------------
  if (REFUND_STATUS_BY_EVENT[event]) {
    const refund = normalizeRefund(entityOf(body, "refund"));
    if (!refund) return { ...base, kind: "unhandled" };
    const payment = normalizePayment(entityOf(body, "payment"));
    return {
      ...base,
      kind: "refund.update",
      status: REFUND_STATUS_BY_EVENT[event],
      refund,
      payment,
      notes: payment?.notes || refund.notes,
    };
  }

  // --- Route transfers ---------------------------------------------------
  if (TRANSFER_STATUS_BY_EVENT[event]) {
    const transfer = normalizeTransfer(entityOf(body, "transfer"));
    if (!transfer) return { ...base, kind: "unhandled" };
    return {
      ...base,
      kind: "transfer.update",
      status: TRANSFER_STATUS_BY_EVENT[event],
      transfer,
      notes: transfer.notes,
    };
  }

  // --- subscriptions -----------------------------------------------------
  if (event.startsWith("subscription.")) {
    const subscription = normalizeSubscription(entityOf(body, "subscription"));
    if (!subscription) return { ...base, kind: "unhandled" };
    return {
      ...base,
      kind: "subscription.update",
      status: subscription.status,
      charged: event === "subscription.charged",
      subscription,
      payment: normalizePayment(entityOf(body, "payment")),
      notes: subscription.notes,
    };
  }

  return { ...base, kind: "unhandled", notes: cleanNotes() };
};
