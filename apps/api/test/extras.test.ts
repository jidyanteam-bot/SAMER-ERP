import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { codeAt } from '../src/totp.ts'
import { T, assertIntegrity, bal, db, masters, start, user, type Client } from './helpers.ts'

const { nextDate } = await import('../src/modules/personal.ts') // after helpers.ts has chosen the test database
let app: any, admin: Client, stop: () => Promise<void>, m: Awaited<ReturnType<typeof masters>>, cfo: Client, sales: Client
const day = (n = 0) => new Date(Date.now() + 3 * 36e5 + n * 864e5).toISOString().slice(0, 10)
before(async () => {
  ({ app, admin, stop } = await start())
  m = await masters(admin)
  cfo = await user(app, admin, 'cfo', 'Finance manager')
  sales = await user(app, admin, 'rep', 'Sales representative')
})
after(() => stop())

test('dates that repeat keep their day through short months', () => {
  assert.equal(nextDate('2026-01-31', 'month', 31), '2026-02-28')
  assert.equal(nextDate('2026-02-28', 'month', 31), '2026-03-31')
  assert.equal(nextDate('2026-11-30', 'quarter', 30), '2027-02-28')
  assert.equal(nextDate('2028-02-29', 'year', 29), '2029-02-28')
  assert.equal(nextDate('2026-12-28', 'week', 28), '2027-01-04')
})

test('personal money: wallets, goals, debts, bills, zakat, and nobody else can see it', async () => {
  const cash = (await sales.post('/me/wallets', { name: 'نقد', kind: 'cash', opening: '1000' })).id, bank = (await sales.post('/me/wallets', { name: 'بنك', kind: 'bank', opening: '40000' })).id
  await sales.post('/me/entries', { kind: 'income', wallet_id: bank, category: 'راتب', amount: '9000' })
  const lunch = await sales.post('/me/entries', { kind: 'expense', wallet_id: cash, category: 'طعام', amount: '150.50' })
  await sales.post('/me/entries', { kind: 'transfer', wallet_id: bank, to_wallet_id: cash, amount: '500' })
  assert.match(await sales.fails(422, 'POST', '/me/entries', { kind: 'transfer', wallet_id: bank, to_wallet_id: bank, amount: '5' }), /another wallet/)
  const goal = (await sales.post('/me/goals', { name: 'سيارة', target: '20000' })).id
  await sales.post(`/me/goals/${goal}/save`, { wallet_id: bank, amount: '3000' })
  assert.match(await sales.fails(422, 'POST', `/me/goals/${goal}/save`, { wallet_id: bank, amount: '3001', back: true }), /More than was saved/)
  const loan = (await sales.post('/me/debts', { person: 'صديق', direction: 'lent', amount: '700', wallet_id: cash, due_date: day(-1) })).id
  await sales.post(`/me/debts/${loan}/settle`, { wallet_id: cash, amount: '200' })
  assert.match(await sales.fails(422, 'POST', `/me/debts/${loan}/settle`, { wallet_id: cash, amount: '501' }), /Only 500/)
  const bill = await sales.post('/me/bills', { name: 'إنترنت', category: 'فواتير', amount: '230', wallet_id: bank, every: 'month', next_date: day() })
  await sales.post(`/me/bills/${bill.id}/pay`, {})
  assert.equal((await sales.get('/me/bills')).rows[0].next_date, nextDate(day(), 'month', Number(day().slice(8))))
  await sales.post('/me/budgets', { category: 'طعام', amount: '160' })
  const s = await sales.get('/me/summary')
  assert.deepEqual(s.wallets.map((w: any) => Number(w.balance)), [1000 - 150.5 + 500 - 700 + 200, 40000 + 9000 - 500 - 3000 - 230])
  assert.deepEqual([s.saved, s.lent, s.borrowed, s.income, s.expense, s.over.length], ['3000.00', '500.00', '0.00', '9000.00', '380.50', 1])
  assert.equal(Number(s.worth), 41000 + 9000 - 380.5)
  const z = await sales.get('/me/zakat?gold_price=400&extra=1000&deduct=619.5')
  assert.deepEqual([z.nisab, z.base, z.due, z.zakat], ['34000.00', '50000.00', true, '1250.00'])
  assert.equal((await sales.get('/me/zakat?gold_price=900')).zakat, '0.00')
  // privacy: the administrator can neither list, change, use nor audit it
  assert.equal((await admin.get('/me/entries')).total, 0)
  await admin.fails(404, 'PUT', `/me/entries/${lunch.id}`, { kind: 'expense', wallet_id: cash, category: 'x', amount: '1' })
  await admin.fails(404, 'POST', '/me/entries', { kind: 'expense', wallet_id: cash, category: 'x', amount: '1' })
  await admin.fails(404, 'POST', `/me/entries/${lunch.id}/delete`)
  assert.equal((await db`select count(*)::int as n from audit_log where table_name like 'me\_%' or table_name = 'totp'`)[0]!.n, 0)
  await sales.post(`/me/entries/${lunch.id}/delete`)
  assert.match(await sales.fails(422, 'POST', `/me/entries/${(await sales.get('/me/entries?kind=lend')).rows[0].id}/delete`), /payments of this debt/)
})

