-- Outbound deliveries become documents of their own: created, changed, then posted (goods issue).
create table deliveries (
  id int generated always as identity primary key, number text not null unique, order_id int not null references orders, warehouse_id int not null references warehouses,
  date date not null, status text not null default 'open' check (status in ('open','posted','cancelled')), shipment_id int unique references shipments,
  ship_to text, contact text, phone text, notes text, created_by int references users,
  check ((status = 'posted') = (shipment_id is not null))
);
create index on deliveries (order_id);
create index on deliveries (status) where status = 'open';
create trigger physical before insert or update on deliveries for each row execute function physical_site('warehouse_id');
create table delivery_lines (
  id int generated always as identity primary key, delivery_id int not null references deliveries on delete cascade, order_line_id int not null references order_lines on delete cascade,
  qty numeric(18,4) not null check (qty > 0), picks jsonb, -- batches or serial numbers to hand over: [{code, qty}]
  unique (delivery_id, order_line_id)
);
create index on delivery_lines (order_line_id);

-- Goods issues posted before this version
insert into deliveries (number, order_id, warehouse_id, date, status, shipment_id, created_by)
select number, order_id, warehouse_id, date, 'posted', id, created_by from shipments where kind = 'delivery' order by id;
insert into delivery_lines (delivery_id, order_line_id, qty) select d.id, l.order_line_id, sum(l.qty) from shipment_lines l join deliveries d on d.shipment_id = l.shipment_id group by 1, 2;

-- A goods issue can be reversed until it is invoiced
alter table shipments drop constraint shipments_kind_check, add constraint shipments_kind_check check (kind in ('delivery','receipt','sale_return','purchase_return','reversal')),
  add reverses_id int unique references shipments, add check ((kind = 'reversal') = (reverses_id is not null));

-- Confirmed orders can be changed: whoever changed one cannot approve it either
alter table orders add changed_by int references users;
alter table wave_lines drop constraint wave_lines_order_line_id_fkey, add constraint wave_lines_order_line_id_fkey foreign key (order_line_id) references order_lines on delete cascade,
  drop constraint wave_lines_transfer_line_id_fkey, add constraint wave_lines_transfer_line_id_fkey foreign key (transfer_line_id) references transfer_lines on delete cascade;

-- The text of a posted entry may be corrected (and is audited); its figures, dates and accounts may not
create function memo_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and to_jsonb(new) - 'memo' = to_jsonb(old) - 'memo' then return new; end if;
  raise exception 'ERP_IMMUTABLE: % rows cannot be changed once posted', tg_table_name;
end $$;
drop trigger immutable on journal_entries;
create trigger immutable before update or delete on journal_entries for each row execute function memo_only();
create trigger audit after update on journal_entries for each row execute function audit();

do $$
declare t text;
begin
  foreach t in array array['deliveries','delivery_lines'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t);
  end loop;
end $$;
