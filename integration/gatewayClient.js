//payment-gateway/gatewayClient.js  (in the APP backend, e.g. WonPet)
// Replaces razorpayAccountHelpers.js. Same exports the controllers already use
// where it makes sense (refreshKycStatus).
import axios from "axios";

// Read lazily so dotenv order never matters
const client = () =>
  axios.create({
    baseURL: process.env.PAYMENT_GATEWAY_URL, // https://gateway.yourdomain.com
    timeout: 45000,
    headers: {
      "x-app-id": process.env.PAYMENT_GATEWAY_APP_ID,
      "x-api-key": process.env.PAYMENT_GATEWAY_API_KEY,
    },
  });

// Turns a gateway/axios error into a clean Error (no headers/keys inside).
const clean = (err, label) => {
  const status = err?.response?.status;
  const message =
    err?.response?.data?.error ||
    (err?.code === "ECONNABORTED" ? "Payment gateway timed out" : err?.message) ||
    label;
  console.error(`${label}:`, { status, message });
  const e = new Error(typeof message === "string" ? message : label);
  e.status = status;
  return e;
};

export const gatewayOnboard = async ({ ownerRef, role, kyc, bank }) => {
  try {
    const res = await client().post("/v1/linked-accounts", {
      provider: "razorpay",
      ownerRef: String(ownerRef),
      role,
      kyc,
      bank,
    });
    return res.data;
  } catch (err) {
    throw clean(err, "Gateway onboard failed");
  }
};

export const gatewayUpdateBank = async (ownerRef, bank) => {
  try {
    const res = await client().put(`/v1/linked-accounts/${ownerRef}/bank`, {
      provider: "razorpay",
      bank,
    });
    return res.data;
  } catch (err) {
    throw clean(err, "Gateway bank update failed");
  }
};

export const gatewayGetAccount = async (ownerRef, { refresh = false } = {}) => {
  try {
    const res = await client().get(`/v1/linked-accounts/${ownerRef}`, {
      params: { provider: "razorpay", refresh },
    });
    return res.data;
  } catch (err) {
    throw clean(err, "Gateway status fetch failed");
  }
};

// Drop-in replacement for the old refreshKycStatus(kyc). Never throws.
export const refreshKycStatus = async (kyc) => {
  if (!kyc?.razorpay?.linked_account_id) return kyc;
  try {
    const acct = await gatewayGetAccount(kyc.user_id, { refresh: true });
    if (acct.status && acct.status !== kyc.accountStatus) {
      kyc.accountStatus = acct.status;
      await kyc.save();
    }
  } catch (err) {
    console.error("refreshKycStatus (gateway) failed:", err.message);
  }
  return kyc;
};
