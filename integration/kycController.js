import KYC from "../../models/Kyc.js";
import {
  gatewayOnboard,
  gatewayUpdateBank,
  refreshKycStatus,
} from "../../payment-gateway/gatewayClient.js";
import { getProfileAddress, fullStreet, MISSING_ADDRESS_MESSAGE } from "../../utils/profileAddress.js";
import { getProfileLock, kycLockMessageFor } from "../../shipping/profileLock.js";

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

// -------------------------------------------------------------------------
// GET /api/kyc/me
// -------------------------------------------------------------------------
export const getMyKycStatus = async (req, res) => {
  try {
    const kyc = await KYC.findOne({ user_id: req.user._id });

    if (kyc && kyc.accountStatus !== "activated") {
      await refreshKycStatus(kyc);
    }

    // Bank/KYC details freeze once KYC is activated (store managers: and pickups are ready)
    const locked = (await getProfileLock(req.user._id, req.user.role)).locked;

    res.json({
      kyc: kyc ? kyc.toObject() : null,
      locked,
      lockedMessage: locked ? kycLockMessageFor(req.user.role) : "",
    });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch KYC status", error: err.message });
  }
};

// -------------------------------------------------------------------------
// POST /api/kyc/submit
// -------------------------------------------------------------------------
export const submitKyc = async (req, res) => {
  try {
    const userId = req.user._id;
    const role = req.user.role;

    if (!["doctor", "store manager"].includes(role)) {
      return res.status(403).json({ message: "This role is not eligible for KYC/payout onboarding" });
    }

    if ((await getProfileLock(userId, role)).locked) {
      return res.status(403).json({ locked: true, message: kycLockMessageFor(role) });
    }

    let {
      legal_name,
      email,
      phone,
      pan,
      bank = {},
    } = req.body; // address is not accepted here: it comes from Additional Information

    legal_name = legal_name?.trim();
    email = email?.trim();
    phone = phone?.trim();
    pan = pan?.trim().toUpperCase();
    const cleanBank = {
      bank_name: bank.bank_name?.trim(),
      account_holder_name: bank.account_holder_name?.trim(),
      account_number: bank.account_number?.trim(),
      ifsc_code: bank.ifsc_code?.trim().toUpperCase(),
    };

    if (!legal_name || !email || !phone) {
      return res.status(400).json({ message: "legal_name, email, and phone are required" });
    }

    if (pan && !PAN_REGEX.test(pan)) {
      return res.status(400).json({ message: "PAN format is invalid (expected e.g. ABCDE1234F)" });
    }

    const profileAddress = await getProfileAddress(userId);
    if (!profileAddress.complete) {
      return res.status(400).json({ message: MISSING_ADDRESS_MESSAGE });
    }
    const address = {
      street: fullStreet(profileAddress),
      city: profileAddress.city,
      district: profileAddress.district,
      state: profileAddress.state,
      country: profileAddress.country,
      pincode: profileAddress.pincode,
    };

    let kyc = await KYC.findOne({ user_id: userId });
    const changedFields = [];
    const trackChange = (field, from, to) => {
      if (to !== undefined && from !== to) {
        changedFields.push({ field, from, to });
      }
    };

    if (!kyc) {
      kyc = new KYC({ user_id: userId });
    }

    trackChange("legal_name", kyc.legal_name, legal_name);
    trackChange("email", kyc.email, email);
    trackChange("phone", kyc.phone, phone);
    trackChange("pan", kyc.pan, pan);

    kyc.legal_name = legal_name;
    kyc.email = email;
    kyc.phone = phone;
    if (pan) kyc.pan = pan;
    kyc.address = address;

    const hasAllBankDetails =
      cleanBank.account_holder_name && cleanBank.account_number && cleanBank.ifsc_code;

    // The gateway owns Razorpay. Onboarding is idempotent and resumable there:
    // retrying after a partial failure continues from the failed step.
    let acct = null;
    try {
      if (!kyc.razorpay?.linked_account_id) {
        acct = await gatewayOnboard({
          ownerRef: userId.toString(),
          role,
          kyc: {
            legal_name,
            email,
            phone,
            pan: kyc.pan,
            address: {
              street: address.street,
              city: address.city,
              state: address.state,
              pincode: address.pincode,
            },
          },
          bank: hasAllBankDetails ? cleanBank : undefined,
        });
      } else if (hasAllBankDetails) {
        acct = await gatewayUpdateBank(userId.toString(), cleanBank);
      }
    } catch (err) {
      // err.message is already clean (no credentials) from gatewayClient.
      console.error("Gateway call failed:", err.message);
      return res.status(502).json({
        message: "Failed to set up payout account with Razorpay",
        error: err.message,
      });
    }

    if (acct) {
      kyc.set("razorpay.linked_account_id", acct.accountId);
      kyc.set("razorpay.stakeholder_id", acct.stakeholderId);
      kyc.set("razorpay.product_id", acct.productId);
      kyc.accountStatus = acct.status || kyc.accountStatus;

      if (hasAllBankDetails && acct.steps?.settlement) {
        trackChange("bank.account_number", kyc.bank?.account_number, cleanBank.account_number);
        trackChange("bank.ifsc_code", kyc.bank?.ifsc_code, cleanBank.ifsc_code);
        kyc.bank = cleanBank;
      }
    }

    kyc.kycSubmitted = true;

    if (changedFields.length > 0) {
      kyc.history.unshift({ updatedOn: new Date(), fieldsChanged: changedFields });
      kyc.history = kyc.history.slice(0, 10);
    }

    await kyc.save();

    res.json({ kyc });
  } catch (err) {
    console.error("KYC submission failed:", err.message);
    res.status(500).json({ message: "KYC submission failed", error: err.message });
  }
};
