import mongoose from "mongoose";
import { env } from "./config/env.js";
import { connectDb } from "./config/db.js";
import app from "./app.js";
import { startCallbackWorker, stopCallbackWorker } from "./modules/callbacks/callback.worker.js";

await connectDb();

const server = app.listen(env.port, () => console.log(`payment-gateway on :${env.port}`));
if (env.worker.enabled) startCallbackWorker();

const shutdown = async (signal) => {
  console.log(`${signal} received, shutting down`);
  stopCallbackWorker();
  server.close(async () => {
    await mongoose.disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
