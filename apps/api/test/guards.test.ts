import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { T, client, db, login, masters, start, user, type Client } from './helpers.ts'

let env: Awaited<ReturnType<typeof start>>, a: Client, m: Awaited<ReturnType<typeof masters>>
before(async () => { env = await start(); a = env.admin; m = await masters(a) })
after(() => env.stop())

test('the database itself refuses to corrupt the ledger', async () => {
  const j = await a.post('/journal', { date: T, memo: 'x', lines: [{ account_id: m.acc['1102'], debit: 5 }, { account_id: m.acc['3101'], credit: 5 }] })
  await assert.rejects(() => db`update journal_lines set debit = 9 where entry_id = ${j.id} and debit > 0`, /IMMUTABLE/)
  await assert.rejects(() => db`delete from journal_entries where id = ${j.id}`, /IMMUTABLE/)
  await assert.rejects(() => db`insert into journal_lines (entry_id, account_id, debit) values (${j.id}, ${m.acc['1102']}, 1)`, /UNBALANCED/)
  await assert.rejects(() => db`insert into journal_entries (number, date, memo, kind) values ('Z', ${T}, 'x', 'manual')`, /UNBALANCED/)
})
test('manual entries: balance and control accounts', async () => {
  const j = (x: number, y: number, d = 5) => ({ date: T, memo: 'x', lines: [{ account_id: x, debit: d }, { account_id: y, credit: 5 }] })
  assert.match(await a.fails(422, 'POST', '/journal', j(m.acc['1102'], m.acc['3101'], 6)), /balance/)
  assert.match(await a.fails(422, 'POST', '/journal', j(m.acc['1110'], m.acc['3101'])), /directly/)
  assert.match(await a.fails(422, 'POST', '/journal', j(m.acc['1'], m.acc['3101'])), /directly/)
  await a.fails(400, 'POST', '/journal', { ...j(1, 2), lines: [{ account_id: 1, debit: 0.001 }, { account_id: 2, credit: 0.001 }] })
})
test('permissions, sessions and privilege escalation', async () => {
  await client(env.app, 'nope').fails(401, 'GET', '/products')
  const s = await user(env.app, a, 'sales', 'Sales representative')
  await s.get('/sales/orders')
  for (const u of ['/journal', '/employees', '/payroll', '/users', '/audit', '/reports/integrity']) await s.fails(403, 'GET', u)
  assert.ok(!JSON.stringify(await s.get('/lookups')).includes('basic'))
  assert.equal((await s.get('/dashboard')).finance, undefined)
  const role = await a.post('/roles', { name: 'مشرف', name_en: 'Sub', permissions: ['admin:read', 'admin:write'] })
  await a.post('/users', { name: 'sub', email: 'sub@example.com', password: 'password-123', role_id: role.id })
  const { login } = await import('./helpers.ts')
  const sub = client(env.app, await login(env.app, 'sub@example.com', 'password-123'))
  await sub.fails(403, 'POST', '/users', { name: 'evil', email: 'evil@example.com', password: 'password-123', role_id: 1 })
  await sub.fails(403, 'PUT', '/users/1', { name: 'admin', email: 'admin@example.com', password: 'hijacked-123', role_id: role.id })
  await sub.fails(403, 'PUT', `/roles/${role.id}`, { name: 'x', name_en: 'x', permissions: ['*'] })
  const u = (await a.get('/users?q=sub@')).rows[0]
  await a.put(`/users/${u.id}`, { name: 'sub', email: 'sub@example.com', role_id: role.id, active: false })
  await sub.fails(401, 'GET', '/users')
  assert.ok(!JSON.stringify((await a.get('/audit?limit=500')).rows).includes('password_hash'))
})
test('approvals: PO limit, credit limit, four eyes', async () => {
  const p = await m.product({ sku: 'BIG', name: 'x', type: 'goods', sale_price: 1000, purchase_price: 60000, tax_id: null })
  const po = await a.post('/purchases/orders', { partner_id: m.supplier, warehouse_id: 1, date: T, lines: [{ product_id: p, qty: 1 }] })
  assert.equal((await a.post(`/purchases/orders/${po.id}/confirm`)).status, 'pending')
  await a.fails(422, 'POST', `/purchases/orders/${po.id}/ship`, { date: T })
  await a.fails(403, 'POST', `/purchases/orders/${po.id}/approve`)
  const f = await user(env.app, a, 'cfo', 'Finance manager')
  assert.equal((await f.post(`/purchases/orders/${po.id}/approve`)).status, 'confirmed')
  const c = (await a.post('/partners', { code: 'LIM', name: 'x', is_customer: true, currency: 'SAR', credit_limit: 1500 })).id
  const so = async () => { const o = await a.post('/sales/orders', { partner_id: c, warehouse_id: 1, date: T, lines: [{ product_id: p, qty: 1 }] }); return (await a.post(`/sales/orders/${o.id}/confirm`)).status }
  assert.deepEqual([await so(), await so()], ['confirmed', 'pending'])
})
test('duplicate supplier invoice is rejected', async () => {
  const b = { partner_id: m.supplier, external_ref: 'DUP', date: T, lines: [{ description: 'إيجار', account_id: m.acc['5301'], price: 10 }] }
  await a.post('/purchases/invoices', b)
  await a.fails(409, 'POST', '/purchases/invoices', b)
  await a.fails(422, 'POST', '/purchases/invoices', { ...b, external_ref: 'D2', lines: [{ ...b.lines[0], account_id: m.acc['1110'] }] })
})

test('master data: what a form reads back can be saved unchanged', async () => {
  const { id } = await a.post('/products', { sku: 'SAVE', name: 'صنف', type: 'goods' })
  for (const [url, pick] of [['/products?q=SAVE', id]] as const) { const row = (await a.get(url)).rows.find((x: any) => x.id === pick); await a.put(`/products/${pick}`, row) }
})

test('a rehearsal follows every rule and leaves nothing behind', async () => {
  const count = async () => (await db`select (select count(*) from partners)::int as partners, (select count(*) from audit_log)::int as audit`)[0]
  const sid = await login(env.app, 'admin@example.com', 'admin-password')
  const body = { code: 'REH-1', name: 'تجربة', is_customer: true, currency: 'SAR' }, send = (b: object, check: boolean) => env.app.inject({ method: 'POST', url: '/api/partners', cookies: { sid }, headers: check ? { 'x-rehearse': '1' } : {}, payload: b })
  const before = await count(), ok = await send(body, true)
  assert.equal(ok.statusCode, 200, ok.body); assert.equal(ok.json().checked, true); assert.deepEqual(await count(), before)
  assert.equal((await send({ name: 'بلا رمز' }, true)).statusCode, 400)
})

test('bad input is explained in both languages, field by field', async () => {
  const sid = await login(env.app, 'admin@example.com', 'admin-password'), say = async (path: string, body: any) => (await env.app.inject({ method: 'POST', url: `/api${path}`, cookies: { sid }, payload: body })).json().error
  const e = await say('/sales/orders', { partner_id: 1, warehouse_id: 1, date: 'x', lines: [{ product_id: 1, qty: -3 }] })
  assert.equal(e.ar, 'راجع المدخلات — التاريخ: تاريخ غير صحيح؛ السطر 1، الكمية: يجب أن يكون أكبر من صفر'); assert.equal(e.en, 'Check your input — Date is not a valid date; Line 1, Quantity must be greater than zero')
  await a.post('/warehouses', { code: 'TWICE', name: 'x' }); assert.equal((await say('/warehouses', { code: 'TWICE', name: 'y' })).en, 'Code “TWICE” is already in use')
})
