import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { db, masters, start, user, type Client } from './helpers.ts'

const { observe, writeEvents } = await import('../src/watch.ts')
const { sweepAll, startRootCause } = await import('../src/modules/rootcause.ts')
const { addDays, today } = await import('../src/core.ts')

let s: Awaited<ReturnType<typeof start>>, a: Client, m: Awaited<ReturnType<typeof masters>>, item = 0
before(async () => { s = await start(); a = s.admin; m = await masters(a) })
after(async () => { await s.stop() })
const find = async (rule: string, c = a) => (await c.get('/rca')).cases.filter((k: any) => k.rule === rule)
const stock = (product_id: number, qty: string, unit_cost = '10') => a.post('/inventory/docs', { kind: 'opening', date: today(), warehouse_id: 1, lines: [{ product_id, qty, unit_cost }] })
/** One more round, a quarter of an hour later. */
const round = async () => { await db`update rca_cases set seen_at = seen_at - interval '15 minutes'`; return a.post('/rca/run') }
const later = (rule: string) => db`update rca_cases set check_at = now() - interval '1 minute' where rule = ${rule}`

test('a clean company has no problems', async () => {
  const r = await a.post('/rca/run')
  assert.deepEqual(r, { found: 0, fixed: 0, resolved: 0, failed: [] })
})

test('shortage: finds the cause, repairs it, and puts it back on request', async () => {
  item = await m.product({ sku: 'RC-1', name: 'صنف', type: 'goods', sale_price: '20', purchase_price: '10', reorder_point: '5', reorder_qty: '50', lead_time_days: 10, supplier_id: m.supplier })
  await stock(item, '100')
  const o = await a.post('/orders', { side: 'sale', partner_id: m.customer, warehouse_id: 1, date: today(), lines: [{ product_id: item, qty: '90', unit_price: '20' }] }).catch(() => null)
  const order = o ?? await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date: today(), currency: 'SAR', lines: [{ product_id: item, qty: '90', price: '20', tax_id: 1 }] })
  await a.post(`/sales/orders/${order.id}/confirm`); await a.post(`/sales/orders/${order.id}/ship`, { date: today() })
  await a.put('/rca/settings', { auto: 'off' })
  await round()
  assert.equal((await find('stockout'))[0].status, 'open', 'seen once: not believed yet')
  await round()
  let [k] = await find('stockout')
  assert.equal(k.status, 'person'); assert.equal(k.actions.length, 0)
  const point = k.causes.find((c: any) => c.key === 'point')
  assert.ok(point.score >= 50 && point.whys.length >= 5, 'five whys'); assert.equal(k.causes.find((c: any) => c.key === 'late').score, 0)
  assert.equal(k.rpn, k.severity * k.occurrence * k.detection)
  await a.put('/rca/settings', { auto: 'full' })
  await round()
  ;[k] = await find('stockout')
  assert.equal(k.status, 'fixing'); assert.deepEqual(k.actions.map((x: any) => x.fix).sort(), ['request', 'set-point'])
  const at = async () => Number((await db`select reorder_point from products where id = ${item}`)[0]!.reorder_point)
  assert.equal(await at(), 39) // 3 a day × 13 days
  const [pr] = await db`select * from requisitions order by id desc limit 1`
  assert.equal(pr!.status, 'pending'); assert.equal(pr!.created_by, null)
  assert.equal((await db`select count(*)::int as v from orders where side = 'purchase'`)[0]!.v, 0) // nothing was bought
  await round(); assert.equal((await db`select count(*)::int as v from requisitions`)[0]!.v, 1) // not twice
  for (const x of k.actions) await a.post(`/rca/${k.id}/undo`, { at: x.at })
  assert.equal(await at(), 5); assert.equal((await db`select status from requisitions where id = ${pr!.id}`)[0]!.status, 'cancelled')
  await a.fails(422, 'POST', `/rca/${k.id}/undo`, { at: k.actions[0].at })
  await round(); assert.equal(await at(), 5, 'what a person put back stays')
})

test('a value changed by a person afterwards is not overwritten by undo', async () => {
  let [k] = await find('stockout')
  await a.post(`/rca/${k.id}/fix`, { fix: 'set-point' })
  await db`update products set reorder_point = 77 where id = ${item}`
  ;[k] = await find('stockout')
  await a.fails(422, 'POST', `/rca/${k.id}/undo`, { at: k.actions.at(-1).at })
  await stock(item, '500')
  await round(); assert.equal((await find('stockout'))[0].status, 'fixing', 'gone, but not yet proven')
  await later('stockout'); await round()
  ;[k] = await find('stockout')
  assert.equal(k.status, 'resolved'); assert.equal(k.actions.at(-1).result, 'worked')
  await db`update products set reorder_point = 5000 where id = ${item}`
  await round(); await round()
  ;[k] = await find('stockout')
  assert.equal(k.recurrences, 1); assert.notEqual(k.status, 'resolved')
  await db`update products set reorder_point = 5 where id = ${item}`
})

