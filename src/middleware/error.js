import { ZodError } from "zod";

export const notFound = (_req, res) => res.status(404).json({ error: "not_found" });

// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "validation_error", details: err.flatten() });
  }
  if (!err.status) {
    console.error("Unhandled error:", err);
    return res.status(500).json({ error: "internal_error" });
  }
  if (err.status >= 500) console.error(err.message, err.details || "");
  res.status(err.status).json({ error: err.message, details: err.details });
};
