import assert from 'node:assert/strict'
import type { FastifyInstance } from 'fastify'
import postgres from 'postgres'

// Every test file creates its own throw-away database, so files run in parallel and never touch real data.
const server = process.env.TEST_DATABASE_URL ?? 'postgres://nasaq:nasaq@localhost:5432/postgres'
const name = `nasaq_test_${process.pid}`
// EMBEDDED=1 runs the same tests on the database of the phone edition
const phone = process.env.EMBEDDED ? await (await import('../src/embedded.ts')).startDatabase(`/tmp/${name}`, undefined) : null
const root = phone ? null : postgres(server, { max: 1, onnotice: () => {} })
await root?.unsafe(`create database ${name}`)
if (!phone) process.env.DATABASE_URL = Object.assign(new URL(server), { pathname: `/${name}` }).href
process.env.ADMIN_PASSWORD = 'admin-password'
process.env.LOGIN_RATE_LIMIT = '1000'
process.env.BASE_CURRENCY ??= 'SAR' // the figures in these tests are written in riyals; currency.test.ts starts from the default

const { db } = await import('../src/db.ts')
const { migrate } = await import('../src/migrate.ts')
const { buildApp } = await import('../src/app.ts')

export { db }
export type Client = ReturnType<typeof client>
export const T = '2026-03-10'

export async function start() {
  const [d] = await db`select current_database() as name`
  if (!phone) assert.equal(d!.name, name, 'src modules were imported before helpers.ts chose the test database')
  await migrate()
  const app = await buildApp()
  return { app, admin: client(app, await login(app, 'admin@example.com', 'admin-password')), stop: async () => { await app.close(); await db.end(); await phone?.stop(); await root?.unsafe(`drop database ${name}`); await root?.end() } }
}
export async function login(app: FastifyInstance, email: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } })
  assert.equal(r.statusCode, 200, r.body)
  return r.cookies[0]!.value
}
export function client(app: FastifyInstance, sid: string) {
  const call = async (method: any, url: string, payload?: any) => {
    const r = await app.inject({ method, url: `/api${url}`, cookies: { sid }, ...(payload && { payload }) })
    return { status: r.statusCode, body: r.json() }
  }
  const ok = async (method: string, url: string, payload?: any) => {
    const r = await call(method, url, payload)
    assert.equal(r.status, 200, `${method} ${url}: ${JSON.stringify(r.body)}`)
    return r.body
  }
  return {
    call,
    get: (u: string) => ok('GET', u), post: (u: string, b?: any) => ok('POST', u, b), put: (u: string, b?: any) => ok('PUT', u, b),
    fails: async (status: number, method: string, url: string, payload?: any) => {
      const r = await call(method, url, payload)
      assert.equal(r.status, status, `${method} ${url}: ${JSON.stringify(r.body)}`)
      return r.body.error.en as string
    },
  }
}
export async function user(app: FastifyInstance, admin: Client, name: string, role: string) {
  const roles = (await admin.get('/roles')).rows
  await admin.post('/users', { name, email: `${name}@example.com`, password: 'password-123', role_id: roles.find((r: any) => r.name_en === role).id })
  return client(app, await login(app, `${name}@example.com`, 'password-123'))
}
/** Balance (debit − credit) of an account by code. */
export async function bal(code: string) {
  const [r] = await db`select coalesce(sum(debit - credit), 0)::text as v from journal_lines l join accounts a on a.id = l.account_id where a.code = ${code}`
  return Number(r!.v)
}
export async function assertIntegrity(c: Client) {
  const bad = (await c.get('/reports/integrity')).filter((r: any) => !r.ok)
  assert.deepEqual(bad, [])
  assert.equal((await c.get('/reports/balance-sheet?to=2030-01-01')).balanced, true)
}
export async function masters(admin: Client) {
  const acc = Object.fromEntries((await admin.get('/lookups')).accounts.map((a: any) => [a.code, a.id]))
  const customer = (await admin.post('/partners', { code: 'C1', name: 'عميل', is_customer: true, currency: 'SAR' })).id
  const supplier = (await admin.post('/partners', { code: 'S1', name: 'مورد', is_supplier: true, currency: 'SAR' })).id
  const product = (b: any) => admin.post('/products', { tax_id: 1, ...b }).then((p: any) => p.id)
  return { acc, customer, supplier, product, wh: 1 }
}