test('subscriptions issue each period once, post to the ledger, pause and end', async () => {
  const lines = [{ description: 'اشتراك شهري', account_id: m.acc['4102'], qty: '2', price: '100', tax_id: 1 }]
  const sub = await sales.post('/subscriptions', { name: 'باقة الدعم', partner_id: m.customer, start_date: '2026-01-31', end_date: '2026-04-15', every: 1, lines })
  const was = await bal('4102'), r = await sales.post('/subscriptions/run', { date: '2026-03-15' })
  assert.deepEqual(r.issued.map((x: any) => x.date), ['2026-01-31', '2026-02-28'])
  assert.equal(await bal('4102'), was - 400)
  assert.match(await sales.fails(422, 'POST', '/subscriptions/run', { date: '2026-03-15' }), /Nothing is due/)
  const [a, b] = await Promise.all([sales.call('POST', '/subscriptions/run', { date: '2026-03-31' }), admin.call('POST', '/subscriptions/run', { date: '2026-03-31' })])
  assert.deepEqual([a.status, b.status].sort(), [200, 422], 'two clicks at once issue one invoice')
  const got = await sales.get(`/subscriptions/${sub.id}`)
  assert.deepEqual([got.status, got.runs.length, Number(got.amount)], ['ended', 3, 200])
  assert.match(await sales.fails(422, 'POST', '/subscriptions', { name: 'x', partner_id: m.customer, lines: [{ ...lines[0], account_id: m.acc['1110'] }] }), /./)
  await sales.fails(403, 'POST', '/recurring-entries', { name: 'x', lines: [{ account_id: 1, debit: '1' }, { account_id: 1, credit: '1' }] })
  assert.match(await admin.fails(422, 'POST', '/recurring-entries', { name: 'إيجار', lines: [{ account_id: m.acc['5301'], debit: '10' }, { account_id: m.acc['1150'], credit: '9' }] }), /balance/)
  await admin.post('/recurring-entries', { name: 'إطفاء الإيجار', start_date: '2026-01-05', every: 3, lines: [{ account_id: m.acc['5301'], debit: '900' }, { account_id: m.acc['1150'], credit: '900' }] })
  assert.equal((await admin.post('/recurring-entries/run', { date: '2026-07-05' })).issued.length, 3)
  assert.equal(await bal('5301'), 2700)
  await assertIntegrity(admin)
})

