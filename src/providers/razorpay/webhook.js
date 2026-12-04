import { env } from "../../config/env.js";
import { hmacHex, safeEqual, sha256 } from "../../utils/crypto.js";

const STATUS_BY_EVENT = {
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

// Constant-time check against every configured webhook secret.
export const verify = (rawBody, headers) => {
  const signature = headers["x-razorpay-signature"];
  if (!signature || !rawBody?.length) return false;
  return env.razorpay.webhookSecrets.some((secret) =>
    safeEqual(hmacHex(secret, rawBody), signature)
  );
};

// Normalizes a Razorpay webhook into the gateway's internal event shape.
export const parse = (rawBody, headers) => {
  const body = JSON.parse(rawBody.toString("utf8"));
  const eventId = headers["x-razorpay-event-id"] || sha256(rawBody);
  const event = body.event;

  const status = STATUS_BY_EVENT[event];
  if (!status) return { eventId, event, kind: "unhandled" };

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
    eventId,
    event,
    kind: "linked_account.status",
    status,
    accountCandidates: [...candidates],
  };
};
