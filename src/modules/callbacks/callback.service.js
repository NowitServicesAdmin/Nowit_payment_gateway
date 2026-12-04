import { randomUUID } from "crypto";
import CallbackDelivery from "../../models/CallbackDelivery.js";

/*
  Generic outbox enqueue. Phase 1 uses it for linked-account status changes;
  Phase 2 reuses it for payment.captured, payment.failed, refund.processed,
  subscription.* ... without any change to the delivery worker.

  Envelope sent to the app:
  { id, type, appId, occurredAt, data }
*/
export const enqueueCallback = async (appId, type, data) => {
  const id = randomUUID();
  await CallbackDelivery.create({
    appId,
    eventId: id,
    type,
    payload: { id, type, appId, occurredAt: new Date().toISOString(), data },
  });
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
