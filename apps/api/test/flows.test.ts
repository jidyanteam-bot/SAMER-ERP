import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { T, assertIntegrity, bal, db, masters, start, user, type Client } from './helpers.ts'

let env: Awaited<ReturnType<typeof start>>, a: Client, m: Awaited<ReturnType<typeof masters>>
before(async () => { env = await start(); a = env.admin; m = await masters(a) })
after(() => env.stop())

test('procure → stock → sell → collect, with exact GL effect at every step', async () => {
  const p = await m.product({ sku: 'G1', name: 'بضاعة', type: 'goods', sale_price: 100, purchase_price: 60 })
  const po = await a.post('/purchases/orders', { partner_id: m.supplier, warehouse_id: 1, date: T, lines: [{ product_id: p, qty: 10 }] })
  assert.equal(po.total, '690.00')
  assert.match(await a.fails(422, 'POST', `/purchases/orders/${po.id}/ship`, { date: T }), /confirmed/)
  await a.post(`/purchases/orders/${po.id}/confirm`)
  await a.post(`/purchases/orders/${po.id}/ship`, { date: T })
  assert.deepEqual([await bal('1130'), await bal('2115')], [600, -600])
  // supplier bills 1 more per unit: goes to price variance, GR/IR is cleared exactly
  const line = (await a.get(`/purchases/orders/${po.id}`)).lines[0].id
  await a.post(`/purchases/orders/${po.id}/invoice`, { date: T, external_ref: 'X-1', lines: [{ order_line_id: line, qty: 10, price: 61 }] })
  assert.deepEqual([await bal('2115'), await bal('5102'), await bal('1120'), await bal('2110')], [0, 10, 91.5, -701.5])

  const so = await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date: T, lines: [{ product_id: p, qty: 4, discount: 10 }] })
  await a.post(`/sales/orders/${so.id}/confirm`)
  assert.match(await a.fails(422, 'POST', `/sales/orders/${so.id}/invoice`, { date: T }), /Nothing left/)
  await a.post(`/sales/orders/${so.id}/ship`, { date: T })
  const inv = await a.post(`/sales/orders/${so.id}/invoice`, { date: T })
  assert.equal(inv.total, '414.00')
  assert.deepEqual([await bal('5101'), await bal('1130'), await bal('4101'), await bal('2120'), await bal('1110')], [240, 360, -360, -54, 414])
  assert.equal((await a.get(`/sales/orders/${so.id}`)).status, 'done')

  const pay = await a.post('/payments', { direction: 'in', partner_id: m.customer, date: T, bank_account_id: m.acc['1102'], currency: 'SAR', amount: 400 })
  assert.deepEqual([await bal('1102'), await bal('1110')], [400, 14])
  assert.match(await a.fails(422, 'POST', '/payments', { direction: 'in', partner_id: m.customer, date: T, bank_account_id: m.acc['1102'], currency: 'SAR', amount: 15 }), /exceeds/)

  // customer returns 1 unit: 14 settles the rest of the invoice, 89.50 stays as credit
  const il = (await a.get(`/sales/invoices/${inv.id}`)).lines[0].id
  const cn = await a.post(`/sales/invoices/${inv.id}/return`, { date: T, lines: [{ invoice_line_id: il, qty: 1 }] })
  assert.equal(cn.total, '103.50')
  assert.deepEqual([await bal('1130'), await bal('5101'), await bal('4109'), await bal('1110')], [420, 180, 90, -89.5])
  await a.fails(422, 'POST', `/sales/invoices/${inv.id}/return`, { date: T, lines: [{ invoice_line_id: il, qty: 4 }] })
  await a.post('/payments', { direction: 'out', partner_id: m.customer, date: T, bank_account_id: m.acc['1101'], currency: 'SAR', amount: 89.5 }) // refund
  assert.equal(await bal('1110'), 0)

  await a.post(`/payments/${pay.id}/void`, { date: T })
  await a.fails(422, 'POST', `/payments/${pay.id}/void`, { date: T })
  assert.deepEqual([await bal('1102'), await bal('1110')], [0, 400])

  // purchase return
  const bill = (await a.get('/purchases/invoices')).rows[0]
  const bl = (await a.get(`/purchases/invoices/${bill.id}`)).lines[0].id
  await a.post(`/purchases/invoices/${bill.id}/return`, { date: T, lines: [{ invoice_line_id: bl, qty: 2 }] })
  assert.equal(await bal('1130'), 300)
  await assertIntegrity(a)
  const flow = (await a.get(`/sales/orders/${so.id}`)).flow
  assert.ok(flow.entries.length >= 5 && flow.shipments.length === 2)
})