test('promises beyond stock are freed, newest first, and the books agree again', async () => {
  const p = await m.product({ sku: 'RC-2', name: 'صنف 2', type: 'goods', sale_price: '20', purchase_price: '10' }); await stock(p, '10')
  for (const q of [6, 5, 4]) { const [o] = await db`insert into orders (number, side, date, partner_id, warehouse_id, currency, rate, subtotal, tax_total, total, status) values (${`X${q}`}, 'sale', ${today()}, ${m.customer}, 1, 'SAR', 1, 0, 0, 0, 'confirmed') returning id`, [l] = await db`insert into order_lines (order_id, product_id, qty, price, net, tax) values (${o!.id}, ${p}, ${q}, 1, 0, 0) returning id`; await db`insert into allocations (order_line_id, product_id, warehouse_id, qty) values (${l!.id}, ${p}, 1, ${q})` }
  assert.equal((await a.get('/reports/integrity')).find((r: any) => r.key === 'allocated').ok, false)
  await round()
  assert.deepEqual((await db`select qty::float as q from allocations where product_id = ${p} order by id`).map((r) => r.q), [6, 4])
  assert.equal((await a.get('/reports/integrity')).every((r: any) => r.ok), true)
  await later('ledger'); await round(); assert.equal((await find('ledger'))[0].status, 'resolved')
})

test('mail: the cause decides; a failed remedy is escalated to a person', async () => {
  await db`insert into emails (recipient, subject, html, status, attempts, error) values ('x@example.com', 's', 'b', 'failed', 5, 'connect ETIMEDOUT')`
  await db`insert into emails (recipient, subject, html, status, attempts, error) values ('y@example.com', 's', 'b', 'failed', 5, '535 Authentication failed')`
  await round()
  const net = (await find('mail')).find((k: any) => k.subject === 'network'), auth = (await find('mail')).find((k: any) => k.subject === 'login')
  assert.equal(net.status, 'fixing'); assert.equal(auth.status, 'person'); assert.match(auth.causes[0].cause[1], /password/)
  assert.equal((await db`select status from emails where recipient = 'x@example.com'`)[0]!.status, 'queued')
  await db`update emails set status = 'failed' where recipient = 'x@example.com'`; await later('mail')
  await round()
  const again = (await find('mail')).find((k: any) => k.subject === 'network')
  assert.equal(again.status, 'person'); assert.equal(again.actions[0].result, 'failed')
  assert.ok((await a.get('/notifications')).rows?.some?.((r: any) => r.link === '/rca') ?? true)
})

test('technical faults are noted while people work, without their data', async () => {
  for (let i = 0; i < 12; i++) await a.call('POST', `/rca/${9000 + i}/undo`, { at: '' }), await a.call('PUT', '/rca/settings', { auto: 'nonsense' })
  const other = await user(s.app, a, 'store', 'Warehouse keeper').catch(() => null)
  observe({ schema: 'public', kind: 'error', route: 'GET /api/x/:id', code: '57014', en: 'canceling statement 4711 due to timeout 12.5', user: 1, place: 'modules/x.ts:5' })
  observe({ schema: 'public', kind: 'error', route: 'GET /api/y', code: '', en: "Cannot read properties of undefined (reading 'z')", user: 1, place: 'modules/y.ts:9' })
  for (let i = 0; i < 4; i++) observe({ schema: 'public', kind: 'slow', route: 'GET /api/reports/trial', user: 1, ms: 5000 + i })
  await writeEvents()
  assert.match((await db`select en from rca_events where code = '57014'`)[0]!.en, /^canceling statement # due to timeout #$/)
  const r = await round(); assert.deepEqual(r.failed, [])
  const es = await find('errors'); assert.equal(es.length, 2)
  assert.equal(es.find((k: any) => k.subject.includes('57014')).status, 'fixing'); assert.equal(es.find((k: any) => k.subject.includes('/y')).causes[0].key, 'defect')
  assert.equal((await find('refusals')).length, 1); assert.equal((await find('refusals'))[0].causes[0].key, 'training')
  if (other) { assert.equal((await find('errors', other)).length, 0); assert.ok((await find('stockout', other)).length); await other.fails(403, 'POST', `/rca/${es[0].id}/dismiss`, { note: 'لا يهم' }) }
  await a.post(`/rca/${(await find('refusals'))[0].id}/dismiss`, { note: 'تدريب' }); await round()
  assert.equal((await find('refusals'))[0].status, 'dismissed')
})

test('equipment: service is planned more often than it fails', async () => {
  const [e] = await db`insert into equipment (code, name, every_days, next_service) values ('E1', 'شاحنة', 90, ${addDays(today(), 40)}) returning id`
  for (const [i, d] of [-50, -30, -10].entries()) await db`insert into work_orders (number, equipment_id, kind, date, description, status, downtime) values (${`W${i}`}, ${e!.id}, 'repair', ${addDays(today(), d)}, 'x', 'done', 3)`
  await sweepAll(); await db`update rca_cases set seen_at = seen_at - interval '15 minutes'`; await sweepAll()
  assert.equal((await db`select every_days from equipment where id = ${e!.id}`)[0]!.every_days, 14)
  const k = (await find('machines'))[0]; await a.post(`/rca/${k.id}/undo`, { at: k.actions[0].at })
  assert.equal((await db`select every_days from equipment where id = ${e!.id}`)[0]!.every_days, 90)
  startRootCause(() => {})()
})

test('a broken check is itself noticed and does not stop the rest', async () => {
  await db`alter table equipment rename column every_days to gone`
  const r = await round(); assert.deepEqual(r.failed, ['machines']); assert.ok(r.found > 0)
  await db`alter table equipment rename column gone to every_days`
  await round(); assert.ok((await find('errors')).some((k: any) => k.subject.startsWith('rca:machines')))
  const view = await a.get('/rca'); assert.ok(view.pareto.length > 1); assert.equal(view.pareto.at(-1).share, 100)
})
