/* Diagnóstico temporal: estado del preapproval y del payer en Mercado Pago. */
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

  let payer = null;
  if (data.payer_id) {
    const u = await fetch('https://api.mercadopago.com/users/' + data.payer_id, {
      headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
    });
    const ud = await u.json().catch(function () { return {}; });
    payer = { status: u.status, email: ud.email || null, nickname: ud.nickname || null, site_id: ud.site_id || null };
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: data.status,
      payer_email: data.payer_email || null,
      payer_id: data.payer_id || null,
      collector_id: data.collector_id || null,
      payer_user: payer,
      message: data.message || null,
    }, null, 2),
  };
};
