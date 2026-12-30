import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { T, assertIntegrity, bal, db, masters, start, user, type Client } from './helpers.ts'

let app: any, admin: Client, store: Client, sales: Client, stop: () => Promise<void>, m: Awaited<ReturnType<typeof masters>>
let juice: number, cup: number, meter: number, east: number, r1: any, r2: any, st: any
const NEXT = '2026-03-11'
before(async () => {
  ({ app, admin, stop } = await start())
  m = await masters(admin)
  juice = await m.product({ sku: 'J', name: 'عصير', name_en: 'Juice', type: 'goods', uom: 'كرتون', sale_price: '20', purchase_price: '12', pallet_qty: '60' })
  cup = await m.product({ sku: 'Y', name: 'زبادي', name_en: 'Yoghurt', type: 'goods', sale_price: '2', purchase_price: '1', track_lots: true, crate_qty: '24', pallet_qty: '480' })
  meter = await m.product({ sku: 'S', name: 'جهاز', type: 'goods', sale_price: '100', purchase_price: '50', track_lots: true, track_serials: true })
  east = (await admin.post('/warehouses', { code: 'EAST', name: 'مستودع الولاية', kind: 'depot' })).id
  await admin.post('/inventory/docs', { kind: 'opening', date: T, warehouse_id: m.wh, lines: [{ product_id: juice, qty: '500', unit_cost: '12' }, { product_id: cup, qty: '100', unit_cost: '1', lot: 'EARLY', expiry_date: '2026-03-12' }, { product_id: cup, qty: '900', unit_cost: '1', lot: 'LATE', expiry_date: '2026-04-30' }, { product_id: meter, qty: '1', unit_cost: '50', lot: 'S1' }, { product_id: meter, qty: '1', unit_cost: '50', lot: 'S2' }, { product_id: meter, qty: '1', unit_cost: '50', lot: 'S3' }] })
  store = await user(app, admin, 'keeper', 'Storekeeper'); sales = await user(app, admin, 'rep', 'Sales representative')
  const base = { warehouse_id: m.wh, customer_id: m.customer, cash_account_id: m.acc['1101'], salesperson: 'مندوب', driver: 'سائق', truck: '4 TON', track_no: 'T-1' }
  r1 = await store.post('/ship-routes', { code: 'R1', name: 'خط الشمال', name_en: 'North', ...base })
  r2 = await store.post('/ship-routes', { code: 'R2', name: 'خط الجنوب', name_en: 'South', ...base })
  st = await store.post('/ship-routes', { code: 'EA', name: 'الشرقية', name_en: 'Eastern state', kind: 'state', region: 'الشرقية', warehouse_id: m.wh, to_warehouse_id: east, days: 2 })
})
after(() => stop())
const at = async (p: number, w: number) => Number((await db`select coalesce(sum(qty), 0) as q from stock_balances where product_id = ${p} and warehouse_id = ${w}`)[0]!.q)
const lotsAt = async (w: number) => Object.fromEntries((await db`select l.code, b.qty from lot_balances b join lots l on l.id = b.lot_id where b.warehouse_id = ${w} and b.qty > 0`).map((r) => [r.code, Number(r.qty)]))

test('routes: one receiver, a truck of their own that nobody else can use', async () => {
  assert.match(await store.fails(422, 'POST', '/ship-routes', { code: 'X', name: 'x', warehouse_id: m.wh }), /who takes the load/)
  assert.match(await store.fails(422, 'POST', '/ship-routes', { code: 'X', name: 'x', warehouse_id: m.wh, customer_id: m.customer, to_warehouse_id: east }), /who takes the load/)
  assert.equal(r1.prefix, 'DD'); assert.equal(st.prefix, 'ST')
  assert.ok(!(await admin.get('/lookups')).warehouses.some((w: any) => w.kind === 'van'), 'trucks are not offered as sites')
  assert.equal((await admin.get('/warehouses')).rows.some((w: any) => w.kind === 'van'), false)
  assert.match(await admin.fails(422, 'POST', '/sales/orders', { partner_id: m.customer, warehouse_id: r1.van_id, date: T, lines: [{ product_id: juice, qty: '1' }] }), /managed by the system/)
  assert.match(await admin.fails(422, 'POST', '/inventory/docs', { kind: 'transfer', date: T, warehouse_id: m.wh, to_warehouse_id: r1.van_id, lines: [{ product_id: juice, qty: '1' }] }), /managed by the system/)
})

