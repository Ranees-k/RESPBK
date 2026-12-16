alter table tenants add column if not exists setup jsonb not null default '{}'::jsonb;
