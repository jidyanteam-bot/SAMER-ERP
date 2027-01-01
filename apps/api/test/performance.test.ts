import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { db, masters, start, user, type Client } from './helpers.ts'
const { spans, DEPTS } = await import('../src/modules/performance.ts')
const { addDays, today } = await import('../src/core.ts')
let s: Awaited<ReturnType<typeof start>>, a: Client, m: Awaited<ReturnType<typeof masters>>
before(async () => { s = await start(); a = s.admin; m = await masters(a) })
after(async () => { await s.stop() })
const kpi = (r: any, k: string) => { const x = r.kpis.find((y: any) => y.key === k); return x.value === null ? null : Number(x.value) }

test('periods: whole ones against whole ones, unfinished ones against as many days', () => {
  const p = (x: any) => [x.from, x.to, ...x.before]
  assert.deepEqual(p(spans('month', '2026-03-10', '2027-01-01')), ['2026-03-01', '2026-03-31', '2026-02-01', '2026-02-28'])
  assert.deepEqual(p(spans('month', '2026-03-31', '2026-03-31')), ['2026-03-01', '2026-03-31', '2026-02-01', '2026-02-28'])
  assert.deepEqual(p(spans('month', '2026-01-09', '2026-01-09')), ['2026-01-01', '2026-01-09', '2025-12-01', '2025-12-09'])
  assert.deepEqual(p(spans('year', '2024-02-29', '2024-02-29')), ['2024-01-01', '2024-02-29', '2023-01-01', '2023-02-28'])
  assert.deepEqual(p(spans('year', '2025-06-01', '2026-02-01')), ['2025-01-01', '2025-12-31', '2024-01-01', '2024-12-31'])
  assert.deepEqual(p(spans('day', '2026-03-10', '2026-03-12')), ['2026-03-10', '2026-03-10', '2026-03-03', '2026-03-03'])
})

test('every department reports every period; figures agree with the books', async () => {
  const item = await m.product({ sku: 'P1', name: 'صنف', type: 'goods', sale_price: '20', purchase_price: '10' }), d = '2026-03-10', d2 = '2026-04-05'
  await a.post('/inventory/docs', { kind: 'opening', date: d, warehouse_id: 1, lines: [{ product_id: item, qty: '100', unit_cost: '10' }] })
  for (const [date, qty] of [[d, '10'], [d2, '4']] as const) {
    const o = await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date, currency: 'SAR', lines: [{ product_id: item, qty, price: '20', tax_id: 1 }] })
    await a.post(`/sales/orders/${o.id}/confirm`); await a.post(`/sales/orders/${o.id}/ship`, { date }); await a.post(`/sales/orders/${o.id}/invoice`, { date })
  }
  const g = (dept: string, period: string, date = d) => a.get(`/performance/${dept}?period=${period}&date=${date}`)
  for (const x of DEPTS) for (const p of ['day', 'month', 'year']) { const r = await g(x.key, p); assert.equal(r.kpis.length, x.kpis.length); for (const k of r.kpis) assert.notEqual(k.value, undefined, `${x.key}.${k.key}`) }
  assert.equal(kpi(await g('sales', 'day'), 'revenue'), 200); assert.equal(kpi(await g('sales', 'month'), 'revenue'), 200); assert.equal(kpi(await g('sales', 'year'), 'revenue'), 280)
  const april = await g('sales', 'month', d2); assert.equal(kpi(april, 'revenue'), 80); assert.equal(Number(april.kpis[0].before), 200); assert.match(april.findings[0].text[1], /down 60% from 200 to 80/); assert.equal(april.findings[0].level, 'bad')
  const f = await g('finance', 'year'), i = await a.get('/reports/income-statement?from=2026-01-01&to=2026-12-31'); assert.equal(kpi(f, 'profit'), Number(i.net_profit ?? i.net ?? i.profit)); assert.equal(kpi(f, 'profit'), 140)
  const inv = await g('inventory', 'month', d2); assert.equal(kpi(inv, 'value'), 860); assert.equal(kpi(inv, 'issued'), 40); assert.equal(kpi(await g('inventory', 'month'), 'value'), 900)
  for (const x of ['sales', 'finance', 'inventory']) { const r = await g(x, 'year'); assert.equal(r.chart.points.length, 12) }
  const c = await g('company', 'month', d2); assert.equal(c.parts.length, DEPTS.length); assert.ok(c.bad.length)
  await a.fails(422, 'GET', `/performance/sales?date=${addDays(today(), 1)}`); await a.fails(404, 'GET', '/performance/nothing')
})

test('process analysis shows the slowest step; each sees only their departments', async () => {
  const r = await a.get('/performance/processes?from=2026-01-01&to=2026-12-31'), sale = r.flows.find((x: any) => x.key === 'sale'); assert.equal(sale.steps[0].n, 2); assert.equal(sale.steps[0].median, 0); assert.ok(r.quality.length)
  const hr = await user(s.app, a, 'hr1', 'HR officer'); assert.deepEqual((await hr.get('/performance/departments')).map((x: any) => x.key), ['hr']); await hr.fails(403, 'GET', '/performance/sales'); await hr.fails(403, 'GET', '/performance/company')
  assert.equal((await hr.get('/performance/processes')).flows.length, 0); void db
})
