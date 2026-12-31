import { z } from "zod";
import { provider } from "../linked-accounts/linkedAccount.schema.js";

// Not z.coerce.string(): that turns a missing value into the text "undefined" and accepts it
const ref = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().trim().min(1).max(100));

export const createSubscriptionSchema = z.object({
  provider,
  subscriptionRef: ref, // the app's own subscription id; the idempotency key
  ownerRef: ref.optional(), // the app's own user id (payer)
  planId: z.string().trim().min(1), // plan_xxx created in the provider dashboard
  totalCount: z.number().int().min(1).max(1200).default(120), // billing cycles; provider requires one
  quantity: z.number().int().min(1).default(1),
  customerNotify: z.boolean().default(true),
  startAt: z.number().int().positive().optional(), // unix seconds
  expireBy: z.number().int().positive().optional(), // unix seconds
  notes: z.record(z.string().max(256)).optional(),
  metadata: z.record(z.any()).optional(),
});

export const cancelSchema = z.object({ atCycleEnd: z.boolean().default(false) });

export const querySchema = z.object({ refresh: z.enum(["true", "false"]).default("false") });