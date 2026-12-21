import { Router } from "express";
import { ah } from "../../utils/asyncHandler.js";
import { createPaymentSchema, verifyPaymentSchema, refundSchema, querySchema } from "./payment.schema.js";
import * as svc from "./payment.service.js";

const router = Router();

// Create (or fetch again) an order / payment link. Idempotent per (app, idempotencyKey || orderRef).
router.post(
  "/",
  ah(async (req, res) => {
    const input = createPaymentSchema.parse(req.body);
    const { payment, checkout } = await svc.createPayment(req.gatewayApp, input);
    res.json({ ...svc.toPaymentDto(payment), checkout });
  })
);

// Latest payment for the app's own reference.
router.get(
  "/by-ref/:orderRef",
  ah(async (req, res) => {
    const { refresh } = querySchema.parse(req.query);
    const p = await svc.getPayment(req.gatewayApp, { orderRef: req.params.orderRef, refresh: refresh === "true" });
    res.json(svc.toPaymentDto(p));
  })
);

router.get(
  "/:id",
  ah(async (req, res) => {
    const { refresh } = querySchema.parse(req.query);
    const p = await svc.getPayment(req.gatewayApp, { id: req.params.id, refresh: refresh === "true" });
    res.json(svc.toPaymentDto(p));
  })
);

router.post(
  "/:id/verify",
  ah(async (req, res) => {
    const input = verifyPaymentSchema.parse(req.body);
    res.json(svc.toPaymentDto(await svc.verifyPayment(req.gatewayApp, req.params.id, input)));
  })
);

router.post(
  "/:id/refunds",
  ah(async (req, res) => {
    const input = refundSchema.parse(req.body);
    const { payment, refund } = await svc.refundPayment(req.gatewayApp, req.params.id, input);
    res.json({ refund: svc.toRefundDto(refund), payment: svc.toPaymentDto(payment) });
  })
);

router.post(
  "/:id/transfers/retry",
  ah(async (req, res) => {
    res.json(svc.toPaymentDto(await svc.retryTransfers(req.gatewayApp, req.params.id)));
  })
);

export default router;
