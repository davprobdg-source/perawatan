// Penerima notifikasi pembayaran DOKU untuk @perawatan (SIAP DI HARI H).
// POST: verifikasi signature (bila header SNAP tersedia), simpan order ke KV.
// GET: health check ringan. Semua notifikasi juga dicatat mentah (log:) 30 hari
// untuk diagnosis format payload Payment Link.
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function b64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

async function sha256b64(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return b64(new Uint8Array(buf));
}

async function hmacb64(key, msg) {
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return b64(new Uint8Array(sig));
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "GET") {
    return json({
      ok: true,
      service: "doku-notify",
      configured: !!(env.ORDERS_KV && env.DOKU_SECRET_KEY),
    });
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!env.ORDERS_KV) return json({ error: "kv_not_configured" }, 503);

  const raw = await request.text();
  const ts = new Date().toISOString();
  try {
    await env.ORDERS_KV.put(
      "log:" + ts + ":" + Math.random().toString(36).slice(2, 8),
      raw,
      { expirationTtl: 60 * 60 * 24 * 30 }
    );
  } catch (e) {}

  let body = {};
  try {
    body = JSON.parse(raw);
  } catch (e) {
    try {
      body = Object.fromEntries(new URLSearchParams(raw).entries());
    } catch (e2) {}
  }

  // Verifikasi signature gaya SNAP/Jokul bila header-nya ada.
  const clientId = request.headers.get("Client-Id");
  const requestId = request.headers.get("Request-Id");
  const reqTs = request.headers.get("Request-Timestamp");
  const signature = request.headers.get("Signature");
  let verified = false;
  if (clientId && requestId && reqTs && signature && env.DOKU_SECRET_KEY) {
    const digest = await sha256b64(raw);
    const target = new URL(request.url).pathname;
    const component =
      "Client-Id:" + clientId + "\n" +
      "Request-Id:" + requestId + "\n" +
      "Request-Timestamp:" + reqTs + "\n" +
      "Request-Target:" + target + "\n" +
      "Digest:" + digest;
    const expected = "HMACSHA256=" + (await hmacb64(env.DOKU_SECRET_KEY, component));
    verified = expected === signature;
  }

  const order = body.order || {};
  const trx = body.transaction || {};
  const cust = body.customer || {};
  const invoice =
    order.invoice_number || body.invoice_number || body.invoiceNumber || null;
  const status = (trx.status || body.transaction_status || body.status || "")
    .toString()
    .toUpperCase();
  const email = cust.email || body.customer_email || body.email || null;
  const name = cust.name || body.customer_name || body.name || null;
  const phone = cust.phone || body.customer_phone || body.phone || null;
  const amount = order.amount || body.amount || body.total_amount || null;

  if (invoice) {
    const rec = {
      invoice, status, email, name, phone, amount,
      verified, received_at: ts, delivered: false, raw,
    };
    await env.ORDERS_KV.put("order:" + invoice, JSON.stringify(rec));
  }
  return json({ status: "SUCCESS", verified, stored: !!invoice });
}
