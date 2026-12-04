import express, { Router } from "express";
import { ah } from "../../utils/asyncHandler.js";
import { ingestWebhook } from "./webhook.service.js";

const router = Router();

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
