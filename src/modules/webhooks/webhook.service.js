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
    console.log(`[GW-WEBHOOK] ${providerName}/${evt.event}: no handler, ignored`);
    return;
  }
  console.log(`[GW-HANDLER] running kind=${evt.kind} event=${evt.event}`);
  await handler(providerName, evt);
  console.log(`[GW-HANDLER] done kind=${evt.kind} event=${evt.event}`);
};

export const ingestWebhook = async (providerName, rawBody, headers) => {
  console.log(`[GW-WEBHOOK] received provider=${providerName} eventId=${headers["x-razorpay-event-id"] || "-"}`);

  const provider = getProvider(providerName);
  if (!provider.webhook) throw new HttpError(404, `No webhook support for ${providerName}`);

  if (!provider.webhook.verify(rawBody, headers)) {
    console.warn(`[GW-WEBHOOK] invalid signature provider=${providerName}`);
    throw new HttpError(400, "Invalid signature");
  }

  const evt = provider.webhook.parse(rawBody, headers);
  console.log(
    `[GW-WEBHOOK] parsed event=${evt.event} kind=${evt.kind} notes.app=${evt.notes?.app || "-"} eventId=${evt.eventId}`
  );

  try {
    await WebhookEvent.create({ provider: providerName, eventId: evt.eventId, event: evt.event });
  } catch (err) {
    if (err.code === 11000) {
      console.log(`[GW-WEBHOOK] duplicate, skipped eventId=${evt.eventId}`);
      return { duplicate: true };
    }
    throw err; 
  }

  try {
    await dispatch(providerName, evt);
  } catch (err) {
    console.error(`[GW-WEBHOOK] handler failed event=${evt.event} eventId=${evt.eventId}:`, err.message);
    // let the provider's retry be processed again
    await WebhookEvent.deleteOne({ provider: providerName, eventId: evt.eventId });
    throw err;
  }
  return { ok: true };
};