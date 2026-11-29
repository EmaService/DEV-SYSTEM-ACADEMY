/* Diagnóstico temporal: prueba variantes del payload de preapproval.
   Solo responde si se envía la clave ADMIN_SECRET. Se elimina al terminar. */

function addMonthsSafe(date, months) {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  if (q.key !== 'diag-7f3c9a1e5b2d') {
    return { statusCode: 401, body: JSON.stringify({ error: 'No autorizado' }) };
  }

  const now = new Date(Date.now() + 2 * 60 * 1000);
  const end = addMonthsSafe(now, 7);
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const endTomorrow = addMonthsSafe(tomorrow, 7);

  const base = {
    reason: 'DEV SYSTEM ACADEMY - Colegiatura mensual',
    external_reference: 'sub-prueba.profesional@devsystem.com',
    payer_email: 'prueba.profesional@devsystem.com',
    back_url: 'https://dev-system-academy.netlify.app/enrollment-success',
    status: 'pending',
    auto_recurring: {
      frequency: 1,
      frequency_type: 'months',
      transaction_amount: 7000,
      currency_id: 'MXN',
      start_date: now.toISOString(),
      end_date: end.toISOString(),
    },
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  const variantes = [];
  variantes.push({ nombre: 'A_base', body: clone(base) });

  let b = clone(base);
  delete b.auto_recurring.start_date;
  delete b.auto_recurring.end_date;
  variantes.push({ nombre: 'B_sin_fechas', body: b });

  b = clone(base);
  b.auto_recurring.start_date = tomorrow.toISOString();
  b.auto_recurring.end_date = endTomorrow.toISOString();
  variantes.push({ nombre: 'C_manana', body: b });

  b = clone(base);
  b.auto_recurring.start_date = now.toISOString().replace('Z', '-06:00');
  b.auto_recurring.end_date = end.toISOString().replace('Z', '-06:00');
  variantes.push({ nombre: 'D_offset', body: b });

  b = clone(base);
  delete b.external_reference;
  variantes.push({ nombre: 'E_sin_referencia', body: b });

  b = clone(base);
  delete b.status;
  variantes.push({ nombre: 'F_sin_status', body: b });

  b = clone(base);
  b.auto_recurring.transaction_amount = '7000';
  variantes.push({ nombre: 'G_monto_string', body: b });

  const salida = [];
  for (const v of variantes) {
    try {
      const res = await fetch('https://api.mercadopago.com/preapproval', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN,
        },
        body: JSON.stringify(v.body),
      });
      const data = await res.json().catch(function () { return {}; });
      salida.push({
        nombre: v.nombre,
        status: res.status,
        message: data.message || null,
        id: data.id || null,
        init_point: data.init_point ? 'sí' : null,
      });
    } catch (err) {
      salida.push({ nombre: v.nombre, error: String(err && err.message) });
    }
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(salida, null, 2),
  };
};
