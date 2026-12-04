/* Crea una mensualidad automática (preapproval) en Mercado Pago.
   El precio NUNCA viene del cliente: es fijo y se decide aquí.
   Devuelve el init_point donde el alumno autoriza los cobros. */

const {
  SUPABASE_URL,
  ANON_KEY,
  PRECIO_PREFERENTE,
  obtenerExamPassed,
} = require("./_precios");

const SITE_URL = "https://dev-system-academy.netlify.app";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(statusCode, payload) {
  return {
    statusCode,
    headers: corsHeaders,
    body: JSON.stringify(payload),
  };
}

/* Suma meses respetando el fin de mes: 31 de enero + 1 mes = 28/29 de febrero. */
function addMonthsSafe(date, months) {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)
  ).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

async function sbFetch(path, options) {
  return fetch(SUPABASE_URL + path, {
    ...options,
    headers: {
      apikey: ANON_KEY,
      Authorization: "Bearer " + ANON_KEY,
      "Content-Type": "application/json",
      ...(options && options.headers ? options.headers : {}),
    },
  });
}

async function mesesPagados(email) {
  const res = await sbFetch(
    "/rest/v1/monthly_payments?email=eq." +
      encodeURIComponent(email) +
      "&status=eq.paid&select=month_id"
  );
  if (!res.ok) throw new Error("No se pudo consultar los pagos del alumno.");
  const data = await res.json();
  const meses = new Set();
  (Array.isArray(data) ? data : []).forEach(function (row) {
    const n = Number(row.month_id);
    if (n >= 1 && n <= 12) meses.add(n);
  });
  return meses.size;
}

async function suscripcionDe(email) {
  const res = await sbFetch(
    "/rest/v1/subscriptions?email=eq." +
      encodeURIComponent(email) +
      "&select=email,preapproval_id,status"
  );
  if (!res.ok) return null;
  const data = await res.json();
  return Array.isArray(data) && data.length ? data[0] : null;
}

async function guardarSuscripcion(payload) {
  const res = await sbFetch("/rest/v1/subscriptions", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(payload),
  });
  return res.ok;
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return json(405, { error: "Método no permitido." });
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch (_) {
    return json(400, { error: "No pudimos leer los datos enviados." });
  }

  const email = String(body.email || "").trim().toLowerCase();
  const fullName = String(body.fullName || "").trim();
  const payerEmailRaw = String(body.payerEmail || "").trim().toLowerCase();
  const payerEmail = payerEmailRaw || email;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { error: "Necesitamos un correo válido para la mensualidad." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail)) {
    return json(400, {
      error: "El correo de Mercado Pago no es válido. Revísalo o déjalo vacío para usar el de tu cuenta.",
    });
  }

  try {
    /* Solo la tarifa preferente usa mensualidad automática. */
    const examPassed = await obtenerExamPassed(email);
    if (!examPassed) {
      return json(400, {
        error:
          "Para activar la mensualidad automática de $7,000 MXN necesitas haber aprobado el examen de admisión.",
      });
    }

    const pagados = await mesesPagados(email);
    const cobrosTotales = 12 - pagados;
    if (cobrosTotales <= 0) {
      return json(400, {
        error: "Ya completaste las 12 mensualidades del programa. No hay cobros pendientes.",
      });
    }

    const existente = await suscripcionDe(email);
    if (existente && existente.status === "authorized") {
      return json(409, {
        error: "Ya tienes una mensualidad automática activa.",
        preapprovalId: existente.preapproval_id,
      });
    }

    /* Primera autorización en 2 minutos; el último cobro, (total - 1) meses después. */
    const startDate = new Date(Date.now() + 2 * 60 * 1000);
    const endDate = addMonthsSafe(startDate, cobrosTotales - 1);

    /* external_reference de MP no admite "@": se guarda una versión segura.
       La relación real se hace por preapproval_id. */
    const refSeguro = "sub-" + email.replace(/[^a-z0-9._-]/g, "_");

    const preapproval = {
      reason: "DEV SYSTEM ACADEMY - Colegiatura mensual",
      external_reference: refSeguro,
      payer_email: payerEmail,
      back_url: SITE_URL + "/enrollment-success",
      status: "pending",
      auto_recurring: {
        frequency: 1,
        frequency_type: "months",
        transaction_amount: PRECIO_PREFERENTE,
        currency_id: "MXN",
        start_date: startDate.toISOString(),
        end_date: endDate.toISOString(),
      },
    };

    const mpRes = await fetch("https://api.mercadopago.com/preapproval", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + process.env.MP_ACCESS_TOKEN,
      },
      body: JSON.stringify(preapproval),
    });

    const mpData = await mpRes.json().catch(function () { return {}; });

    if (!mpRes.ok) {
      console.error(
        "[create-subscription] MP rechazó la suscripción (" +
          mpRes.status +
          "): " +
          JSON.stringify(mpData).slice(0, 500)
      );
      return json(502, {
        error:
          "Mercado Pago no pudo crear la mensualidad automática. Intenta de nuevo en unos minutos.",
        detalle: mpData.message || mpData.error || null,
      });
    }

    const guardado = await guardarSuscripcion({
      email: email,
      preapproval_id: mpData.id,
      status: "pending",
      amount: PRECIO_PREFERENTE,
      cobros_totales: cobrosTotales,
      cobros_hechos: 0,
      failure_count: 0,
      updated_at: new Date().toISOString(),
    }).catch(function () { return false; });

    if (!guardado) {
      console.warn(
        "[create-subscription] preapproval " +
          mpData.id +
          " creado pero no se pudo guardar la fila local"
      );
    }

    console.log(
      "[create-subscription] email=" +
        email +
        " preapproval=" +
        mpData.id +
        " cobros=" +
        cobrosTotales
    );

    return json(200, {
      preapprovalId: mpData.id,
      initPoint: mpData.init_point,
      cobrosTotales: cobrosTotales,
      amount: PRECIO_PREFERENTE,
    });
  } catch (err) {
    console.error(
      "[create-subscription] error: " + (err && err.stack ? err.stack : err)
    );
    return json(502, {
      error: "No pudimos crear tu mensualidad automática. Intenta de nuevo.",
    });
  }
};
