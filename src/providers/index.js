import razorpay from "./razorpay/index.js";
import phonepe from "./phonepe/index.js";
import gpay from "./gpay/index.js";
import { HttpError } from "../utils/httpError.js";

/*
  PROVIDER CONTRACT (every provider exports this shape):

  {
    name,
    capabilities: { linkedAccounts: bool, payments: bool },

    linkedAccounts: {                       // Phase 1
      createAccount({ appId, ownerRef, kyc, businessProfile }) -> accountId
      createStakeholder(accountId, kyc)                        -> stakeholderId
      createProduct(accountId)                                 -> { id, status }
      updateSettlement(accountId, productId, bank)             -> { status, requirements }
      getStatus(accountId, productId)                          -> { status, requirements }
    },

    payments: {                             // Phase 2
      createOrder({ app, amount, currency, orderRef, splits, metadata }) -> { providerOrderId, checkout }
      verifyPayment(payload)  -> { paid, providerPaymentId }
      refund({ providerPaymentId, amount })
      transfer({ providerPaymentId, accountId, amount })
    },

    webhook: {
      verify(rawBody, headers) -> boolean
      parse(rawBody, headers)  -> { eventId, event, kind, ...normalized fields }
    }
  }
*/
const registry = { razorpay, phonepe, gpay };

export const getProvider = (name) => {
  const provider = registry[name];
  if (!provider) throw new HttpError(400, `Unknown provider "${name}"`);
  return provider;
};

// Resolves a provider for an app and checks the app may use it + capability.
export const resolveProvider = (app, name, capability) => {
  if (!app.providers.includes(name)) {
    throw new HttpError(403, `App ${app.appId} is not enabled for provider "${name}"`);
  }
  const provider = getProvider(name);
  if (!provider.capabilities[capability]) {
    throw new HttpError(501, `Provider "${name}" does not support ${capability} yet`);
  }
  return provider;
};
