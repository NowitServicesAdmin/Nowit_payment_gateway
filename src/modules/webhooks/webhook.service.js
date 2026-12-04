import LinkedAccount from "../../models/LinkedAccount.js";
import WebhookEvent from "../../models/WebhookEvent.js";
import { getProvider } from "../../providers/index.js";
import { applyStatus } from "../linked-accounts/linkedAccount.service.js";
import { HttpError } from "../../utils/httpError.js";

/*
  Provider-agnostic inbound pipeline:
  verify signature -> parse to normalized event -> de-dupe -> dispatch by kind.
  Phase 2 adds kinds like "payment.captured" / "refund.processed" here.
*/
const dispatch = async (providerName, evt) => {
  switch (evt.kind) {
    case "linked_account.status": {
      const acct = await LinkedAccount.findOne({
        provider: providerName,
        accountId: { $in: evt.accountCandidates },
      });
      if (!acct) {
        // 200, not 404: a 404 makes the provider retry for hours
        console.warn("Webhook: no linked account for", evt.accountCandidates);
        return;
      }
      await applyStatus(acct, evt.status, { notify: true });
      return;
    }
    default:
      console.log(`Webhook ${providerName}/${evt.event}: no handler, ignored`);
  }
};

export const ingestWebhook = async (providerName, rawBody, headers) => {
  const provider = getProvider(providerName);
  if (!provider.webhook) throw new HttpError(404, `No webhook support for ${providerName}`);

  if (!provider.webhook.verify(rawBody, headers)) throw new HttpError(400, "Invalid signature");

  const evt = provider.webhook.parse(rawBody, headers);

  try {
    await WebhookEvent.create({ provider: providerName, eventId: evt.eventId, event: evt.event });
  } catch (err) {
    if (err.code === 11000) return { duplicate: true };
    throw err;
  }

  try {
    await dispatch(providerName, evt);
  } catch (err) {
    // let the provider's retry be processed again
    await WebhookEvent.deleteOne({ provider: providerName, eventId: evt.eventId });
    throw err;
  }
  return { ok: true };
};
