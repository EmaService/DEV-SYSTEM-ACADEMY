/* Diagnóstico temporal: estado del preapproval en Mercado Pago. */
const { SUPABASE_URL, ANON_KEY } = require("./_precios");

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  if (q.key !== 'diag-9c1f4e7a2b') {
    return { statusCode: 401, body: JSON.stringify({ error: 'No autorizado' }) };
  }
  const id = q.id;
  if (!id) return { statusCode: 400, body: JSON.stringify({ error: 'Falta id' }) };

  const res = await fetch('https://api.mercadopago.com/preapproval/' + encodeURIComponent(id), {
    headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
  });
  const data = await res.json().catch(function () { return {}; });
  const out = {
    status_http: res.status,
    id: data.id,
    status: data.status,
    payer_email: data.payer_email,
    payer_id: data.payer_id,
    collector_id: data.collector_id,
    external_reference: data.external_reference,
    reason: data.reason,
    amount: data.auto_recurring && data.auto_recurring.transaction_amount,
    start_date: data.auto_recurring && data.auto_recurring.start_date,
    end_date: data.auto_recurring && data.auto_recurring.end_date,
    message: data.message,
  };
  return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out, null, 2) };
};
