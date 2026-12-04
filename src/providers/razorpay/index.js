import * as linkedAccounts from "./linkedAccounts.js";
import * as webhook from "./webhook.js";

export default {
  name: "razorpay",
  capabilities: { linkedAccounts: true, payments: false },
  linkedAccounts,
  webhook,
  payments: null, // Phase 2: createOrder, verify, refund, transfer, subscriptions
};
