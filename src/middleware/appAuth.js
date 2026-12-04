import App from "../models/App.js";
import { sha256, safeEqual } from "../utils/crypto.js";
import { HttpError } from "../utils/httpError.js";
import { ah } from "../utils/asyncHandler.js";

const cleanIp = (ip = "") => ip.replace(/^::ffff:/, "");

export const appAuth = ah(async (req, _res, next) => {
  const appId = req.header("x-app-id");
  const apiKey = req.header("x-api-key");
  if (!appId || !apiKey) throw new HttpError(401, "Missing x-app-id or x-api-key");

  const app = await App.findOne({ appId, active: true });
  if (!app || !safeEqual(sha256(apiKey), app.apiKeyHash)) {
    throw new HttpError(401, "Invalid app credentials");
  }

  if (app.allowedIps.length && !app.allowedIps.includes(cleanIp(req.ip))) {
    throw new HttpError(403, "IP not allowed for this app");
  }

  req.gatewayApp = app;
  next();
});
