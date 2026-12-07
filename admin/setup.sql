-- Upstack admin records. Lives in its own schema that is NOT exposed in the Data API,
-- so no salon app (and nobody on the internet) can read it. Safe to run more than once.
create schema if not exists admin;
create table if not exists admin.plans (
  id serial primary key,
  name text unique not null,
  monthly_kes int not null check (monthly_kes >= 0)
);
create table if not exists admin.customers (
  id serial primary key,
  name text not null,
  schema_name text unique not null check (schema_name ~ '^salon_[a-z0-9_]{2,40}$'),
  owner_name text, owner_phone text, owner_email text,
  plan_id int references admin.plans(id),
  started_on date not null default current_date,
  paid_until date,
  is_test boolean not null default false,
  suspended boolean not null default false,
  notes text,
  created_at timestamptz not null default now()
);
create table if not exists admin.payments (
  id serial primary key,
  customer_id int not null references admin.customers(id) on delete cascade,
  amount_kes int not null check (amount_kes >= 0),
  paid_on date not null default current_date,
  months int not null default 1 check (months between 1 and 36),
  mpesa_code text, note text,
  created_at timestamptz not null default now()
);
insert into admin.plans (name, monthly_kes) values ('Starter', 2500), ('Standard', 4500), ('Pro', 7500) on conflict (name) do nothing;
