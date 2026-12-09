// import { rzp } from "./client.js";
// import { sha256 } from "../../utils/crypto.js";
// import { HttpError } from "../../utils/httpError.js";

// const SYNCABLE = ["needs_clarification", "under_review", "activated", "rejected", "suspended"];

// export const normalizePhone = (phone) => {
//   if (!phone) return null;
//   let cleaned = phone.toString().replace(/\D/g, "");
//   if (cleaned.startsWith("91") && cleaned.length > 10) cleaned = cleaned.slice(-10);
//   return cleaned.length >= 8 && cleaned.length <= 11 ? cleaned : null;
// };

// // Razorpay requires street between 10 and 255 characters.
// export const validateStreet = (street) => {
//   const s = street == null ? "" : String(street).trim();
//   if (s.length < 10) {
//     throw new HttpError(400, "Street address must be at least 10 characters for Razorpay KYC.");
//   }
//   return s.slice(0, 255);
// };

// // Deterministic, unique across apps, max 20 chars (Razorpay limit).
// const referenceId = (appId, ownerRef) => sha256(`${appId}:${ownerRef}`).slice(0, 20);

// const isEmailTaken = (e) =>
//   e.providerStatus === 400 && e.field === "email" && /already exists for account/i.test(e.description || "");
// const isReferenceTaken = (e) =>
//   e.providerStatus === 400 && /already in use/i.test(e.description || "");

// /*
//   STEP 1: create linked account. Returns the acc_xxx id.
//   If the email already belongs to a linked account that was created for this
//   same owner (notes), that account is adopted instead of failing.
// */
// export const createAccount = async ({ appId, ownerRef, kyc, businessProfile }) => {
//   const phone = normalizePhone(kyc.phone);
//   if (!phone) throw new HttpError(400, "Invalid phone number for Razorpay account");
//   const street = validateStreet(kyc.address?.street);

//   const payload = {
//     email: kyc.email?.trim(),
//     phone,
//     type: "route",
//     reference_id: referenceId(appId, ownerRef),
//     legal_business_name: kyc.legal_name?.trim() || "",
//     business_type: "individual",
//     contact_name: kyc.legal_name?.trim() || "",
//     profile: {
//       category: businessProfile.category,
//       subcategory: businessProfile.subcategory,
//       addresses: {
//         registered: {
//           street1: street,
//           street2: street,
//           city: kyc.address?.city || "",
//           state: kyc.address?.state || "",
//           postal_code: kyc.address?.pincode || "",
//           country: "IN",
//         },
//       },
//     },
//     legal_info: kyc.pan ? { pan: kyc.pan } : {},
//     notes: { app: appId, owner_ref: String(ownerRef) },
//   };

//   const adopt = async (err) => {
//     const m = (err.description || "").match(/account\s*-\s*(?:acc_)?([A-Za-z0-9]+)/i);
//     if (!m) return null;
//     const existingId = `acc_${m[1]}`;
//     let existing;
//     try {
//       existing = await rzp("GET", `/v2/accounts/${existingId}`, undefined, "Razorpay verify existing account");
//     } catch {
//       return null; // can't verify ownership, never adopt blindly
//     }
//     // owner_ref is the gateway's note; user_id is what the pre-gateway flow wrote
//     const owner = existing?.notes?.owner_ref ?? existing?.notes?.user_id;
//     const app = existing?.notes?.app;
//     if (String(owner) !== String(ownerRef) || (app && app !== appId)) return null;
//     console.log(`Reusing existing Razorpay linked account ${existingId}`);
//     return existingId;
//   };

//   const attempt = async (body) => {
//     try {
//       const data = await rzp("POST", "/v2/accounts", body, "Razorpay createAccount error");
//       return data.id;
//     } catch (err) {
//       if (isEmailTaken(err)) {
//         const adopted = await adopt(err);
//         if (adopted) return adopted;
//         err.message +=
//           " - a Razorpay linked account already exists for this email. Use a different email for the payout account.";
//       }
//       throw err;
//     }
//   };

//   try {
//     return await attempt(payload);
//   } catch (err) {
//     if (isReferenceTaken(err)) {
//       const fresh = `${referenceId(appId, ownerRef).slice(0, 12)}${Date.now().toString(36)}`.slice(0, 20);
//       return attempt({ ...payload, reference_id: fresh });
//     }
//     throw err;
//   }
// };

// // STEP 2: stakeholder. Route allows one per account, so reuse if present.
// export const createStakeholder = async (accountId, kyc) => {
//   const phone = normalizePhone(kyc.phone);
//   if (!phone) throw new HttpError(400, "Invalid phone number for Razorpay stakeholder");
//   const street = validateStreet(kyc.address?.street);

//   try {
//     const existing = await rzp("GET", `/v2/accounts/${accountId}/stakeholders`);
//     if (existing?.items?.length) return existing.items[0].id;
//   } catch {
//     // fall through and try to create
//   }

