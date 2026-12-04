import { Router } from "express";
import { ah } from "../../utils/asyncHandler.js";
import {
  onboardSchema,
  bankSchema,
  querySchema,
  importSchema,
} from "./linkedAccount.schema.js";
import * as svc from "./linkedAccount.service.js";

const router = Router();

// Create (or resume) a linked account. Idempotent per (app, ownerRef, provider).
router.post(
  "/",
  ah(async (req, res) => {
    const input = onboardSchema.parse(req.body);
    res.json(svc.toDto(await svc.onboard(req.gatewayApp, input)));
  })
);

// Register an account created before the gateway existed.
router.post(
  "/import",
  ah(async (req, res) => {
    const input = importSchema.parse(req.body);
    res.json(svc.toDto(await svc.importExisting(req.gatewayApp, input)));
  })
);

router.put(
  "/:ownerRef/bank",
  ah(async (req, res) => {
    const { provider, bank } = bankSchema.parse(req.body);
    const acct = await svc.updateBank(req.gatewayApp, {
      provider,
      ownerRef: req.params.ownerRef,
      bank,
    });
    res.json(svc.toDto(acct));
  })
);

router.get(
  "/:ownerRef",
  ah(async (req, res) => {
    const { provider, refresh } = querySchema.parse(req.query);
    const acct = await svc.getAccount(req.gatewayApp, {
      provider,
      ownerRef: req.params.ownerRef,
      refresh: refresh === "true",
    });
    res.json(svc.toDto(acct));
  })
);

export default router;