test('daily route: request, load out, return, damage, perished, settlement', async () => {
  const gl = await bal('1130'), sold = await bal('4101'), cash = await bal('1101')
  assert.match(await store.fails(422, 'POST', '/ship-bills', { route_id: r1.id, date: T, lines: [] }), /at least one item/)
  let b = await sales.post('/ship-bills', { route_id: r1.id, date: T, note: '3 free', lines: [{ product_id: juice, request_qty: '100', free_qty: '3' }, { product_id: cup, request_qty: '250' }] })
  assert.equal(b.number, 'DD/260310-01'); assert.equal(b.crates_out, 11, '250 cups in crates of 24')
  assert.match(await sales.fails(422, 'POST', '/ship-bills', { route_id: r1.id, date: T, lines: [{ product_id: juice, request_qty: '1' }] }), /already has a bill for trip 1/)
  assert.equal(await at(juice, m.wh), 500, 'a request moves nothing')
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/back`, { lines: [{ product_id: juice, return: '1' }] }), /Load the bill first/)
  await sales.fails(403, 'POST', `/ship-bills/${b.id}/load`, {})
  await store.post(`/ship-bills/${b.id}/load`, { checker: 'مدقق' })
  assert.deepEqual([await at(juice, m.wh), await at(juice, r1.van_id), await at(cup, r1.van_id)], [400, 100, 250])
  assert.deepEqual(await lotsAt(r1.van_id), { EARLY: 100, LATE: 150 }, 'first to expire is loaded first')
  assert.equal(await bal('1130'), gl, 'loading is no sale')
  const p = (await admin.get('/products?q=J')).rows.find((x: any) => x.id === juice)
  assert.deepEqual([Number(p.on_hand), Number(p.loaded)], [400, 100])
  await assertIntegrity(admin)
  assert.match(await sales.fails(422, 'PUT', `/ship-bills/${b.id}`, { route_id: r1.id, date: T, lines: [{ product_id: juice, request_qty: '1' }] }), /is loaded/)
  await store.post(`/ship-bills/${b.id}/load`, { lines: [{ product_id: juice, qty: '10' }] }) // a late addition
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/back`, { lines: [{ product_id: juice, return: '100', damage: '11' }] }), /111 entered, only 110/)
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/back`, { date: T, crates_back: 12 }), /More crates/)
  const back = await store.post(`/ship-bills/${b.id}/back`, { date: T, crates_back: 8, crates_damaged: 1, lines: [{ product_id: juice, return: '20', damage: '2' }, { product_id: cup, return: '30', perished: '5' }] })
  assert.deepEqual(back.docs.map((d: any) => [d.kind, d.number.slice(0, 4)]), [['return', 'SHR-'], ['damage', 'SHD-'], ['perished', 'SHP-']])
  assert.deepEqual(await lotsAt(r1.van_id), { EARLY: 95, LATE: 120 }, 'the later batch comes back, the earlier one perishes')
  const blocked = (await db`select id from warehouses where kind = 'blocked' and parent_id = ${m.wh}`)[0]!.id
  assert.deepEqual([await at(juice, m.wh), await at(juice, blocked), await at(cup, blocked)], [410, 2, 5])
  await assertIntegrity(admin)
  // a wrong damage note is reversed and entered again
  await store.post(`/ship-docs/${back.docs[1].id}/reverse`, { date: T })
  assert.match(await store.fails(422, 'POST', `/ship-docs/${back.docs[1].id}/reverse`, { date: T }), /already reversed/)
  assert.equal(await at(juice, r1.van_id), 90)
  await store.post(`/ship-bills/${b.id}/back`, { date: T, lines: [{ product_id: juice, damage: '1' }] })
  await store.fails(403, 'POST', `/ship-bills/${b.id}/settle`, { date: T })
  await sales.fails(403, 'POST', `/ship-bills/${b.id}/settle`, { date: T, lines: [{ product_id: juice, price: '1' }] })
  const done = await sales.post(`/ship-bills/${b.id}/settle`, { date: T, cash: '1000' })
  assert.equal(done.status, 'closed')
  b = await sales.get(`/ship-bills/${b.id}`)
  // 89 juice (3 of them free) at 20 and 215 cups at 2, plus 15% tax
  assert.equal(Number(b.invoice_total), (86 * 20 + 215 * 2) * 1.15)
  assert.equal(await bal('4101'), sold - (86 * 20 + 215 * 2)); assert.equal(await bal('1101'), cash + 1000)
  assert.equal(await at(juice, r1.van_id) + await at(cup, r1.van_id), 0)
  assert.equal(await bal('5101'), 89 * 12 + 215, 'free goods cost as much as sold ones')
  assert.equal(b.crates_open, 2)
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/cancel`), /closed or cancelled/)
  // the customer sends goods back later: into the warehouse, not onto the truck
  const inv = await admin.get(`/sales/invoices/${b.invoice_id}`)
  await admin.post(`/sales/invoices/${b.invoice_id}/return`, { date: T, lines: [{ invoice_line_id: inv.lines.find((l: any) => l.product_id === juice).id, qty: '4' }] })
  assert.deepEqual([await at(juice, m.wh), await at(juice, r1.van_id)], [414, 0])
  await assertIntegrity(admin)
})

