import mongoose from "mongoose";

const profileSchema = new mongoose.Schema(
  { category: String, subcategory: String },
  { _id: false }
);

/*
  One document per client app (PET_PRO, WON_EVENTS, ...).
  The app authenticates with x-app-id + x-api-key. The gateway calls the app
  back on callbackUrl, signed with callbackSecret.
*/
const AppSchema = new mongoose.Schema(
  {
    appId: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    apiKeyHash: { type: String, required: true },
    callbackUrl: { type: String, required: true },
    callbackSecret: { type: String, required: true },
    allowedIps: { type: [String], default: [] }, // empty = any IP
    providers: { type: [String], default: ["razorpay"] },
    // Razorpay Route business profile per app role, with a fallback
    businessProfiles: { type: Map, of: profileSchema, default: {} },
    defaultBusinessProfile: { type: profileSchema, default: undefined },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export default mongoose.model("App", AppSchema);
