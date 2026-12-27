-- Supply chain: sites, lots and expiry, requisitions, stock transfer orders, allocation, waves,
-- damaged/expired stock, barcodes and knock-down kits.
-- Goods on the road and goods set aside are ordinary stock in system-managed sites ('transit',
-- 'blocked'), so quantity, value and GL rules apply to them without exceptions.

-- ───────────── Sites ─────────────
alter table warehouses
  add kind text not null default 'warehouse' check (kind in ('depot','warehouse','store','transit','blocked')),
  add parent_id int references warehouses,  -- blocked stock belongs to a physical site
  add source_id int references warehouses,  -- the depot that replenishes this site
  add address text,
  add check ((kind = 'blocked') = (parent_id is not null)),
  add check (source_id <> id);
create unique index warehouses_one_transit on warehouses (kind) where kind = 'transit';
create unique index warehouses_one_blocked on warehouses (parent_id) where kind = 'blocked';

create function guard_site() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.kind <> old.kind and (old.kind in ('transit','blocked') or new.kind in ('transit','blocked')) then
    raise exception 'ERP_SYSTEM_SITE: %', old.code;
  end if;
  if new.source_id is not null and exists (
    with recursive up(id) as (select new.source_id union select w.source_id from up join warehouses w on w.id = up.id where w.source_id is not null)
    select 1 from up where id = new.id) then
    raise exception 'ERP_SOURCE_LOOP: %', new.code;
  end if;
  return new;
end $$;
create trigger guard before insert or update on warehouses for each row execute function guard_site();

-- Documents are raised against physical sites; system sites are only reached through their own processes.
create function physical_site() returns trigger language plpgsql as $$
declare j jsonb := to_jsonb(new); k text; bad text;
begin
  foreach k in array tg_argv loop
    select code into bad from warehouses where id = (j->>k)::int and kind in ('transit','blocked');
    if found then raise exception 'ERP_SYSTEM_SITE: %', bad; end if;
  end loop;
  return new;
end $$;
create trigger physical before insert or update on orders for each row execute function physical_site('warehouse_id');
create trigger physical before insert or update on production_orders for each row execute function physical_site('warehouse_id');
create trigger physical before insert or update on inventory_docs for each row execute function physical_site('warehouse_id', 'to_warehouse_id');

-- ───────────── Products: lots, planning data, barcodes ─────────────
alter table products
  add track_lots boolean not null default false,
  add shelf_life_days int check (shelf_life_days > 0),
  add lead_time_days int not null default 7 check (lead_time_days between 0 and 730),
  add pack_qty numeric(18,4) not null default 1 check (pack_qty > 0); -- replenishment comes in multiples of this
create or replace function guard_product() returns trigger language plpgsql as $$
begin
  if new.type <> old.type and (exists (select 1 from stock_moves where product_id = old.id) or exists (select 1 from order_lines where product_id = old.id)) then
    raise exception 'ERP_IN_USE: product % already has movements', old.sku;
  end if;
  if new.track_lots <> old.track_lots and exists (select 1 from stock_balances where product_id = old.id and qty > 0) then
    raise exception 'ERP_LOTS_IN_STOCK: %', old.sku;
  end if;
  return new;
end $$;

create table product_barcodes (
  id int generated always as identity primary key, code text not null, product_id int not null references products,
  uom text not null default 'كرتون', factor numeric(18,4) not null default 1 check (factor > 0) -- stock units per scan
);
-- UPC-A, EAN-13 and GTIN-14 of one item differ only in leading zeros
create function norm_barcode(text) returns text language sql immutable as $$ select case when $1 ~ '^\d+$' then ltrim($1, '0') else upper($1) end $$;
create unique index product_barcodes_code on product_barcodes (norm_barcode(code));
create index products_barcode_norm on products (norm_barcode(barcode));
create function unique_barcode() returns trigger language plpgsql as $$
declare c text := case tg_table_name when 'products' then to_jsonb(new)->>'barcode' else to_jsonb(new)->>'code' end;
begin
  if c is null then return new; end if;
  perform pg_advisory_xact_lock(4713, hashtext(norm_barcode(c)));
  if exists (select 1 from products p where norm_barcode(p.barcode) = norm_barcode(c) and not (tg_table_name = 'products' and p.id = new.id))
     or exists (select 1 from product_barcodes b where norm_barcode(b.code) = norm_barcode(c) and not (tg_table_name = 'product_barcodes' and b.id = new.id)) then
    raise exception 'ERP_BARCODE_USED: %', c;
  end if;
  return new;
end $$;
create trigger one_barcode before insert or update of barcode on products for each row execute function unique_barcode();
create trigger one_barcode before insert or update on product_barcodes for each row execute function unique_barcode();

