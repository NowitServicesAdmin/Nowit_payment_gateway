import axios from "axios";
import App from "../../models/App.js";
import CallbackDelivery from "../../models/CallbackDelivery.js";
import { hmacHex } from "../../utils/crypto.js";
import { env } from "../../config/env.js";

/*
  Delivers outbox messages to app backends.
  Signature: x-gateway-signature = HMAC_SHA256(callbackSecret, `${timestamp}.${body}`)
  The app must answer 2xx; anything else is retried with backoff.
  Mongo findOneAndUpdate claims a row atomically, so several instances can run.
*/
const BACKOFF_MINUTES = [0.5, 1, 5, 15, 60, 180, 360, 720];
const MAX_ATTEMPTS = 10;
const STALE_LOCK_MS = 2 * 60 * 1000;

let timer = null;
let busy = false;

const claim = () =>
  CallbackDelivery.findOneAndUpdate(
    { status: "pending", nextAttemptAt: { $lte: new Date() } },
    { $set: { status: "sending", lockedAt: new Date() }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, new: true }
  );

const markFailure = async (d, message, httpStatus) => {
  const exhausted = d.attempts >= MAX_ATTEMPTS;
  const minutes = BACKOFF_MINUTES[Math.min(d.attempts - 1, BACKOFF_MINUTES.length - 1)];
  d.status = exhausted ? "failed" : "pending";
  d.nextAttemptAt = new Date(Date.now() + minutes * 60 * 1000);
  d.lastError = message;
  d.lastHttpStatus = httpStatus;
  await d.save();
  if (exhausted) console.error(`Callback ${d.eventId} to ${d.appId} gave up after ${d.attempts} attempts`);
};

const deliver = async (d) => {
  const app = await App.findOne({ appId: d.appId });
  if (!app || !app.active) {
    d.status = "failed";
    d.lastError = "App missing or inactive";
    return d.save();
  }

  const body = JSON.stringify(d.payload);
  const ts = String(Date.now());

  try {
    const res = await axios.post(app.callbackUrl, body, {
      timeout: 10000,
      validateStatus: () => true,
      transformRequest: [(data) => data],
      headers: {
        "Content-Type": "application/json",
        "x-gateway-event-id": d.eventId,
        "x-gateway-timestamp": ts,
        "x-gateway-signature": hmacHex(app.callbackSecret, `${ts}.${body}`),
      },
    });

    if (res.status >= 200 && res.status < 300) {
      d.status = "delivered";
      d.deliveredAt = new Date();
      d.lastHttpStatus = res.status;
      d.lastError = null;
      return d.save();
    }
    return markFailure(d, `App responded ${res.status}`, res.status);
  } catch (err) {
    return markFailure(d, err.message);
  }
};

const tick = async () => {
  if (busy) return;
  busy = true;
  try {
    // free rows stuck in "sending" after a crash
    await CallbackDelivery.updateMany(
      { status: "sending", lockedAt: { $lt: new Date(Date.now() - STALE_LOCK_MS) } },
      { $set: { status: "pending" } }
    );
    for (let i = 0; i < 20; i++) {
      const d = await claim();
      if (!d) break;
      await deliver(d);
    }
  } catch (err) {
    console.error("Callback worker error:", err.message);
  } finally {
    busy = false;
  }
};

export const startCallbackWorker = () => {
  if (timer) return;
  timer = setInterval(tick, env.worker.pollMs);
  console.log("Callback worker started");
};

export const stopCallbackWorker = () => {
  if (timer) clearInterval(timer);
  timer = null;
};
