/*
  End-to-end smoke test: fake Razorpay API + fake app callback receiver + real Mongo.
    MONGO_URI=mongodb://127.0.0.1:27017/gw_test node test/e2e.js
  Never run against a real Razorpay key or a real database.
*/
import http from "http";
import assert from "assert/strict";
import { createHmac } from "crypto";

const MONGO = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/gw_test";
if (!/test/.test(MONGO)) throw new Error("Refusing to run: MONGO_URI must contain 'test'");

// ---- fake Razorpay -------------------------------------------------------
const rzpState = { orders: [], payments: {}, transfers: {}, calls: [] };
let seq = 0;
const readJson = (req) =>
  new Promise((r) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => r(b ? JSON.parse(b) : {}));
  });
const fakeRzp = http.createServer(async (req, res) => {
  const body = await readJson(req);
  const url = req.url.split("?")[0];
  rzpState.calls.push(`${req.method} ${url}`);
  const send = (o, code = 200) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(o));
  };
  let m;
  if (req.method === "POST" && url === "/v1/orders") {
    const o = { id: `order_${++seq}`, amount: body.amount, currency: body.currency, notes: body.notes, transfers: body.transfers };
    rzpState.orders.push(o);
    return send(o);
  }
  if (req.method === "POST" && url === "/v1/payment_links") return send({ id: `plink_${++seq}`, short_url: `https://rzp.io/i/${seq}`, ...body });
  if ((m = url.match(/^\/v1\/payments\/(\w+)$/)) && req.method === "GET") return rzpState.payments[m[1]] ? send(rzpState.payments[m[1]]) : send({ error: { description: "not found" } }, 404);
  if ((m = url.match(/^\/v1\/payments\/(\w+)\/capture$/))) {
    rzpState.payments[m[1]].status = "captured";
    rzpState.payments[m[1]].captured = true;
    return send(rzpState.payments[m[1]]);
  }
  if ((m = url.match(/^\/v1\/payments\/(\w+)\/refund$/))) return send({ id: `rfnd_${++seq}`, payment_id: m[1], amount: body.amount, status: "pending", notes: body.notes });
  if ((m = url.match(/^\/v1\/payments\/(\w+)\/transfers$/))) {
    if (req.method === "GET") return send({ items: rzpState.transfers[m[1]] || [] });
    const items = body.transfers.map((t) => ({ id: `trf_${++seq}`, recipient: t.account, amount: t.amount, status: "created", source: m[1] }));
    rzpState.transfers[m[1]] = (rzpState.transfers[m[1]] || []).concat(items);
    return send({ items });
  }
  if (req.method === "POST" && url === "/v1/subscriptions") return send({ id: `sub_${++seq}`, plan_id: body.plan_id, status: "created", short_url: "https://rzp.io/s", paid_count: 0, total_count: body.total_count, notes: body.notes });
  if ((m = url.match(/^\/v1\/subscriptions\/(\w+)\/cancel$/))) return send({ id: m[1], plan_id: "plan_x", status: "cancelled", paid_count: 1 });
  send({ error: { description: `fake: no route ${req.method} ${url}` } }, 404);
});
await new Promise((r) => fakeRzp.listen(0, r));

// ---- fake app callback receiver ------------------------------------------
const received = [];
let receiverCallbackSecret = "cbsecret";
const fakeApp = http.createServer(async (req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const ts = req.headers["x-gateway-timestamp"];
    const ok = createHmac("sha256", receiverCallbackSecret).update(`${ts}.${raw}`).digest("hex") === req.headers["x-gateway-signature"];
    received.push({ ok, event: JSON.parse(raw) });
    res.writeHead(200).end("ok");
  });
});
await new Promise((r) => fakeApp.listen(0, r));