test('the return of the trip before goes out again; the sheet makes one bill for each route', async () => {
  assert.deepEqual((await store.get(`/shipping/carry?route_id=${r1.id}&date=${NEXT}`)).map((x: any) => [x.sku, Number(x.qty)]), [['J', 20], ['Y', 30]])
  const sheet = { date: NEXT, rows: [{ route_id: r1.id, lines: [{ product_id: juice, qty: '30' }] }, { route_id: r2.id, lines: [{ product_id: juice, qty: '40' }, { product_id: cup, qty: '48' }] }] }
  let out = await sales.post('/shipping/requests', sheet)
  assert.deepEqual(out.bills.map((b: any) => b.number), ['DD/260311-01', 'DD/260311-02'])
  sheet.rows[1]!.lines[0]!.qty = '45'
  assert.deepEqual((await sales.post('/shipping/requests', sheet)).bills.map((b: any) => b.id), out.bills.map((b: any) => b.id), 'saving again changes the same bills')
  const g = await store.get(`/shipping/requests?date=${NEXT}&kind=daily`)
  assert.deepEqual(await store.get(`/shipping/carry?route_id=${r1.id}&date=${NEXT}&trip=3`), []) // already on the bill of this trip
  assert.equal(g.routes.length, 2); assert.equal(Number(g.cells.find((c: any) => c.route_id === r1.id && c.product_id === juice).carry_qty), 20)
  const wh = (await store.get(`/shipping/warehouse?from=${NEXT}&to=${NEXT}`)).find((x: any) => x.sku === 'J')
  assert.deepEqual([Number(wh.open), Number(wh.load), Number(wh.on_truck), wh.trips], [95, 0, 0, 2])
  const plan = await store.get(`/shipping/plan?date=${NEXT}`), j = plan.find((x: any) => x.sku === 'J'), y = plan.find((x: any) => x.sku === 'Y')
  assert.deepEqual([Number(j.total), j.pallets, j.crates, Number(j.pieces)], [95, 1, 0, 35])
  assert.deepEqual([Number(y.total), y.pallets, y.crates, Number(y.pieces), y.short], [78, 0, 3, 6, '0'])
  await store.post('/shipping/load', { ids: out.bills.map((b: any) => b.id) })
  assert.match(await sales.fails(422, 'POST', '/shipping/requests', sheet), /already loaded; use another trip/)
  const day = await store.get(`/shipping/day?date=${NEXT}`)
  assert.equal(day.rows.reduce((s: number, x: any) => s + Number(x.load), 0), 173)
  // second trip the same day carries the return of the first
  await store.post(`/ship-bills/${out.bills[1].id}/back`, { date: NEXT, lines: [{ product_id: juice, return: '15' }] })
  out = await sales.post('/shipping/requests', { date: NEXT, trip: 2, rows: [{ route_id: r2.id, lines: [] }] })
  const two = await store.get(`/ship-bills/${out.bills[0].id}`)
  assert.deepEqual([two.trip, Number(two.lines[0].carry_qty), Number(two.lines[0].request_qty)], [2, 15, 0])
  await store.post(`/ship-bills/${two.id}/load`, {})
  await assertIntegrity(admin)
})

