import express, { Router } from "express";
import { ah } from "../../utils/asyncHandler.js";
import { ingestWebhook } from "./webhook.service.js";
ah(async (req, res) => {
  console.log("[GW-WEBHOOK] received", req.params.provider, req.headers["x-razorpay-event-id"]);
  await ingestWebhook(req.params.provider, req.body, req.headers);
  res.status(200).send("ok");
})

const router = Router();
console.log("triggering in webhook routes")
// Raw body is required for signature verification. Mounted before express.json().
router.post(
  "/:provider",
  express.raw({ type: "*/*", limit: "1mb" }),
  ah(async (req, res) => {
    await ingestWebhook(req.params.provider, req.body, req.headers);
    res.status(200).send("ok");
  })
);

export default router;
