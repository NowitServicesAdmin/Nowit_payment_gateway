// One-off, run inside the APP backend: registers every existing linked account
// with the gateway so webhooks/callbacks work for users onboarded before it.
import "dotenv/config";
import axios from "axios";
import mongoose from "mongoose";
import KYC from "../models/Kyc.js";

await mongoose.connect(process.env.MONGO_URI);
const http = axios.create({
  baseURL: process.env.PAYMENT_GATEWAY_URL,
  headers: { "x-app-id": process.env.PAYMENT_GATEWAY_APP_ID, "x-api-key": process.env.PAYMENT_GATEWAY_API_KEY },
});

const rows = await KYC.find({ "razorpay.linked_account_id": { $exists: true, $ne: null } });
for (const k of rows) {
  try {
    await http.post("/v1/linked-accounts/import", {
      provider: "razorpay",
      ownerRef: k.user_id.toString(),
      accountId: k.razorpay.linked_account_id,
      stakeholderId: k.razorpay.stakeholder_id,
      productId: k.razorpay.product_id,
      status: k.accountStatus,
    });
    console.log("imported", k.user_id.toString());
  } catch (e) {
    console.error("failed", k.user_id.toString(), e.response?.data || e.message);
  }
}
await mongoose.disconnect();
