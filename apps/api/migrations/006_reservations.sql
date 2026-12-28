-- Reservations, goods issues for internal use, goods movements on hold, and a record of what was printed

-- ───────────── Reservations: material somebody will need, for whom and by when ─────────────
create table reservations (
  id int generated always as identity primary key, number text not null unique, date date not null, need_date date not null,
  purpose text not null check (purpose in ('cost_center','project','production','maintenance','transfer')), warehouse_id int not null references warehouses,
  cost_center_id int references cost_centers, project_id int references projects, production_id int references production_orders, work_order_id int references work_orders, to_warehouse_id int references warehouses,
  account_id int references accounts, recipient text, priority int not null default 5 check (priority between 1 and 9), notes text,
  status text not null default 'open' check (status in ('open','done','cancelled')), created_by int references users,
  check (need_date >= date), check (to_warehouse_id is distinct from warehouse_id),
  constraint reservation_target check ((purpose = 'cost_center') <= (cost_center_id is not null) and (purpose = 'project') <= (project_id is not null) and (purpose = 'production') = (production_id is not null)
    and (purpose = 'maintenance') = (work_order_id is not null) and (purpose = 'transfer') = (to_warehouse_id is not null))
);
create index on reservations (status, need_date);
create table reservation_lines (
  id int generated always as identity primary key, reservation_id int not null references reservations on delete cascade, product_id int not null references products,
  qty numeric(18,4) not null check (qty > 0), issued_qty numeric(18,4) not null default 0, closed boolean not null default false, note text, check (issued_qty between 0 and qty)
);
create index on reservation_lines (reservation_id);
create index on reservation_lines (product_id);
create trigger physical before insert or update on reservations for each row execute function physical_site('warehouse_id', 'to_warehouse_id');

alter table allocations add reservation_line_id int unique references reservation_lines on delete cascade;
alter table allocations drop constraint allocations_check, add constraint allocations_check check (num_nonnulls(order_line_id, transfer_line_id, reservation_line_id) = 1);

-- ───────────── Goods issues to cost centres, projects, production and maintenance ─────────────
alter table inventory_docs drop constraint inventory_docs_kind_check;
alter table inventory_docs add constraint inventory_docs_kind_check check (kind in ('adjustment','count','transfer','opening','damage','expired','restore','scrap','issue','issue_return')),
  add purpose text check (purpose in ('cost_center','project','production','maintenance')), add cost_center_id int references cost_centers, add project_id int references projects, add production_id int references production_orders,
  add work_order_id int references work_orders, add account_id int references accounts, add recipient text, add reservation_id int references reservations, add reverses_id int references inventory_docs,
  add constraint inventory_docs_purpose check ((kind in ('issue','issue_return')) = (purpose is not null));
create table inventory_doc_lines ( -- what was issued line by line, so that it can come back
  id int generated always as identity primary key, doc_id int not null references inventory_docs, product_id int not null references products, reservation_line_id int references reservation_lines,
  qty numeric(18,4) not null check (qty > 0), value numeric(18,2) not null, returned_qty numeric(18,4) not null default 0, returned_value numeric(18,2) not null default 0, check (returned_qty between 0 and qty)
);
create index on inventory_doc_lines (doc_id);
create index on inventory_doc_lines (reservation_line_id);

-- ───────────── Work put aside before posting; printed documents ─────────────
create table held_docs (id int generated always as identity primary key, user_id int not null references users on delete cascade, kind text not null, title text not null, data jsonb not null, at timestamptz not null default now());
create index on held_docs (user_id, kind);
create table print_log (
  id int generated always as identity primary key, output text not null, doc_type text not null, doc_id int not null, number text, format text not null check (format in ('print','pdf','xlsx')), copies int not null default 1, lang text not null, user_id int references users, at timestamptz not null default now()
);
create index on print_log (doc_type, doc_id);

drop view stock_position;
create view stock_position as
select p.id as product_id,
  coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind not in ('transit','blocked')), 0) as on_hand,
  coalesce((select sum(value) from stock_balances where product_id = p.id), 0) as value,
  coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind = 'blocked'), 0) as blocked,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'sale' and o.status = 'confirmed'), 0)
  + coalesce((select sum(l.qty - l.issued_qty) from reservation_lines l join reservations r on r.id = l.reservation_id where l.product_id = p.id and r.status = 'open' and not l.closed and r.purpose <> 'transfer'), 0)
  + coalesce((select sum(c.qty) from production_components c join production_orders m on m.id = c.production_id where c.product_id = p.id and m.status = 'draft'), 0) as reserved,
  coalesce((select sum(l.qty - l.moved_qty) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.side = 'purchase' and o.status in ('draft','pending','confirmed')), 0)
  + coalesce((select sum(m.qty) from production_orders m where m.product_id = p.id and m.status in ('draft','issued')), 0)
  + coalesce((select sum(l.qty - l.ordered_qty) from requisition_progress l join requisitions r on r.id = l.requisition_id where l.product_id = p.id and r.status in ('draft','pending','approved')), 0)
  + coalesce((select sum(b.qty) from stock_balances b join warehouses w on w.id = b.warehouse_id where b.product_id = p.id and w.kind = 'transit'), 0) as incoming
from products p where p.type <> 'service';

-- Accounts for companies that already exist; a new one gets them from bootstrap.ts
create temp table accounts_006 (key text, code text, name text, name_en text, type text, parent text, control boolean) on commit drop;
insert into accounts_006 values ('consumption_expense', '5308', 'مواد ومستلزمات مستهلكة', 'Materials and supplies consumed', 'expense', '5', false);
update accounts_006 n set code = n.code || '-SAM' where exists (select 1 from accounts where code = n.code);
insert into accounts (code, name, name_en, type, parent_id, is_control)
select n.code, n.name, n.name_en, n.type, (select id from accounts where code = n.parent and is_group), n.control from accounts_006 n where exists (select 1 from accounts);
insert into account_map (key, label, label_en, account_id) select n.key, n.name, n.name_en, a.id from accounts_006 n join accounts a on a.code = n.code;
insert into settings (key, value) select 'print', '{"paper":"A4","lang":"screen","footer":"","terms":"","signatures":true,"logo":true}' where exists (select 1 from settings) on conflict do nothing;

-- Stock set aside is called blocked; "held" now belongs to reservations
update warehouses set name = replace(name, ' – محجوز (تالف/منتهي)', ' – معزول (تالف/منتهي)') where kind = 'blocked';

do $$
declare t text;
begin
  foreach t in array array['reservations','reservation_lines'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t);
  end loop;
end $$;
