/* Tarea diaria (Netlify Scheduled Function).
   1) Mantiene viva la base de Supabase con una consulta trivial.
   2) Sincroniza el estado de las suscripciones activas con Mercado Pago.
   3) Escribe un resumen legible en los logs. */

const { SUPABASE_URL, ANON_KEY } = require("./_precios");

exports.config = { schedule: "@daily" };

async function sbGet(path) {
  const res = await fetch(SUPABASE_URL + path, {
    headers: { apikey: ANON_KEY, Authorization: "Bearer " + ANON_KEY },
  });
  if (!res.ok) return null;
  return res.json().catch(function () { return null; });
}

async function sbPatch(path, payload) {
  const res = await fetch(SUPABASE_URL + path, {
    method: "PATCH",
    headers: {
      apikey: ANON_KEY,
      Authorization: "Bearer " + ANON_KEY,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(payload),
  });
  return res.ok;
}

exports.handler = async () => {
  const resumen = {
    ok: true,
    ping: false,
    revisadas: 0,
    actualizadas: 0,
    activas: 0,
    con_fallo: 0,
    terminadas: 0,
    errores: 0,
  };

  /* 1. Consulta trivial: evita que Supabase pause el proyecto por inactividad. */
  try {
    const ping = await fetch(
      SUPABASE_URL + "/rest/v1/enrollments?select=email&limit=1",
      { headers: { apikey: ANON_KEY, Authorization: "Bearer " + ANON_KEY } }
    );
    resumen.ping = ping.ok;
  } catch (err) {
    resumen.ok = false;
    console.warn("[tareas-diarias] ping a Supabase falló: " + (err && err.message));
  }

  /* 2. Sincronizar suscripciones activas. */
  let subs = [];
  try {
    subs = (await sbGet("/rest/v1/subscriptions?select=*")) || [];
  } catch (err) {
    resumen.ok = false;
    console.warn("[tareas-diarias] no se pudieron leer las suscripciones: " + (err && err.message));
  }

  for (const sub of subs) {
    if (!sub || !sub.preapproval_id) continue;

    if (sub.status === "authorized") {
      resumen.activas++;
      if (Number(sub.failure_count || 0) > 0) resumen.con_fallo++;
    }
    if (sub.status === "finished") resumen.terminadas++;

    if (sub.status !== "authorized" && sub.status !== "paused") continue;

    resumen.revisadas++;
    try {
      const mpRes = await fetch(
        "https://api.mercadopago.com/preapproval/" +
          encodeURIComponent(sub.preapproval_id),
        { headers: { Authorization: "Bearer " + process.env.MP_ACCESS_TOKEN } }
      );
      if (!mpRes.ok) {
        resumen.errores++;
        console.warn(
          "[tareas-diarias] preapproval " +
            sub.preapproval_id +
            " no consultable (" +
            mpRes.status +
            ")"
        );
        continue;
      }
      const pre = await mpRes.json().catch(function () { return null; });
      if (!pre) continue;

      const mapa = {
        authorized: "authorized",
        paused: "paused",
        cancelled: "cancelled",
        pending: "pending",
        finished: "finished",
      };
      const nuevo = mapa[pre.status] || sub.status;
      const proximo = pre.next_payment_date || null;

      const patch = {};
      if (nuevo !== sub.status) patch.status = nuevo;
      if (proximo && proximo !== sub.next_charge_at) patch.next_charge_at = proximo;
      if (nuevo === "cancelled" && !sub.cancelled_at) {
        patch.cancelled_at = new Date().toISOString();
      }

      if (Object.keys(patch).length) {
        patch.updated_at = new Date().toISOString();
        const ok = await sbPatch(
          "/rest/v1/subscriptions?preapproval_id=eq." +
            encodeURIComponent(sub.preapproval_id),
          patch
        ).catch(function () { return false; });
        if (ok) {
          resumen.actualizadas++;
          console.log(
            "[tareas-diarias] " +
              sub.email +
              " " +
              sub.status +
              " → " +
              nuevo +
              (patch.next_charge_at ? " (próximo " + patch.next_charge_at + ")" : "")
          );
        } else {
          resumen.errores++;
        }
      }
    } catch (err) {
      resumen.errores++;
      console.warn(
        "[tareas-diarias] error con " + sub.preapproval_id + ": " + (err && err.message)
      );
    }
  }

  /* 3. Resumen para el dueño. */
  console.log(
    "[tareas-diarias] ping=" +
      (resumen.ping ? "ok" : "falló") +
      " | activas=" +
      resumen.activas +
      " | con cobro fallido=" +
      resumen.con_fallo +
      " | terminadas=" +
      resumen.terminadas +
      " | revisadas=" +
      resumen.revisadas +
      " | actualizadas=" +
      resumen.actualizadas +
      " | errores=" +
      resumen.errores
  );

  /* TODO: enviar correo de aviso cuando haya dominio propio verificado.
     Aquí iría el envío al alumno con cobro fallido (failure_count > 0). */

  return {
    statusCode: 200,
    body: JSON.stringify(resumen),
  };
};
