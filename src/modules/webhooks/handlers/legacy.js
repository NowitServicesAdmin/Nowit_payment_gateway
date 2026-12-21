import App from "../../../models/App.js";
import { enqueueLegacy } from "../../callbacks/callback.service.js";

/*
  The Razorpay account is shared by every app, so the gateway's single webhook also
  receives events for payments / refunds / subscriptions that an app created itself
  (before it moved to POST /v1/payments). Those carry notes.app = <appId>. They are
  forwarded to that app as the same callback types with data.legacy = true and the
  provider notes, so an app can point Razorpay at the gateway first and migrate its
  payment creation later. Events with no (or an unknown) notes.app are ignored.
*/
export const forwardLegacy = async (providerName, evt, type, data, dedupeKey) => {
  const appId = evt.notes?.app;
  if (!appId) return false;
  const app = await App.findOne({ appId, active: true });
  if (!app || !app.providers.includes(providerName)) return false;
  await enqueueLegacy(appId, type, { provider: providerName, notes: evt.notes, ...data }, dedupeKey || `${evt.eventId}:${type}`);
  return true;
};
