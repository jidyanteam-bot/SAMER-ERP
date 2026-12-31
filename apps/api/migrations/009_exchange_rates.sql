-- What each source said a unit of a currency was worth in Sudanese pounds, one line per source, currency and day.
create table fx_rates (
  id int generated always as identity primary key, source text not null, currency text not null check (currency ~ '^[A-Z]{3}$'), on_date date not null,
  buy numeric(24,12) not null check (buy > 0), sell numeric(24,12) not null check (sell > 0), url text,
  user_id int references users, fetched_at timestamptz not null default now(), unique (source, currency, on_date)
);
create index on fx_rates (currency, on_date);
-- When the sources were last read, what went wrong, and what waits for a decision.
create table fx_state (only_one bool primary key default true check (only_one), checked_at timestamptz, errors jsonb not null default '{}', held jsonb not null default '[]');
insert into fx_state default values;
-- Every change of a rate the documents use, whichever screen made it.
create table fx_changes (
  id int generated always as identity primary key, currency text not null, old_rate numeric(24,12), new_rate numeric(24,12) not null,
  source text, user_id int, at timestamptz not null default now()
);
create function log_rate() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' or new.rate <> old.rate then
    insert into fx_changes (currency, old_rate, new_rate, source, user_id)
    values (new.code, case when tg_op = 'UPDATE' then old.rate end, new.rate, coalesce(nullif(current_setting('app.fx_source', true), ''), 'manual'), nullif(current_setting('app.user_id', true), '')::int);
  end if;
  return null;
end $$;
create trigger log_rate after insert or update on currencies for each row execute function log_rate();
