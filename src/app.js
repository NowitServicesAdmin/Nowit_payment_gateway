import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { appAuth } from "./middleware/appAuth.js";
import { notFound, errorHandler } from "./middleware/error.js";
import webhookRoutes from "./modules/webhooks/webhook.routes.js";
import linkedAccountRoutes from "./modules/linked-accounts/linkedAccount.routes.js";
import paymentRoutes from "./modules/payments/payment.routes.js";
import subscriptionRoutes from "./modules/subscriptions/subscription.routes.js";

const app = express();
app.set("trust proxy", env.trustProxy);
app.use(helmet());
app.use((req, res, next) => {
  const start = Date.now();
  console.log("Prabhuva",'-->', req.method, req.originalUrl);

  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400) {
      console.log('ERROR BODY:', JSON.stringify(body, null, 2));
      console.log('SENT FIELDS:', Object.keys(req.body || {}));
    }
    return json(body);
  };

  res.on('finish', () => console.log('<--', res.statusCode, req.originalUrl, `${Date.now() - start}ms`));
  next();
});

app.get("/health", (_req, res) => res.json({ ok: true }));

// Provider webhooks: raw body, no app auth (signature is the auth)
app.use("/webhooks", webhookRoutes);

app.use(express.json({ limit: "100kb" }));

// App-facing API (x-app-id + x-api-key)
app.use("/v1/linked-accounts", appAuth, linkedAccountRoutes);
app.use("/v1/payments", appAuth, paymentRoutes);
app.use("/v1/subscriptions", appAuth, subscriptionRoutes);

app.use(notFound);
app.use(errorHandler);

export default app;
