// Tandai order sebagai sudah terkirim (dipanggil prosesor setelah email terkirim).
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export async function onRequest(context) {
  const { request, env } = context;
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
