create table if not exists public.epic_service_auth (
  id boolean primary key default true check (id = true),
  account_id text not null,
  credentials text not null,
  access_expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.epic_service_auth enable row level security;
revoke all on public.epic_service_auth from anon, authenticated;
grant all on public.epic_service_auth to service_role;