//   const payload = {
//     name: kyc.legal_name?.trim() || "NA",
//     email: kyc.email?.trim(),
//     phone: { primary: phone },
//     addresses: {
//       residential: {
//         street,
//         city: kyc.address?.city || "",
//         state: kyc.address?.state || "",
//         postal_code: kyc.address?.pincode || "",
//         country: "IN",
//       },
//     },
//   };
//   if (kyc.pan) payload.kyc = { pan: kyc.pan };

//   const data = await rzp("POST", `/v2/accounts/${accountId}/stakeholders`, payload, "Razorpay createStakeholder error");
//   return data.id;
// };

// // STEP 3: request the Route product
// export const createProduct = async (accountId) => {
//   const data = await rzp(
//     "POST",
//     `/v2/accounts/${accountId}/products`,
//     { product_name: "route", tnc_accepted: true },
//     "Razorpay createProduct error"
//   );
//   return { id: data.id, status: data.activation_status || null };
// };

// // Bank/settlement details. Can be called repeatedly.
// export const updateSettlement = async (accountId, productId, bank) => {
//   const data = await rzp(
//     "PATCH",
//     `/v2/accounts/${accountId}/products/${productId}`,
//     {
//       settlements: {
//         account_number: bank.account_number,
//         ifsc_code: bank.ifsc_code,
//         beneficiary_name: bank.account_holder_name,
//       },
//       tnc_accepted: true,
//     },
//     "Razorpay updateSettlement error"
//   );

//   const ok = ["activated", "needs_clarification", "under_review"].includes(data?.activation_status);
//   if (!ok) throw new HttpError(502, `Unexpected Razorpay activation status: ${data?.activation_status}`);
//   return { status: data.activation_status, requirements: data.requirements || [] };
// };

// // Ask Razorpay directly. Route product is the source of truth for payouts.
// export const getStatus = async (accountId, productId) => {
//   let status = null;
//   let requirements = [];

//   if (productId) {
//     try {
//       const data = await rzp("GET", `/v2/accounts/${accountId}/products/${productId}`);
//       status = data?.activation_status || null;
//       requirements = data?.requirements || [];
//     } catch {
//       // fall back to account-level status
//     }
//   }
//   if (!status) {
//     const data = await rzp("GET", `/v2/accounts/${accountId}`);
//     status = data?.status || null;
//   }
//   return { status: SYNCABLE.includes(status) ? status : null, requirements };
// };
import { rzp } from "./client.js";
import { sha256 } from "../../utils/crypto.js";
import { HttpError } from "../../utils/httpError.js";

const SYNCABLE = ["needs_clarification", "under_review", "activated", "rejected", "suspended"];

export const normalizePhone = (phone) => {
  if (!phone) return null;
  let cleaned = phone.toString().replace(/\D/g, "");
  if (cleaned.startsWith("91") && cleaned.length > 10) cleaned = cleaned.slice(-10);
  return cleaned.length >= 8 && cleaned.length <= 11 ? cleaned : null;
};

// Razorpay requires street between 10 and 255 characters.
export const validateStreet = (street) => {
  const s = street == null ? "" : String(street).trim();
  if (s.length < 10) {
    throw new HttpError(400, "Street address must be at least 10 characters for Razorpay KYC.");
  }
  return s.slice(0, 255);
};

// Deterministic, unique across apps, max 20 chars (Razorpay limit).
const referenceId = (appId, ownerRef) => sha256(`${appId}:${ownerRef}`).slice(0, 20);

const isEmailTaken = (e) =>
  e.providerStatus === 400 && e.field === "email" && /already exists for account/i.test(e.description || "");
const isReferenceTaken = (e) =>
  e.providerStatus === 400 && /already in use/i.test(e.description || "");

