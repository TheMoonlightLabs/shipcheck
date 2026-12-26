/**
 * Zero-dependency dual-rail payment gate for ShipCheck Worker:
 *   1) x402 v2 (HTTP 402 USDC on Base Sepolia / Base Mainnet)
 *   2) Owner-ready Stripe-backed HMAC-SHA256 Bearer API key (`pgk_...`)
 */

const USDC_ASSETS = {
  "eip155:8453": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "eip155:84532": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};

const DEFAULT_FACILITATOR = "https://x402.org/facilitator";
const DEFAULT_PAY_TO = "0x000000000000000000000000000000000000dEaD";

export function encodeB64Json(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function decodeB64Json(b64) {
  const bin = atob(b64.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function hmacHex(secret, msg) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function issueApiKey({ secret, customerId, tier = "pro", expiresAtMs }) {
  const payload = { sub: customerId, tier, exp: expiresAtMs || Date.now() + 30 * 86400_000 };
  const encoded = btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const sig = await hmacHex(secret, encoded);
  return `pgk_${encoded}.${sig}`;
}

export async function verifyApiKey(authHeader, secret, nowMs = Date.now()) {
  if (!authHeader || !authHeader.startsWith("Bearer pgk_") || !secret) {
    return { valid: false, reason: "Missing or unconfigured API key" };
  }
  const token = authHeader.slice("Bearer pgk_".length).trim();
  const dot = token.indexOf(".");
  if (dot === -1) return { valid: false, reason: "Malformed token" };
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = await hmacHex(secret, encoded);
  if (!timingSafeEq(sig, expected)) return { valid: false, reason: "Invalid signature" };
  try {
    const payload = JSON.parse(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")));
    if (payload.exp && nowMs > payload.exp) return { valid: false, reason: "Expired" };
    return { valid: true, customerId: payload.sub, tier: payload.tier };
  } catch {
    return { valid: false, reason: "Corrupt payload" };
  }
}

export function buildX402Requirements({ resource, payTo = DEFAULT_PAY_TO, priceUsd = 0.01, network = "eip155:84532" }) {
  const requirement = {
    scheme: "exact",
    network,
    maxAmountRequired: String(Math.round(Number(priceUsd) * 1_000_000)),
    resource,
    description: "ShipCheck batch release-readiness audit ($0.01 USDC)",
    mimeType: "application/json",
    payTo,
    maxTimeoutSeconds: 60,
    asset: USDC_ASSETS[network] || USDC_ASSETS["eip155:84532"],
    extra: { name: "USDC", version: "2" },
  };
  const paymentRequired = { x402Version: 2, accepts: [requirement], error: "Payment Required" };
  return { paymentRequired, requirement, headerValue: encodeB64Json(paymentRequired) };
}

export async function authorizePaidRequest(request, env = {}, fetchImpl = fetch) {
  const auth = request.headers.get("authorization");
  if (auth && auth.startsWith("Bearer pgk_")) {
    const check = await verifyApiKey(auth, env.API_KEY_SECRET);
    if (!check.valid) return { ok: false, status: 401, body: { error: "Invalid API key", reason: check.reason }, headers: {} };
    return { ok: true, rail: "stripe-api-key", payer: check.customerId, tier: check.tier };
  }

  const network = env.X402_NETWORK || "eip155:84532";
  const payTo = env.X402_PAY_TO || DEFAULT_PAY_TO;
  const facilitator = (env.X402_FACILITATOR_URL || DEFAULT_FACILITATOR).replace(/\/+$/, "");
  const { paymentRequired, requirement, headerValue } = buildX402Requirements({
    resource: request.url,
    payTo,
    priceUsd: Number(env.X402_BATCH_PRICE_USD || 0.01),
    network,
  });

  const rawSig = request.headers.get("payment-signature") || request.headers.get("x-payment");
  if (!rawSig) {
    return {
      ok: false,
      status: 402,
      headers: { "PAYMENT-REQUIRED": headerValue },
      body: { error: "Payment Required", message: "Pay via x402 v2 (USDC on Base) or provide a Stripe-backed Bearer pgk_... API key.", x402: paymentRequired },
    };
  }

  let paymentPayload;
  try {
    paymentPayload = decodeB64Json(rawSig);
  } catch (err) {
    return { ok: false, status: 402, headers: { "PAYMENT-REQUIRED": headerValue }, body: { error: "Invalid PAYMENT-SIGNATURE header", reason: err.message, x402: paymentRequired } };
  }

  const fHeaders = { "content-type": "application/json", accept: "application/json" };
  if (env.X402_FACILITATOR_API_KEY) fHeaders.authorization = `Bearer ${env.X402_FACILITATOR_API_KEY}`;

  const verifyRes = await fetchImpl(`${facilitator}/verify`, {
    method: "POST",
    headers: fHeaders,
    body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: requirement }),
  });
  const verifyData = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok || !verifyData.isValid) {
    return { ok: false, status: 402, headers: { "PAYMENT-REQUIRED": headerValue }, body: { error: "x402 verification failed", reason: verifyData.invalidReason || `HTTP ${verifyRes.status}`, x402: paymentRequired } };
  }

  return {
    ok: true,
    rail: "x402",
    payer: verifyData.payer || null,
    settle: async () => {
      const sRes = await fetchImpl(`${facilitator}/settle`, {
        method: "POST",
        headers: fHeaders,
        body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: requirement }),
      });
      const sData = await sRes.json().catch(() => ({}));
      return { ok: sRes.ok && sData.success !== false, header: encodeB64Json(sData), raw: sData };
    },
  };
}
