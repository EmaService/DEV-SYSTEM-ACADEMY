/* Limpieza temporal: cancela los preapprovals de prueba creados durante la verificación. */
const IDS = [
  '9393cbd511c541da9fc688888c1fcedb',
  '7c1404bed42b48e888c2816c33c4ff8b',
];

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  if (q.key !== 'clean-4b8e2f7a91') {
    return { statusCode: 401, body: JSON.stringify({ error: 'No autorizado' }) };
  }
  const out = [];
  for (const id of IDS) {
    const res = await fetch('https://api.mercadopago.com/preapproval/' + id, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN,
      },
      body: JSON.stringify({ status: 'cancelled' }),
    });
    const txt = await res.text();
    out.push({ id, status: res.status, body: txt.slice(0, 200) });
  }
  return { statusCode: 200, body: JSON.stringify(out) };
};