test('stock cannot go negative and the failed document leaves no trace', async () => {
  const p = await m.product({ sku: 'NEG', name: 'نافد', type: 'goods', sale_price: 5 })
  const o = await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date: T, lines: [{ product_id: p, qty: 1 }] })
  await a.post(`/sales/orders/${o.id}/confirm`)
  const count = async () => (await db`select (select count(*) from shipments) + (select count(*) from journal_entries) + (select sum(last) from sequences) as n`)[0]!.n
  const n = await count()
  assert.match(await a.fails(422, 'POST', `/sales/orders/${o.id}/ship`, { date: T }), /Insufficient/)
  assert.equal(await count(), n)
})

test('foreign currency: realised exchange difference is booked and AR closes to zero', async () => {
  await a.post('/currencies', { code: 'USD', name: 'دولار', rate: 3.75 })
  const c = (await a.post('/partners', { code: 'C-US', name: 'US', is_customer: true, currency: 'USD' })).id
  const svc = await m.product({ sku: 'SVC', name: 'خدمة', type: 'service', sale_price: 100, tax_id: null })
  const o = await a.post('/sales/orders', { partner_id: c, warehouse_id: 1, date: T, lines: [{ product_id: svc, qty: 1, price: 100 }] })
  await a.post(`/sales/orders/${o.id}/confirm`)
  await a.post(`/sales/orders/${o.id}/ship`, { date: T })
  await a.post(`/sales/orders/${o.id}/invoice`, { date: T })
  const ar = await bal('1110'), fx = await bal('5501')
  for (const [amount, rate] of [[33.33, 3.8], [66.67, 3.7]]) await a.post('/payments', { direction: 'in', partner_id: c, date: T, bank_account_id: m.acc['1102'], currency: 'USD', rate, amount })
  assert.equal(((await bal('1110')) - ar).toFixed(2), '-375.00')
  assert.equal(((await bal('5501')) - fx).toFixed(2), (375 - 126.65 - 246.68).toFixed(2))
  await assertIntegrity(a)
})

test('manufacturing: raw → WIP → finished at full cost, driven by MRP', async () => {
  const raw = await m.product({ sku: 'RAW', name: 'خشب', type: 'raw', purchase_price: 10, supplier_id: m.supplier })
  const fin = await m.product({ sku: 'FIN', name: 'طاولة', type: 'finished', sale_price: 200 })
  const wc = (await a.post('/work-centers', { code: 'W', name: 'تجميع', hourly_rate: 60 })).id
  await a.post('/boms', { product_id: fin, lines: [{ product_id: raw, qty: 4, scrap_pct: 20 }], operations: [{ work_center_id: wc, name: 'تجميع', minutes: 30 }] })
  assert.match(await a.fails(422, 'POST', '/boms', { product_id: fin, lines: [{ product_id: fin, qty: 1 }] }), /circular/)
  const so = await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date: T, lines: [{ product_id: fin, qty: 3 }] })
  await a.post(`/sales/orders/${so.id}/confirm`)
  const plan = Object.fromEntries((await a.get('/mrp')).map((r: any) => [r.sku, r]))
  assert.deepEqual([plan.FIN.action, plan.FIN.qty, plan.RAW.action, plan.RAW.qty], ['make', '3', 'buy', '15'])
  const run = await a.post('/mrp/run', { warehouse_id: 1 })
  assert.equal(run.created.length, 2)
  assert.deepEqual((await a.get('/mrp')).filter((r: any) => ['FIN', 'RAW'].includes(r.sku)), [], 'second run finds nothing new')

  const po = (await a.get('/purchases/orders?q=MRP')).rows[0]
  await a.post(`/purchases/orders/${po.id}/confirm`)
  await a.post(`/purchases/orders/${po.id}/ship`, { date: T })
  const mo = (await a.get('/production')).rows[0]
  await a.post(`/production/${mo.id}/issue`, { date: T })
  assert.equal(await bal('1140'), 150)
  await assertIntegrity(a)
  await a.post(`/production/${mo.id}/complete`, { date: T })
  assert.deepEqual([await bal('1140'), await bal('1132'), await bal('5104')], [0, 240, -90])
  await a.post(`/sales/orders/${so.id}/ship`, { date: T })
  assert.equal(await bal('1132'), 0)
  await assertIntegrity(a)
})

