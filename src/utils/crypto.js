import crypto from "crypto";

export const sha256 = (input) =>
  crypto.createHash("sha256").update(input).digest("hex");

export const hmacHex = (secret, data) =>
  crypto.createHmac("sha256", secret).update(data).digest("hex");

export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export const randomKey = (bytes = 32) => crypto.randomBytes(bytes).toString("hex");
