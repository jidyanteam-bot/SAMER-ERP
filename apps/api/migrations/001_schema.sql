-- Nasaq ERP schema.
-- Conventions: money = numeric(18,2) in company currency unless noted; quantities = numeric(18,4).
-- Rules that must never be broken (balanced entries, closed periods, immutability, no negative
-- stock) live in the database so that no application bug can bypass them.

-- ───────────── Platform ─────────────
create table settings (key text primary key, value jsonb not null);
create table roles (
  id int generated always as identity primary key,
  name text not null unique, name_en text not null,
  permissions text[] not null default '{}'
);
create table users (
  id int generated always as identity primary key,
  email text not null, name text not null, password_hash text not null,
  role_id int not null references roles, active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index users_email on users (lower(email));
create table sessions (
  token_hash text primary key, user_id int not null references users on delete cascade,
  expires_at timestamptz not null
);
create table sequences (prefix text, year int, last int not null, primary key (prefix, year));
create table audit_log (
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  user_id int, table_name text not null, row_id text, action text not null, old jsonb, new jsonb
);
create index on audit_log (table_name, row_id);

-- ───────────── Finance ─────────────
create table currencies (code text primary key check (code ~ '^[A-Z]{3}$'), name text not null, rate numeric(18,6) not null check (rate > 0));
create table taxes (
  id int generated always as identity primary key, name text not null,
  rate numeric(6,3) not null check (rate between 0 and 100), active boolean not null default true
);
create table accounts (
  id int generated always as identity primary key,
  code text not null unique, name text not null, name_en text not null,
  type text not null check (type in ('asset','liability','equity','income','expense')),
  parent_id int references accounts, is_group boolean not null default false,
  is_bank boolean not null default false,
  is_control boolean not null default false, -- fed only by a sub-ledger; manual journals rejected
  active boolean not null default true
);
create table account_map (key text primary key, label text not null, label_en text not null, account_id int not null references accounts);
create table cost_centers (
  id int generated always as identity primary key, code text not null unique, name text not null,
  active boolean not null default true
);
create table periods (year int, month int check (month between 1 and 12), closed_at timestamptz not null default now(), closed_by int references users, primary key (year, month));

-- ───────────── Partners & products ─────────────
create table partners (
  id int generated always as identity primary key, code text not null unique, name text not null,
  is_customer boolean not null default false, is_supplier boolean not null default false,
  tax_number text, email text, phone text, address text,
  currency text not null references currencies, payment_days int not null default 30 check (payment_days >= 0),
  credit_limit numeric(18,2) not null default 0 check (credit_limit >= 0), -- 0 = unlimited
  active boolean not null default true, check (is_customer or is_supplier)
);
create table products (
  id int generated always as identity primary key, sku text not null unique, name text not null, name_en text,
  type text not null check (type in ('goods','raw','finished','service')), uom text not null default 'قطعة',
  barcode text unique, sale_price numeric(18,4) not null default 0 check (sale_price >= 0),
  purchase_price numeric(18,4) not null default 0 check (purchase_price >= 0),
  tax_id int references taxes, supplier_id int references partners,
  reorder_point numeric(18,4) not null default 0 check (reorder_point >= 0),
  reorder_qty numeric(18,4) not null default 0 check (reorder_qty >= 0),
  active boolean not null default true
);

-- ───────────── Projects & CRM (dimensions used below) ─────────────
create table departments (
  id int generated always as identity primary key, name text not null unique,
  cost_center_id int references cost_centers, active boolean not null default true
);
create table employees (
  id int generated always as identity primary key, code text not null unique, name text not null,
  department_id int not null references departments, job_title text not null, email text, phone text, iban text,
  hire_date date not null, status text not null default 'active' check (status in ('active','left')),
  basic numeric(18,2) not null check (basic >= 0), housing numeric(18,2) not null default 0 check (housing >= 0),
  transport numeric(18,2) not null default 0 check (transport >= 0),
  insured boolean not null default true, annual_leave_days int not null default 21
);
create table projects (
  id int generated always as identity primary key, code text not null unique, name text not null,
  partner_id int references partners, manager_id int references employees, start_date date not null, end_date date,
  budget numeric(18,2) not null default 0, billing_rate numeric(18,2) not null default 0,
  status text not null default 'active' check (status in ('planned','active','done','cancelled'))
);
create table tasks (
  id int generated always as identity primary key, project_id int not null references projects,
  title text not null, assignee_id int references employees, due_date date, estimated_hours numeric(10,2) not null default 0,
  status text not null default 'todo' check (status in ('todo','doing','review','done'))
);
create table opportunities (
  id int generated always as identity primary key, title text not null, company text not null,
  contact_name text, email text, phone text, partner_id int references partners,
  stage text not null default 'new' check (stage in ('new','qualified','proposal','negotiation','won','lost')),
  probability int not null default 10 check (probability between 0 and 100),
  expected_value numeric(18,2) not null default 0, expected_close date, source text, notes text,
  owner_id int references users, created_at timestamptz not null default now()
);

-- ───────────── General ledger ─────────────
create table journal_entries (
  id int generated always as identity primary key, number text not null unique, date date not null, memo text not null,
  kind text not null check (kind in ('manual','auto','reversal','closing')),
  source_type text, source_id int, reverses_id int unique references journal_entries,
  created_by int references users, created_at timestamptz not null default now()
);
create index on journal_entries (date);
create index on journal_entries (source_type, source_id);
create table journal_lines (
  id int generated always as identity primary key, entry_id int not null references journal_entries,
  account_id int not null references accounts,
  debit numeric(18,2) not null default 0 check (debit >= 0), credit numeric(18,2) not null default 0 check (credit >= 0),
  partner_id int references partners, cost_center_id int references cost_centers, project_id int references projects, memo text,
  check ((debit = 0) <> (credit = 0))
);
create index on journal_lines (entry_id);
create index on journal_lines (account_id);
create index on journal_lines (partner_id) where partner_id is not null;
create index on journal_lines (project_id) where project_id is not null;
create table budgets (
  id int generated always as identity primary key, year int not null, account_id int not null references accounts,
  cost_center_id int references cost_centers, amount numeric(18,2) not null check (amount >= 0),
  unique nulls not distinct (year, account_id, cost_center_id)
);

-- ───────────── Inventory ─────────────
create table warehouses (id int generated always as identity primary key, code text not null unique, name text not null, active boolean not null default true);
create table stock_balances (
  product_id int references products, warehouse_id int references warehouses,
  qty numeric(18,4) not null default 0 check (qty >= 0), value numeric(18,2) not null default 0 check (value >= 0),
  primary key (product_id, warehouse_id), check (qty > 0 or value = 0)
);
create table stock_moves (
  id int generated always as identity primary key, date date not null, product_id int not null references products,
  warehouse_id int not null references warehouses, qty numeric(18,4) not null check (qty <> 0), value numeric(18,2) not null,
  source_type text not null, source_id int not null, created_by int references users, created_at timestamptz not null default now()
);
create index on stock_moves (product_id, warehouse_id);
create index on stock_moves (source_type, source_id);
create table inventory_docs (
  id int generated always as identity primary key, number text not null unique,
  kind text not null check (kind in ('adjustment','count','transfer','opening')), date date not null,
  warehouse_id int not null references warehouses, to_warehouse_id int references warehouses, reason text,
  created_by int references users, check ((kind = 'transfer') = (to_warehouse_id is not null)), check (warehouse_id <> to_warehouse_id)
);

-- ───────────── Sales & purchasing (one engine, two sides) ─────────────
create table orders (
  id int generated always as identity primary key, number text not null unique, side text not null check (side in ('sale','purchase')),
  partner_id int not null references partners, warehouse_id int not null references warehouses,
  date date not null, expected_date date, currency text not null references currencies, rate numeric(18,6) not null check (rate > 0),
  status text not null default 'draft' check (status in ('draft','pending','confirmed','done','cancelled')), pending_reason text,
  subtotal numeric(18,2) not null, tax_total numeric(18,2) not null, total numeric(18,2) not null, -- document currency
  cost_center_id int references cost_centers, project_id int references projects, opportunity_id int references opportunities,
  notes text, created_by int references users, approved_by int references users, created_at timestamptz not null default now()
);
create index on orders (side, status);
create index on orders (partner_id);
create table order_lines (
  id int generated always as identity primary key, order_id int not null references orders on delete cascade,
  product_id int not null references products, description text,
  qty numeric(18,4) not null check (qty > 0), price numeric(18,4) not null check (price >= 0),
  discount numeric(6,3) not null default 0 check (discount between 0 and 100), tax_id int references taxes, tax_rate numeric(6,3) not null default 0,
  net numeric(18,2) not null, tax numeric(18,2) not null,
  moved_qty numeric(18,4) not null default 0, moved_value numeric(18,2) not null default 0,       -- delivered / received
  invoiced_qty numeric(18,4) not null default 0, relieved_value numeric(18,2) not null default 0, -- GR/IR cleared
  returned_qty numeric(18,4) not null default 0, returned_value numeric(18,2) not null default 0,
  check (moved_qty <= qty), check (invoiced_qty <= moved_qty), check (returned_qty <= invoiced_qty)
);
create index on order_lines (order_id);
create index on order_lines (product_id);
create table shipments (
  id int generated always as identity primary key, number text not null unique,
  kind text not null check (kind in ('delivery','receipt','sale_return','purchase_return')),
  order_id int not null references orders, warehouse_id int not null references warehouses, date date not null,
  created_by int references users
);
create index on shipments (order_id);
create table shipment_lines (
  id int generated always as identity primary key, shipment_id int not null references shipments,
  order_line_id int not null references order_lines, product_id int not null references products,
  qty numeric(18,4) not null check (qty > 0), value numeric(18,2) not null
);
create table invoices (
  id int generated always as identity primary key, number text not null unique, side text not null check (side in ('sale','purchase')),
  kind text not null check (kind in ('invoice','credit')), origin text not null default 'direct' check (origin in ('order','direct','asset','project')),
  order_id int references orders, credited_id int references invoices, partner_id int not null references partners,
  date date not null, due_date date not null, external_ref text, currency text not null references currencies, rate numeric(18,6) not null check (rate > 0),
  subtotal numeric(18,2) not null, tax_total numeric(18,2) not null, total numeric(18,2) not null check (total >= 0), -- document currency
  base_net numeric(18,2) not null, base_tax numeric(18,2) not null, base_total numeric(18,2) not null,
  settled numeric(18,2) not null default 0, settled_base numeric(18,2) not null default 0,
  notes text, created_by int references users, check (settled between 0 and total), check (settled_base between 0 and base_total)
);
create index on invoices (partner_id);
create index on invoices (order_id);
create unique index invoices_supplier_ref on invoices (partner_id, external_ref) where side = 'purchase' and kind = 'invoice';
create table invoice_lines (
  id int generated always as identity primary key, invoice_id int not null references invoices,
  order_line_id int references order_lines, product_id int references products, description text not null,
  account_id int references accounts, cost_center_id int references cost_centers, project_id int references projects,
  qty numeric(18,4) not null check (qty > 0), price numeric(18,4) not null, discount numeric(6,3) not null default 0, tax_rate numeric(6,3) not null,
  net numeric(18,2) not null, tax numeric(18,2) not null,
  returned_qty numeric(18,4) not null default 0 , returned_net numeric(18,2) not null default 0, returned_tax numeric(18,2) not null default 0,
  check (returned_qty <= qty)
);
create index on invoice_lines (invoice_id);
create table payments (
  id int generated always as identity primary key, number text not null unique, direction text not null check (direction in ('in','out')),
  partner_id int not null references partners, date date not null, bank_account_id int not null references accounts,
  currency text not null references currencies, rate numeric(18,6) not null check (rate > 0),
  amount numeric(18,2) not null check (amount > 0), base_amount numeric(18,2) not null,
  method text not null default 'transfer', reference text, status text not null default 'posted' check (status in ('posted','void')),
  created_by int references users
);
create table payment_allocations (
  payment_id int references payments, invoice_id int references invoices, amount numeric(18,2) not null check (amount > 0),
  base_amount numeric(18,2) not null, primary key (payment_id, invoice_id)
);
create index on payment_allocations (invoice_id);
create table settlements ( -- credit note applied to an invoice
  id int generated always as identity primary key, invoice_id int not null references invoices, credit_id int not null references invoices,
  amount numeric(18,2) not null check (amount > 0), invoice_base numeric(18,2) not null, credit_base numeric(18,2) not null
);

-- ───────────── Manufacturing ─────────────
create table work_centers (id int generated always as identity primary key, code text not null unique, name text not null, hourly_rate numeric(18,2) not null check (hourly_rate >= 0), active boolean not null default true);
create table boms (id int generated always as identity primary key, product_id int not null references products, output_qty numeric(18,4) not null check (output_qty > 0), active boolean not null default true);
create unique index boms_one_active on boms (product_id) where active;
create table bom_lines (id int generated always as identity primary key, bom_id int not null references boms, product_id int not null references products, qty numeric(18,4) not null check (qty > 0), scrap_pct numeric(6,3) not null default 0 check (scrap_pct >= 0 and scrap_pct < 100));
create table bom_operations (id int generated always as identity primary key, bom_id int not null references boms, work_center_id int not null references work_centers, name text not null, minutes numeric(10,2) not null check (minutes >= 0));
create table production_orders (
  id int generated always as identity primary key, number text not null unique, product_id int not null references products,
  bom_id int not null references boms, warehouse_id int not null references warehouses, qty numeric(18,4) not null check (qty > 0),
  produced_qty numeric(18,4) not null default 0, date date not null, due_date date,
  status text not null default 'draft' check (status in ('draft','issued','done','cancelled')),
  material_cost numeric(18,2) not null default 0, operation_cost numeric(18,2) not null default 0,
  wip_value numeric(18,2) not null default 0, created_by int references users
);
create table production_components (id int generated always as identity primary key, production_id int not null references production_orders, product_id int not null references products, qty numeric(18,4) not null check (qty > 0), value numeric(18,2) not null default 0);
create index on production_components (production_id);

-- ───────────── HR & payroll ─────────────
create table leaves (
  id int generated always as identity primary key, employee_id int not null references employees,
  type text not null check (type in ('annual','sick','unpaid')), from_date date not null, to_date date not null,
  days int generated always as (to_date - from_date + 1) stored, reason text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')), decided_by int references users,
  check (to_date >= from_date)
);
create table attendance (
  id int generated always as identity primary key, employee_id int not null references employees, date date not null,
  hours numeric(5,2) not null check (hours between 0 and 24), overtime numeric(5,2) not null default 0 check (overtime between 0 and 16), unique (employee_id, date)
);
create table payroll_runs (
  id int generated always as identity primary key, number text not null unique, year int not null, month int not null check (month between 1 and 12),
  status text not null default 'draft' check (status in ('draft','posted','paid')), gross numeric(18,2) not null default 0,
  deductions numeric(18,2) not null default 0, net numeric(18,2) not null default 0, employer_cost numeric(18,2) not null default 0,
  created_by int references users, unique (year, month)
);
create table payroll_lines (
  id int generated always as identity primary key, run_id int not null references payroll_runs on delete cascade, employee_id int not null references employees,
  cost_center_id int references cost_centers, salary numeric(18,2) not null, overtime numeric(18,2) not null, unpaid_leave numeric(18,2) not null,
  insurance numeric(18,2) not null, employer_insurance numeric(18,2) not null, net numeric(18,2) not null check (net >= 0), unique (run_id, employee_id)
);
create table timesheets (
  id int generated always as identity primary key, project_id int not null references projects, task_id int references tasks,
  employee_id int not null references employees, date date not null, hours numeric(5,2) not null check (hours > 0 and hours <= 24),
  description text, status text not null default 'draft' check (status in ('draft','approved')), cost numeric(18,2) not null default 0,
  invoice_id int references invoices
);

-- ───────────── Fixed assets ─────────────
create table assets (
  id int generated always as identity primary key, code text not null unique, name text not null, category text not null,
  cost_center_id int references cost_centers, acquired_on date not null, cost numeric(18,2) not null check (cost > 0),
  salvage numeric(18,2) not null default 0 check (salvage >= 0), life_months int not null check (life_months > 0),
  accumulated numeric(18,2) not null default 0, status text not null default 'active' check (status in ('active','disposed')),
  invoice_id int references invoices, disposed_on date, proceeds numeric(18,2),
  check (salvage <= cost), check (accumulated between 0 and cost - salvage)
);
create table depreciation_runs (id int generated always as identity primary key, year int not null, month int not null check (month between 1 and 12), total numeric(18,2) not null, unique (year, month));
create table depreciation_lines (run_id int references depreciation_runs, asset_id int references assets, amount numeric(18,2) not null, primary key (run_id, asset_id));

-- ───────────── Guard rails ─────────────
create function forbid_change() returns trigger language plpgsql as $$
begin raise exception 'ERP_IMMUTABLE: % rows cannot be changed once posted', tg_table_name; end $$;
create trigger immutable before update or delete on journal_entries for each row execute function forbid_change();
create trigger immutable before update or delete on journal_lines for each row execute function forbid_change();
create trigger immutable before update or delete on stock_moves for each row execute function forbid_change();
create trigger immutable before update or delete on audit_log for each row execute function forbid_change();

create function check_period() returns trigger language plpgsql as $$
begin
  -- shared lock: closing a month (exclusive lock) waits for in-flight postings and vice versa
  perform pg_advisory_xact_lock_shared(4711, extract(year from new.date)::int * 100 + extract(month from new.date)::int);
  if exists (select 1 from periods where year = extract(year from new.date) and month = extract(month from new.date)) then
    raise exception 'ERP_PERIOD_CLOSED: %', to_char(new.date, 'YYYY-MM');
  end if;
  return new;
end $$;
create trigger period_open before insert on journal_entries for each row execute function check_period();
create trigger period_open before insert on stock_moves for each row execute function check_period();

create function check_line_account() returns trigger language plpgsql as $$
begin
  if exists (select 1 from accounts where id = new.account_id and (is_group or not active)) then
    raise exception 'ERP_ACCOUNT_NOT_POSTABLE: %', (select code from accounts where id = new.account_id);
  end if;
  return new;
end $$;
create trigger postable before insert on journal_lines for each row execute function check_line_account();

create function check_balanced() returns trigger language plpgsql as $$
declare eid int; diff numeric; n int;
begin
  eid := case when tg_table_name = 'journal_entries' then (to_jsonb(new)->>'id')::int else (to_jsonb(new)->>'entry_id')::int end;
  select coalesce(sum(debit - credit), 0), count(*) into diff, n from journal_lines where entry_id = eid;
  if diff <> 0 or n < 2 then raise exception 'ERP_UNBALANCED: entry % difference %', eid, diff; end if;
  return null;
end $$;
create constraint trigger balanced after insert on journal_entries deferrable initially deferred for each row execute function check_balanced();
create constraint trigger balanced after insert on journal_lines deferrable initially deferred for each row execute function check_balanced();

create function guard_account() returns trigger language plpgsql as $$
begin
  if (new.type, new.is_group, new.is_control, new.is_bank) is distinct from (old.type, old.is_group, old.is_control, old.is_bank)
     and exists (select 1 from journal_lines where account_id = old.id) then
    raise exception 'ERP_IN_USE: account % already has postings', old.code;
  end if;
  return new;
end $$;
create trigger guard before update on accounts for each row execute function guard_account();
create function guard_product() returns trigger language plpgsql as $$
begin
  if new.type <> old.type and (exists (select 1 from stock_moves where product_id = old.id) or exists (select 1 from order_lines where product_id = old.id)) then
    raise exception 'ERP_IN_USE: product % already has movements', old.sku;
  end if;
  return new;
end $$;
create trigger guard before update on products for each row execute function guard_product();

create function audit() returns trigger language plpgsql as $$
declare o jsonb; n jsonb;
begin
  if tg_op <> 'INSERT' then o := to_jsonb(old) - 'password_hash'; end if;
  if tg_op <> 'DELETE' then n := to_jsonb(new) - 'password_hash'; end if;
  if tg_op = 'UPDATE' and to_jsonb(old) = to_jsonb(new) then return null; end if;
  insert into audit_log (user_id, table_name, row_id, action, old, new)
  values (nullif(current_setting('app.user_id', true), '')::int, tg_table_name,
          coalesce(n, o)->>(case when coalesce(n, o) ? 'id' then 'id' when coalesce(n, o) ? 'key' then 'key' else 'code' end), lower(tg_op), o, n);
  return null;
end $$;
do $$
declare t text;
begin
  -- journal and stock moves are append-only, so they are their own audit trail
  foreach t in array array['settings','roles','users','currencies','taxes','accounts','account_map','cost_centers','periods','partners','products','departments',
    'employees','projects','tasks','opportunities','budgets','warehouses','inventory_docs','orders','order_lines','shipments','invoices','payments',
    'work_centers','boms','bom_lines','bom_operations','production_orders','leaves','attendance','payroll_runs','timesheets','assets'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t);
  end loop;
end $$;

-- Quantity picture per product: on hand, promised to customers/production, and on the way in.
create view stock_position as
select p.id as product_id,
  coalesce((select sum(qty) from stock_balances where product_id = p.id), 0) as on_hand,
  coalesce((select sum(value) from stock_balances where product_id = p.id), 0) as value,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'sale' and o.status = 'confirmed'), 0)
  + coalesce((select sum(c.qty) from production_components c join production_orders m on m.id = c.production_id where c.product_id = p.id and m.status = 'draft'), 0) as reserved,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'purchase' and o.status in ('draft','pending','confirmed')), 0)
  + coalesce((select sum(m.qty) from production_orders m where m.product_id = p.id and m.status in ('draft','issued')), 0) as incoming
from products p where p.type <> 'service';
