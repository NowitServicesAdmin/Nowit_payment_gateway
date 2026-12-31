import { z } from "zod";
import { provider } from "../linked-accounts/linkedAccount.schema.js";

const paise = z.number().int().positive().max(1_000_000_000); // up to 1 crore rupees
// Not z.coerce.string(): that turns a missing value into the text "undefined" and accepts it
const ref = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().trim().min(1).max(100));
const emptyToUndefined = (v) => (v === "" || v === null ? undefined : v);

const email = z.preprocess(emptyToUndefined, z.string().trim().email().optional());
const contact = z.preprocess(emptyToUndefined, z.string().trim().max(20).optional());
const hasContact = [(p) => p.email || p.contact, { message: "email or contact is required" }];

// Who is paying (also used by Razorpay payment links)
const customer = z
  .object({ name: z.string().trim().min(1).max(100), email, contact })
  .refine(...hasContact);

// A payer or receiver stored with the payment
const party = z
  .object({ ref, name: z.string().trim().min(1).max(100), email, contact })
  .refine(...hasContact);

// Purpose and the people involved. Each app may add its own extra keys.
const metadata = z
  .object({
    purpose: z.string().trim().min(1).max(100),
    payer: party,
    payee: party.optional(),
    planName: z.string().trim().min(1).max(100).optional(), // required when purpose is "subscription"
    billingCycle: z.string().trim().max(20).optional(),
  })
  .passthrough();

export const createPaymentSchema = z
  .object({
    provider,
    kind: z.enum(["order", "payment_link"]).default("order"),
    orderRef: ref, // the app's own id for what is being paid (consultation, booking, invoice...)
    idempotencyKey: z.string().trim().min(1).max(100).optional(), // defaults to orderRef
    amount: paise, // what the payer pays
    currency: z.string().length(3).toUpperCase().default("INR"),
    description: z.string().trim().min(1).max(255),
    customer,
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
    // The calling app's own cut, in paise. Each app decides it. Required when there are splits.
    platformCharge: z.number().int().nonnegative().optional(),
    // Extra provider notes (string values). Reserved keys app / gw_ref / order_ref are set by the gateway.
    notes: z.record(z.string().max(256)).optional(),
    metadata,
    link: z
      .object({
        expireBy: z.number().int().optional(),
        callbackUrl: z.string().url().optional(),
        notify: z.object({ sms: z.boolean(), email: z.boolean() }).partial().optional(),
      })
      .optional(),
  })
  .superRefine((v, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: "custom", path, message });
    const total = v.splits.reduce((n, s) => n + s.amount, 0);

    if (total > v.amount) issue(["splits"], "Splits exceed the payment amount");

    if (v.platformCharge === undefined) {
      if (v.splits.length) issue(["platformCharge"], "platformCharge is required when there are splits");
    } else if (total + v.platformCharge !== v.amount) {
      issue(["platformCharge"], "splits + platformCharge must equal amount");
    }

    if (v.splits.length && !v.metadata.payee) {
      issue(["metadata", "payee"], "payee is required when there are splits");
    }
    if (v.metadata.purpose === "subscription" && !v.metadata.planName) {
      issue(["metadata", "planName"], "planName is required for a subscription payment");
    }
    if (v.notes && Object.keys(v.notes).length > 10) issue(["notes"], "At most 10 notes");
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