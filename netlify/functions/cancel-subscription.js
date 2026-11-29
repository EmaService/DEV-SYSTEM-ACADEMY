/* Cancela la mensualidad automática del alumno autenticado.
   Exige el token de sesión de Supabase y comprueba que el correo del token
   coincida con el del cuerpo: nadie cancela la suscripción de otro. */

const { SUPABASE_URL, ANON_KEY } = require("./_precios");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(statusCode, payload) {
  return { statusCode, headers: corsHeaders, body: JSON.stringify(payload) };
}

function bearer(event) {
  const h = event.headers || {};
  const raw = h.authorization || h.Authorization || "";
  return String(raw).replace(/^Bearer\s+/i, "").trim();
}

async function usuarioDelToken(token) {
  if (!token) return null;
  const res = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: {
      apikey: ANON_KEY,
      Authorization: "Bearer " + token,
    },
  });
  if (!res.ok) return null;
  const user = await res.json().catch(function () { return null; });
  return user && user.email ? user : null;
}

async function suscripcionDe(email) {
  const res = await fetch(
    SUPABASE_URL +
      "/rest/v1/subscriptions?email=eq." +
      encodeURIComponent(email) +
      "&select=email,preapproval_id,status",
    {
      headers: { apikey: ANON_KEY, Authorization: "Bearer " + ANON_KEY },
    }
  );
  if (!res.ok) return null;
  const data = await res.json();
  return Array.isArray(data) && data.length ? data[0] : null;
}

async function marcarCancelada(email) {
  const res = await fetch(
    SUPABASE_URL +
      "/rest/v1/subscriptions?email=eq." +
      encodeURIComponent(email),
    {
      method: "PATCH",
      headers: {
        apikey: ANON_KEY,
        Authorization: "Bearer " + ANON_KEY,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
    }
  );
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
  if (!email) return json(400, { error: "Falta el correo." });

  const token = bearer(event);
  if (!token) {
    return json(401, { error: "Tu sesión expiró. Vuelve a iniciar sesión." });
  }

  const user = await usuarioDelToken(token).catch(function () { return null; });
  if (!user) {
    return json(401, { error: "Tu sesión no es válida. Vuelve a iniciar sesión." });
  }
  if (String(user.email).toLowerCase() !== email) {
    return json(403, {
      error: "No puedes cancelar la mensualidad de otra persona.",
    });
  }

  try {
    const sub = await suscripcionDe(email);
    if (!sub) {
      return json(404, {
        error: "No encontramos una mensualidad automática en tu cuenta.",
      });
    }

    if (sub.status === "cancelled" || sub.status === "finished") {
      return json(200, {
        ok: true,
        message:
          "Tu mensualidad automática ya está cancelada. Conservas el acceso a los módulos que ya pagaste.",
      });
    }

    const mpRes = await fetch(
      "https://api.mercadopago.com/preapproval/" +
        encodeURIComponent(sub.preapproval_id),
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + process.env.MP_ACCESS_TOKEN,
        },
        body: JSON.stringify({ status: "cancelled" }),
      }
    );

    if (!mpRes.ok) {
      const detalle = await mpRes.text().catch(function () { return ""; });
      console.error(
        "[cancel-subscription] MP rechazó la cancelación (" +
          mpRes.status +
          "): " +
          detalle.slice(0, 400)
      );
      return json(502, {
        error:
          "Mercado Pago no pudo cancelar la mensualidad en este momento. Intenta de nuevo en unos minutos.",
      });
    }

    await marcarCancelada(email).catch(function () { return false; });

    console.log(
      "[cancel-subscription] email=" + email + " preapproval=" + sub.preapproval_id
    );

    return json(200, {
      ok: true,
      message:
        "Tu mensualidad automática quedó cancelada. Conservas el acceso a los módulos que ya pagaste.",
    });
  } catch (err) {
    console.error(
      "[cancel-subscription] error: " + (err && err.stack ? err.stack : err)
    );
    return json(502, {
      error: "No pudimos cancelar la mensualidad. Intenta de nuevo.",
    });
  }
};
