import * as linkedAccounts from "./linkedAccounts.js";
import * as payments from "./payments.js";
import * as subscriptions from "./subscriptions.js";
import * as webhook from "./webhook.js";

export default {
  name: "razorpay",
  capabilities: { linkedAccounts: true, payments: true, subscriptions: true },
  linkedAccounts,
  payments,
  subscriptions,
  webhook,
};
