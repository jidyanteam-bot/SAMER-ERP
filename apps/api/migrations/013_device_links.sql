-- Phones and computers linked to this system. Used in the first company only, like sessions.
create table device_links (
  id int generated always as identity primary key, key_hash text not null unique, user_id int not null references users on delete cascade, company_id int not null default 1,
  name text not null, kind text not null check (kind in ('phone','computer','browser')), created_at timestamptz not null default now(), created_by int references users, last_seen timestamptz not null default now(), last_ip text,
  ended_at timestamptz, ended_by text check (ended_by in ('host','device'))
);
create index on device_links (user_id);
-- An invitation is what the QR code carries. It works until its time or its number of devices is up.
create table link_invites (
  token_hash text primary key, user_id int not null references users on delete cascade, company_id int not null default 1, created_by int not null references users on delete cascade, uses_left int not null check (uses_left >= 0), expires_at timestamptz not null
);
alter table sessions add device_id int references device_links on delete cascade;
