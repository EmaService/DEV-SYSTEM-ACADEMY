-- DEV SYSTEM ACADEMY — Vigencia de la beca por desempeño
-- Correlo en: supabase.com/dashboard → tu proyecto → SQL Editor → New query
-- Es seguro correrlo más de una vez: no borra ni modifica nada existente.

alter table public.enrollments add column if not exists beca_activa   boolean not null default true;
alter table public.enrollments add column if not exists beca_vence_el date;
alter table public.enrollments add column if not exists beca_perdida_el timestamptz;

comment on column public.enrollments.beca_activa is
  'Si es false, el alumno paga tarifa regular aunque haya aprobado el examen';
comment on column public.enrollments.beca_vence_el is
  'Fecha límite para pagar conservando la beca. Si está vacía se calcula: vencimiento del pago + 5 días';
