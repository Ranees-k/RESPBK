create table tenants (
  id uuid primary key default gen_random_uuid(),
  owner_sub text not null,
  stage text not null,
  name text not null,
  slug text not null,
  industry text not null,
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now(),
  constraint tenants_industry_chk check (industry in ('clinic', 'hotel', 'gym', 'salon', 'other')),
  constraint tenants_stage_chk check (stage in ('production', 'preview')),
  constraint tenants_owner_slug_uniq unique (owner_sub, stage, slug)
);

create index tenants_owner_idx on tenants (owner_sub, stage);

create table viewer_seeds (
  owner_sub text not null,
  stage text not null,
  seeded_at timestamptz,
  primary key (owner_sub, stage)
);

create table users (
  id uuid primary key default gen_random_uuid(),
  owner_sub text not null,
  stage text not null,
  display_name text not null,
  email text not null,
  created_at timestamptz not null default now(),
  constraint users_owner_uniq unique (owner_sub, stage)
);

create table tenant_members (
  tenant_id uuid not null references tenants (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  role text not null,
  primary key (tenant_id, user_id),
  constraint tenant_members_role_chk check (role in ('owner', 'admin', 'manager', 'receptionist', 'staff'))
);

create table business_profiles (
  tenant_id uuid primary key references tenants (id) on delete cascade,
  legal_name text not null,
  description text not null,
  phone text not null,
  email text not null,
  address text not null,
  city text not null,
  location_notes text not null default '',
  hours jsonb not null,
  policies text not null,
  currency text not null default 'INR'
);

create table customers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  name text not null,
  phone text not null default '',
  email text not null default '',
  customer_type text not null default '',
  status text not null default 'active',
  tags jsonb not null default '[]'::jsonb,
  notes text not null default '',
  registered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint customers_status_chk check (status in ('active', 'inactive'))
);

create index customers_tenant_idx on customers (tenant_id, name);

create table staff (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  name text not null,
  role text not null,
  title text not null default '',
  email text not null default '',
  phone text not null default '',
  status text not null default 'active',
  created_at timestamptz not null default now(),
  constraint staff_role_chk check (role in ('owner', 'admin', 'manager', 'receptionist', 'staff')),
  constraint staff_status_chk check (status in ('active', 'inactive'))
);

create index staff_tenant_idx on staff (tenant_id);

create table services (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  name text not null,
  description text not null default '',
  duration_min int not null,
  price_cents int not null,
  category text not null default '',
  active boolean not null default true
);

create index services_tenant_idx on services (tenant_id);

create table resources (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  staff_id uuid references staff (id) on delete set null,
  name text not null,
  kind text not null,
  capacity int not null default 1,
  meta jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  constraint resources_capacity_chk check (capacity > 0)
);

create index resources_tenant_idx on resources (tenant_id);

create table service_resources (
  service_id uuid not null references services (id) on delete cascade,
  resource_id uuid not null references resources (id) on delete cascade,
  primary key (service_id, resource_id)
);

create table doctor_profiles (
  resource_id uuid primary key references resources (id) on delete cascade,
  specialty text not null,
  registration_no text not null default ''
);

create table hotel_rooms (
  resource_id uuid primary key references resources (id) on delete cascade,
  room_number text not null,
  category text not null,
  floor int not null default 1,
  beds int not null default 1
);

create table gym_memberships (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  customer_id uuid not null references customers (id) on delete cascade,
  plan_name text not null,
  status text not null,
  starts_on date not null,
  ends_on date,
  price_cents int not null,
  constraint gym_memberships_status_chk check (status in ('active', 'expired', 'paused'))
);

create index gym_memberships_tenant_idx on gym_memberships (tenant_id);

create table gym_classes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  trainer_resource_id uuid references resources (id) on delete set null,
  name text not null,
  starts_at timestamptz not null,
  duration_min int not null,
  capacity int not null
);

create index gym_classes_tenant_idx on gym_classes (tenant_id, starts_at);

create sequence booking_ref_seq;

