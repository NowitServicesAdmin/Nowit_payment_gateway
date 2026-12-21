import { z } from "zod";
import { provider } from "../linked-accounts/linkedAccount.schema.js";

const paise = z.number().int().positive().max(1_000_000_000); // up to 1 crore rupees
const ref = z.coerce.string().trim().min(1).max(100);

const customer = z
  .object({
    name: z.string().trim().max(100),
    email: z.string().trim().email(),
    contact: z.string().trim().max(20),
  })
  .partial();

export const createPaymentSchema = z
  .object({
    provider,
    kind: z.enum(["order", "payment_link"]).default("order"),
    orderRef: ref, // the app's own id for what is being paid (consultation, booking, invoice...)
    idempotencyKey: z.string().trim().min(1).max(100).optional(), // defaults to orderRef
    amount: paise,
    currency: z.string().length(3).toUpperCase().default("INR"),
    description: z.string().trim().max(255).optional(),
    customer: customer.optional(),
    // Who gets paid out of this payment. ownerRef = the app's user id with a linked account.
    splits: z
      .array(
        z.object({
          ownerRef: ref,
          amount: paise,
          onHold: z.boolean().default(false),
        })
      )
      .max(10)
      .default([]),
    // Extra provider notes (string values). Reserved keys app / gw_ref / order_ref are set by the gateway.
    notes: z.record(z.string().max(256)).optional(),
    // Opaque data echoed back in every callback for this payment.
    metadata: z.record(z.any()).optional(),
    link: z
      .object({
        expireBy: z.number().int().optional(),
        callbackUrl: z.string().url().optional(),
        notify: z.object({ sms: z.boolean(), email: z.boolean() }).partial().optional(),
      })
      .optional(),
  })
  .superRefine((v, ctx) => {
    const total = v.splits.reduce((n, s) => n + s.amount, 0);
    if (total > v.amount) {
      ctx.addIssue({ code: "custom", path: ["splits"], message: "Splits exceed the payment amount" });
    }
    if (v.notes && Object.keys(v.notes).length > 10) {
      ctx.addIssue({ code: "custom", path: ["notes"], message: "At most 10 notes" });
    }
  });

// Checkout success: the app forwards what Razorpay Checkout returned.
export const verifyPaymentSchema = z.object({
  providerPaymentId: z.string().min(1),
  signature: z.string().min(1),
});

export const refundSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(100), // required: a repeated request must never refund twice
  amount: paise.optional(), // omitted = refund whatever is still refundable
  reason: z.string().trim().max(255).optional(),
  reverseTransfers: z.boolean().optional(), // default: true when the payment had splits
});

export const querySchema = z.object({
  refresh: z.enum(["true", "false"]).default("false"),
});
