-- People sign in with a short name that stands for their company e-mail: sara for sara@company.com.
alter table users add column username text;
-- A name from an e-mail: what stands before the @, with a number after it when someone already has it.
create function name_user() returns trigger language plpgsql as $$
declare base text; n int := 1; taken boolean;
begin
  new.username := lower(btrim(new.username));
  if coalesce(new.username, '') = '' then
    base := btrim(left(regexp_replace(lower(split_part(new.email, '@', 1)), '[^a-z0-9._-]', '', 'g'), 40), '._-');
    if length(base) < 2 then base := 'user' || base; end if;
    new.username := base;
    loop
      execute format('select exists (select 1 from %I.users where username = $1 and id is distinct from $2)', tg_table_schema) into taken using new.username, new.id;
      exit when not taken;
      n := n + 1; new.username := base || n;
    end loop;
  end if;
  return new;
end $$;
create trigger name_user before insert or update on users for each row execute function name_user();
do $$ declare r record; begin for r in select id from users order by id loop update users set username = null where id = r.id; end loop; end $$;
alter table users alter column username set not null;
alter table users add constraint username_form check (username ~ '^[a-z0-9][a-z0-9._-]{1,49}$');
create unique index users_username on users (username);
insert into settings values ('email_domain', '""') on conflict (key) do nothing;
