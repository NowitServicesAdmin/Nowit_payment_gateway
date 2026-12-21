// Razorpay entity -> gateway-neutral shape. Used by API calls and by webhooks.

// Razorpay sends `notes: []` when empty and `{...}` otherwise.
export const cleanNotes = (n) => (n && !Array.isArray(n) && typeof n === "object" ? n : {});

const toDate = (unix) => (unix ? new Date(unix * 1000) : undefined);

export const normalizePayment = (e) => {
  if (!e) return null;
  let status = e.status; // created | authorized | captured | refunded | failed
  if (e.refund_status === "full" || status === "refunded") status = "refunded";
  else if (e.refund_status === "partial" || (e.amount_refunded > 0 && e.amount_refunded < e.amount)) {
    status = "partially_refunded";
  }
  return {
    providerPaymentId: e.id,
    providerOrderId: e.order_id || null,
    invoiceId: e.invoice_id || null,
    amount: e.amount,
    currency: e.currency,
    status,
    method: e.method || null,
    amountRefunded: e.amount_refunded || 0,
    notes: cleanNotes(e.notes),
    errorCode: e.error_code || null,
    errorDescription: e.error_description || null,
    capturedAt: e.captured ? toDate(e.created_at) : undefined,
  };
};

export const normalizeSubscription = (e) => {
  if (!e) return null;
  return {
    providerSubscriptionId: e.id,
    planId: e.plan_id,
    status: e.status,
    paidCount: e.paid_count ?? 0,
    totalCount: e.total_count,
    quantity: e.quantity,
    shortUrl: e.short_url,
    currentStart: toDate(e.current_start),
    currentEnd: toDate(e.current_end),
    chargeAt: toDate(e.charge_at),
    notes: cleanNotes(e.notes),
  };
};

export const normalizeRefund = (e) => {
  if (!e) return null;
  return {
    providerRefundId: e.id,
    providerPaymentId: e.payment_id,
    amount: e.amount,
    status: e.status, // pending | processed | failed
    notes: cleanNotes(e.notes),
  };
};

export const normalizeTransfer = (e) => {
  if (!e) return null;
  return {
    id: e.id,
    source: e.source, // pay_xxx
    recipient: e.recipient, // acc_xxx
    amount: e.amount,
    status: e.status, // created | processed | failed | reversed ...
    notes: cleanNotes(e.notes),
  };
};

export const normalizeLink = (e) => {
  if (!e) return null;
  return {
    providerLinkId: e.id,
    status: e.status,
    shortUrl: e.short_url,
    amount: e.amount,
    amountPaid: e.amount_paid,
    notes: cleanNotes(e.notes),
  };
};
