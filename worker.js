// Worker @perawatan (perawatan.web.id)
// - Rute /api/doku/* : endpoint delivery otomatis SIAP DI HARI H (notifikasi
//   pembayaran DOKU -> antrian order di KV -> prosesor mengirim produk via email).
// - Semua rute lain   : aset statis situs (env.ASSETS).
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

// ---- POST/GET /api/doku/notify — penerima notifikasi pembayaran DOKU ----
async function handleNotify(request, env) {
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

// ---- GET /api/doku/orders — order lunas belum terkirim (khusus prosesor) ----
const PAID = ["SUCCESS", "PAID", "SETTLED", "COMPLETED"];

async function handleOrders(request, env) {
  if (!env.ORDERS_KV || !env.PROCESSOR_TOKEN)
    return json({ error: "not_configured" }, 503);
  if (request.headers.get("X-Processor-Token") !== env.PROCESSOR_TOKEN)
    return json({ error: "unauthorized" }, 401);

  const out = [];
  let cursor;
  do {
    const list = await env.ORDERS_KV.list({ prefix: "order:", cursor });
    for (const k of list.keys) {
      const v = await env.ORDERS_KV.get(k.name);
      if (!v) continue;
      let rec;
      try { rec = JSON.parse(v); } catch (e) { continue; }
      if (rec.delivered) continue;
      if (!PAID.includes((rec.status || "").toUpperCase())) continue;
      const { raw, ...safe } = rec;
      out.push(safe);
    }
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);
  return json({ orders: out });
}

// ---- POST /api/doku/ack — tandai order sudah terkirim ----
async function handleAck(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!env.ORDERS_KV || !env.PROCESSOR_TOKEN)
    return json({ error: "not_configured" }, 503);
  if (request.headers.get("X-Processor-Token") !== env.PROCESSOR_TOKEN)
    return json({ error: "unauthorized" }, 401);

  let body = {};
  try { body = await request.json(); } catch (e) {}
  const invoice = body.invoice;
  if (!invoice) return json({ error: "invoice_required" }, 400);
  const key = "order:" + invoice;
  const v = await env.ORDERS_KV.get(key);
  if (!v) return json({ error: "not_found" }, 404);
  const rec = JSON.parse(v);
  rec.delivered = true;
  rec.delivered_at = new Date().toISOString();
  if (body.order_code) rec.order_code = body.order_code;
  await env.ORDERS_KV.put(key, JSON.stringify(rec));
  return json({ ok: true, invoice });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/doku/notify") return handleNotify(request, env);
    if (url.pathname === "/api/doku/orders") return handleOrders(request, env);
    if (url.pathname === "/api/doku/ack") return handleAck(request, env);
    return env.ASSETS.fetch(request);
  },
};
