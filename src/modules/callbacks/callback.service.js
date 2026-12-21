import { randomUUID } from "crypto";
import CallbackDelivery from "../../models/CallbackDelivery.js";
import { toPaymentDto } from "../payments/payment.dto.js";

/*
  Generic outbox enqueue. Every message the gateway sends to an app goes
  through here, whatever its type:

    linked_account.status_changed
    payment.authorized | payment.captured | payment.failed
    payment_link.expired | payment_link.cancelled
    refund.created | refund.processed | refund.failed
    transfer.processed | transfer.failed
    subscription.status_changed | subscription.charged

  Envelope sent to the app:  { id, type, appId, occurredAt, data }

  dedupeKey makes enqueue idempotent: the same logical event (several provider
  events can mean the same thing, e.g. payment.captured + order.paid, and
  provider retries) is delivered to the app once. Returns null on a duplicate.
*/
export const enqueueCallback = async (appId, type, data, { dedupeKey } = {}) => {
  const id = dedupeKey ? `${appId}:${dedupeKey}` : randomUUID();
  try {
    await CallbackDelivery.create({
      appId,
      eventId: id,
      type,
      payload: { id, type, appId, occurredAt: new Date().toISOString(), data },
    });
  } catch (err) {
    if (err.code === 11000) return null;
    throw err;
  }
  return id;
};

export const enqueueLinkedAccountStatus = (acct, previousStatus) =>
  enqueueCallback(acct.appId, "linked_account.status_changed", {
    provider: acct.provider,
    ownerRef: acct.ownerRef,
    accountId: acct.accountId,
    stakeholderId: acct.stakeholderId,
    productId: acct.productId,
    status: acct.status,
    previousStatus,
    requirements: acct.requirements || [],
  });

export const enqueuePaymentEvent = (payment, type, { dedupeKey, extra } = {}) =>
  enqueueCallback(payment.appId, type, { ...toPaymentDto(payment), ...extra }, { dedupeKey });

/*
  Payments the gateway did not create (made by an app's own pre-gateway code)
  are forwarded to the app named in the provider notes, so an app can switch its
  Razorpay webhook to the gateway before it moves its payment creation here.
  data.legacy = true, data.notes = the provider notes (e.g. consultation_payment_id).
*/
export const enqueueLegacy = (appId, type, data, dedupeKey) =>
  enqueueCallback(appId, type, { legacy: true, ...data }, { dedupeKey });
