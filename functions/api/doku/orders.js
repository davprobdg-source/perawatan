// Daftar order lunas yang belum terkirim — hanya untuk prosesor delivery
// (header X-Processor-Token wajib cocok dengan env PROCESSOR_TOKEN).
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PAID = ["SUCCESS", "PAID", "SETTLED", "COMPLETED"];

export async function onRequest(context) {
  const { request, env } = context;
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
