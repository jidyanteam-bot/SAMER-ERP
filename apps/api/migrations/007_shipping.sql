-- Shipping bills: daily routes and shipments to the states. Load out, return, damage, perished, settlement and crates.

-- ───────────── A truck is a site of its own: what it carries is neither sold nor in the warehouse ─────────────
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'warehouses'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%''transit''%' loop
    execute format('alter table warehouses drop constraint %I', c);
  end loop;
end $$;
alter table warehouses add constraint warehouses_kind_check check (kind in ('depot','warehouse','store','transit','blocked','van'));

create or replace function guard_site() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.kind <> old.kind and (old.kind in ('transit','blocked','van') or new.kind in ('transit','blocked','van')) then
    raise exception 'ERP_SYSTEM_SITE: %', old.code;
  end if;
  if new.source_id is not null and exists (
    with recursive up(id) as (select new.source_id union select w.source_id from up join warehouses w on w.id = up.id where w.source_id is not null)
    select 1 from up where id = new.id) then
    raise exception 'ERP_SOURCE_LOOP: %', new.code;
  end if;
  return new;
end $$;

alter table orders add ship_bill_id int;
create or replace function physical_site() returns trigger language plpgsql as $$
declare j jsonb := to_jsonb(new); k text; bad record;
begin
  foreach k in array tg_argv loop
    select code, kind into bad from warehouses where id = (j->>k)::int and kind in ('transit','blocked','van');
    if found then
      -- goods leave a truck only through its shipping bill
      if bad.kind = 'van' and ((tg_table_name = 'orders' and j->>'ship_bill_id' is not null) or (tg_table_name = 'deliveries' and exists (select 1 from orders where id = (j->>'order_id')::int and ship_bill_id is not null))) then continue; end if;
      raise exception 'ERP_SYSTEM_SITE: %', bad.code;
    end if;
  end loop;
  return new;
end $$;

alter table products add crate_qty numeric(18,4) not null default 0 check (crate_qty >= 0), add pallet_qty numeric(18,4) not null default 0 check (pallet_qty >= 0); -- units in a returnable crate and on a pallet; 0 = not packed so

-- ───────────── Routes ─────────────
create table ship_routes (
  id int generated always as identity primary key, code text not null unique, name text not null, name_en text, kind text not null check (kind in ('daily','state')), region text,
  division text, prefix text not null check (prefix ~ '^[A-Z0-9]{1,8}$'), sales_code text, salesperson text, driver text, track_no text, truck text,
  warehouse_id int not null references warehouses, van_id int not null unique references warehouses,
  customer_id int references partners, to_warehouse_id int references warehouses, -- what is left on the truck is sold to the customer, or handed to our own site there
  cash_account_id int references accounts, price_list_id int references price_lists, cost_center_id int references cost_centers, days int not null default 0 check (days between 0 and 60), active boolean not null default true,
  check (num_nonnulls(customer_id, to_warehouse_id) = 1), check (to_warehouse_id is distinct from warehouse_id)
);
create trigger physical before insert or update on ship_routes for each row execute function physical_site('warehouse_id', 'to_warehouse_id');

-- ───────────── Bills ─────────────
create table ship_bills (
  id int generated always as identity primary key, number text not null unique, kind text not null check (kind in ('daily','state')), route_id int not null references ship_routes, date date not null, trip int not null default 1 check (trip between 1 and 9), expected_date date,
  status text not null default 'draft' check (status in ('draft','loaded','closed','cancelled')),
  division text, sales_code text, salesperson text, driver text, track_no text, truck text, seal_no text, checker text, note text, -- as they were on the day
  warehouse_id int not null references warehouses, van_id int not null references warehouses, customer_id int references partners, to_warehouse_id int references warehouses,
  crates_out int not null default 0 check (crates_out >= 0), crates_back int not null default 0 check (crates_back >= 0), crates_damaged int not null default 0 check (crates_damaged >= 0),
  loaded_at timestamptz, closed_on date, order_id int references orders, invoice_id int references invoices, payment_id int references payments, cash numeric(18,2) not null default 0, created_by int references users, closed_by int references users,
  check (num_nonnulls(customer_id, to_warehouse_id) = 1), check (expected_date >= date), check ((status = 'closed') = (closed_on is not null))
);
create unique index ship_bills_one_trip on ship_bills (route_id, date, trip) where status <> 'cancelled';
create index on ship_bills (date, kind);
create index on ship_bills (status);
alter table orders add foreign key (ship_bill_id) references ship_bills;
create unique index on orders (ship_bill_id) where ship_bill_id is not null;

create table ship_bill_lines (
  id int generated always as identity primary key, bill_id int not null references ship_bills on delete cascade, product_id int not null references products,
  request_qty numeric(18,4) not null default 0 check (request_qty >= 0), carry_qty numeric(18,4) not null default 0 check (carry_qty >= 0), -- carried: came back on the trip before and goes out again
  load_qty numeric(18,4) not null default 0 check (load_qty >= 0), return_qty numeric(18,4) not null default 0 check (return_qty >= 0), damage_qty numeric(18,4) not null default 0 check (damage_qty >= 0), perished_qty numeric(18,4) not null default 0 check (perished_qty >= 0),
  free_qty numeric(18,4) not null default 0 check (free_qty >= 0), note text,
  unique (bill_id, product_id), check (return_qty + damage_qty + perished_qty <= load_qty)
);
create index on ship_bill_lines (product_id);

create table ship_docs (
  id int generated always as identity primary key, number text not null unique, bill_id int not null references ship_bills, kind text not null check (kind in ('load','return','damage','perished','arrival')), date date not null, note text,
  reverses_id int unique references ship_docs, created_by int references users, at timestamptz not null default now()
);
create index on ship_docs (bill_id);
create table ship_doc_lines (doc_id int not null references ship_docs, product_id int not null references products, qty numeric(18,4) not null check (qty > 0), value numeric(18,2) not null, primary key (doc_id, product_id));

drop view stock_position;
create view stock_position as
select p.id as product_id,
  coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind not in ('transit','blocked','van')), 0) as on_hand,
  coalesce((select sum(value) from stock_balances where product_id = p.id), 0) as value,
  coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind = 'blocked'), 0) as blocked,
  coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind = 'van'), 0) as loaded,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'sale' and o.status = 'confirmed'), 0)
  + coalesce((select sum(l.qty - l.issued_qty) from reservation_lines l join reservations r on r.id = l.reservation_id where l.product_id = p.id and r.status = 'open' and not l.closed and r.purpose <> 'transfer'), 0)
  + coalesce((select sum(c.qty) from production_components c join production_orders m on m.id = c.production_id where c.product_id = p.id and m.status = 'draft'), 0) as reserved,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'purchase' and o.status in ('draft','pending','confirmed')), 0)
  + coalesce((select sum(m.qty) from production_orders m where m.product_id = p.id and m.status in ('draft','issued')), 0)
  + coalesce((select sum(l.qty - l.ordered_qty) from requisition_progress l join requisitions r on r.id = l.requisition_id where l.product_id = p.id and r.status in ('draft','pending','approved')), 0)
  + coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind = 'transit'), 0) as incoming
from products p where p.type <> 'service';

do $$
declare t text;
begin
  foreach t in array array['ship_routes','ship_bills','ship_bill_lines','ship_docs'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t);
  end loop;
end $$;