create table appointments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  reference text not null,
  customer_id uuid not null references customers (id) on delete restrict,
  service_id uuid not null references services (id) on delete restrict,
  resource_id uuid not null references resources (id) on delete restrict,
  staff_id uuid references staff (id) on delete set null,
  status text not null,
  source text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  notes text not null default '',
  created_by text not null,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_status_chk check (status in ('pending', 'confirmed', 'cancelled', 'completed', 'no_show')),
  constraint appointments_source_chk check (source in ('ai_whatsapp', 'ai_phone', 'website', 'manual', 'ai_web')),
  constraint appointments_range_chk check (ends_at > starts_at),
  constraint appointments_reference_uniq unique (tenant_id, reference)
);

create index appointments_tenant_start_idx on appointments (tenant_id, starts_at);
create index appointments_resource_idx on appointments (tenant_id, resource_id, starts_at);
create index appointments_customer_idx on appointments (customer_id);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  customer_id uuid references customers (id) on delete set null,
  channel text not null,
  status text not null,
  assignee_staff_id uuid references staff (id) on delete set null,
  summary text not null default '',
  intent text not null default '',
  ai_paused boolean not null default false,
  unread_count int not null default 0,
  subject text not null default '',
  notes text not null default '',
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint conversations_channel_chk check (channel in ('whatsapp', 'phone', 'web', 'manual')),
  constraint conversations_status_chk check (status in ('ai_handling', 'waiting_staff', 'staff_handling', 'resolved'))
);

create index conversations_tenant_idx on conversations (tenant_id, last_message_at desc);

create table messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  conversation_id uuid not null references conversations (id) on delete cascade,
  role text not null,
  body text not null,
  channel text not null,
  origin text not null default '',
  tool_name text,
  tool_payload jsonb,
  created_at timestamptz not null default now(),
  constraint messages_role_chk check (role in ('customer', 'assistant', 'staff', 'system', 'tool'))
);

create index messages_conversation_idx on messages (conversation_id, created_at);

create table conversation_states (
  conversation_id uuid primary key references conversations (id) on delete cascade,
  task jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table faqs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  question text not null,
  answer text not null,
  position int not null default 0
);

create index faqs_tenant_idx on faqs (tenant_id, position);

create table knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  title text not null,
  status text not null default 'draft',
  note text not null default '',
  created_at timestamptz not null default now(),
  constraint knowledge_documents_status_chk check (status in ('draft', 'approved'))
);

create table knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references knowledge_documents (id) on delete cascade,
  tenant_id uuid not null references tenants (id) on delete cascade,
  content text not null,
  position int not null
);

create index knowledge_chunks_tenant_idx on knowledge_chunks (tenant_id);

create table ai_agents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null unique references tenants (id) on delete cascade,
  name text not null,
  description text not null,
  enabled boolean not null default true,
  tone text not null,
  languages jsonb not null,
  default_language text not null,
  greeting text not null,
  channels jsonb not null,
  require_confirmation boolean not null default true,
  require_approval boolean not null default false,
  escalation_rules text not null,
  created_at timestamptz not null default now()
);

create table ai_agent_tools (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references ai_agents (id) on delete cascade,
  tool_name text not null,
  enabled boolean not null default true,
  constraint ai_agent_tools_uniq unique (agent_id, tool_name)
);

create table integrations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  provider text not null,
  status text not null,
  description text not null,
  last_sync_at timestamptz,
  constraint integrations_provider_uniq unique (tenant_id, provider),
  constraint integrations_status_chk check (status in ('not_connected', 'demo_ready', 'connected'))
);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  title text not null,
  body text not null,
  kind text not null,
  href text not null default '',
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index notifications_tenant_idx on notifications (tenant_id, created_at desc);

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  actor text not null,
  action text not null,
  entity text not null,
  entity_id text not null default '',
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index audit_logs_tenant_idx on audit_logs (tenant_id, created_at desc);

create table outbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  event_name text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  published_at timestamptz
);

create index outbox_unpublished_idx on outbox (created_at) where published_at is null;
