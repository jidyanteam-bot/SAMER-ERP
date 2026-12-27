-- Price lists, supplier contracts, RFQs, landed cost, serial numbers, bins, quality inspection,
-- carriers, point of sale, e-invoicing, advances, bank reconciliation, currency revaluation,
-- end of service, attachments, notifications and e-mail.
-- Companies other than the first live in PostgreSQL schemas of their own; every migration runs in each.

-- ───────────── Prices and contracts ─────────────
create table price_lists (
  id int generated always as identity primary key, name text not null unique, currency text not null references currencies,
  includes_tax boolean not null default false, valid_from date, valid_to date, active boolean not null default true, check (valid_to >= valid_from)
);
create table price_list_items (
  id int generated always as identity primary key, price_list_id int not null references price_lists on delete cascade, product_id int not null references products,
  min_qty numeric(18,4) not null default 1 check (min_qty > 0), price numeric(18,4) not null check (price >= 0), unique (price_list_id, product_id, min_qty)
);
alter table partners add price_list_id int references price_lists, add gln text, add intercompany_id int; -- company this partner stands for (public.companies)
create table contracts (
  id int generated always as identity primary key, number text not null unique, partner_id int not null references partners, date date not null,
  start_date date not null, end_date date not null, currency text not null references currencies, notes text,
  status text not null default 'draft' check (status in ('draft','active','closed')), created_by int references users, approved_by int references users, check (end_date >= start_date)
);
create table contract_lines (
  id int generated always as identity primary key, contract_id int not null references contracts on delete cascade, product_id int not null references products,
  price numeric(18,4) not null check (price >= 0), min_qty numeric(18,4) not null default 1 check (min_qty > 0),
  committed_qty numeric(18,4) not null default 0 check (committed_qty >= 0), unique (contract_id, product_id, min_qty)
);
create index on contract_lines (product_id);

-- ───────────── Requests for quotation ─────────────
create table rfqs (
  id int generated always as identity primary key, number text not null unique, date date not null, due_date date, warehouse_id int not null references warehouses,
  requisition_id int references requisitions, notes text, status text not null default 'open' check (status in ('open','awarded','cancelled')), created_by int references users
);
create trigger physical before insert or update on rfqs for each row execute function physical_site('warehouse_id');
create table rfq_lines (
  id int generated always as identity primary key, rfq_id int not null references rfqs on delete cascade, product_id int not null references products,
  qty numeric(18,4) not null check (qty > 0), unique (rfq_id, product_id)
);
create table rfq_suppliers (
  rfq_id int references rfqs on delete cascade, partner_id int references partners, currency text not null references currencies, rate numeric(18,6) not null default 1 check (rate > 0),
  lead_days int check (lead_days >= 0), valid_until date, notes text, quoted_at timestamptz, primary key (rfq_id, partner_id)
);
create table rfq_quotes (
  rfq_line_id int references rfq_lines on delete cascade, partner_id int references partners, price numeric(18,4) not null check (price >= 0),
  awarded boolean not null default false, primary key (rfq_line_id, partner_id)
);
create unique index rfq_quotes_one_award on rfq_quotes (rfq_line_id) where awarded;
alter table orders add rfq_id int references rfqs;
alter table order_lines add contract_line_id int references contract_lines;
create index on order_lines (contract_line_id) where contract_line_id is not null;

-- ───────────── Landed cost ─────────────
alter table products add weight numeric(18,4) not null default 0 check (weight >= 0);
create table landed_costs (
  id int generated always as identity primary key, number text not null unique, date date not null, method text not null check (method in ('value','qty','weight')),
  memo text not null, amount numeric(18,2) not null check (amount <> 0), to_stock numeric(18,2) not null default 0, to_cost numeric(18,2) not null default 0, created_by int references users
);
create table landed_cost_lines (
  id int generated always as identity primary key, landed_cost_id int not null references landed_costs, shipment_line_id int not null references shipment_lines,
  amount numeric(18,2) not null, to_stock numeric(18,2) not null, unique (landed_cost_id, shipment_line_id)
);
-- a revaluation changes value without moving goods
alter table stock_moves drop constraint stock_moves_qty_check;
alter table stock_moves add constraint stock_moves_qty_check check (qty <> 0 or value <> 0);

