const { SUPABASE_URL, ANON_KEY, precioPara } = require("./_precios");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: corsHeaders, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers: corsHeaders, body: "Method not allowed" };
  }

  const { monthId, email, fullName, phone } = JSON.parse(event.body);

  if (!monthId || !email || !fullName) {
    return {
      statusCode: 400,
      headers: corsHeaders,
      body: JSON.stringify({ error: "Faltan campos requeridos" }),
    };
  }

  const price = await precioPara(monthId, email);
  if (!price) {
    return {
      statusCode: 400,
      headers: corsHeaders,
      body: JSON.stringify({ error: "Mes inválido" }),
    };
  }

  const preference = {
    items: [
      {
        title: "DEV SYSTEM ACADEMY - Mes " + monthId,
        quantity: 1,
        unit_price: price,
        currency_id: "MXN",
      },
    ],
    /* Sin bloque `payer`: si se fija payer.email, Mercado Pago exige que quien
       paga use ese correo exacto y rechaza a cualquier otro ("Intente nuevamente
       con el e-mail correcto"). Eso impide que un familiar pague por el alumno.
       La identidad del alumno viaja en external_reference, que es lo que el
       webhook usa para acreditar el pago. */
    back_urls: {
      success: "https://dev-system-academy.netlify.app/enrollment-success",
      failure: "https://dev-system-academy.netlify.app/checkout",
      pending: "https://dev-system-academy.netlify.app/enrollment-success",
    },
    auto_return: "approved",
    statement_descriptor: "DEV SYSTEM ACADEMY",
    // Solo tarjeta y saldo de Mercado Pago. Transferencia SPEI, efectivo y
    // cajero quedan excluidos porque esas pantallas muestran el nombre del
    // titular de la cuenta.
    payment_methods: {
      excluded_payment_types: [
        { id: "bank_transfer" },
        { id: "ticket" },
        { id: "atm" },
      ],
      installments: 12,
    },
    external_reference: "mes-" + monthId + "-" + email,
    notification_url: "https://dev-system-academy.netlify.app/.netlify/functions/mp-webhook",
    metadata: { month_id: monthId, email: email },
  };

  const response = await fetch(
    "https://api.mercadopago.com/checkout/preferences",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + process.env.MP_ACCESS_TOKEN,
      },
      body: JSON.stringify(preference),
    }
  );

  const data = await response.json();

  if (!response.ok) {
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({
        error: "Error al crear preferencia",
        details: data,
      }),
    };
  }

  return {
    statusCode: 200,
    headers: corsHeaders,
    body: JSON.stringify({
      preferenceId: data.id,
      initPoint: data.init_point,
      price: price,
    }),
  };
};