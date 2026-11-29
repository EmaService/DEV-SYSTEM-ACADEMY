# PROMPT PARA IA EJECUTORA — Mensualidad automática (suscripciones de Mercado Pago)

> Autocontenido. **Toca el cobro de dinero real**: trabaja con cuidado, no rompas el flujo de pago único que ya funciona, y prueba todo antes de pushear.

---

## CONTEXTO

DEV SYSTEM ACADEMY — escuela online de 12 módulos, colegiatura de $7,000 MXN mensuales.

- **Ruta:** `C:\Users\USER\Desktop\BUSINESS\Paginas Web\DEV SYSTEMS ACADEMY`
- **Repo:** EmaService/DEV-SYSTEM-ACADEMY — branch `main`, push = auto-deploy
- **Sitio:** https://dev-system-academy.netlify.app
- **Supabase:** `https://nirgwrsorefkvveospzq.supabase.co` (anon key en `platform-config.js`, es pública por diseño)
- **Variables de entorno en Netlify:** `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `ADMIN_SECRET`, `DEEPSEEK_API_KEY`

### Cómo funciona hoy el cobro

1. El alumno elige el módulo en el portal → `payment.js` llama a `netlify/functions/create-preference.js`
2. Esa función **decide el precio del lado del servidor** y crea una preferencia de Checkout Pro con `external_reference: "mes-{monthId}-{email}"`
3. Desde el commit `e491f18`, la preferencia **excluye** transferencia SPEI, efectivo y cajero: solo tarjeta y saldo de Mercado Pago
4. El alumno paga → `netlify/functions/mp-webhook.js` recibe el aviso, verifica el pago contra la API, y registra en `monthly_payments`
5. Cada pago registrado desbloquea un módulo

**Este flujo de pago único se conserva tal cual.** Lo nuevo convive con él.

---

## EL MODELO DE NEGOCIO

El alumno puede elegir entre dos formas de pagar:

| Opción | Cómo funciona |
|---|---|
| **Mensualidad automática** (preseleccionada) | Autoriza una vez y Mercado Pago le cobra $7,000 cada mes hasta completar el módulo 12 |
| Pago único | Paga un módulo, y el siguiente mes vuelve a pagar a mano |

**Cuántos cobros:** siempre `12 − (módulos ya pagados)`. Para el alumno actual, que lleva 4 pagados, son **8 cobros**: el inmediato (módulo 5) y 7 recurrentes hasta el módulo 12. La suscripción **se detiene sola** al llegar al 12.

**Precio fijo: $7,000 MXN.** No hay tabla escalonada en suscripciones.

**Regla ética y legal que no se negocia:** el alumno debe entender que está autorizando cobros recurrentes. La opción va preseleccionada y presentada como la recomendada, pero **nunca disfrazada de pago único**. El texto dice claramente "cada mes" y "puedes cancelar cuando quieras". Mercado Pago además muestra su propia pantalla de autorización, que no se puede ocultar.

---

## PASO 0 — SQL que el dueño correrá en Supabase

Deja este bloque en un archivo `supabase-suscripciones.sql` en la raíz del repo:

```sql
create table if not exists public.subscriptions (
  email            text primary key,
  preapproval_id   text unique not null,
  status           text not null default 'pending',
  amount           numeric not null,
  cobros_totales   int not null,
  cobros_hechos    int not null default 0,
  next_charge_at   timestamptz,
  last_charge_at   timestamptz,
  last_failure_at  timestamptz,
  failure_count    int not null default 0,
  cancelled_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

alter table public.subscriptions enable row level security;
drop policy if exists "subscriptions_all" on public.subscriptions;
create policy "subscriptions_all" on public.subscriptions
  for all to anon, authenticated using (true) with check (true);

create index if not exists subscriptions_status_idx on public.subscriptions (status);
create index if not exists subscriptions_next_charge_idx on public.subscriptions (next_charge_at);
```

Estados posibles de `status`: `pending` · `authorized` · `paused` · `cancelled` · `finished`.

---

## PASO 1 — `netlify/functions/create-subscription.js` (ARCHIVO NUEVO)

Crea la suscripción en Mercado Pago usando la [API de preapproval](https://www.mercadopago.com.mx/developers/es/reference/online-payments/subscriptions/create-preapproval/post).

### Entrada
`POST` con `{ email, fullName }`. **Ignora cualquier monto que venga del cliente.**

### Lógica

1. Consulta Supabase: cuántos módulos tiene pagados ese correo en `monthly_payments`.
2. `cobrosTotales = 12 - pagados`. Si es ≤ 0, responde 400: ya terminó el programa.
3. Verifica que no tenga ya una suscripción `authorized` — si la tiene, responde 409 con el `preapproval_id` existente.
4. Precio: **7000 fijo**. Reutiliza `_precios.js` solo para validar que el alumno califica a la tarifa preferente (`exam_passed`); si no calificara, responde 400 indicando que debe aprobar el examen de admisión.
5. Crea el preapproval:

```js
POST https://api.mercadopago.com/preapproval
Authorization: Bearer ${MP_ACCESS_TOKEN}

{
  reason: "DEV SYSTEM ACADEMY — Colegiatura mensual",
  external_reference: "sub-" + email,
  payer_email: email,
  back_url: "https://dev-system-academy.netlify.app/enrollment-success?sub=1",
  status: "pending",
  auto_recurring: {
    frequency: 1,
    frequency_type: "months",
    transaction_amount: 7000,
    currency_id: "MXN",
    start_date: <ahora en ISO>,
    end_date: <ahora + (cobrosTotales - 1) meses, en ISO>
  }
}
```

El `end_date` es lo que hace que se detenga sola. Calcúlalo con una función que maneje el borde de fin de mes (si hoy es 31, el mes siguiente es 28/30).

6. Guarda en `subscriptions` con `status: 'pending'`, `cobros_totales`, `amount: 7000`.
7. Devuelve `{ preapprovalId, initPoint, cobrosTotales, amount }`. El `init_point` de la respuesta de MP es la URL donde el alumno autoriza.

**Responde siempre con mensajes de error legibles en español**, porque el frontend los va a mostrar tal cual.

---

## PASO 2 — Ampliar `netlify/functions/mp-webhook.js`

Hoy maneja `type: "payment"`. Agrega dos tipos más **sin tocar la lógica existente**:

### 2.1 `subscription_preapproval`

Cambios de estado de la suscripción. Consulta el detalle:
```
GET https://api.mercadopago.com/preapproval/{id}
```

Mapea el `status` de MP a tu tabla:
- `authorized` → `status: 'authorized'`. Registra `next_charge_at` del campo que devuelva MP.
- `paused` → `status: 'paused'`
- `cancelled` → `status: 'cancelled'`, `cancelled_at: now()`

### 2.2 `subscription_authorized_payment`

Cada cobro recurrente. Consulta:
```
GET https://api.mercadopago.com/authorized_payments/{id}
```

- Si el cobro fue **aprobado**:
  1. Calcula el siguiente módulo: `max(month_id) de monthly_payments + 1`
  2. Upsert en `monthly_payments` con `source: "mp_subscription"` y la fecha del cobro
  3. Incrementa `cobros_hechos`, actualiza `last_charge_at` y `next_charge_at`, pon `failure_count: 0`
  4. Si `cobros_hechos >= cobros_totales`, marca `status: 'finished'`
  5. Registra el evento en `payment_events` (idempotencia: si el id ya existe, responde 200 sin reprocesar)
- Si el cobro **falló o fue rechazado**:
  1. Incrementa `failure_count`, registra `last_failure_at`
  2. **No bloquees el acceso todavía.** Mercado Pago [reintenta hasta 4 veces en una ventana de 10 días](https://www.mercadopago.com.mx/developers/es/docs/subscriptions/integration-configuration/subscription-no-associated-plan/authorized-payments)
  3. Registra el evento para que el dueño lo vea

**Conserva todo lo que ya existe:** verificación de firma HMAC, respuesta 200 siempre, idempotencia, y los logs legibles en consola.

---

## PASO 3 — `netlify/functions/cancel-subscription.js` (ARCHIVO NUEVO)

`POST` con `{ email }`. Debe exigir que el alumno tenga sesión válida: recibe también el token de Supabase y verifica que el correo del token coincida con el del cuerpo. **Nadie puede cancelar la suscripción de otro.**

```
PUT https://api.mercadopago.com/preapproval/{preapproval_id}
{ "status": "cancelled" }
```

Actualiza `subscriptions` a `cancelled` con `cancelled_at`. Responde con un mensaje claro: *"Tu mensualidad automática quedó cancelada. Conservas el acceso a los módulos que ya pagaste."*

---

## PASO 4 — Checkout con las dos opciones

En el tab **Pagos** del portal (`portal.html` / `portal.js`), antes del botón de pago, muestra el selector:

```
┌─────────────────────────────────────────────────┐
│ ●  Mensualidad automática        RECOMENDADO    │  ← preseleccionada
│    $7,000 MXN cada mes · 8 pagos restantes      │
│    Se cobra solo, sin que estés pendiente       │
│    de la fecha. Cancelas cuando quieras.        │
└─────────────────────────────────────────────────┘

○  Pagar solo este módulo
   $7,000 MXN · tendrás que renovar cada mes
```

Detalles visuales:
- La automática: tarjeta con `border-color: var(--accent)`, fondo `--surface-2`, etiqueta `RECOMENDADO` en `.label` con fondo `--accent-dim`. **Radio marcado por defecto.**
- La manual: más discreta, borde `--line`, fondo transparente, texto en `--text-2`.
- El número de pagos restantes es dinámico: `12 − pagados`.
- Botón primario: **"Activar mi mensualidad"** si está la automática, **"Pagar $7,000 MXN"** si está la manual.
- Debajo del botón, en `.small` y `--muted`: *"Al activar la mensualidad autorizas 8 cobros de $7,000 MXN. Puedes cancelarla en cualquier momento desde este portal."* El número de cobros, dinámico.

**El texto NUNCA debe ocultar que es recurrente.** Es requisito legal y además Mercado Pago muestra su propia pantalla de autorización.

Si el alumno ya tiene suscripción activa, en vez del selector muestra el **estado** (Paso 5).

---

## PASO 5 — Estado de la suscripción en el portal

Cuando `subscriptions.status === 'authorized'`, el tab Pagos muestra una tarjeta de estado en lugar del selector:

| Dato | Ejemplo |
|---|---|
| Situación | `Mensualidad automática activa` con punto verde |
| Importe | `$7,000.00 MXN` en mono |
| Próximo cobro | `16 de diciembre de 2026` |
| Avance | `3 de 8 cobros realizados` con barra delgada |

Debajo, un botón de texto discreto pero **visible y legible**: **"Cancelar mensualidad automática"**. Al pulsarlo, pide confirmación nativa explicando que conserva el acceso a lo ya pagado, y llama a `cancel-subscription`.

**Si hay cobro fallido** (`failure_count > 0` y `status` sigue `authorized`): franja ámbar con *"No pudimos procesar tu último cobro. Mercado Pago lo reintentará en los próximos días. Revisa que tu tarjeta tenga fondos y esté vigente."*

**Aviso de cobro próximo:** si faltan 3 días o menos para `next_charge_at`, muestra en el tab Inicio una franja informativa: *"Tu próximo cobro de $7,000 MXN es el {fecha}."* Sin alarma, solo informativa.

---

## PASO 6 — `netlify/functions/tareas-diarias.js` (ARCHIVO NUEVO, programada)

Función programada que corre una vez al día:

```js
export const config = { schedule: "@daily" };
```

Hace tres cosas:

1. **Mantiene viva la base de datos.** Una consulta trivial a Supabase (`select count(*) from enrollments`). El proyecto gratuito de Supabase se pausa tras días sin actividad y ya le pasó tres veces al dueño, dejando la escuela caída. Esto solo lo resuelve.
2. **Sincroniza suscripciones.** Para cada una con `status: 'authorized'`, consulta su estado en MP y actualiza `next_charge_at` y `status` si cambiaron. Así el portal nunca muestra datos viejos aunque se pierda un webhook.
3. **Registra un resumen en consola**: cuántas suscripciones activas, cuántos cobros fallidos pendientes, cuántas terminadas. Es lo que el dueño va a leer si algo se ve raro.

**Sobre los avisos por correo:** el dueño los quiere, pero mandar correo a los alumnos requiere un dominio propio verificado (hoy el sitio vive en `netlify.app`). Por ahora **el aviso vive en el portal** (Paso 5). Deja en el código un comentario `// TODO: enviar correo de aviso cuando haya dominio propio verificado` en el punto donde iría, para que sea fácil de activar después.

---

## REGLAS TÉCNICAS

- **Cero dependencias nuevas.** `fetch` nativo y `crypto` de Node.
- Secretos solo desde `process.env`.
- Toda promesa con `.catch()` que deje un estado visible.
- El HTML pone contenedores vacíos; el JS los llena. **Nunca datos escritos a mano en el HTML.**
- Las funciones responden en menos de 10 segundos (límite de Netlify).
- **No toques el flujo de pago único.** Debe seguir funcionando exactamente igual para quien elija esa opción.

## CÓMO PROBARLO (hazlo tú antes de pushear)

1. `GET` a `create-subscription` sin cuerpo → error legible, no un 500 pelón.
2. Crea una suscripción de prueba con el correo del dueño y abre el `init_point`: debe mostrar la pantalla de autorización de MP con $7,000 mensuales. **No la autorices.**
3. Simula los dos tipos de webhook con `curl` usando IDs reales de la cuenta y verifica que no dupliquen registros al correrlos dos veces.
4. Prueba `cancel-subscription` con un correo que no coincida con el token → debe responder 403.
5. En el portal, verifica que el selector salga con la automática preseleccionada y el conteo correcto de pagos restantes.
6. Invoca la función programada manualmente y confirma que la consulta a Supabase responde.

## COMMIT

Trabaja en dos commits:
1. `feat: suscripciones de Mercado Pago (crear, webhook, cancelar)` — las funciones
2. `feat: selector de mensualidad automática y estado en el portal` — la interfaz

## NO TOCAR

`lecciones-data.js` · `examenes-data.js` · `glosario-data.js` · `leccion.*` · `examen*.*` · `index.html` · `cloud-state.js` (salvo para agregar las funciones de lectura de `subscriptions`) · `create-preference.js` (el pago único se conserva intacto)

## REPORTE FINAL

Archivos creados y modificados, resultado de las 6 pruebas, y si quedó algo pendiente de configurar (variables de entorno, SQL por correr, dominio para correos).