-- ───────────── Serial numbers and bins ─────────────
alter table products add track_serials boolean not null default false, add constraint serials_are_lots check (not track_serials or track_lots);
create or replace function guard_product() returns trigger language plpgsql as $$
begin
  if new.type <> old.type and (exists (select 1 from stock_moves where product_id = old.id) or exists (select 1 from order_lines where product_id = old.id)) then
    raise exception 'ERP_IN_USE: product % already has movements', old.sku;
  end if;
  if (new.track_lots, new.track_serials) is distinct from (old.track_lots, old.track_serials) and exists (select 1 from stock_balances where product_id = old.id and qty > 0) then
    raise exception 'ERP_LOTS_IN_STOCK: %', old.sku;
  end if;
  return new;
end $$;
-- one unit, one place: whatever the application does, a serial number can never be in stock twice
create function guard_serial() returns trigger language plpgsql as $$
begin
  if new.qty > 0 and exists (select 1 from lots l join products p on p.id = l.product_id where l.id = new.lot_id and p.track_serials)
     and (select sum(qty) from lot_balances where lot_id = new.lot_id) > 1 then
    raise exception 'ERP_SERIAL_TWICE: %', (select code from lots where id = new.lot_id);
  end if;
  return null;
end $$;
create constraint trigger one_serial after insert or update on lot_balances deferrable initially deferred for each row execute function guard_serial();

create table bins (
  id int generated always as identity primary key, warehouse_id int not null references warehouses, code text not null, zone text,
  seq int not null default 100, active boolean not null default true, unique (warehouse_id, code) -- seq: position on the walking route
);
create trigger physical before insert or update on bins for each row execute function physical_site('warehouse_id');
create table bin_balances ( -- stock of a site that is in no bin is simply not put away yet
  bin_id int not null references bins, product_id int not null references products, lot_id int references lots,
  qty numeric(18,4) not null check (qty >= 0), unique nulls not distinct (bin_id, product_id, lot_id)
);
create index on bin_balances (product_id);
create table bin_moves (
  id int generated always as identity primary key, at timestamptz not null default now(), bin_id int not null references bins, product_id int not null references products,
  lot_id int references lots, qty numeric(18,4) not null check (qty <> 0), source_type text not null, source_id int, created_by int references users
);
create index on bin_moves (bin_id);
create trigger immutable before update or delete on bin_moves for each row execute function forbid_change();
create function guard_bin() returns trigger language plpgsql as $$
begin
  if new.warehouse_id <> old.warehouse_id and exists (select 1 from bin_moves where bin_id = old.id) then raise exception 'ERP_BIN_IN_USE: %', old.code; end if;
  if old.active and not new.active and exists (select 1 from bin_balances where bin_id = old.id and qty > 0) then raise exception 'ERP_BIN_IN_USE: %', old.code; end if;
  return new;
end $$;
create trigger guard before update on bins for each row execute function guard_bin();
alter table wave_lines add bin_id int references bins, add assigned_to int references users;

-- ───────────── Quality ─────────────
create table quality_plans (
  id int generated always as identity primary key, product_id int not null references products, supplier_id int references partners, stage text not null check (stage in ('receipt','production')),
  sampling text not null check (sampling in ('all','fixed','percent','aql')), sample_value numeric(18,4) not null default 0 check (sample_value >= 0), active boolean not null default true
);
create unique index quality_plans_one on quality_plans (product_id, stage, coalesce(supplier_id, 0)) where active;
create table quality_checks (
  id int generated always as identity primary key, plan_id int not null references quality_plans on delete cascade, name text not null,
  kind text not null check (kind in ('measure','pass')), min numeric(18,4), max numeric(18,4), unit text, check (max >= min)
);
create table inspections (
  id int generated always as identity primary key, number text not null unique, date date not null, stage text not null, source_type text not null, source_id int not null,
  product_id int not null references products, lot_id int references lots, warehouse_id int not null references warehouses, partner_id int references partners, plan_id int references quality_plans on delete set null,
  qty numeric(18,4) not null check (qty > 0), sample_size numeric(18,4) not null, accept_number int not null default 0,
  status text not null default 'open' check (status in ('open','accepted','rejected','partial')), defects int not null default 0,
  accepted_qty numeric(18,4) not null default 0, notes text, decided_by int references users, decided_at timestamptz, check (accepted_qty between 0 and qty)
);
create index on inspections (warehouse_id, product_id) where status = 'open';
create table inspection_results (
  id int generated always as identity primary key, inspection_id int not null references inspections, name text not null, kind text not null, min numeric(18,4), max numeric(18,4), unit text,
  low numeric(18,4), high numeric(18,4), failed int not null default 0 check (failed >= 0), ok boolean
);

