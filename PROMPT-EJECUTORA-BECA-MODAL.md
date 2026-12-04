# PROMPT PARA IA EJECUTORA — Beca con vigencia y aviso de cobro en el portal

> Autocontenido. **Toca el precio que se cobra**: trabaja con cuidado y no rompas el cálculo server-side que ya funciona.

---

## CONTEXTO

DEV SYSTEM ACADEMY — escuela online de 12 módulos. Sitio estático HTML/CSS/JS en Netlify.

- **Ruta:** `C:\Users\USER\Desktop\BUSINESS\Paginas Web\DEV SYSTEMS ACADEMY`
- **Repo:** EmaService/DEV-SYSTEM-ACADEMY — branch `main`, push = auto-deploy
- **Supabase:** `https://nirgwrsorefkvveospzq.supabase.co` (anon key en `platform-config.js`, pública por diseño)

### Cómo funciona hoy el precio

`netlify/functions/_precios.js` decide el importe **del lado del servidor**:

- Si `enrollments.exam_passed === true` → **$7,000** (tarifa preferente, permanente)
- Si no → tabla escalonada: M1 $7,900 · M2 $9,100 · M3 $10,500 · M4 $11,900 · M5 $13,100 · M6 $14,500 · M7 $15,900 · M8 $17,100 · M9 $18,500 · M10 $19,900 · M11 $21,100 · M12 $21,900

Lo usan `create-preference.js` (pago único) y `create-subscription.js` (mensualidad automática).

### Qué falta

La tarifa preferente hoy es **permanente**: una vez que el alumno aprueba el examen, son $7,000 para siempre sin importar si paga a tiempo. El dueño quiere convertirla en una **beca con vigencia**: se conserva pagando dentro de la fecha, y se pierde si se pasa.

Y quiere que el alumno **lo vea al entrar al portal**, no enterarse por WhatsApp.

---

## PASO 0 — SQL que el dueño correrá en Supabase

Deja este bloque en un archivo `supabase-beca.sql` en la raíz del repo:

```sql
-- Vigencia de la beca por desempeño
alter table public.enrollments add column if not exists beca_activa   boolean not null default true;
alter table public.enrollments add column if not exists beca_vence_el date;
alter table public.enrollments add column if not exists beca_perdida_el timestamptz;

-- Días de gracia después del vencimiento del pago antes de perder la beca
-- (si beca_vence_el está vacío, se calcula con este margen)
comment on column public.enrollments.beca_activa is
  'Si es false, el alumno paga tarifa regular aunque haya aprobado el examen';
comment on column public.enrollments.beca_vence_el is
  'Fecha límite para pagar conservando la beca. Si está vacía se calcula: vencimiento del pago + 5 días';
```

---

## PASO 1 — El precio respeta la vigencia

En `netlify/functions/_precios.js`, la tarifa preferente ahora exige **dos** condiciones:

```
exam_passed === true  Y  beca_activa === true   →  $7,000
cualquier otro caso                              →  tabla escalonada
```

Donde se consulta `enrollments`, trae también `beca_activa`. Si el campo viniera `null` (registros viejos), trátalo como `true` — nadie pierde la beca por una migración.

**No cambies nada más del cálculo.** El precio se sigue decidiendo en el servidor y se sigue ignorando cualquier monto que mande el navegador.

---

## PASO 2 — La beca vence sola

En `netlify/functions/tareas-diarias.js` (ya existe, corre `@daily`), agrega un cuarto trabajo:

Para cada alumno con `status: 'activo'`, `exam_passed: true` y `beca_activa: true`:

1. Calcula la **fecha de vencimiento de su pago**: fecha del pago del módulo 1 + (módulos pagados) meses. Usa los helpers de fechas que ya existen en `portal.js` (`fechaBase`, `sumarMeses`) — replícalos en la función, no reimplementes la aritmética.
2. `limite = beca_vence_el` si está puesto; si no, `vencimiento + 5 días`.
3. Si **hoy > limite** y no ha pagado el módulo siguiente → `beca_activa = false`, `beca_perdida_el = now()`.
4. Registra en consola cada beca que se pierda, con correo y fecha: es lo que el dueño va a leer si alguien reclama.

**Importante:** la beca se recupera manualmente, no sola. Si el dueño quiere devolvérsela, pone `beca_activa = true` por SQL.

---

## PASO 3 — El aviso en el portal

Un modal que aparece al entrar, **solo si hay pago vencido**.

### Cuándo se muestra

- El alumno tiene un módulo pendiente de pago y la fecha ya venció
- **Una vez al día**: guarda en `localStorage` la fecha del último cierre (`devsystem_aviso_beca_{email}`) y no lo repitas el mismo día
- Si el alumno está al corriente, **no aparece nunca**

### Dos versiones según el estado de la beca

**A) La beca sigue viva** (`beca_activa: true`) — tono de retención:

```
┌──────────────────────────────────────────────┐
│  {Nombre}, queremos que termines el programa │
│                                              │
│  Vas con 91.5 de promedio y te faltan 8      │
│  módulos para titularte.                     │
│                                              │
│  ┌────────────────┐  ┌────────────────┐      │
│  │ BECA VIGENTE   │  │ TARIFA REGULAR │      │
│  │ $7,000         │  │ $13,100        │      │
│  │ pagando antes  │  │ a partir del   │      │
│  │ del 5 de dic   │  │ 5 de dic       │      │
│  └────────────────┘  └────────────────┘      │
│                                              │
│  Tu mensualidad lleva 17 días de atraso.     │
│  Pagando dentro de la fecha conservas        │
│  $6,100 y mantienes la beca en los           │
│  módulos que te faltan.                      │
│                                              │
│  [ Pagar y conservar mi beca ]               │
│  Recordármelo después                        │
└──────────────────────────────────────────────┘
```

**B) La beca ya se perdió** (`beca_activa: false`) — tono informativo, sin falsa urgencia:

```
  Tu beca por desempeño venció el {fecha}

  Tu mensualidad del Módulo 05 es de $13,100.
  Conservas el acceso a los módulos que ya pagaste.

  Si quieres revisar tu caso, escríbenos.

  [ Pagar $13,100 ]      Cerrar
```

En este caso **no** se muestra la cifra de $7,000 ni se sugiere que pueda recuperarla: sería ofrecer algo que el sistema ya no le va a dar.

### Datos que muestra

Todos salen de Supabase, **ninguno escrito a mano en el HTML**:

| Dato | De dónde |
|---|---|
| Nombre | `enrollments.full_name` |
| Promedio | media de `month_exams.score` de los aprobados |
| Módulos cursados | cuántos exámenes aprobados |
| Módulos restantes | `12 − cursados` |
| Unidades | filas de `lesson_progress` con `completed: true` |
| Días de atraso | hoy − vencimiento del pago |
| Importe con beca | `preferredPrice` de `platform-config.js` |
| Importe regular | `monthlyPricing[módulo]` |
| Fecha límite | `beca_vence_el`, o vencimiento + 5 días |

Si falta cualquiera de estos datos, **no inventes un valor**: omite esa línea del modal.

### Diseño

Sigue el lenguaje visual del portal: serif Source Serif 4 en el título y las cifras, Inter en el cuerpo, mono en fechas e importes, paleta institucional. La tarjeta de la beca usa `--gold` y la regular `--surface-2`, como en el estado de cuenta.

- Fondo oscurecido, tarjeta centrada, máximo 480px, con `border-radius: var(--r-xl)`
- Se cierra con la Escape, con el botón "Recordármelo después" y clicando fuera
- Accesible: `role="dialog"`, `aria-modal="true"`, foco atrapado dentro, foco inicial en el botón de pagar
- Mobile: ancho completo con 16px de margen, botones apilados

### Si lo cierra

El aviso **no desaparece**: queda como franja permanente en el tab Inicio con la versión corta (*"Tu mensualidad lleva 17 días de atraso. Conserva tu beca pagando antes del 5 de diciembre."* + botón). Esa franja ya existe para el adeudo — amplíala con la info de la beca en vez de crear otra.

### El botón de pagar

Lleva al tab Pagos con el módulo correcto ya seleccionado. **No dupliques la lógica de cobro**: reutiliza la que ya existe.

---

## REGLA QUE NO SE NEGOCIA

Este modal cobra dinero. Todo lo que diga tiene que ser **verdad verificable contra la base de datos**:

- La fecha límite es la que está guardada, no una calculada para apurar
- Los importes son los que el servidor va a cobrar de verdad
- Los días de atraso son los reales
- **Sin cuentas regresivas de horas, sin "últimas plazas", sin urgencia inventada**

Si el alumno pide su estado de cuenta, lo que vea debe coincidir exactamente con lo que dijo el modal. Lo que retiene a un alumno es sentirse visto, no sentirse apurado.

---

## REGLAS TÉCNICAS

- **Cero dependencias nuevas.** JS vanilla.
- Toda promesa con `.catch()`. **Si fallan los datos, el modal no se muestra** — mejor nada que un aviso con huecos.
- El HTML pone contenedores vacíos; el JS los llena.
- No toques `create-preference.js` ni `create-subscription.js` más allá de lo que herede de `_precios.js`.

## CÓMO PROBARLO

1. Con el alumno al corriente → el modal **no** aparece.
2. Poniendo `beca_vence_el` en el futuro y un pago vencido → aparece la versión A, con el promedio y las unidades reales.
3. Con `beca_activa: false` → aparece la versión B, sin mencionar los $7,000.
4. Cerrando el modal → no vuelve a salir ese día, y la franja queda en Inicio.
5. Con `beca_activa: false`, pedir una preferencia de pago → el servidor devuelve **$13,100**, no $7,000.
6. Volviendo a poner `beca_activa: true` → devuelve $7,000.

La prueba 5 es la importante: si el precio no sube, todo lo demás es decoración.

## COMMIT

Dos commits:
1. `feat: beca con vigencia (campos, precio y vencimiento diario)`
2. `feat: aviso de beca y adeudo en el portal`

## NO TOCAR

`lecciones-data.js` · `examenes-data.js` · `glosario-data.js` · `leccion.*` · `examen*.*` · `index.html` · `mp-webhook.js`

## REPORTE FINAL

Archivos tocados, resultado de las 6 pruebas (sobre todo la 5 y la 6), y si quedó algo pendiente de configurar.