test('maintenance: due service opens one order, spare parts leave stock as an expense', async () => {
  const part = await m.product({ sku: 'BELT', name: 'سير', type: 'goods', purchase_price: '40' })
  await admin.post('/inventory/docs', { kind: 'opening', date: T, warehouse_id: m.wh, lines: [{ product_id: part, qty: '10', unit_cost: '40' }] })
  const e = await admin.post('/equipment', { code: 'M1', name: 'ماكينة', every_days: 30, next_service: day(3) })
  assert.equal((await admin.post('/work-orders/plan', {})).created.length, 1)
  assert.match(await admin.fails(422, 'POST', '/work-orders/plan', {}), /No service/)
  const w = (await admin.get('/work-orders?status=open')).rows[0]
  assert.match(await admin.fails(422, 'POST', `/work-orders/${w.id}/complete`, { warehouse_id: m.wh, parts: [{ product_id: part, qty: '11' }] }), /Insufficient/)
  const was = await bal('5307'), done = await admin.post(`/work-orders/${w.id}/complete`, { date: day(), hours: '3', downtime: '5', warehouse_id: m.wh, parts: [{ product_id: part, qty: '2' }] })
  assert.equal(Number(done.parts_cost), 80)
  assert.equal(await bal('5307'), was + 80)
  assert.equal((await admin.get('/equipment')).rows.find((x: any) => x.id === e.id).next_service, day(30))
  assert.match(await admin.fails(422, 'POST', `/work-orders/${w.id}/complete`, {}), /closed/)
  await sales.fails(403, 'GET', '/work-orders')
  await assertIntegrity(admin)
})

test('tickets follow their promise and their order of states', async () => {
  const [agent] = (await sales.get('/tickets/agents')).filter((a: any) => a.name === 'rep')
  const x = await admin.post('/tickets', { subject: 'عطل', partner_id: m.customer, priority: 'urgent', assignee_id: agent.id })
  assert.ok(Math.abs(Date.parse(x.due_at) - Date.now() - 4 * 36e5) < 6e4)
  assert.equal((await sales.get('/notifications')).unread >= 1 || (await sales.get('/notifications')).rows?.length >= 1, true)
  assert.match(await sales.fails(422, 'POST', `/tickets/${x.id}/status`, { status: 'closed' }), /Solve/)
  await sales.post(`/tickets/${x.id}/note`, { body: 'اتصلنا بالعميل' })
  assert.equal((await sales.get(`/tickets/${x.id}`)).status, 'doing')
  await sales.post(`/tickets/${x.id}/status`, { status: 'solved', rating: 5 })
  assert.equal((await sales.post(`/tickets/${x.id}/status`, { status: 'closed' })).rating, 5)
  assert.match(await sales.fails(422, 'POST', `/tickets/${x.id}/note`, { body: 'x' }), /closed/)
  assert.equal(Number((await sales.get('/tickets/summary')).on_time), 100)
})

test('expense claims: own claims only, approved by someone else, posted and paid back', async () => {
  const dep = (await admin.post('/departments', { name: 'المبيعات' })).id, emp = (code: string, email: string) => admin.post('/employees', { code, name: code, department_id: dep, job_title: 'x', hire_date: '2025-01-01', basic: '5000', email }).then((e) => e.id)
  const rep = await emp('E1', 'rep@example.com'), boss = await emp('E2', 'cfo@example.com')
  const lines = [{ date: T, description: 'وقود', account_id: m.acc['5304'], amount: '115', tax: '15' }, { date: T, description: 'مواقف', account_id: m.acc['5304'], amount: '20' }]
  const x = await sales.post('/claims', { purpose: 'زيارة عميل', lines })
  assert.deepEqual([x.employee_id, Number(x.total)], [rep, 135])
  await sales.fails(403, 'POST', '/claims', { employee_id: boss, purpose: 'x', lines })
  assert.match(await sales.fails(422, 'POST', '/claims', { purpose: 'x', lines: [{ ...lines[0], account_id: m.acc['1110'] }] }), /./)
  const own = await cfo.post('/claims', { purpose: 'سفر', lines })
  assert.equal((await sales.get('/claims')).total, 1, 'only their own')
  assert.equal((await cfo.get('/claims')).total, 2)
  await sales.fails(404, 'GET', `/claims/${own.id}`)
  await cfo.fails(403, 'POST', `/claims/${own.id}/decide`, { approve: true })
  await cfo.post(`/claims/${x.id}/decide`, { approve: true })
  assert.deepEqual([await bal('5304'), await bal('2135')], [120, -135])
  await assertIntegrity(admin)
  await sales.fails(422, 'PUT', `/claims/${x.id}`, { purpose: 'x', lines })
  await cfo.post(`/claims/${x.id}/pay`, { bank_account_id: m.acc['1102'] })
  await cfo.fails(422, 'POST', `/claims/${x.id}/pay`, { bank_account_id: m.acc['1102'] })
  assert.equal(await bal('2135'), 0)
  assert.match(await admin.fails(422, 'POST', `/claims/${own.id}/decide`, { approve: false }), /reason/)
  await assertIntegrity(admin)
})

