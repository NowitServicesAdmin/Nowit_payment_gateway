// Public shape of a Payment (API responses and callbacks). Never expose acc_ ids or internals.
export const toPaymentDto = (p) => ({
  id: String(p._id),
  provider: p.provider,
  kind: p.kind,
  orderRef: p.orderRef,
  status: p.status,
  amount: p.amount,
  currency: p.currency,
  amountRefunded: p.amountRefunded || 0,
  breakdown: p.breakdown
    ? {
        payerAmount: p.breakdown.payerAmount,
        receiverAmount: p.breakdown.receiverAmount,
        platformCharge: p.breakdown.platformCharge,
      }
    : null,
  description: p.description || null,
  customer: p.customer || null,
  providerOrderId: p.providerOrderId || null,
  providerPaymentId: p.providerPaymentId || null,
  providerLinkId: p.providerLinkId || null,
  shortUrl: p.shortUrl || null,
  linkStatus: p.linkStatus || null,
  subscriptionRef: p.subscriptionRef || null,
  method: p.method || null,
  splits: (p.splits || []).map((s) => ({
    ownerRef: s.ownerRef,
    amount: s.amount,
    status: s.status,
    transferId: s.transferId || null,
    error: s.error || null,
  })),
  metadata: p.metadata || {},
  failure: p.failure?.code || p.failure?.description ? { code: p.failure.code, description: p.failure.description } : null,
  capturedAt: p.capturedAt || null,
  lastError: p.lastError || null,
  updatedAt: p.updatedAt,
});