// ---- env, then import the gateway ----------------------------------------
Object.assign(process.env, {
  MONGO_URI: MONGO,
  RAZORPAY_KEY: "rzp_test_key",
  RAZORPAY_SECRET: "rzp_test_secret",
  RAZORPAY_WEBHOOK_SECRETS: "whsec1,whsec2",
  RAZORPAY_BASE_URL: `http://127.0.0.1:${fakeRzp.address().port}`,
  NODE_ENV: "test",
});
const mongoose = (await import("mongoose")).default;
const { connectDb } = await import("../src/config/db.js");
const { default: app } = await import("../src/app.js");
const { default: App } = await import("../src/models/App.js");
const { default: LinkedAccount } = await import("../src/models/LinkedAccount.js");
const { default: Payment } = await import("../src/models/Payment.js");
const { default: Refund } = await import("../src/models/Refund.js");
const { default: CallbackDelivery } = await import("../src/models/CallbackDelivery.js");
const { sha256 } = await import("../src/utils/crypto.js");
const { startCallbackWorker, stopCallbackWorker } = await import("../src/modules/callbacks/callback.worker.js");

await connectDb();
await mongoose.connection.dropDatabase();
await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).syncIndexes()));

await App.create({
  appId: "PET_PRO",
  name: "WonPet",
  apiKeyHash: sha256("k"),
  callbackUrl: `http://127.0.0.1:${fakeApp.address().port}/cb`,
  callbackSecret: receiverCallbackSecret,
  defaultBusinessProfile: { category: "c", subcategory: "s" },
});
await LinkedAccount.create({ appId: "PET_PRO", ownerRef: "doc1", provider: "razorpay", accountId: "acc_doc1", status: "activated" });
await LinkedAccount.create({ appId: "PET_PRO", ownerRef: "doc2", provider: "razorpay", accountId: "acc_doc2", status: "under_review" });

const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", "x-app-id": "PET_PRO", "x-api-key": "k" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
let evtSeq = 0;
const webhook = async (event, payload, { secret = "whsec1", eventId } = {}) => {
  const raw = JSON.stringify({ event, payload });
  const r = await fetch(`${base}/webhooks/razorpay`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": createHmac("sha256", secret).update(raw).digest("hex"), "x-razorpay-event-id": eventId || `evt_${++evtSeq}` },
    body: raw,
  });
  return r.status;
};
const cbTypes = async (filter = {}) => (await CallbackDelivery.find(filter).sort({ createdAt: 1 })).map((d) => d.type);
let passed = 0;
const ok = (name) => console.log("  ok -", name) || passed++;

// ===== 1. order with split, idempotency =====================================
let r = await api("POST", "/v1/payments", { orderRef: "cp1", amount: 50000, splits: [{ ownerRef: "doc1", amount: 40000 }], notes: { consultation_payment_id: "cp1" } });
assert.equal(r.status, 200, JSON.stringify(r.body));
const pay1 = r.body;
assert.equal(pay1.status, "created");
assert.equal(pay1.checkout.keyId, "rzp_test_key");
assert.match(pay1.checkout.orderId, /^order_/);
assert.equal(rzpState.orders[0].transfers[0].account, "acc_doc1");
assert.equal(rzpState.orders[0].notes.app, "PET_PRO");
assert.equal(rzpState.orders[0].notes.gw_ref, pay1.id);
assert.equal(rzpState.orders[0].notes.consultation_payment_id, "cp1");
ok("create order stamps notes + inline Route transfer");

r = await api("POST", "/v1/payments", { orderRef: "cp1", amount: 50000, splits: [{ ownerRef: "doc1", amount: 40000 }] });
assert.equal(r.body.id, pay1.id);
assert.equal(r.body.checkout.orderId, pay1.checkout.orderId);
assert.equal(rzpState.orders.length, 1);
ok("same orderRef returns the same order (idempotent)");

r = await api("POST", "/v1/payments", { orderRef: "cp1", amount: 60000 });
assert.equal(r.status, 409);
ok("same key with different amount -> 409");

