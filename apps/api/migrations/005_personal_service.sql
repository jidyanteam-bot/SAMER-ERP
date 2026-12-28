-- Personal finance, subscriptions, maintenance, customer service, expense claims, saved reports and two-step sign-in

-- ───────────── Personal: belongs to one user, whichever company they work in ─────────────
-- Kept once, beside the user accounts, and never copied to the audit log, which administrators read.
do $$ begin if current_schema() = 'public' then
  create table me_wallets (
    id int generated always as identity primary key, user_id int not null references users, name text not null, kind text not null check (kind in ('cash','bank','card','savings')),
    opening numeric(18,2) not null default 0, active boolean not null default true, unique (user_id, name)
  );
  create table me_goals (
    id int generated always as identity primary key, user_id int not null references users, name text not null, target numeric(18,2) not null check (target > 0), due_date date, active boolean not null default true
  );
  create table me_debts (
    id int generated always as identity primary key, user_id int not null references users, person text not null, direction text not null check (direction in ('lent','borrowed')),
    amount numeric(18,2) not null check (amount > 0), date date not null, due_date date, note text
  );
  create table me_bills (
    id int generated always as identity primary key, user_id int not null references users, name text not null, category text not null, amount numeric(18,2) not null check (amount > 0),
    wallet_id int not null references me_wallets, every text not null check (every in ('week','month','quarter','year')), next_date date not null, anchor int not null, active boolean not null default true
  );
  create table me_entries (
    id int generated always as identity primary key, user_id int not null references users, date date not null,
    kind text not null check (kind in ('income','expense','transfer','goal_in','goal_out','lend','borrow','collect','repay')),
    wallet_id int not null references me_wallets, to_wallet_id int references me_wallets, category text, amount numeric(18,2) not null check (amount > 0), note text,
    goal_id int references me_goals on delete cascade, debt_id int references me_debts on delete cascade, bill_id int references me_bills on delete set null,
    check ((kind = 'transfer') = (to_wallet_id is not null) and to_wallet_id is distinct from wallet_id), check ((kind in ('income','expense')) = (category is not null)),
    check ((kind in ('goal_in','goal_out')) = (goal_id is not null)), check ((kind in ('lend','borrow','collect','repay')) = (debt_id is not null))
  );
  create index on me_entries (user_id, date);
  create table me_budgets (id int generated always as identity primary key, user_id int not null references users, category text not null, amount numeric(18,2) not null check (amount > 0), unique (user_id, category));
  create table me_tasks (id int generated always as identity primary key, user_id int not null references users, title text not null, body text, due_date date, done boolean not null default false, created_at timestamptz not null default now());

  create table totp (user_id int primary key references users on delete cascade, secret text not null, enabled boolean not null default false, last_step bigint not null default 0, recovery text[] not null default '{}');
end if; end $$;

-- ───────────── Documents that repeat ─────────────
create table recurring (
  id int generated always as identity primary key, number text not null unique, kind text not null check (kind in ('sale','journal')), name text not null, partner_id int references partners,
  every int not null check (every between 1 and 60), start_date date not null, next_date date not null, end_date date, currency text references currencies, lines jsonb not null,
  status text not null default 'active' check (status in ('active','paused','ended')), created_by int references users, check ((kind = 'sale') = (partner_id is not null))
);
create table recurring_runs (
  recurring_id int not null references recurring, date date not null, invoice_id int references invoices, entry_id int references journal_entries, primary key (recurring_id, date)
);

-- ───────────── Maintenance ─────────────
create table equipment (
  id int generated always as identity primary key, code text not null unique, name text not null, asset_id int references assets, location text, serial text, cost_center_id int references cost_centers,
  every_days int check (every_days > 0), next_service date, active boolean not null default true, check (every_days is null or next_service is not null)
);
create table work_orders (
  id int generated always as identity primary key, number text not null unique, equipment_id int not null references equipment, kind text not null check (kind in ('preventive','repair')), date date not null,
  description text not null, employee_id int references employees, status text not null default 'open' check (status in ('open','done','cancelled')), done_on date, hours numeric(8,2) not null default 0 check (hours >= 0),
  downtime numeric(8,2) not null default 0 check (downtime >= 0), parts_cost numeric(18,2) not null default 0, notes text, created_by int references users
);
create unique index on work_orders (equipment_id) where status = 'open' and kind = 'preventive';
create table work_order_parts (id int generated always as identity primary key, work_order_id int not null references work_orders, product_id int not null references products, warehouse_id int not null references warehouses, qty numeric(18,4) not null check (qty > 0), value numeric(18,2) not null);

-- ───────────── Customer service ─────────────
create table tickets (
  id int generated always as identity primary key, number text not null unique, partner_id int references partners, contact text, subject text not null, description text,
  priority text not null check (priority in ('urgent','high','normal','low')), status text not null default 'new' check (status in ('new','doing','waiting','solved','closed')),
  assignee_id int references users, created_at timestamptz not null default now(), due_at timestamptz not null, solved_at timestamptz, rating int check (rating between 1 and 5), created_by int references users
);
create table ticket_notes (id int generated always as identity primary key, ticket_id int not null references tickets, body text not null, user_id int references users, at timestamptz not null default now());

-- ───────────── Expense claims ─────────────
create table claims (
  id int generated always as identity primary key, number text not null unique, employee_id int not null references employees, date date not null, purpose text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','paid')), total numeric(18,2) not null, reason text, created_by int references users, decided_by int references users
);
create table claim_lines (
  id int generated always as identity primary key, claim_id int not null references claims on delete cascade, date date not null, description text not null, account_id int not null references accounts,
  amount numeric(18,2) not null check (amount > 0), tax numeric(18,2) not null default 0 check (tax >= 0), cost_center_id int references cost_centers, project_id int references projects
);
create index on claim_lines (claim_id);

-- ───────────── Reports people build themselves ─────────────
create table saved_reports (id int generated always as identity primary key, name text not null, definition jsonb not null, shared boolean not null default false, user_id int not null references users);

-- Accounts for companies that already exist; a new one gets them from bootstrap.ts
create temp table accounts_005 (key text, code text, name text, name_en text, type text, parent text, control boolean) on commit drop;
insert into accounts_005 values
  ('staff_payable', '2135', 'مستحقات الموظفين عن المصروفات', 'Employee expenses payable', 'liability', '2', true),
  ('maintenance_expense', '5307', 'صيانة وإصلاح', 'Repairs and maintenance', 'expense', '5', false);
update accounts_005 n set code = n.code || '-SAM' where exists (select 1 from accounts where code = n.code);
insert into accounts (code, name, name_en, type, parent_id, is_control)
select n.code, n.name, n.name_en, n.type, (select id from accounts where code = n.parent and is_group), n.control from accounts_005 n where exists (select 1 from accounts);
insert into account_map (key, label, label_en, account_id) select n.key, n.name, n.name_en, a.id from accounts_005 n join accounts a on a.code = n.code;

do $$
declare t text;
begin
  foreach t in array array['recurring','equipment','work_orders','tickets','ticket_notes','claims','claim_lines','saved_reports'] loop
    execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t);
  end loop;
end $$;
