/*
  Register a client app.
  node scripts/create-app.js PET_PRO "WonPet" https://pet-api.example.com/api/gateway/callback \
       --category=<razorpay category> --subcategory=<razorpay subcategory> [--ips=1.2.3.4,5.6.7.8]
  Prints the API key and callback secret ONCE. Re-running rotates both.
  Per-role profiles: edit businessProfiles on the App document.
*/
import mongoose from "mongoose";
import { connectDb } from "../src/config/db.js";
import App from "../src/models/App.js";
import { randomKey, sha256 } from "../src/utils/crypto.js";

const [, , appId, name, callbackUrl, ...rest] = process.argv;
if (!appId || !name || !callbackUrl) {
  console.error("Usage: node scripts/create-app.js <APP_ID> <name> <callbackUrl> [--category= --subcategory= --ips=]");
  process.exit(1);
}

const flag = (k) => rest.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
const apiKey = randomKey();
const callbackSecret = randomKey();

await connectDb();

const update = {
  name,
  callbackUrl,
  apiKeyHash: sha256(apiKey),
  callbackSecret,
  active: true,
};
if (flag("category") && flag("subcategory")) {
  update.defaultBusinessProfile = { category: flag("category"), subcategory: flag("subcategory") };
}
if (flag("ips")) update.allowedIps = flag("ips").split(",");

await App.findOneAndUpdate({ appId }, { $set: update }, { upsert: true, new: true });

console.log("\nApp registered:", appId);
console.log("PAYMENT_GATEWAY_APP_ID          =", appId);
console.log("PAYMENT_GATEWAY_API_KEY         =", apiKey);
console.log("PAYMENT_GATEWAY_CALLBACK_SECRET =", callbackSecret, "\n");

await mongoose.disconnect();