test('HR: attendance and leave drive payroll, payroll drives the GL', async () => {
  const cc = (await a.post('/cost-centers', { code: 'CC1', name: 'تشغيل' })).id
  const dep = (await a.post('/departments', { name: 'العمليات', cost_center_id: cc })).id
  const e = (await a.post('/employees', { code: 'E1', name: 'موظف', department_id: dep, job_title: 'فني', hire_date: '2025-01-01', basic: 6000, housing: 1500, transport: 500 })).id
  await a.post('/employees', { code: 'E2', name: 'جديد', department_id: dep, job_title: 'فني', hire_date: '2026-03-16', basic: 3000, insured: false })
  await a.post('/attendance', { employee_id: e, date: T, hours: 8, overtime: 4 })
  const l = await a.post('/leaves', { employee_id: e, type: 'unpaid', from_date: '2026-03-30', to_date: '2026-04-02' })
  await a.fails(422, 'POST', '/leaves', { employee_id: e, type: 'annual', from_date: '2026-04-02', to_date: '2026-04-05' })
  await a.post(`/leaves/${l.id}/decide`, { approve: true })
  const run = await a.post('/payroll', { year: 2026, month: 3 })
  const [x, y] = (await a.get(`/payroll/${run.id}`)).lines
  // 8000 + 6000/240*4*1.5 − 8000/30*2 − 7500*9.75%
  assert.deepEqual([x.overtime, x.unpaid_leave, x.insurance, x.net], ['150.00', '533.33', '731.25', '6885.42'])
  assert.equal(y.salary, '1500.00')
  assert.match(await a.fails(403, 'POST', `/payroll/${run.id}/post`), /creator/)
  const fin = await user(env.app, a, 'cfo', 'Finance manager')
  await fin.post(`/payroll/${run.id}/post`)
  assert.equal(await bal('2130'), -8385.42)
  await assertIntegrity(a)
  await fin.post(`/payroll/${run.id}/pay`, { date: T, bank_account_id: m.acc['1102'] })
  await fin.fails(422, 'POST', `/payroll/${run.id}/pay`, { date: T, bank_account_id: m.acc['1102'] })
  assert.equal(await bal('2130'), 0)
  await a.fails(422, 'POST', '/attendance', { employee_id: e, date: T, hours: 8 })
  const row = (await a.get('/reports/cost-centers?from=2026-01-01&to=2026-12-31')).find((r: any) => r.code === 'CC1')
  assert.equal(Number(row.expense), 7616.67 + 1500 + 881.25)
})

