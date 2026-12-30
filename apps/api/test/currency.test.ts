import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

process.env.BASE_CURRENCY = ''
const { T, assertIntegrity, start } = await import('./helpers.ts')
type Env = Awaited<ReturnType<typeof start>>
let env: Env, a: Env['admin']
before(async () => { env = await start(); a = env.admin }); after(() => env.stop())
const base = async () => (await a.get('/lookups')).settings.find((s: any) => s.key === 'base_currency').value
const partner = async (code: string, currency: string) => (await a.post('/partners', { code, name: code, is_customer: true, currency })).id

test('a new company keeps its books in Sudanese pounds and may move to dollars and back while it is empty', async () => {
  assert.equal(await base(), 'SDG')
  assert.deepEqual(await a.get('/settings/currency'), { base: 'SDG', usd_rate: null, locked: false })
  await partner('P1', 'SDG')
  await a.fails(422, 'PUT', '/settings/currency', { base: 'SDG', usd_rate: 0 })
  await a.put('/settings/currency', { base: 'SDG', usd_rate: 3000 })
  await partner('P2', 'USD')
  await a.fails(400, 'PUT', '/settings/currency', { base: 'EUR' })
  await a.put('/settings/currency', { base: 'USD', usd_rate: 3000 })
  assert.deepEqual(await a.get('/settings/currency'), { base: 'USD', usd_rate: '3000', locked: false })
  const all = (await a.get('/partners')).rows
  assert.deepEqual(all.map((p: any) => p.currency), ['USD', 'USD'], 'partners in the old currency of the books follow it')
})

test('a large amount in pounds loses nothing in dollar books, and the currency then stands', async () => {
  const c = await partner('P3', 'SDG'), acc = Object.fromEntries((await a.get('/lookups')).accounts.map((x: any) => [x.code, x.id]))
  const i = await a.post('/sales/invoices', { partner_id: c, date: T, lines: [{ description: 'x', account_id: acc['4102'], qty: 1, price: 300_000_000, tax_id: 2 }] })
  assert.equal(Number((await a.get(`/sales/invoices/${i.id}`)).base_total), 100_000)
  assert.equal((await a.get('/settings/currency')).locked, true)
  assert.match(await a.fails(422, 'PUT', '/settings/currency', { base: 'SDG', usd_rate: 3000 }), /./)
  await a.put('/settings/currency', { base: 'USD', usd_rate: 3200 }) // the rate itself still moves
  assert.equal((await a.get('/settings/currency')).usd_rate, '3200')
  await a.post('/payments', { direction: 'in', partner_id: c, date: T, bank_account_id: acc['1102'], currency: 'SDG', amount: 300_000_000 })
  assert.equal(Number((await a.get(`/sales/invoices/${i.id}`)).base_total), 100_000)
  await assertIntegrity(a)
})