r = await api("POST", "/v1/payments", { orderRef: "cp-bad", amount: 1000, splits: [{ ownerRef: "doc2", amount: 500 }] });
assert.equal(r.status, 422);
r = await api("POST", "/v1/payments", { orderRef: "cp-bad2", amount: 1000, splits: [{ ownerRef: "doc1", amount: 5000 }] });
assert.equal(r.status, 400);
ok("split to non-activated account / split > amount rejected");

// ===== 2. webhook: signature, captured + order.paid -> ONE callback =========
const capturedEntity = (extra = {}) => ({ id: "pay_1", order_id: pay1.checkout.orderId, amount: 50000, currency: "INR", status: "captured", captured: true, method: "upi", amount_refunded: 0, notes: { app: "PET_PRO", gw_ref: pay1.id }, created_at: 1700000000, ...extra });
assert.equal(await webhook("payment.captured", { payment: { entity: capturedEntity() } }, { secret: "wrong" }), 400);
ok("bad webhook signature -> 400");

assert.equal(await webhook("payment.captured", { payment: { entity: capturedEntity() } }, { secret: "whsec2" }), 200);
assert.equal(await webhook("order.paid", { payment: { entity: capturedEntity() }, order: { entity: { id: pay1.checkout.orderId } } }), 200);
assert.equal(await webhook("payment.captured", { payment: { entity: capturedEntity() } }, { eventId: "evt_same" }), 200);
assert.equal(await webhook("payment.captured", { payment: { entity: capturedEntity() } }, { eventId: "evt_same" }), 200);
let p = await Payment.findById(pay1.id);
assert.equal(p.status, "captured");
assert.equal(p.providerPaymentId, "pay_1");
assert.equal(p.method, "upi");
assert.deepEqual((await cbTypes({ type: "payment.captured" })).length, 1);
ok("payment.captured x2 + order.paid + redelivery -> captured once, one callback (either secret accepted)");

// failed after captured must not regress
await webhook("payment.failed", { payment: { entity: capturedEntity({ id: "pay_x", status: "failed", captured: false, error_code: "BAD_REQUEST_ERROR" }) } });
p = await Payment.findById(pay1.id);
assert.equal(p.status, "captured");
ok("late payment.failed does not regress a captured payment");

// transfer.processed
assert.equal(await webhook("transfer.processed", { transfer: { entity: { id: "trf_900", source: "pay_1", recipient: "acc_doc1", amount: 40000, status: "processed", notes: {} } } }), 200);
p = await Payment.findById(pay1.id);
assert.equal(p.splits[0].transferId, "trf_900");
assert.equal(p.splits[0].status, "processed");
assert.ok((await cbTypes()).includes("transfer.processed"));
ok("transfer.processed updates the split + callback");

// ===== 3. refund ============================================================
r = await api("POST", `/v1/payments/${pay1.id}/refunds`, { idempotencyKey: "rf-1", amount: 10000, reason: "test" });
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.refund.status, "pending");
const rf = await Refund.findOne({ paymentId: pay1.id });
assert.ok(rf.providerRefundId);
r = await api("POST", `/v1/payments/${pay1.id}/refunds`, { idempotencyKey: "rf-1", amount: 10000 });
assert.equal(await Refund.countDocuments({ paymentId: pay1.id }), 1);
ok("refund is idempotent per idempotencyKey");

r = await api("POST", `/v1/payments/${pay1.id}/refunds`, { idempotencyKey: "rf-2", amount: 45000 });
assert.equal(r.status, 422);
ok("refund above refundable amount -> 422");

const refundEntity = { id: rf.providerRefundId, payment_id: "pay_1", amount: 10000, status: "processed", notes: { app: "PET_PRO", gw_ref: pay1.id, refund_ref: String(rf._id) } };
assert.equal(await webhook("refund.processed", { refund: { entity: refundEntity }, payment: { entity: capturedEntity({ amount_refunded: 10000, refund_status: "partial" }) } }), 200);
p = await Payment.findById(pay1.id);
assert.equal(p.status, "partially_refunded");
assert.equal(p.amountRefunded, 10000);
assert.ok((await cbTypes()).includes("refund.processed"));
ok("refund.processed -> partially_refunded + amountRefunded + callback");