test('import: a trial keeps nothing, one bad row stops everything, good files go in', async () => {
  const rows = [{ sku: 'I1', name: 'مستورد 1', type: 'بضاعة', sale_price: '10', tax: '15%' }, { sku: 'I2', name: 'مستورد 2', sale_price: 'abc' }]
  const bad = await admin.post('/import/products', { rows, trial: false })
  assert.deepEqual([bad.saved, bad.errors.length, bad.errors[0].row], [false, 1, 2])
  assert.equal((await admin.get('/products?q=I1')).total, 0)
  rows[1]!.sale_price = '20'
  const trial = await admin.post('/import/products', { rows })
  assert.deepEqual([trial.saved, trial.added, (await admin.get('/products?q=مستورد')).total], [false, 2, 0])
  assert.equal((await admin.post('/import/products', { rows, trial: false })).saved, true)
  assert.match((await admin.post('/import/products', { rows, trial: false })).errors[0].en, /already exists/)
  assert.equal((await admin.post('/import/products', { rows: [{ sku: 'I1', sale_price: '12' }], update: true, trial: false })).changed, 1)
  const p = (await admin.get('/products?q=I1')).rows[0]
  assert.deepEqual([p.name, Number(p.sale_price), p.tax_id], ['مستورد 1', 12, 1])
  const stock = [{ sku: 'I1', qty: '5', unit_cost: '7' }, { sku: 'NONE', qty: '1' }]
  assert.match((await admin.post('/import/stock', { rows: stock, warehouse_id: m.wh, trial: false })).errors[0].en, /No product/)
  assert.equal((await admin.post('/import/stock', { rows: stock.slice(0, 1), warehouse_id: m.wh, trial: false })).saved, true)
  assert.equal(Number((await admin.get('/inventory/balances?q=I1')).rows[0].value), 35)
  assert.equal((await admin.post('/import/partners', { rows: [{ code: 'P9', name: 'شركة', is_customer: 'نعم' }], trial: false })).added, 1)
  assert.equal((await admin.post('/import/employees', { rows: [{ code: 'E9', name: 'موظف', department: 'قسم جديد', job_title: 'فني', hire_date: '2026-01-01', basic: '4000' }], trial: false })).added, 1)
  await sales.fails(403, 'POST', '/import/employees', { rows })
  await assertIntegrity(admin)
})