-- ───────────── Carriers ─────────────
create table carriers (id int generated always as identity primary key, code text not null unique, name text not null, phone text, tracking_url text, active boolean not null default true);
create table parcels (
  id int generated always as identity primary key, shipment_id int references shipments, transfer_id int references transfers, carrier_id int not null references carriers,
  tracking_no text, boxes int not null default 1 check (boxes > 0), weight numeric(18,3) not null default 0 check (weight >= 0), cost numeric(18,2) not null default 0 check (cost >= 0),
  status text not null default 'packed' check (status in ('packed','shipped','delivered','returned')), shipped_on date, delivered_on date, created_by int references users,
  check (num_nonnulls(shipment_id, transfer_id) = 1)
);
create index on parcels (shipment_id);
create index on parcels (transfer_id);

-- ───────────── Advances ─────────────
alter table payments add unallocated numeric(18,2) not null default 0, add unallocated_base numeric(18,2) not null default 0,
  add advance_side text check (advance_side in ('sale','purchase')), add check (unallocated between 0 and amount), add check (unallocated = 0 or advance_side is not null);
alter table payment_allocations drop constraint payment_allocations_pkey;
alter table payment_allocations add id int generated always as identity primary key, add date date;
update payment_allocations a set date = p.date from payments p where p.id = a.payment_id;
alter table payment_allocations alter date set not null;
create index on payment_allocations (payment_id);
-- everything a partner owes us (sale side) or we owe them (purchase side), advances included, in company currency
create view open_balances as
select partner_id, side, due_date, currency, (total - settled) * s.sign as open, (base_total - settled_base) * s.sign as base
  from invoices cross join lateral (select case kind when 'credit' then -1 else 1 end as sign) s where settled < total
union all
select partner_id, advance_side, date, currency, unallocated * s.sign, unallocated_base * s.sign
  from payments cross join lateral (select case when (direction = 'in') = (advance_side = 'sale') then -1 else 1 end as sign) s where status = 'posted' and unallocated > 0;

-- ───────────── Bank reconciliation and revaluation ─────────────
create table bank_lines (
  id int generated always as identity primary key, account_id int not null references accounts, date date not null, description text not null default '', reference text not null default '',
  amount numeric(18,2) not null check (amount <> 0), seq int not null default 1, created_by int references users, -- seq tells identical lines of one day apart
  unique (account_id, date, amount, description, reference, seq)
);
create table bank_matches (
  journal_line_id int primary key references journal_lines, bank_line_id int not null references bank_lines, matched_by int references users, at timestamptz not null default now()
);
create index on bank_matches (bank_line_id);
create table fx_revaluations (
  id int generated always as identity primary key, number text not null unique, date date not null, amount numeric(18,2) not null, rates jsonb not null, created_by int references users
);

-- ───────────── End of service ─────────────
alter table employees add left_on date, add check (left_on >= hire_date);
create table eos_entries ( -- positive: provided for; negative: used by a settlement
  id int generated always as identity primary key, employee_id int not null references employees, date date not null, amount numeric(18,2) not null check (amount <> 0), kind text not null check (kind in ('provision','settlement'))
);
create index on eos_entries (employee_id);
create table eos_settlements (
  id int generated always as identity primary key, number text not null unique, employee_id int not null unique references employees, date date not null,
  reason text not null check (reason in ('termination','resignation','end_of_contract','cause')), years numeric(8,4) not null, wage numeric(18,2) not null,
  award numeric(18,2) not null, leave_days numeric(8,2) not null default 0, leave_pay numeric(18,2) not null default 0, deductions numeric(18,2) not null default 0, net numeric(18,2) not null check (net >= 0),
  created_by int references users
);