// ===== 4. payment link: post-capture transfers ==============================
r = await api("POST", "/v1/payments", { kind: "payment_link", orderRef: "cp2", amount: 30000, customer: { name: "A", email: "a@x.com", contact: "9999999999" }, splits: [{ ownerRef: "doc1", amount: 25000 }] });
assert.equal(r.status, 200, JSON.stringify(r.body));
const pay2 = r.body;
assert.match(pay2.checkout.shortUrl, /^https:\/\/rzp\.io/);
const link2 = (await Payment.findById(pay2.id)).providerLinkId;
assert.ok(link2);
assert.equal(await webhook("payment.captured", { payment: { entity: { id: "pay_2", order_id: "order_link", amount: 30000, currency: "INR", status: "captured", captured: true, method: "card", notes: { app: "PET_PRO", gw_ref: pay2.id }, created_at: 1700000001 } } }), 200);
p = await Payment.findById(pay2.id);
assert.equal(p.status, "captured");
assert.ok(p.splits[0].transferId, "transfer created after capture");
assert.equal(rzpState.transfers.pay_2.length, 1);
// webhook redelivery under a new event id must not create a second transfer
await webhook("payment_link.paid", { payment_link: { entity: { id: link2, status: "paid", notes: { app: "PET_PRO", gw_ref: pay2.id } } }, payment: { entity: { id: "pay_2", order_id: "order_link", amount: 30000, currency: "INR", status: "captured", captured: true, method: "card", notes: { app: "PET_PRO", gw_ref: pay2.id } } } });
assert.equal(rzpState.transfers.pay_2.length, 1);
assert.equal((await cbTypes({ type: "payment.captured" })).length, 2);
ok("payment link: capture -> transfers created once; payment_link.paid does not duplicate the callback");

// ===== 5. verify (checkout path, manual capture) ============================
r = await api("POST", "/v1/payments", { orderRef: "cp3", amount: 20000 });
const pay3 = r.body;
rzpState.payments.pay_3 = { id: "pay_3", order_id: pay3.checkout.orderId, amount: 20000, currency: "INR", status: "authorized", method: "card", notes: [] };
const goodSig = createHmac("sha256", "rzp_test_secret").update(`${pay3.checkout.orderId}|pay_3`).digest("hex");
r = await api("POST", `/v1/payments/${pay3.id}/verify`, { providerPaymentId: "pay_3", signature: "deadbeef" });
assert.equal(r.status, 400);
r = await api("POST", `/v1/payments/${pay3.id}/verify`, { providerPaymentId: "pay_3", signature: goodSig });
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.status, "captured");
ok("verify: bad signature 400; good signature -> authorized -> captured via capture API");

// ===== 6. legacy passthrough ================================================
assert.equal(await webhook("payment.captured", { payment: { entity: { id: "pay_legacy", order_id: "order_old", amount: 700, currency: "INR", status: "captured", method: "upi", notes: { app: "PET_PRO", consultation_payment_id: "CP-OLD" } } } }), 200);
assert.equal(await webhook("order.paid", { payment: { entity: { id: "pay_legacy", order_id: "order_old", amount: 700, currency: "INR", status: "captured", method: "upi", notes: { app: "PET_PRO", consultation_payment_id: "CP-OLD" } } } }), 200);
const legacy = await CallbackDelivery.find({ "payload.data.legacy": true });
assert.equal(legacy.length, 1);
assert.equal(legacy[0].payload.data.notes.consultation_payment_id, "CP-OLD");
assert.equal(await webhook("payment.captured", { payment: { entity: { id: "pay_other", order_id: "o", amount: 1, currency: "INR", status: "captured", notes: { app: "SOME_OTHER_UNREGISTERED_APP" } } } }), 200);
assert.equal(await webhook("payment.captured", { payment: { entity: { id: "pay_none", order_id: "o", amount: 1, currency: "INR", status: "captured", notes: [] } } }), 200);
assert.equal(await CallbackDelivery.countDocuments({ "payload.data.legacy": true }), 1);
ok("payments made outside the gateway are forwarded once to notes.app; unknown/no app ignored (200)");

