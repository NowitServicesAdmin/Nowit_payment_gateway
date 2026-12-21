import { handleLinkedAccountStatus } from "./linkedAccount.handler.js";
import { handlePaymentUpdate, handlePaymentLinkUpdate } from "./payment.handler.js";
import { handleRefundUpdate } from "./refund.handler.js";
import { handleTransferUpdate } from "./transfer.handler.js";
import { handleSubscriptionUpdate } from "./subscription.handler.js";

/*
  Normalized event kind -> handler. To support a new provider event, make the
  provider's webhook.parse() emit one of these kinds; to add a new kind, add a
  handler here. Handlers must be idempotent (providers redeliver).
*/
export const handlers = {
  "linked_account.status": handleLinkedAccountStatus,
  "payment.update": handlePaymentUpdate,
  "payment_link.update": handlePaymentLinkUpdate,
  "refund.update": handleRefundUpdate,
  "transfer.update": handleTransferUpdate,
  "subscription.update": handleSubscriptionUpdate,
};
