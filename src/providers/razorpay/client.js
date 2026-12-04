import axios from "axios";
import { env } from "../../config/env.js";
import { HttpError } from "../../utils/httpError.js";

const http = axios.create({ baseURL: "https://api.razorpay.com", timeout: 20000 });

export class ProviderError extends HttpError {
  constructor(status, message, meta = {}) {
    super(status, message);
    Object.assign(this, meta); // providerStatus, field, description, requestId
  }
}

const mode = () => (env.razorpay.key.startsWith("rzp_live_") ? "live" : "test");

// Axios errors carry the Authorization header in err.config. Never log or
// return the raw error: always go through this.
const toProviderError = (err, label) => {
  const providerStatus = err?.response?.status;
  const e = err?.response?.data?.error || {};
  const description = e.description || "";
  const field = e.field || "";
  const requestId = err?.response?.headers?.["x-razorpay-request-id"];

  console.error(`${label}:`, { providerStatus, description, field, requestId, message: err?.message });
  const meta = { providerStatus, description, field, requestId };

  if (providerStatus === 401) {
    return new ProviderError(
      502,
      `Razorpay rejected the API credentials (401${description ? `: ${description}` : ""}). Check RAZORPAY_KEY / RAZORPAY_SECRET (${mode()}-mode key).`,
      meta
    );
  }
  if (providerStatus === 403) {
    return new ProviderError(
      502,
      `Razorpay refused access (403${description ? `: ${description}` : ""}). Route is not enabled for the account behind this ${mode()}-mode key.`,
      meta
    );
  }
  if (providerStatus >= 400 && providerStatus < 500) {
    return new ProviderError(422, field ? `${description} (${field})` : description || label, meta);
  }
  return new ProviderError(502, `${label}: ${err?.message || "Unknown Razorpay error"}`, meta);
};

// Credentials are read per call, from the validated env object.
export const rzp = async (method, url, data, label = "Razorpay error") => {
  try {
    const res = await http.request({
      method,
      url,
      data,
      auth: { username: env.razorpay.key, password: env.razorpay.secret },
    });
    return res.data;
  } catch (err) {
    throw toProviderError(err, label);
  }
};