// ===== 7. subscriptions =====================================================
r = await api("POST", "/v1/subscriptions", { subscriptionRef: "sub-A", ownerRef: "u1", planId: "plan_1", totalCount: 12 });
assert.equal(r.status, 200, JSON.stringify(r.body));
const sub = r.body;
assert.match(sub.providerSubscriptionId, /^sub_/);
r = await api("POST", "/v1/subscriptions", { subscriptionRef: "sub-A", ownerRef: "u1", planId: "plan_1", totalCount: 12 });
assert.equal(r.body.id, sub.id);
assert.equal(rzpState.calls.filter((c) => c === "POST /v1/subscriptions").length, 1);
const subEntity = (extra) => ({ id: sub.providerSubscriptionId, plan_id: "plan_1", status: "active", paid_count: 1, total_count: 12, notes: { app: "PET_PRO", gw_ref: sub.id }, ...extra });
await webhook("subscription.activated", { subscription: { entity: subEntity() } });
await webhook("subscription.charged", { subscription: { entity: subEntity() }, payment: { entity: { id: "pay_s1", order_id: "order_s1", amount: 9900, currency: "INR", status: "captured", method: "card", notes: [] } } });
await webhook("subscription.charged", { subscription: { entity: subEntity() }, payment: { entity: { id: "pay_s1", order_id: "order_s1", amount: 9900, currency: "INR", status: "captured", method: "card", notes: [] } } });
const charge = await Payment.findOne({ providerPaymentId: "pay_s1" });
assert.equal(charge.kind, "subscription_charge");
assert.equal(charge.status, "captured");
assert.equal((await CallbackDelivery.find({ type: "subscription.charged" })).length, 1);
assert.ok((await cbTypes()).includes("subscription.status_changed"));
await webhook("subscription.cancelled", { subscription: { entity: subEntity({ status: "cancelled" }) } });
const cancelled = (await CallbackDelivery.find({ type: "subscription.status_changed" })).map((d) => d.payload.data.status);
assert.deepEqual(cancelled, ["active", "cancelled"]);
ok("subscription: create idempotent; charged -> Payment + one callback; status changes forwarded");

// ===== 8. linked account events still work ==================================
await webhook("product.route.under_review", { product: { entity: { id: "acc_prod_x", account_id: "acc_doc2", activation_status: "under_review" } } });
await webhook("product.route.activated", { product: { entity: { id: "acc_prod_x", account_id: "acc_doc2", activation_status: "activated" } } });
assert.equal((await LinkedAccount.findOne({ ownerRef: "doc2" })).status, "activated");
assert.ok((await cbTypes()).includes("linked_account.status_changed"));
ok("linked account status webhooks unchanged (activated + callback)");

// ===== 9. outbox delivery with signature ====================================
startCallbackWorker();
for (let i = 0; i < 40 && received.length < 5; i++) await new Promise((r) => setTimeout(r, 500));
stopCallbackWorker();
assert.ok(received.length >= 5, `delivered ${received.length}`);
assert.ok(received.every((x) => x.ok), "all callbacks carry a valid HMAC signature");
ok(`outbox delivered ${received.length}+ signed callbacks to the app`);

console.log(`\nALL ${passed} CHECKS PASSED`);
server.close(); fakeRzp.close(); fakeApp.close();
await mongoose.disconnect();
process.exit(0);
