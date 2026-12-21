import WebhookEvent from "../../models/WebhookEvent.js";
import { getProvider } from "../../providers/index.js";
import { handlers } from "./handlers/index.js";
import { HttpError } from "../../utils/httpError.js";

/*
  Provider-agnostic inbound pipeline, one entry point for every provider event:
  verify signature -> parse to a normalized event -> de-dupe -> dispatch by kind.
  Unknown kinds are acknowledged (200) so the provider does not retry them.
*/
const dispatch = async (providerName, evt) => {
  const handler = handlers[evt.kind];
  if (!handler) {
    console.log(`Webhook ${providerName}/${evt.event}: no handler, ignored`);
    return;
  }
  await handler(providerName, evt);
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
