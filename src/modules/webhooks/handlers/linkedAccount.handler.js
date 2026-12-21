import LinkedAccount from "../../../models/LinkedAccount.js";
import { applyStatus } from "../../linked-accounts/linkedAccount.service.js";

// account.* / product.route.* events -> LinkedAccount.status -> linked_account.status_changed callback.
export const handleLinkedAccountStatus = async (providerName, evt) => {
  const acct = await LinkedAccount.findOne({
    provider: providerName,
    accountId: { $in: evt.accountCandidates },
  });
  if (!acct) {
    // 200, not 404: a 404 makes the provider retry for hours. Normal when another
    // app's linked accounts fire events at this endpoint.
    console.warn("Webhook: no linked account for", evt.accountCandidates);
    return;
  }
  await applyStatus(acct, evt.status, { notify: true });
};
