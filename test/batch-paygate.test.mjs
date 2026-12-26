import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.mjs";
import { encodeB64Json, issueApiKey } from "../src/paygate.mjs";

test("POST /audit/batch returns 402 with x402 v2 PAYMENT-REQUIRED when unpaid", async () => {
  const req = new Request("https://shipcheck.test/audit/batch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ snapshots: [{ repo: "org/a", files: { "package.json": '{"name":"a","version":"1.0.0"}' } }] }),
  });
  const res = await worker.fetch(req, {});
  assert.equal(res.status, 402);
  assert.ok(res.headers.get("PAYMENT-REQUIRED"));
});

test("POST /audit/batch succeeds with valid x402 verify + settle", async () => {
  const mockFetch = async (url) => {
    if (url.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer: "0xBuyer" }), { status: 200 });
    if (url.endsWith("/settle")) return new Response(JSON.stringify({ success: true, transaction: "0xtx" }), { status: 200 });
    return new Response("not found", { status: 404 });
  };
  const sig = encodeB64Json({ x402Version: 2, scheme: "exact", network: "eip155:84532", payload: { sig: "0x1" } });
  const req = new Request("https://shipcheck.test/audit/batch", {
    method: "POST",
    headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": sig },
    body: JSON.stringify({ snapshots: [{ repo: "org/a", files: { "package.json": '{"name":"a","version":"1.0.0"}' } }] }),
  });
  const res = await worker.fetch(req, { X402_FACILITATOR_URL: "https://fac.test" }, null, mockFetch);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Rail"), "x402");
  assert.ok(res.headers.get("PAYMENT-RESPONSE"));
  const data = await res.json();
  assert.equal(data.count, 1);
});

test("POST /audit/batch succeeds with Stripe-backed signed Bearer API key", async () => {
  const secret = "test-signing-secret";
  const key = await issueApiKey({ secret, customerId: "cus_ship_1", tier: "pro" });
  const req = new Request("https://shipcheck.test/audit/batch", {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ snapshots: [{ repo: "org/b", files: { "pyproject.toml": "[project]\nname='b'\nversion='0.1.0'" } }] }),
  });
  const res = await worker.fetch(req, { API_KEY_SECRET: secret });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Rail"), "stripe-api-key");
  const data = await res.json();
  assert.equal(data.payer, "cus_ship_1");
});