test('reports: grouped, filtered, only allowed columns and departments', async () => {
  const q = { source: 'sales', group: ['date'], values: [{ key: 'net', how: 'sum' }, { key: 'number', how: 'count' }], from: '2026-01-01', to: '2026-12-31' }
  const r = await sales.post('/report-builder/run', q)
  assert.deepEqual(r.rows.map((x: any) => [x.g0, Number(x.v0), Number(x.v1)]), [['2026-01', 200, 1], ['2026-02', 200, 1], ['2026-03', 200, 1]])
  assert.equal(Number(r.totals.v0), 600)
  assert.equal((await sales.post('/report-builder/run', { ...q, group: ['partner'], filters: [{ key: 'net', op: 'gte', value: '100' }, { key: 'date', op: 'gte', value: '2026-02-01' }, { key: 'partner', op: 'has', value: 'عم' }] })).rows[0].v0, '400.00')
  await sales.fails(422, 'POST', '/report-builder/run', { ...q, group: ['password_hash'] })
  await sales.fails(422, 'POST', '/report-builder/run', { ...q, values: [{ key: 'partner', how: 'sum' }] })
  await sales.fails(422, 'POST', '/report-builder/run', { ...q, filters: [{ key: 'net', op: 'is', value: '1 or 1=1' }] })
  await sales.fails(403, 'POST', '/report-builder/run', { source: 'ledger', values: [{ key: 'net', how: 'sum' }] })
  for (const s of await admin.get('/report-builder/sources')) for (const c of s.cols) await admin.post('/report-builder/run', { source: s.key, group: [c.key], values: [{ key: c.key, how: 'count' }] })
  const mine = await admin.post('/saved-reports', { name: 'قيود', shared: true, definition: { source: 'ledger', values: [{ key: 'debit', how: 'sum' }] } })
  assert.equal((await sales.get('/saved-reports')).length, 0, 'a shared report stays hidden from people without the permission')
  assert.equal((await cfo.get('/saved-reports')).length, 1)
  await cfo.fails(403, 'POST', `/saved-reports/${mine.id}/delete`)
})

test('the adviser finds what was planted, and shows people only their departments', async () => {
  for (const ref of ['A-1', 'A-2']) await admin.post('/purchases/invoices', { partner_id: m.supplier, date: day(), external_ref: ref, lines: [{ description: 'خدمة', account_id: m.acc['5304'], price: '5000' }] })
  const keys = (await admin.get('/insights')).map((i: any) => i.key)
  for (const k of ['cash', 'duplicates', 'late']) assert.ok(keys.includes(k), `${k} in ${keys}`)
  const own = (await sales.get('/insights')).map((i: any) => i.key)
  assert.ok(own.includes('late') && !own.includes('cash') && !own.includes('duplicates'))
  const f = await admin.get('/insights/cash')
  assert.equal(f.weeks.length, 13)
  assert.equal(Number(f.weeks[0].closing), Number(f.opening) + Number(f.weeks[0].cash_in) - Number(f.weeks[0].cash_out))
})

test('two-step sign-in: code required, used once, recovery codes, reset by an administrator', async () => {
  const sign = (code?: string) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'rep@example.com', password: 'password-123', ...(code && { code }) } })
  assert.equal(codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082', 'RFC 6238 test vector')
  await sales.fails(422, 'POST', '/auth/totp/setup', { password: 'wrong' })
  const { secret } = await sales.post('/auth/totp/setup', { password: 'password-123' }), step = () => Math.floor(Date.now() / 30000)
  assert.equal((await sign()).statusCode, 200, 'not on until proven')
  await sales.fails(422, 'POST', '/auth/totp/enable', { code: '000000' })
  const { codes } = await sales.post('/auth/totp/enable', { code: codeAt(secret, step()) })
  assert.equal((await sign()).statusCode, 428)
  assert.equal((await sign(codeAt(secret, step()))).statusCode, 401, 'the code that turned it on is spent')
  const next = codeAt(secret, step() + 1)
  assert.deepEqual([(await sign(next)).statusCode, (await sign(next)).statusCode], [200, 401])
  assert.deepEqual([(await sign(codes[0])).statusCode, (await sign(codes[0])).statusCode, (await sign(codes[1].toLowerCase())).statusCode], [200, 401, 200])
  const id = (await db`select id from users where email = 'rep@example.com'`)[0]!.id
  await sales.fails(403, 'POST', `/users/${id}/totp-reset`)
  await admin.post(`/users/${id}/totp-reset`)
  assert.equal((await sign()).statusCode, 200)

})