test('cancelling a loaded bill puts everything back', async () => {
  const [b] = (await store.get(`/ship-bills?route_id=${r1.id}&status=loaded`)).rows, had = [await at(juice, m.wh), await at(cup, m.wh)]
  await store.post(`/ship-bills/${b.id}/back`, { date: NEXT, lines: [{ product_id: juice, return: '10', damage: '1' }] })
  await store.post(`/ship-bills/${b.id}/cancel`)
  assert.deepEqual([await at(juice, m.wh), await at(cup, m.wh), await at(juice, r1.van_id)], [had[0]! + 50, had[1]! + 30, 0])
  assert.equal((await store.get(`/ship-bills/${b.id}`)).docs.length, 6)
  await assertIntegrity(admin)
})

test('a load reversed becomes a request again; nothing sold needs no invoice', async () => {
  const b = await store.post('/ship-bills', { route_id: r1.id, date: '2026-03-12', lines: [{ product_id: meter, request_qty: '2' }] })
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/load`, {}), /serial numbers/)
  const l = await store.post(`/ship-bills/${b.id}/load`, { lines: [{ product_id: meter, qty: '2', pick: [{ code: 'S1' }, { code: 'S3' }] }] })
  await store.post(`/ship-docs/${l.doc_id}/reverse`, { date: '2026-03-12' })
  assert.equal((await store.get(`/ship-bills/${b.id}`)).status, 'draft')
  await store.post(`/ship-bills/${b.id}/load`, { lines: [{ product_id: meter, qty: '2', pick: [{ code: 'S1' }, { code: 'S3' }] }] })
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/back`, { date: '2026-03-12', lines: [{ product_id: meter, return: '1' }] }), /serial numbers/)
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/back`, { date: '2026-03-12', lines: [{ product_id: meter, return: '1', pick: { return: [{ code: 'S2' }] } }] }), /did not load/)
  await store.post(`/ship-bills/${b.id}/back`, { date: '2026-03-12', lines: [{ product_id: meter, return: '2' }] })
  assert.match(await sales.fails(422, 'POST', `/ship-bills/${b.id}/settle`, { cash: '5', date: '2026-03-12' }), /Nothing was sold/)
  const done = await sales.post(`/ship-bills/${b.id}/settle`, { date: '2026-03-12' })
  assert.equal(done.status, 'closed'); assert.equal(done.invoice_id, null)
  await assertIntegrity(admin)
})

test('expired goods are never sold from the truck', async () => {
  const b = await store.post('/ship-bills', { route_id: r1.id, date: '2026-03-12', trip: 2, lines: [{ product_id: cup, request_qty: '1' }] })
  await store.post(`/ship-bills/${b.id}/load`, {})
  const [lot] = await store.get(`/ship-bills/${b.id}/batches`)
  if (lot.code === 'EARLY') assert.match(await sales.fails(422, 'POST', `/ship-bills/${b.id}/settle`, { date: '2026-03-15' }), /has expired/)
  await store.post(`/ship-bills/${b.id}/back`, { date: '2026-03-15', lines: [{ product_id: cup, perished: '1' }] })
  await sales.post(`/ship-bills/${b.id}/settle`, { date: '2026-03-15' })
  await assertIntegrity(admin)
})

test('a shipment to a state arrives at our own site there', async () => {
  const gl = await bal('1130')
  let b = await store.post('/ship-bills', { route_id: st.id, date: T, seal_no: 'SEAL-9', lines: [{ product_id: juice, request_qty: '120' }, { product_id: cup, request_qty: '100' }] })
  assert.equal(b.number, 'ST/260310-01'); assert.equal(b.expected_date, '2026-03-12')
  await store.post(`/ship-bills/${b.id}/load`, {})
  await store.post(`/ship-bills/${b.id}/back`, { date: '2026-03-12', lines: [{ product_id: juice, damage: '4' }] })
  assert.match(await store.fails(422, 'POST', `/ship-bills/${b.id}/settle`, { date: '2026-03-12', cash: '1' }), /nothing to collect/)
  await store.post(`/ship-bills/${b.id}/settle`, { date: '2026-03-12' })
  assert.deepEqual([await at(juice, east), await at(cup, east), await at(juice, st.van_id)], [116, 100, 0])
  assert.equal(await bal('1130'), gl, 'the goods are still ours')
  b = await store.get(`/ship-bills/${b.id}`)
  assert.deepEqual(b.docs.map((d: any) => d.kind), ['load', 'damage', 'arrival'])
  assert.ok((await store.get('/material-docs?source=shipping')).rows.some((d: any) => d.kind === 'ship_arrival'))
  assert.equal((await store.get(`/material-docs/shipping/${b.docs[0].id}`)).moves.length, 4)
  await assertIntegrity(admin)
})

test('crates that come later, and the reports', async () => {
  const c = (await store.get('/shipping/crates')).find((x: any) => x.code === 'R1')
  assert.match(await store.fails(422, 'POST', `/ship-routes/${r1.id}/crates`, { back: c.open + 1 }), /More crates/)
  await store.post(`/ship-routes/${r1.id}/crates`, { back: c.open })
  assert.equal((await store.get('/ship-routes?q=R1')).rows[0].crates, 0)
  const rep = await store.get(`/shipping/report?from=${T}&to=2026-03-31`)
  for (const r of rep) assert.equal(Number(r.net), Number(r.load) - Number(r.return) - Number(r.damage) - Number(r.perished))
  const perf = await sales.get(`/shipping/performance?from=${T}&to=2026-03-31`), one = perf.find((x: any) => x.code === 'R1')
  assert.ok(Number(one.sales) > 0 && Number(one.margin) > 0 && Number(one.return_pct) > 0)
  assert.equal((await store.get(`/ship-bills?q=SHOULD-NOT`)).total, 0)
  const buyer = await user(app, admin, 'purch', 'HR officer')
  await buyer.fails(403, 'GET', '/ship-bills')
})

test('bills from a workbook: tried first, kept only when every sheet is right, and never posted twice', async () => {
  const D1 = '2026-04-20', cell = (code: string, more: Record<string, string> = {}, row = 15) => ({ row, code, ...more })
  const juiceIn = await at(juice, m.wh), file = (over: Record<string, unknown> = {}) => ({ sheet: 'R1', route: 'r1', date: D1, salesperson: 'Omar', checker: 'Sami', note: 'With care', crates_out: '4', lines: [cell('j', { load: '30', free: '2' })], ...over })
  const send = (bills: unknown[], more: Record<string, unknown> = {}) => store.post('/shipping/import', { trial: false, bills, ...more })
  const tried = await send([file(), file({ sheet: 'EA', route: 'EA' })], { trial: true })
  assert.deepEqual([tried.saved, tried.errors, tried.bills.map((b: any) => [b.route, b.done, b.number, b.status])], [false, [], [['R1', ['create'], null, 'draft'], ['EA', ['create'], null, 'draft']]])
  assert.equal((await store.get(`/ship-bills?date=${D1}`)).total, 0, 'a trial keeps nothing')

  // one wrong sheet holds back the whole file, and every mistake is named with its row
  const wrong = await send([file(), file({ sheet: 'B', route: 'R2', lines: [cell('NO-SUCH', { load: '5' }, 16), cell('J', { load: 'x' }, 17), cell('', { load: '3' }, 18)] }), file({ sheet: 'C', route: 'ZZ' }), file({ sheet: 'D', route: 'R1' }), file({ sheet: 'E', route: 'R2', lines: [cell('J', { load: '5', return: '6' })] })])
  assert.equal(wrong.saved, false)
  assert.deepEqual(wrong.errors.map((e: any) => [e.sheet, e.row]), [['B', 16], ['B', 17], ['B', 18], ['C', 0], ['D', 0], ['E', 0]])
  assert.equal((await store.get(`/ship-bills?date=${D1}`)).total, 0)

  const made = await send([file()]), id = made.bills[0].id, b = await store.get(`/ship-bills/${id}`)
  assert.deepEqual([made.saved, b.status, b.crates_out, b.salesperson, b.checker, b.note, b.driver, Number(b.lines[0].request_qty), Number(b.lines[0].free_qty)], [true, 'draft', 4, 'Omar', 'Sami', 'With care', 'سائق', 30, 2])
  assert.deepEqual((await send([file({ number: b.number })])).bills[0].done, [], 'the same file again changes nothing')
  assert.deepEqual((await send([file({ driver: 'Ali' })])).bills[0].done, ['change'])
  assert.deepEqual((await send([file()], { load: true })).bills[0].done, ['load'])
  assert.equal(await at(juice, m.wh), juiceIn - 30)

  // the figures are totals: what is recorded already is not recorded again
  const home = file({ crates_back: '3', lines: [cell('J', { load: '30', return: '5', damage: '1' })] })
  assert.deepEqual((await send([home])).bills[0].done, ['back']); assert.deepEqual((await send([home])).bills[0].done, [])
  assert.deepEqual((await send([file({ lines: [cell('J', { load: '30', return: '7', damage: '1' })] })])).bills[0].done, ['back'])
  const now = await store.get(`/ship-bills/${id}`); assert.deepEqual([now.crates_back, Number(now.lines[0].return_qty), Number(now.lines[0].damage_qty), now.docs.length], [3, 7, 1, 4])
  assert.equal(now.docs.at(-1).date, D1, 'a daily route comes back on its own day')
  assert.deepEqual((await send([file({ checker: 'Hassan', lines: [cell('J', { load: '30', free: '3' })] })])).bills[0].done, ['change'], 'names and free goods may change on the road')
  const fixed = await store.get(`/ship-bills/${id}`); assert.deepEqual([fixed.checker, Number(fixed.lines[0].free_qty)], ['Hassan', 3])
  assert.match((await send([file({ lines: [cell('J', { load: '30', return: '6' })] })])).errors[0].en, /already recorded as returned/)
  assert.match((await send([file({ lines: [cell('J', { load: '31' })] })])).errors[0].en, /the file says 31 loaded, the bill 30/)
  assert.match((await send([file({ number: 'DD/1-1' })])).errors[0].en, /no bill DD\/1-1/)

  // everything in one go, with batches; a second trip is written R1/2 as on the bill
  const rest = await lotsAt(m.wh), lot = Object.keys(rest).find((k) => k === 'LATE')!, all = await send([file({ route: 'R1/2', lines: [cell('Y', { load: '24', return: '4', perished: '1', batch: `${lot}=24` })] })])
  assert.deepEqual(all.errors, []); assert.deepEqual([all.bills[0].done, all.bills[0].trip], [['create', 'load', 'back'], 2])
  assert.deepEqual([await store.get('/shipping/template?date=2026-04-20').then((d: any) => d.routes.find((r: any) => r.code === 'R1').bill.id)], [id])
  assert.match(await sales.fails(403, 'POST', '/shipping/import', { trial: false, load: true, bills: [file({ trip: '3' })] }), /./)
  assert.equal((await sales.post('/shipping/import', { trial: false, bills: [file({ trip: '3' })] })).saved, true, 'sales may request but not load')
  await assertIntegrity(admin)
})