-- ───────────── Point of sale ─────────────
create table pos_registers (
  id int generated always as identity primary key, code text not null unique, name text not null, warehouse_id int not null references warehouses, customer_id int not null references partners,
  cash_account_id int not null references accounts, card_account_id int not null references accounts, price_list_id int references price_lists, active boolean not null default true
);
create trigger physical before insert or update on pos_registers for each row execute function physical_site('warehouse_id');
create table pos_sessions (
  id int generated always as identity primary key, number text not null unique, register_id int not null references pos_registers, user_id int not null references users,
  opened_at timestamptz not null default now(), opening_cash numeric(18,2) not null check (opening_cash >= 0), closed_at timestamptz,
  expected_cash numeric(18,2), counted_cash numeric(18,2), status text not null default 'open' check (status in ('open','closed'))
);
create unique index pos_one_open on pos_sessions (register_id) where status = 'open';
create table pos_sales (
  id int generated always as identity primary key, session_id int not null references pos_sessions, invoice_id int not null unique references invoices, key text unique, -- key: a repeated request is the same sale
  cash numeric(18,2) not null default 0, card numeric(18,2) not null default 0, tendered numeric(18,2) not null default 0, at timestamptz not null default now()
);
create index on pos_sales (session_id);
create table pos_cash (id int generated always as identity primary key, session_id int not null references pos_sessions, amount numeric(18,2) not null check (amount <> 0), memo text not null, created_by int references users);

-- ───────────── E-invoicing (ZATCA) ─────────────
alter table invoices add issued_at timestamptz not null default now();
create table einvoices (
  invoice_id int primary key references invoices, icv int not null unique, uuid uuid not null default gen_random_uuid(), previous_hash text not null, hash text not null, qr text not null, xml text not null
);
create trigger immutable before update or delete on einvoices for each row execute function forbid_change();

-- ───────────── Attachments, notifications, e-mail ─────────────
create table attachments (
  id int generated always as identity primary key, doc_type text not null, doc_id int not null, name text not null, mime text not null, size int not null, data bytea not null,
  created_by int references users, created_at timestamptz not null default now()
);
create index on attachments (doc_type, doc_id);
create table notifications (
  id int generated always as identity primary key, user_id int not null references users on delete cascade, ar text not null, en text not null, link text, created_at timestamptz not null default now(), read_at timestamptz
);
create index on notifications (user_id) where read_at is null;
create table emails (
  id int generated always as identity primary key, recipient text not null, subject text not null, html text not null, files jsonb not null default '[]', status text not null default 'queued' check (status in ('queued','sent','failed')),
  attempts int not null default 0, next_at timestamptz not null default now(), error text, created_by int references users, created_at timestamptz not null default now(), sent_at timestamptz
);
create index on emails (next_at) where status = 'queued';
create table secrets (key text primary key, value text not null); -- never audited, never returned by the API

-- ───────────── Existing companies: accounts, settings, permission ─────────────
-- (a new company gets the same from bootstrap.ts)
create temp table new_accounts (key text, code text, name text, name_en text, type text, parent text, control boolean) on commit drop;
insert into new_accounts values
  ('fx_revaluation', '1115', 'تقييم أرصدة العملات الأجنبية', 'Foreign currency revaluation', 'asset', '11', false),
  ('landed_clearing', '2117', 'تكاليف شراء إضافية تحت التوزيع', 'Landed cost clearing', 'liability', '2', false),
  ('eos_provision', '2150', 'مخصص مكافأة نهاية الخدمة', 'End of service provision', 'liability', '2', true),
  ('eos_expense', '5205', 'مكافأة نهاية الخدمة', 'End of service expense', 'expense', '5', false),
  ('cash_difference', '5305', 'عجز وزيادة الصندوق', 'Cash over and short', 'expense', '5', false),
  ('fx_unrealised', '5502', 'فروق عملة غير محققة', 'Unrealised exchange differences', 'expense', '5', false);
update new_accounts n set code = n.code || '-SS' where exists (select 1 from accounts where code = n.code);
insert into accounts (code, name, name_en, type, parent_id, is_control)
select n.code, n.name, n.name_en, n.type, (select id from accounts where code = n.parent and is_group), n.control from new_accounts n where exists (select 1 from accounts);
insert into account_map (key, label, label_en, account_id) select n.key, n.name, n.name_en, a.id from new_accounts n join accounts a on a.code = n.code;
insert into settings select v.key, v.value from (values ('einvoicing', 'false'::jsonb), ('email_notifications', 'false'), ('smtp', '{"host": "", "port": 587, "secure": false, "user": "", "from": ""}')) v (key, value) where exists (select 1 from settings);

do $$
declare t text;
begin
  foreach t in array array['price_lists','price_list_items','contracts','contract_lines','rfqs','landed_costs','bins','quality_plans','quality_checks','inspections','carriers','parcels',
    'fx_revaluations','eos_settlements','pos_registers','pos_sessions'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t);
  end loop;
end $$;
