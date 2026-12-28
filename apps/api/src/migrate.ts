import { randomBytes } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { companySchemas, db, useSchema, type Tx } from './db.ts'
import { bootstrap } from './bootstrap.ts'
import { hashPassword } from './modules/admin.ts'

const dir = new URL('../migrations/', import.meta.url)
const files = async () => (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()

async function apply(sql: Tx, name: string) {
  if ((await sql`select 1 from migrations where name = ${name}`).length) return false
  await sql.unsafe(await readFile(new URL(name, dir), 'utf8'))
  await sql`insert into migrations (name) values (${name})`
  return true
}

/** A new company: its own schema with every migration applied, inside the caller's transaction. */
export async function createCompanySchema(sql: Tx, schema: string) {
  await sql`create schema ${sql(schema)}`
  await useSchema(sql, schema)
  await sql`create table migrations (name text primary key, at timestamptz not null default now())`
  for (const name of await files()) await apply(sql, name)
}

/** Applies new SQL files in order, each in its own transaction, to every company; safe to run from several instances. */
export async function migrate() {
  await db`create table if not exists public.companies (id int generated always as identity primary key, schema text not null unique, name text not null default '', created_at timestamptz not null default now())`
  await db`insert into public.companies (schema) select 'public' where not exists (select 1 from public.companies) on conflict do nothing`
  for (const schema of await companySchemas()) for (const name of await files()) {
    await db.begin(async (t) => {
      const sql = t as unknown as Tx
      await sql`select pg_advisory_xact_lock(4710)`
      await useSchema(sql, schema)
      await sql`create table if not exists migrations (name text primary key, at timestamptz not null default now())`
      if (await apply(sql, name)) console.log(`migrated ${name}${schema === 'public' ? '' : ` in ${schema}`}`)
    })
  }
  await db`alter table public.sessions add column if not exists company_id int not null default 1 references public.companies`
  if (process.env.TEMPLATE) return // an empty database to ship with the phone app: no company data, no sign-in

  const given = process.env.ADMIN_PASSWORD
  const password = given || randomBytes(9).toString('base64url')
  const email = process.env.ADMIN_EMAIL ?? 'admin@example.com'
  const password_hash = await hashPassword(password)
  const created = await db.begin(async (t) => {
    const sql = t as unknown as Tx
    await sql`select pg_advisory_xact_lock(4710)`
    if ((await sql`select 1 from users limit 1`).length) return false
    await bootstrap(sql, { email, name: 'مدير النظام', password_hash, currency: process.env.BASE_CURRENCY ?? 'SAR', company: 'شركتي' })
    return true
  })
  if (created && !given) console.log(`\n  First administrator: ${email}\n  Password (shown once): ${password}\n`)
}

if (import.meta.main ?? process.argv[1]?.endsWith('migrate.ts')) {
  await migrate()
  await db.end()
}
