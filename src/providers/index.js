import razorpay from "./razorpay/index.js";
import phonepe from "./phonepe/index.js";
import gpay from "./gpay/index.js";
import { HttpError } from "../utils/httpError.js";

/*
  PROVIDER CONTRACT (every provider exports this shape):

  {
    name,
    capabilities: { linkedAccounts, payments, subscriptions },   // booleans

    linkedAccounts: {
      createAccount({ appId, ownerRef, kyc, businessProfile }) -> accountId
      createStakeholder(accountId, kyc)                        -> stakeholderId
      createProduct(accountId)                                 -> { id, status }
      updateSettlement(accountId, productId, bank)             -> { status, requirements }
      getStatus(accountId, productId)                          -> { status, requirements }
    },

    payments: {
      checkout(payment)                                        -> payload for the app's frontend
      createOrder({ amount, currency, receipt, notes, splits })            -> { providerOrderId }
      createPaymentLink({ amount, currency, referenceId, description, customer, notes, link }) -> { providerLinkId, shortUrl }
      cancelPaymentLink(providerLinkId)
      verifyCheckoutSignature({ orderId, paymentId, signature }) -> boolean
      fetchPayment(providerPaymentId)                          -> normalized payment
      capturePayment(providerPaymentId, amount, currency)      -> normalized payment
      refund({ providerPaymentId, amount, notes, receipt, reverseTransfers }) -> { providerRefundId, status, amount }
      createTransfers({ providerPaymentId, currency, splits }) -> [{ id, recipient, amount, status }]
      listTransfers(providerPaymentId)                         -> [{ id, recipient, amount, status }]
    },

    subscriptions: {
      checkout(subscription), create({...}), fetch(id), cancel(id, atCycleEnd)
    },

    webhook: {
      verify(rawBody, headers) -> boolean
      parse(rawBody, headers)  -> { eventId, event, kind, notes, ...normalized fields }
        kinds: linked_account.status | payment.update | payment_link.update
               | refund.update | transfer.update | subscription.update | unhandled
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
