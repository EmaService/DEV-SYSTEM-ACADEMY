/* Tarea diaria (Netlify Scheduled Function).
   1) Mantiene viva la base de Supabase con una consulta trivial.
   2) Sincroniza el estado de las suscripciones activas con Mercado Pago.
   3) Vigencia de la beca por desempeño.
   4) Escribe un resumen legible en los logs. */

const { SUPABASE_URL, ANON_KEY } = require("./_precios");

function fechaBase(iso) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) return new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0);
}

function sumarMeses(fecha, n) {
  var d = new Date(fecha.getFullYear(), fecha.getMonth() + n, 1, 12, 0, 0);
  var ultimoDia = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(fecha.getDate(), ultimoDia));
  return d;
}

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
    becas_perdidas: 0,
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

  /* 3. Vigencia de la beca por desempeño.
     Se pierde si el alumno no pagó a tiempo y la fecha límite ya pasó.
     La recuperación es manual (SQL). */
  try {
    const alumnos = await sbGet(
      "/rest/v1/enrollments?status=eq.activo&exam_passed=eq.true&beca_activa=eq.true&select=email,full_name,created_at,updated_at,beca_vence_el"
    );
    if (Array.isArray(alumnos)) {
      for (const a of alumnos) {
        const email = String(a.email || "").toLowerCase();
        if (!email) continue;
        try {
          const pagos = (await sbGet(
            "/rest/v1/monthly_payments?email=eq." +
              encodeURIComponent(email) +
              "&select=month_id,created_at,payment_date,updated_at"
          )) || [];
          const meses = new Set();
          pagos.forEach(function (p) { const n = Number(p.month_id); if (n >= 1 && n <= 12) meses.add(n); });
          const monthsPaid = meses.size;
          if (monthsPaid === 0) continue;

          let primer = null;
          for (const p of pagos) {
            if (Number(p.month_id) === 1) { primer = p; break; }
          }
          if (!primer) primer = pagos[0];
          const raw = (primer && (primer.updated_at || primer.created_at || primer.payment_date)) || (a.updated_at || a.created_at);
          const baseDate = fechaBase(raw);
          const vencimiento = sumarMeses(baseDate, monthsPaid);

          let limite;
          if (a.beca_vence_el) {
            limite = new Date(String(a.beca_vence_el) + "T12:00:00");
          } else {
            limite = new Date(vencimiento.getTime() + 5 * 86400000);
          }

          const hoy = new Date();
          if (hoy > limite && monthsPaid < 12) {
            const ok = await sbPatch(
              "/rest/v1/enrollments?email=eq." + encodeURIComponent(email),
              { beca_activa: false, beca_perdida_el: hoy.toISOString(), updated_at: hoy.toISOString() }
            );
            if (ok) {
              resumen.becas_perdidas++;
              console.log(
                "[tareas-diarias] beca perdida: " +
                  email +
                  " (módulos pagados: " +
                  monthsPaid +
                  ", límite: " +
                  limite.toISOString().slice(0, 10) +
                  ")"
              );
            } else {
              resumen.errores++;
            }
          }
        } catch (err) {
          resumen.errores++;
          console.warn("[tareas-diarias] beca, error con " + email + ": " + (err && err.message));
        }
      }
    }
  } catch (err) {
    resumen.ok = false;
    console.warn("[tareas-diarias] beca, no se pudo consultar enrollments: " + (err && err.message));
  }

  /* 4. Resumen para el dueño. */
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
      " | becas perdidas=" +
      resumen.becas_perdidas +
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
