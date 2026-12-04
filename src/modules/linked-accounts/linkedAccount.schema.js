import { z } from "zod";

const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export const provider = z.enum(["razorpay", "phonepe", "gpay"]).default("razorpay");
const ownerRef = z.coerce.string().trim().min(1).max(100);

const kyc = z.object({
  legal_name: z.string().trim().min(1),
  email: z.string().trim().email(),
  phone: z.string().trim().min(8),
  pan: z
    .string()
    .trim()
    .toUpperCase()
    .regex(PAN, "PAN format is invalid (expected e.g. ABCDE1234F)")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  address: z.object({
    street: z.string().min(1),
    city: z.string().default(""),
    state: z.string().default(""),
    pincode: z.string().default(""),
  }),
});

const bank = z.object({
  account_holder_name: z.string().trim().min(1),
  account_number: z.string().trim().min(5),
  ifsc_code: z.string().trim().toUpperCase().min(4),
});

export const onboardSchema = z.object({
  provider,
  ownerRef,
  role: z.string().trim().optional(),
  kyc,
  bank: bank.optional(),
});

export const bankSchema = z.object({ provider, bank });

export const querySchema = z.object({
  provider,
  refresh: z.enum(["true", "false"]).default("false"),
});

export const importSchema = z.object({
  provider,
  ownerRef,
  role: z.string().trim().optional(),
  accountId: z.string().min(1),
  stakeholderId: z.string().optional(),
  productId: z.string().optional(),
  status: z
    .enum(["created", "needs_clarification", "under_review", "activated", "rejected", "suspended"])
    .optional(),
});
