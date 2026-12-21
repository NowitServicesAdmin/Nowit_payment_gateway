import { Router } from "express";
import { ah } from "../../utils/asyncHandler.js";
import { createSubscriptionSchema, cancelSchema, querySchema } from "./subscription.schema.js";
import * as svc from "./subscription.service.js";

const router = Router();

router.post(
  "/",
  ah(async (req, res) => {
    const input = createSubscriptionSchema.parse(req.body);
    const { subscription, checkout } = await svc.createSubscription(req.gatewayApp, input);
    res.json({ ...svc.toSubscriptionDto(subscription), checkout });
  })
);

router.get(
  "/:id",
  ah(async (req, res) => {
    const { refresh } = querySchema.parse(req.query);
    res.json(svc.toSubscriptionDto(await svc.getSubscription(req.gatewayApp, { id: req.params.id, refresh: refresh === "true" })));
  })
);

router.post(
  "/:id/cancel",
  ah(async (req, res) => {
    const input = cancelSchema.parse(req.body || {});
    res.json(svc.toSubscriptionDto(await svc.cancelSubscription(req.gatewayApp, req.params.id, input)));
  })
);

export default router;