test('fixed assets: buy, depreciate (with catch-up), sell', async () => {
  const s = await a.post('/assets', { code: 'A1', name: 'سيارة', category: 'مركبات', acquired_on: '2026-01-15', cost: 1000, salvage: 100, life_months: 7, supplier_id: m.supplier, external_ref: 'CAR-1', tax_id: 1 })
  await a.post('/depreciation', { year: 2026, month: 1 })
  await a.post('/depreciation', { year: 2026, month: 3 })
  assert.equal(await bal('1209'), -385.71)
  await a.fails(422, 'POST', '/depreciation', { year: 2026, month: 2 })
  await assertIntegrity(a)
  await a.post('/depreciation', { year: 2026, month: 12 })
  assert.equal(await bal('1209'), -900)
  await a.post(`/assets/${s.id}/dispose`, { date: '2026-12-31', proceeds: 150, bank_account_id: m.acc['1102'] })
  assert.deepEqual([await bal('1201'), await bal('1209'), await bal('5402')], [0, 0, -50])
  await assertIntegrity(a)
})

test('CRM → order, and project hours → cost → invoice', async () => {
  const opp = await a.post('/opportunities', { title: 'صفقة', company: 'شركة جديدة', expected_value: 5000 })
  const svc = await m.product({ sku: 'S2', name: 'استشارة', type: 'service', sale_price: 500 })
  const so = await a.post(`/opportunities/${opp.id}/convert`, { warehouse_id: 1, lines: [{ product_id: svc, qty: 10 }] })
  assert.equal((await a.get(`/sales/orders/${so.id}`)).partner, 'شركة جديدة')
  await a.fails(422, 'POST', `/opportunities/${opp.id}/convert`, { warehouse_id: 1, lines: [{ product_id: svc, qty: 10 }] })
  const e = (await a.get('/employees?q=E1')).rows[0].id
  const p = (await a.post('/projects', { code: 'P1', name: 'تطبيق', partner_id: so.partner_id, start_date: T, billing_rate: 200 })).id
  const t = await a.post('/timesheets', { project_id: p, employee_id: e, date: T, hours: 6 })
  assert.match(await a.fails(422, 'POST', `/projects/${p}/bill`, { date: T }), /No approved/)
  await a.post(`/timesheets/${t.id}/approve`)
  const inv = await a.post(`/projects/${p}/bill`, { date: T, tax_id: 1 })
  assert.equal(inv.total, '1380.00')
  const pr = (await a.get('/projects')).rows[0]
  assert.deepEqual([pr.revenue, pr.cost, pr.margin], ['1200.00', '200.00', '1000.00'])
  await a.fails(422, 'POST', `/projects/${p}/bill`, { date: T })
  await assertIntegrity(a)
})

test('inventory: opening, transfer, count', async () => {
  const p = await m.product({ sku: 'INV', name: 'صنف', type: 'goods', tax_id: null })
  const w2 = (await a.post('/warehouses', { code: 'W2', name: 'فرع' })).id
  const before = await bal('1130')
  await a.post('/inventory/docs', { kind: 'opening', date: T, warehouse_id: 1, lines: [{ product_id: p, qty: 3, unit_cost: 3.3333 }] })
  await a.post('/inventory/docs', { kind: 'transfer', date: T, warehouse_id: 1, to_warehouse_id: w2, lines: [{ product_id: p, qty: 2 }] })
  assert.equal(((await bal('1130')) - before).toFixed(2), '10.00')
  await a.post('/inventory/docs', { kind: 'count', date: T, warehouse_id: w2, lines: [{ product_id: p, qty: 0 }] })
  assert.equal(((await bal('1130')) - before).toFixed(2), '3.33')
  await assertIntegrity(a)
})

test('period close and year-end', async () => {
  const j = { date: '2025-05-05', memo: 'إيراد', lines: [{ account_id: m.acc['1102'], debit: 100 }, { account_id: m.acc['4201'], credit: 100 }] }
  const e = await a.post('/journal', j)
  await a.post('/periods/close-year', { year: 2025 })
  assert.equal(await bal('3201'), -100)
  assert.match(await a.fails(422, 'POST', '/journal', j), /closed/)
  assert.equal((await a.get('/reports/income-statement?from=2025-01-01&to=2025-12-31')).net, '100.00', 'closing entry does not hide the result')
  await a.post(`/journal/${e.id}/reverse`, { date: T })
  await a.fails(422, 'POST', `/journal/${e.id}/reverse`, { date: T })
  await assertIntegrity(a)
})
