create table accounts (
  id uuid primary key default gen_random_uuid(),
  login_id text not null,
  password_hash text not null,
  display_name text not null,
  role text not null,
  tenant_id uuid references tenants (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint accounts_login_uniq unique (login_id),
  constraint accounts_role_chk check (role in ('super_admin', 'manager', 'receptionist')),
  constraint accounts_scope_chk check (
    (role = 'super_admin' and tenant_id is null)
    or (role <> 'super_admin' and tenant_id is not null)
  )
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts (id) on delete cascade,
  token_hash text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint sessions_token_uniq unique (token_hash)
);

create index sessions_account_idx on sessions (account_id);