create table site_products ( -- per-site shelf position and stock limits
  id int generated always as identity primary key, warehouse_id int not null references warehouses, product_id int not null references products,
  bin text, min_qty numeric(18,4) not null default 0 check (min_qty >= 0), max_qty numeric(18,4) not null default 0 check (max_qty >= 0),
  unique (warehouse_id, product_id), check (max_qty = 0 or max_qty >= min_qty)
);
create trigger physical before insert or update on site_products for each row execute function physical_site('warehouse_id');

create table lots (
  id int generated always as identity primary key, product_id int not null references products, code text not null,
  expiry_date date, created_at timestamptz not null default now(), unique (product_id, code)
);
create index on lots (expiry_date);
create table lot_balances (lot_id int references lots, warehouse_id int references warehouses, qty numeric(18,4) not null default 0 check (qty >= 0), primary key (lot_id, warehouse_id));
create table lot_moves (id int generated always as identity primary key, move_id int not null references stock_moves, lot_id int not null references lots, qty numeric(18,4) not null check (qty <> 0));
create index on lot_moves (move_id);
create index on lot_moves (lot_id);
create trigger immutable before update or delete on lot_moves for each row execute function forbid_change();

-- ───────────── Purchase requisitions (PR) ─────────────
create table requisitions (
  id int generated always as identity primary key, number text not null unique, date date not null, required_date date, warehouse_id int not null references warehouses,
  department_id int references departments, origin text not null default 'manual' check (origin in ('manual','planning')), reason text,
  status text not null default 'draft' check (status in ('draft','pending','approved','rejected','cancelled')),
  created_by int references users, approved_by int references users
);
create table requisition_lines (
  id int generated always as identity primary key, requisition_id int not null references requisitions on delete cascade, product_id int not null references products,
  qty numeric(18,4) not null check (qty > 0), supplier_id int references partners, price numeric(18,4) check (price >= 0), unique (requisition_id, product_id)
);
create trigger physical before insert or update on requisitions for each row execute function physical_site('warehouse_id');
alter table orders add requisition_id int references requisitions, add priority int not null default 5 check (priority between 1 and 9);
create index on orders (requisition_id) where requisition_id is not null;
-- Ordered quantity is always derived from live purchase orders, so cancelling a PO reopens the requisition by itself.
create view requisition_progress as
select l.*, least(l.qty, coalesce((select sum(case when o.status = 'done' then ol.moved_qty else ol.qty end) from orders o join order_lines ol on ol.order_id = o.id
  where o.requisition_id = l.requisition_id and ol.product_id = l.product_id and o.status <> 'cancelled'), 0)) as ordered_qty
from requisition_lines l;

-- ───────────── Goods receipt details ─────────────
create table waves (
  id int generated always as identity primary key, number text not null unique, date date not null, warehouse_id int not null references warehouses,
  status text not null default 'open' check (status in ('open','done','cancelled')), created_by int references users
);
create trigger physical before insert or update on waves for each row execute function physical_site('warehouse_id');
alter table shipments add delivery_note text, add wave_id int references waves;
alter table shipment_lines add damaged_qty numeric(18,4) not null default 0 check (damaged_qty >= 0), add check (damaged_qty <= qty);

-- ───────────── Stock transfer orders (STO) ─────────────
create table transfers (
  id int generated always as identity primary key, number text not null unique, date date not null, expected_date date,
  from_id int not null references warehouses, to_id int not null references warehouses, priority int not null default 5 check (priority between 1 and 9),
  status text not null default 'draft' check (status in ('draft','confirmed','done','cancelled')),
  origin text not null default 'manual' check (origin in ('manual','planning','allocation')), notes text, created_by int references users, check (from_id <> to_id)
);
create index on transfers (status);
create trigger physical before insert or update on transfers for each row execute function physical_site('from_id', 'to_id');
create table transfer_lines (
  id int generated always as identity primary key, transfer_id int not null references transfers on delete cascade, product_id int not null references products,
  qty numeric(18,4) not null check (qty > 0), shipped_qty numeric(18,4) not null default 0, received_qty numeric(18,4) not null default 0,
  damaged_qty numeric(18,4) not null default 0 check (damaged_qty >= 0), lost_qty numeric(18,4) not null default 0 check (lost_qty >= 0),
  unique (transfer_id, product_id), check (shipped_qty between 0 and qty), check (received_qty >= 0 and received_qty + damaged_qty + lost_qty <= shipped_qty)
);
create index on transfer_lines (product_id);
create table transfer_lots (line_id int references transfer_lines, lot_id int references lots, qty numeric(18,4) not null check (qty >= 0), primary key (line_id, lot_id)); -- lots on the road