/*
  STEP 1: create linked account. Returns the acc_xxx id.
  If the email already belongs to a linked account that was created for this
  same owner (notes), that account is adopted instead of failing.

  NOTE: business_type is "individual", so the PAN is NOT sent here. Razorpay
  rejects legal_info.pan (the company PAN) for individuals with a 422
  ("The company pan field is invalid for business type: individual").
  The personal PAN is sent on the stakeholder in createStakeholder().
*/
export const createAccount = async ({ appId, ownerRef, kyc, businessProfile }) => {
  const phone = normalizePhone(kyc.phone);
  if (!phone) throw new HttpError(400, "Invalid phone number for Razorpay account");
  const street = validateStreet(kyc.address?.street);

  const payload = {
    email: kyc.email?.trim(),
    phone,
    type: "route",
    reference_id: referenceId(appId, ownerRef),
    legal_business_name: kyc.legal_name?.trim() || "",
    business_type: "individual",
    contact_name: kyc.legal_name?.trim() || "",
    profile: {
      category: businessProfile.category,
      subcategory: businessProfile.subcategory,
      addresses: {
        registered: {
          street1: street,
          street2: street,
          city: kyc.address?.city || "",
          state: kyc.address?.state || "",
          postal_code: kyc.address?.pincode || "",
          country: "IN",
        },
      },
    },
    notes: { app: appId, owner_ref: String(ownerRef) },
  };

  const adopt = async (err) => {
    const m = (err.description || "").match(/account\s*-\s*(?:acc_)?([A-Za-z0-9]+)/i);
    if (!m) return null;
    const existingId = `acc_${m[1]}`;
    let existing;
    try {
      existing = await rzp("GET", `/v2/accounts/${existingId}`, undefined, "Razorpay verify existing account");
    } catch {
      return null; // can't verify ownership, never adopt blindly
    }
    // owner_ref is the gateway's note; user_id is what the pre-gateway flow wrote
    const owner = existing?.notes?.owner_ref ?? existing?.notes?.user_id;
    const app = existing?.notes?.app;
    if (String(owner) !== String(ownerRef) || (app && app !== appId)) return null;
    console.log(`Reusing existing Razorpay linked account ${existingId}`);
    return existingId;
  };

  const attempt = async (body) => {
    try {
      const data = await rzp("POST", "/v2/accounts", body, "Razorpay createAccount error");
      return data.id;
    } catch (err) {
      if (isEmailTaken(err)) {
        const adopted = await adopt(err);
        if (adopted) return adopted;
        err.message +=
          " - a Razorpay linked account already exists for this email. Use a different email for the payout account.";
      }
      throw err;
    }
  };

  try {
    return await attempt(payload);
  } catch (err) {
    if (isReferenceTaken(err)) {
      const fresh = `${referenceId(appId, ownerRef).slice(0, 12)}${Date.now().toString(36)}`.slice(0, 20);
      return attempt({ ...payload, reference_id: fresh });
    }
    throw err;
  }
};

// STEP 2: stakeholder. Route allows one per account, so reuse if present.
// The personal PAN goes here (kyc.pan) for "individual" accounts.
export const createStakeholder = async (accountId, kyc) => {
  const phone = normalizePhone(kyc.phone);
  if (!phone) throw new HttpError(400, "Invalid phone number for Razorpay stakeholder");
  const street = validateStreet(kyc.address?.street);

  try {
    const existing = await rzp("GET", `/v2/accounts/${accountId}/stakeholders`);
    if (existing?.items?.length) return existing.items[0].id;
  } catch {
    // fall through and try to create
  }

  const payload = {
    name: kyc.legal_name?.trim() || "NA",
    email: kyc.email?.trim(),
    phone: { primary: phone },
    addresses: {
      residential: {
        street,
        city: kyc.address?.city || "",
        state: kyc.address?.state || "",
        postal_code: kyc.address?.pincode || "",
        country: "IN",
      },
    },
  };
  if (kyc.pan) payload.kyc = { pan: kyc.pan };

  const data = await rzp("POST", `/v2/accounts/${accountId}/stakeholders`, payload, "Razorpay createStakeholder error");
  return data.id;
};

// STEP 3: request the Route product
export const createProduct = async (accountId) => {
  const data = await rzp(
    "POST",
    `/v2/accounts/${accountId}/products`,
    { product_name: "route", tnc_accepted: true },
    "Razorpay createProduct error"
  );
  return { id: data.id, status: data.activation_status || null };
};

// Bank/settlement details. Can be called repeatedly.
export const updateSettlement = async (accountId, productId, bank) => {
  const data = await rzp(
    "PATCH",
    `/v2/accounts/${accountId}/products/${productId}`,
    {
      settlements: {
        account_number: bank.account_number,
        ifsc_code: bank.ifsc_code,
        beneficiary_name: bank.account_holder_name,
      },
      tnc_accepted: true,
    },
    "Razorpay updateSettlement error"
  );

  const ok = ["activated", "needs_clarification", "under_review"].includes(data?.activation_status);
  if (!ok) throw new HttpError(502, `Unexpected Razorpay activation status: ${data?.activation_status}`);
  return { status: data.activation_status, requirements: data.requirements || [] };
};

// Ask Razorpay directly. Route product is the source of truth for payouts.
export const getStatus = async (accountId, productId) => {
  let status = null;
  let requirements = [];

  if (productId) {
    try {
      const data = await rzp("GET", `/v2/accounts/${accountId}/products/${productId}`);
      status = data?.activation_status || null;
      requirements = data?.requirements || [];
    } catch {
      // fall back to account-level status
    }
  }
  if (!status) {
    const data = await rzp("GET", `/v2/accounts/${accountId}`);
    status = data?.status || null;
  }
  return { status: SYNCABLE.includes(status) ? status : null, requirements };
};
