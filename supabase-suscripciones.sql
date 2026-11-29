-- DEV SYSTEM ACADEMY — Mensualidad automática (suscripciones de Mercado Pago)
--
-- Córrelo en: supabase.com/dashboard → tu proyecto → SQL Editor → New query
-- Es seguro correrlo más de una vez: no borra ni modifica nada existente.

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

-- Estados de `status`:
--   pending    → creada, el alumno aún no autoriza en Mercado Pago
--   authorized → activa y cobrando
--   paused     → pausada en Mercado Pago
--   cancelled  → cancelada por el alumno o por el comercio
--   finished   → completó sus cobros (llegó al módulo 12)

alter table public.subscriptions enable row level security;

drop policy if exists "subscriptions_all" on public.subscriptions;
create policy "subscriptions_all" on public.subscriptions
  for all to anon, authenticated using (true) with check (true);

create index if not exists subscriptions_status_idx
  on public.subscriptions (status);

create index if not exists subscriptions_next_charge_idx
  on public.subscriptions (next_charge_at);
