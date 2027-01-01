-- What went wrong while the system was working, counted per day, so that repeated faults can be traced to one cause.
create table rca_events (
  id int generated always as identity primary key, day date not null, kind text not null check (kind in ('error','refused','slow')), route text not null, code text not null default '', ar text not null default '', en text not null default '',
  place text not null default '', count int not null default 0, users int[] not null default '{}', worst_ms int not null default 0, first_at timestamptz not null default now(), last_at timestamptz not null default now(),
  unique (day, kind, route, code, en)
);
-- One problem, its tested causes, the chain of whys, and everything that was done about it.
create table rca_cases (
  id int generated always as identity primary key, rule text not null, subject text not null, perm text not null, write_perm text not null, ar text not null, en text not null, link text,
  status text not null default 'open' check (status in ('open','fixing','person','resolved','dismissed')),
  severity int not null check (severity between 1 and 10), occurrence int not null check (occurrence between 1 and 10), detection int not null check (detection between 1 and 10), rpn int generated always as (severity * occurrence * detection) stored,
  causes jsonb not null default '[]', actions jsonb not null default '[]', tried text[] not null default '{}', recurrences int not null default 0, note text,
  first_at timestamptz not null default now(), last_at timestamptz not null default now(), fixed_at timestamptz, check_at timestamptz, resolved_at timestamptz, told_at timestamptz, closed_by int references users,
  unique (rule, subject)
);
create table rca_state (only_one bool primary key default true check (only_one), last_at timestamptz, checks int not null default 0);
insert into rca_state default values;
insert into settings values ('root_cause', '{"auto":"full"}') on conflict (key) do nothing;
