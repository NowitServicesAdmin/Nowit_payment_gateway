// Phase 2 placeholder. Google Pay is usually reached through a PSP/aggregator
// rather than a standalone merchant API, so this may end up as a method on an
// existing provider instead of its own provider.
export default {
  name: "gpay",
  capabilities: { linkedAccounts: false, payments: false },
  linkedAccounts: null,
  webhook: null,
  payments: null,
};
