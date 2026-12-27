import { randomBytes } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { db } from './db.ts'
import { bootstrap } from './bootstrap.ts'

const dir = new URL('../migrations/', import.meta.url)

/** Applies new SQL files in order, each in its own transaction; safe to run from several instances. */
export async function migrate() {
  await db`create table if not exists migrations (name text primary key, at timestamptz not null default now())`
  for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
    const text = await readFile(new URL(name, dir), 'utf8')
    await db.begin(async (sql) => {
      await sql`select pg_advisory_xact_lock(4710)`
      if ((await sql`select 1 from migrations where name = ${name}`).length) return
      await sql.unsafe(text)
      await sql`insert into migrations (name) values (${name})`
      console.log(`migrated ${name}`)
    })
  }
  const given = process.env.ADMIN_PASSWORD
  const password = given || randomBytes(9).toString('base64url')
  const email = process.env.ADMIN_EMAIL ?? 'admin@example.com'
  if ((await bootstrap(email, password)) && !given) console.log(`\n  First administrator: ${email}\n  Password (shown once): ${password}\n`)
}

if (import.meta.main ?? process.argv[1]?.endsWith('migrate.ts')) {
  await migrate()
  await db.end()
}