-- ───────────── Allocation and wave picking ─────────────
create table allocations ( -- stock promised to one demand line; nobody else can take it
  id int generated always as identity primary key, order_line_id int unique references order_lines on delete cascade, transfer_line_id int unique references transfer_lines on delete cascade,
  product_id int not null references products, warehouse_id int not null references warehouses, qty numeric(18,4) not null check (qty > 0),
  wave_id int references waves, check (num_nonnulls(order_line_id, transfer_line_id) = 1)
);
create index on allocations (product_id, warehouse_id);
create table wave_lines (
  id int generated always as identity primary key, wave_id int not null references waves, order_line_id int references order_lines, transfer_line_id int references transfer_lines,
  product_id int not null references products, lot_id int references lots, qty numeric(18,4) not null check (qty > 0),
  picked_qty numeric(18,4) check (picked_qty between 0 and qty), picked_by int references users, picked_at timestamptz,
  check (num_nonnulls(order_line_id, transfer_line_id) = 1)
);
create index on wave_lines (wave_id);
create index on wave_lines (lot_id) where lot_id is not null;

-- ───────────── Damaged, expired, restored, scrapped ─────────────
alter table inventory_docs drop constraint inventory_docs_kind_check;
alter table inventory_docs add constraint inventory_docs_kind_check check (kind in ('adjustment','count','transfer','opening','damage','expired','restore','scrap'));

-- ───────────── Knock-down kits (CKD / SKD) ─────────────
alter table boms add kind text not null default 'make' check (kind in ('make','kit'));
create table kd_orders (
  id int generated always as identity primary key, number text not null unique, date date not null, direction text not null check (direction in ('assemble','disassemble')),
  product_id int not null references products, bom_id int not null references boms, warehouse_id int not null references warehouses,
  qty numeric(18,4) not null check (qty > 0), value numeric(18,2) not null default 0, created_by int references users
);
create trigger physical before insert or update on kd_orders for each row execute function physical_site('warehouse_id');
create table kd_lines (id int generated always as identity primary key, kd_id int not null references kd_orders, product_id int not null references products, qty numeric(18,4) not null check (qty > 0), value numeric(18,2) not null);
create index on kd_lines (kd_id);

-- ───────────── Existing companies: new accounts, permission and numbering ─────────────
insert into accounts (code, name, name_en, type, parent_id)
select v.code, v.name, v.name_en, 'expense', (select id from accounts where code = '5')
from (values ('5106', 'خسائر بضاعة تالفة', 'Damaged goods'), ('5107', 'خسائر بضاعة منتهية الصلاحية', 'Expired goods'), ('5108', 'عجز بضاعة بالطريق', 'Goods lost in transit')) v (code, name, name_en)
where exists (select 1 from accounts) on conflict (code) do nothing;
-- if the company already uses such a code for something else, fall back to its inventory adjustment account
insert into account_map (key, label, label_en, account_id)
select v.key, v.name, v.name_en, coalesce((select id from accounts where code = v.code and name_en = v.name_en and type = 'expense'), m.account_id)
from (values ('damage_loss', '5106', 'خسائر بضاعة تالفة', 'Damaged goods'), ('expired_loss', '5107', 'خسائر بضاعة منتهية الصلاحية', 'Expired goods'), ('transit_loss', '5108', 'عجز بضاعة بالطريق', 'Goods lost in transit')) v (key, code, name, name_en)
cross join account_map m where m.key = 'inventory_adjustment';
update roles set permissions = permissions || '{inventory:approve}' where name_en = 'Finance manager' and not permissions && '{inventory:approve,*}';
-- "PR" now means purchase requisition; supplier returns continue their own count as RTV
update sequences set prefix = 'RTV' where prefix = 'PR';

do $$
declare t text;
begin
  foreach t in array array['product_barcodes','site_products','lots','requisitions','requisition_lines','transfers','transfer_lines','waves','kd_orders'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t);
  end loop;
end $$;

-- Company-wide quantity picture. Blocked stock is not available; goods on the road are on their way in.
drop view stock_position;
create view stock_position as
select p.id as product_id,
  coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind not in ('transit','blocked')), 0) as on_hand,
  coalesce((select sum(value) from stock_balances where product_id = p.id), 0) as value,
  coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind = 'blocked'), 0) as blocked,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'sale' and o.status = 'confirmed'), 0)
  + coalesce((select sum(c.qty) from production_components c join production_orders m on m.id = c.production_id where c.product_id = p.id and m.status = 'draft'), 0) as reserved,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'purchase' and o.status in ('draft','pending','confirmed')), 0)
  + coalesce((select sum(m.qty) from production_orders m where m.product_id = p.id and m.status in ('draft','issued')), 0)
  + coalesce((select sum(l.qty - l.ordered_qty) from requisition_progress l join requisitions r on r.id = l.requisition_id where l.product_id = p.id and r.status in ('draft','pending','approved')), 0)
  + coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind = 'transit'), 0) as incoming
from products p where p.type <> 'service';
