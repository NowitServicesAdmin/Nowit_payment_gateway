import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { appAuth } from "./middleware/appAuth.js";
import { notFound, errorHandler } from "./middleware/error.js";
import webhookRoutes from "./modules/webhooks/webhook.routes.js";
import linkedAccountRoutes from "./modules/linked-accounts/linkedAccount.routes.js";

const app = express();
app.set("trust proxy", env.trustProxy);
app.use(helmet());

app.get("/health", (_req, res) => res.json({ ok: true }));

// Provider webhooks: raw body, no app auth (signature is the auth)
app.use("/webhooks", webhookRoutes);

app.use(express.json({ limit: "100kb" }));

// App-facing API (x-app-id + x-api-key)
app.use("/v1/linked-accounts", appAuth, linkedAccountRoutes);
// Phase 2: app.use("/v1/payments", appAuth, paymentRoutes);

app.use(notFound);
app.use(errorHandler);

export default app;
