import LinkedAccount, { STATUSES } from "../../models/LinkedAccount.js";
import { resolveProvider } from "../../providers/index.js";
import { enqueueLinkedAccountStatus } from "../callbacks/callback.service.js";
import { HttpError } from "../../utils/httpError.js";

const LOCK_MS = 60 * 1000;

export const toDto = (a) => ({
  provider: a.provider,
  ownerRef: a.ownerRef,
  accountId: a.accountId || null,
  stakeholderId: a.stakeholderId || null,
  productId: a.productId || null,
  status: a.status,
  steps: a.steps,
  bank: a.bank?.last4 ? { last4: a.bank.last4, ifsc: a.bank.ifsc } : null,
  requirements: a.requirements || [],
  lastError: a.lastError || null,
  updatedAt: a.updatedAt,
});

const pickProfile = (app, role) => {
  const profile = (role && app.businessProfiles?.get(role)) || app.defaultBusinessProfile;
  if (!profile?.category || !profile?.subcategory) {
    throw new HttpError(500, `No business profile configured for app ${app.appId}${role ? ` / role ${role}` : ""}`);
  }
  return profile;
};

// Atomic per-record lock so double submits can't create two provider accounts.
const lock = async (doc) => {
  const now = new Date();
  const locked = await LinkedAccount.findOneAndUpdate(
    { _id: doc._id, $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] },
    { $set: { lockUntil: new Date(now.getTime() + LOCK_MS) } },
    { new: true }
  );
  if (!locked) throw new HttpError(409, "Another request is already processing this account");
  return locked;
};

const unlock = (doc) => LinkedAccount.updateOne({ _id: doc._id }, { $set: { lockUntil: null } });

const findOrCreate = async (appId, ownerRef, provider, role) => {
  const filter = { appId, ownerRef, provider };
  try {
    return await LinkedAccount.findOneAndUpdate(
      filter,
      { $setOnInsert: { status: "created", role } },
      { upsert: true, new: true }
    );
  } catch (err) {
    if (err.code !== 11000) throw err;
    return LinkedAccount.findOne(filter);
  }
};

const findOrFail = async (appId, ownerRef, provider) => {
  const doc = await LinkedAccount.findOne({ appId, ownerRef, provider });
  if (!doc) throw new HttpError(404, "Linked account not found");
  return doc;
};

/*
  Used by webhooks and refresh. Saves the new status and, when notify is true,
  puts a callback for the owning app in the outbox.
*/
export const applyStatus = async (acct, status, { notify = false } = {}) => {
  if (!status || !STATUSES.includes(status) || status === acct.status) return false;
  console.log(`Linked account ${acct._id} status ${acct.status} -> ${status}`,"@jesus");
  const previous = acct.status;
  acct.status = status;
  await acct.save();
  if (notify) await enqueueLinkedAccountStatus(acct, previous);
  return true;
};

const applySettlement = async (acct, impl, bank) => {
  const result = await impl.updateSettlement(acct.accountId, acct.productId, bank);
  acct.bank = {
    last4: bank.account_number.slice(-4),
    ifsc: bank.ifsc_code,
    beneficiary: bank.account_holder_name,
  };
  acct.steps.settlement = true;
  acct.requirements = result.requirements;
  if (STATUSES.includes(result.status)) acct.status = result.status;
};

/*
  Onboarding is idempotent and resumable: each step is saved as soon as it
  succeeds, so a retry continues from the step that failed.
*/
export const onboard = async (app, input) => {
  const { provider: name, ownerRef, role, kyc, bank } = input;
  const provider = resolveProvider(app, name, "linkedAccounts");
  const impl = provider.linkedAccounts;

  const profile = pickProfile(app, role);
  const acct = await lock(await findOrCreate(app.appId, ownerRef, name, role));

  try {
    if (!acct.accountId) {
      acct.accountId = await impl.createAccount({
        appId: app.appId,
        ownerRef,
        kyc,
        businessProfile: profile,
      });
      acct.steps.account = true;
      await acct.save();
    }

    if (!acct.stakeholderId) {
      acct.stakeholderId = await impl.createStakeholder(acct.accountId, kyc);
      acct.steps.stakeholder = true;
      await acct.save();
    }

    if (!acct.productId) {
      const product = await impl.createProduct(acct.accountId);
      acct.productId = product.id;
      acct.steps.product = true;
      if (STATUSES.includes(product.status)) acct.status = product.status;
      await acct.save();
    }

    if (bank) await applySettlement(acct, impl, bank);

    acct.lastError = null;
    await acct.save();
    return acct;
  } catch (err) {
    acct.lastError = err.message;
    await acct.save().catch(() => {});
    throw err;
  } finally {
    await unlock(acct);
  }
};

export const updateBank = async (app, { provider: name, ownerRef, bank }) => {
  const provider = resolveProvider(app, name, "linkedAccounts");
  const acct = await lock(await findOrFail(app.appId, ownerRef, name));
  try {
    if (!acct.productId) throw new HttpError(409, "Onboarding is not complete for this owner");
    await applySettlement(acct, provider.linkedAccounts, bank);
    acct.lastError = null;
    await acct.save();
    return acct;
  } catch (err) {
    acct.lastError = err.message;
    await acct.save().catch(() => {});
    throw err;
  } finally {
    await unlock(acct);
  }
};

export const getAccount = async (app, { provider: name, ownerRef, refresh }) => {
  const provider = resolveProvider(app, name, "linkedAccounts");
  const acct = await findOrFail(app.appId, ownerRef, name);

  if (refresh && acct.accountId) {
    const { status, requirements } = await provider.linkedAccounts.getStatus(acct.accountId, acct.productId);
    acct.requirements = requirements;
    // caller gets the new status in this response, so no callback
    if (!(await applyStatus(acct, status, { notify: false }))) await acct.save();
  }
  return acct;
};

// Register accounts that were created before the gateway existed.
export const importExisting = async (app, input) => {
  const { provider: name, ownerRef, role, accountId, stakeholderId, productId, status } = input;
  const provider = resolveProvider(app, name, "linkedAccounts");

  const acct = await findOrCreate(app.appId, ownerRef, name, role);
  acct.accountId = accountId;
  acct.stakeholderId = stakeholderId || acct.stakeholderId;
  acct.productId = productId || acct.productId;
  acct.steps.account = true;
  acct.steps.stakeholder = !!acct.stakeholderId;
  acct.steps.product = !!acct.productId;
  if (status) acct.status = status;
  await acct.save();

  if (acct.productId) {
    try {
      const live = await provider.linkedAccounts.getStatus(accountId, acct.productId);
      acct.requirements = live.requirements;
      if (live.status) acct.status = live.status;
      await acct.save();
    } catch {
      // keep what the app told us
    }
  }
  return acct;
};
