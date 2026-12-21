import "dotenv/config";

const need = (key) => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required env var: ${key}`);
  return value;
};

export const env = {
  port: Number(process.env.PORT) || 4000,
  nodeEnv: process.env.NODE_ENV || "development",
  mongoUri: need("MONGO_URI"),
  trustProxy: Number(process.env.TRUST_PROXY ?? 1),
  razorpay: {
    baseUrl: process.env.RAZORPAY_BASE_URL || "https://api.razorpay.com", // override only in tests
    key: need("RAZORPAY_KEY"),
    secret: need("RAZORPAY_SECRET"),
    webhookSecrets: need("RAZORPAY_WEBHOOK_SECRETS")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  },
  worker: {
    enabled: process.env.RUN_CALLBACK_WORKER !== "false",
    pollMs: 5000,
  },
};
