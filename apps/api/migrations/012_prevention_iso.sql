-- A problem is believed only when it is seen in two separate rounds.
alter table rca_cases add seen int not null default 1, add seen_at timestamptz not null default now();
update rca_cases set seen = 2;
-- How many requests were answered, so that errors can be judged against the work done.
create table rca_traffic (day date primary key, requests int not null default 0, errors int not null default 0);
-- What is done so that a cause does not come back, and whether it held.
create table rca_preventions (
  id int generated always as identity primary key, case_id int not null references rca_cases on delete cascade, key text not null, strength text not null check (strength in ('eliminate','proof','detect','train')), ar text not null, en text not null,
  status text not null default 'open' check (status in ('open','done','effective','ineffective','cancelled')), owner_id int references users, due_on date not null, done_on date, check_on date, evidence text, auto boolean not null default false,
  created_by int references users, created_at timestamptz not null default now(), reminded_at timestamptz, unique (case_id, key)
);
create table certificates (
  id int generated always as identity primary key, partner_id int references partners, standard text not null, edition int check (edition between 1987 and 2100), number text not null, scope text, issuer text not null, accreditor text,
  issued_on date not null, expires_on date not null, last_audit_on date, state text not null default 'active' check (state in ('active','suspended','withdrawn')), notes text, active boolean not null default true,
  verified_on date, verified_by int references users, verified_result text check (verified_result in ('found','mismatch','not_found')), verified_source text, created_by int references users, check (expires_on > issued_on)
);
create index on certificates (partner_id);
alter table partners add needs_certificate text;
create table iso_reviews (
  standard text not null, clause text not null, status text not null check (status in ('met','partial','gap','na')), note text, reviewed_on date not null, reviewed_by int references users, primary key (standard, clause)
);
do $$ declare t text; begin
  foreach t in array array['certificates','rca_preventions'] loop execute format('create trigger audit after insert or update or delete on %I for each row execute function audit()', t); end loop;
end $$;
