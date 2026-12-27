import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { assertIntegrity, bal, db, masters, start, user, type Client } from './helpers.ts'

// loaded after helpers.ts has pointed DATABASE_URL at the throw-away database; a static import would run first
const { parseScan, validGtin } = await import('../src/barcode.ts')
const { addDays, today } = await import('../src/core.ts')
const { fairShare, smooth } = await import('../src/modules/supply.ts')

const D0 = today(), soon = addDays(D0, 20), later = addDays(D0, 200), past = addDays(D0, -5)
let env: Awaited<ReturnType<typeof start>>, a: Client, m: Awaited<ReturnType<typeof masters>>, store: number, store2: number
before(async () => {
  env = await start(); a = env.admin; m = await masters(a)
  await a.put('/settings', { four_eyes: false, po_approval_limit: 0 })
  store = (await a.post('/warehouses', { code: 'ST1', name: 'فرع 1', kind: 'store', source_id: 1 })).id
  store2 = (await a.post('/warehouses', { code: 'ST2', name: 'فرع 2', kind: 'store', source_id: 1 })).id
})
after(() => env.stop())

const qty = async (product: number, warehouse: number) => Number((await db`select coalesce(sum(qty), 0) as v from stock_balances where product_id = ${product} and warehouse_id = ${warehouse}`)[0]!.v)
const lots = async (product: number, warehouse: number) => Object.fromEntries((await db`select l.code, b.qty from lot_balances b join lots l on l.id = b.lot_id where l.product_id = ${product} and warehouse_id = ${warehouse} and b.qty > 0 order by l.id`).map((r) => [r.code, Number(r.qty)]))
const blk = async (site = 1) => (await db`select id from warehouses where parent_id = ${site}`)[0]!.id as number
const open = (product: number, n: number, more = {}, wh = 1) => a.post('/inventory/docs', { kind: 'opening', date: D0, warehouse_id: wh, lines: [{ product_id: product, qty: n, unit_cost: 10, ...more }] })
const sale = async (product: number, n: number, more = {}) => {
  const o = await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date: D0, lines: [{ product_id: product, qty: n, price: 20 }], ...more })
  await a.post(`/sales/orders/${o.id}/confirm`)
  return o
}

test('requisition: approval by someone else, split by supplier, reopened when a PO is cancelled', async () => {
  const s2 = (await a.post('/partners', { code: 'S2', name: 'مورد 2', is_supplier: true, currency: 'SAR' })).id
  const p1 = await m.product({ sku: 'PR1', name: 'أ', type: 'goods', purchase_price: 5, supplier_id: m.supplier }), p2 = await m.product({ sku: 'PR2', name: 'ب', type: 'goods', purchase_price: 7 })
  await a.put('/settings', { four_eyes: true })
  const keeper = await user(env.app, a, 'keeper', 'Storekeeper')
  const pr = await keeper.post('/requisitions', { warehouse_id: 1, date: D0, required_date: soon, lines: [{ product_id: p1, qty: 10 }, { product_id: p2, qty: 4 }] })
  assert.match(pr.number, /^PR-/)
  await keeper.post(`/requisitions/${pr.id}/submit`)
  await keeper.fails(403, 'POST', `/requisitions/${pr.id}/approve`)
  assert.match(await a.fails(422, 'POST', `/requisitions/${pr.id}/order`, {}), /approved first/)
  const own = await a.post('/requisitions', { warehouse_id: 1, date: D0, lines: [{ product_id: p1, qty: 1 }] })
  await a.post(`/requisitions/${own.id}/submit`)
  assert.equal((await a.call('POST', `/requisitions/${own.id}/approve`)).status >= 400, true)
  await a.post(`/requisitions/${own.id}/reject`)
  await a.put('/settings', { four_eyes: false })
  await a.post(`/requisitions/${pr.id}/approve`)
  assert.match(await a.fails(422, 'POST', `/requisitions/${pr.id}/order`, {}), /PR2/)
  const l = (await a.get(`/requisitions/${pr.id}`)).lines
  const { created } = await a.post(`/requisitions/${pr.id}/order`, { lines: [{ line_id: l[0].id, qty: 6 }, { line_id: l[1].id, qty: 4, supplier_id: s2 }] })
  assert.equal(created.length, 2)
  let x = await a.get(`/requisitions/${pr.id}`)
  assert.deepEqual([x.status, Number(x.lines[0].ordered_qty), x.orders.length], ['approved', 6, 2])
  await a.fails(422, 'POST', `/requisitions/${pr.id}/order`, { lines: [{ line_id: l[0].id, qty: 5 }] })
  await a.post(`/requisitions/${pr.id}/order`, {})
  assert.equal((await a.get(`/requisitions/${pr.id}`)).status, 'ordered')
  await a.post(`/purchases/orders/${created[1].id}/cancel`)
  x = await a.get(`/requisitions/${pr.id}`)
  assert.deepEqual([x.status, Number(x.lines[1].ordered_qty)], ['approved', 0])
})

test('receipt with batches: damage set aside, FEFO issue, expired never sold, returns go back to their batch', async () => {
  const p = await m.product({ sku: 'LOT', name: 'حليب', type: 'goods', purchase_price: 10, track_lots: true, supplier_id: m.supplier })
  const po = await a.post('/purchases/orders', { partner_id: m.supplier, warehouse_id: 1, date: D0, lines: [{ product_id: p, qty: 30 }] })
  await a.post(`/purchases/orders/${po.id}/confirm`)
  const line = (await a.get(`/purchases/orders/${po.id}`)).lines[0].id, ship = (lots: any[], qty = 30) => ({ date: D0, lines: [{ order_line_id: line, qty, lots }] })
  const url = `/purchases/orders/${po.id}/ship`
  assert.match(await a.fails(422, 'POST', url, { date: D0 }), /batch number is required/)
  assert.match(await a.fails(422, 'POST', url, ship([{ code: 'A', expiry_date: past, qty: 30 }])), /expired/)
  assert.match(await a.fails(422, 'POST', url, ship([{ code: 'A', expiry_date: soon, qty: 29 }])), /add up/)
  const stock0 = await bal('1130')
  await a.post(url, ship([{ code: 'LATE', expiry_date: later, qty: 10 }, { code: 'EARLY', expiry_date: soon, qty: 20, damaged: 3 }]))
  assert.deepEqual([await qty(p, 1), await qty(p, await blk()), (await bal('1130')) - stock0], [27, 3, 300])
  assert.deepEqual(await lots(p, await blk()), { EARLY: 3 })
  assert.match(await a.fails(422, 'POST', '/inventory/docs', { kind: 'adjustment', date: D0, warehouse_id: 1, lines: [{ product_id: p, qty: 1, lot: 'EARLY', expiry_date: later }] }), /already recorded/)

  const so = await sale(p, 19)
  await a.post(`/sales/orders/${so.id}/ship`, { date: D0 })
  assert.deepEqual(await lots(p, 1), { LATE: 8 })
  const inv = await a.post(`/sales/orders/${so.id}/invoice`, { date: D0 }), il = (await a.get(`/sales/invoices/${inv.id}`)).lines[0].id
  await a.post(`/sales/invoices/${inv.id}/return`, { date: D0, lines: [{ invoice_line_id: il, qty: 1 }] })
  await a.post(`/sales/invoices/${inv.id}/return`, { date: D0, blocked: true, lines: [{ invoice_line_id: il, qty: 2 }] })
  assert.equal(await qty(p, await blk()), 5)
  // a batch that has expired by the delivery date is skipped
  const so2 = await sale(p, 9)
  assert.match(await a.fails(422, 'POST', `/sales/orders/${so2.id}/ship`, { date: addDays(D0, 300) }), /unexpired/)
  await a.post(`/sales/orders/${so2.id}/cancel`)
  // damaged goods go back to the vendor straight from the blocked site
  const bill = await a.post(`/purchases/orders/${po.id}/invoice`, { date: D0, external_ref: 'LOT-1' }), bl = (await a.get(`/purchases/invoices/${bill.id}`)).lines[0].id
  await a.post(`/purchases/invoices/${bill.id}/return`, { date: D0, blocked: true, lines: [{ invoice_line_id: bl, qty: 3 }] })
  assert.equal(await qty(p, await blk()), 2)
  assert.match((await db`select number from shipments where kind = 'purchase_return'`)[0]!.number, /^RTV-/)
  const trace = await a.get(`/inventory/lots/${(await db`select id from lots where code = 'EARLY'`)[0]!.id}/trace`)
  assert.equal(trace.customers[0].id, m.customer)
  await assertIntegrity(a)
})

test('damage, expiry, restore and scrap book the right losses', async () => {
  const p = await m.product({ sku: 'EXP', name: 'لبن', type: 'goods', track_lots: true }), q = await m.product({ sku: 'DMG', name: 'كوب', type: 'goods' })
  await open(p, 10, { lot: 'OLD', expiry_date: past }); await open(q, 10)
  const doc = (kind: string, product_id: number, n: number, c = a) => c.post('/inventory/docs', { kind, date: D0, warehouse_id: 1, lines: [{ product_id, qty: n }] })
  const stock = await bal('1130')
  await doc('damage', q, 4)
  assert.deepEqual([await qty(q, 1), await bal('1130')], [6, stock])
  assert.equal((await a.get('/inventory/lots?status=expired&kind=warehouse')).rows.length, 1)
  await a.post('/inventory/expire', { warehouse_id: 1, date: D0 })
  assert.equal(await qty(p, 1), 0)
  assert.match(await a.fails(422, 'POST', '/inventory/expire', { warehouse_id: 1, date: D0 }), /No expired/)
  await env.admin.fails(422, 'POST', '/inventory/docs', { kind: 'restore', date: D0, warehouse_id: 1, lines: [{ product_id: p, qty: 1 }] }) // expired never becomes sellable again
  const keeper = await user(env.app, a, 'keeper2', 'Storekeeper')
  await keeper.fails(403, 'POST', '/inventory/docs', { kind: 'scrap', date: D0, warehouse_id: 1, lines: [{ product_id: q, qty: 1 }] })
  await doc('restore', q, 1); await doc('scrap', q, 3); await doc('scrap', p, 10)
  assert.deepEqual([await qty(q, 1), await bal('5106'), await bal('5107'), (await bal('1130')) - stock], [7, 30, 100, -130])
  await assertIntegrity(a)
})

test('system sites cannot be used by ordinary documents', async () => {
  const p = await m.product({ sku: 'SYS', name: 'x', type: 'goods' }), b = await blk()
  assert.match(await a.fails(422, 'POST', '/inventory/docs', { kind: 'opening', date: D0, warehouse_id: b, lines: [{ product_id: p, qty: 1, unit_cost: 1 }] }), /managed by the system/)
  await a.fails(422, 'POST', '/sales/orders', { partner_id: m.customer, warehouse_id: b, date: D0, lines: [{ product_id: p, qty: 1 }] })
  await a.fails(422, 'POST', '/transfers', { from_id: 1, to_id: b, date: D0, lines: [{ product_id: p, qty: 1 }] })
  assert.match(await a.fails(422, 'PUT', '/warehouses/1', { code: 'MAIN', name: 'x', kind: 'depot', source_id: store, active: true }), /loops/)
  assert.ok((await a.get('/lookups')).warehouses.every((w: any) => !['transit', 'blocked'].includes(w.kind)))
})

test('STO: on the road it is still ours; receive good, damaged and missing', async () => {
  const p = await m.product({ sku: 'STO', name: 'x', type: 'goods', track_lots: true })
  await open(p, 10, { lot: 'L1', expiry_date: soon }); await open(p, 10, { lot: 'L2', expiry_date: later })
  const t = await a.post('/transfers', { from_id: 1, to_id: store, date: D0, lines: [{ product_id: p, qty: 15 }] })
  await a.fails(422, 'POST', `/transfers/${t.id}/ship`, {})
  await a.post(`/transfers/${t.id}/confirm`)
  const stock = await bal('1130')
  await a.post(`/transfers/${t.id}/ship`, { date: D0 })
  assert.deepEqual([await qty(p, 1), (await a.get(`/transfers/${t.id}`)).state, await bal('1130')], [5, 'in_transit', stock])
  await a.fails(422, 'POST', `/transfers/${t.id}/cancel`)
  await a.fails(422, 'POST', `/transfers/${t.id}/ship`, { date: D0 })
  const line = (await a.get(`/transfers/${t.id}`)).lines[0].id
  await a.fails(422, 'POST', `/transfers/${t.id}/receive`, { date: D0, lines: [{ line_id: line, qty: 16 }] })
  await a.post(`/transfers/${t.id}/receive`, { date: D0, lines: [{ line_id: line, qty: 11, damaged_qty: 2, lost_qty: 1 }] })
  assert.deepEqual([await lots(p, store), await lots(p, await blk(store)), await bal('5108')], [{ L1: 10, L2: 1 }, { L2: 2 }, 10])
  await a.post(`/transfers/${t.id}/receive`, { date: D0 })
  assert.equal((await a.get(`/transfers/${t.id}`)).status, 'done')
  await assertIntegrity(a)
})

test('allocation protects promised stock; the wave posts deliveries and transfers together', async () => {
  const p = await m.product({ sku: 'WAV', name: 'x', type: 'goods', track_lots: true })
  await open(p, 6, { lot: 'W1', expiry_date: soon }); await open(p, 6, { lot: 'W2', expiry_date: later })
  const normal = await sale(p, 8), urgent = await sale(p, 5, { priority: 1 })
  const t = await a.post('/transfers', { from_id: 1, to_id: store, date: D0, priority: 9, lines: [{ product_id: p, qty: 3 }] })
  await a.post(`/transfers/${t.id}/confirm`)
  const only = async () => (await a.get('/allocations?warehouse_id=1')).filter((r: any) => r.product_id === p).map((r: any) => [r.number, Number(r.allocated)])
  await a.post('/allocations/run', { warehouse_id: 1, order_id: urgent.id })
  assert.match(await a.fails(422, 'POST', `/sales/orders/${normal.id}/ship`, { date: D0 }), /allocated to other/)
  await a.fails(422, 'POST', '/inventory/docs', { kind: 'transfer', date: D0, warehouse_id: 1, to_warehouse_id: store, lines: [{ product_id: p, qty: 8 }] })
  await a.post('/allocations/run', { warehouse_id: 1 })
  assert.deepEqual(await only(), [[urgent.number, 5], [normal.number, 7], [t.number, 0]])
  await a.post('/allocations/release', { order_id: normal.id })
  await a.post('/allocations/run', { warehouse_id: 1, strategy: 'fair' })
  assert.deepEqual(await only(), [[urgent.number, 5], [normal.number, 6], [t.number, 1]])

  await a.post('/site-products', { warehouse_id: 1, product_id: p, bin: 'A-01-3' })
  const w = await a.post('/waves', { warehouse_id: 1, date: D0 })
  assert.match(await a.fails(422, 'POST', '/waves', { warehouse_id: 1, date: D0 }), /No confirmed demand/)
  assert.match(await a.fails(422, 'POST', `/sales/orders/${urgent.id}/ship`, { date: D0 }), /picking wave/)
  assert.match(await a.fails(422, 'POST', `/sales/orders/${urgent.id}/cancel`), /wave/)
  const picks = (await a.get(`/waves/${w.id}`)).lines
  assert.deepEqual([picks[0].bin, picks.filter((l: any) => l.lot === 'W1').reduce((s: number, l: any) => s + Number(l.qty), 0), picks.reduce((s: number, l: any) => s + Number(l.qty), 0)], ['A-01-3', 6, 12])
  assert.match(await a.fails(422, 'POST', `/waves/${w.id}/ship`, {}), /not confirmed/)
  const cut = picks.find((l: any) => l.document === normal.number && Number(l.qty) > 1)
  await a.fails(422, 'POST', `/waves/${w.id}/pick`, { lines: [{ id: cut.id, qty: 99 }] })
  await a.post(`/waves/${w.id}/pick`, { lines: picks.map((l: any) => ({ id: l.id, qty: l === cut ? Number(l.qty) - 1 : l.qty })) })
  const two = await Promise.all([1, 2].map(() => a.call('POST', `/waves/${w.id}/ship`, { date: D0 })))
  assert.deepEqual(two.map((r) => r.status).sort(), [200, 422])
  assert.equal(two.find((r) => r.status === 200)!.body.created.length, 3)
  assert.deepEqual([await qty(p, 1), (await a.get(`/transfers/${t.id}`)).state, (await db`select count(*)::int as n from allocations`)[0]!.n], [1, 'in_transit', 0])
  await assertIntegrity(a)
})

test('kits: opening and building them keeps every cent', async () => {
  const kit = await m.product({ sku: 'KIT', name: 'دراجة مفككة', type: 'goods' }), [x, y, z] = await Promise.all([3, 3, 1].map((v, i) => m.product({ sku: `PART${i}`, name: 'قطعة', type: 'raw', purchase_price: v }))) as [number, number, number]
  await a.post('/boms', { product_id: kit, kind: 'kit', output_qty: 1, lines: [{ product_id: x, qty: 1 }, { product_id: y, qty: 1 }, { product_id: z, qty: 2 }] })
  await open(kit, 3)
  const before = (await bal('1130')) + (await bal('1131')) + (await bal('1132')) + (await bal('1133'))
  const k = await a.post('/kd', { direction: 'disassemble', product_id: kit, warehouse_id: 1, qty: 1, date: D0 })
  assert.equal(k.value, '10.00')
  const values = (await db`select value from kd_lines where kd_id = ${k.id} order by id`).map((r) => Number(r.value)).sort((x, y) => y - x)
  assert.deepEqual(values, [3.75, 3.75, 2.5])
  await a.post('/kd', { direction: 'assemble', product_id: kit, warehouse_id: 1, qty: 1, date: D0 })
  assert.deepEqual([await qty(kit, 1), await qty(x, 1)], [3, 0])
  assert.match(await a.fails(422, 'POST', '/kd', { direction: 'assemble', product_id: kit, warehouse_id: 1, qty: 1, date: D0 }), /Insufficient/)
  assert.equal((await bal('1130')) + (await bal('1131')) + (await bal('1132')) + (await bal('1133')), before)
  await assertIntegrity(a)
})

test('barcodes: UPC/EAN/GTIN equivalence, cartons, GS1 content, uniqueness', async () => {
  assert.ok(validGtin('036000291452') && !validGtin('036000291453') && validGtin('INT-9'))
  assert.deepEqual(parseScan('(01)00036000291452(17)270200(10)AB1'), { code: '00036000291452', lot: 'AB1', expiry: '2027-02-28' })
  assert.deepEqual(parseScan(']C1010003600029145210AB1\x1d17270215\x1d3712'), { code: '00036000291452', lot: 'AB1', expiry: '2027-02-15', count: 12 })
  const p = await m.product({ sku: 'UPC', name: 'x', type: 'goods', barcode: '036000291452' })
  await a.post('/barcodes', { product_id: p, code: '10036000291459', uom: 'كرتون', factor: 12 })
  const scan = (c: string) => a.get(`/scan?code=${encodeURIComponent(c)}`)
  assert.deepEqual([(await scan('0036000291452')).id, (await scan('10036000291459')).qty, (await scan('upc')).id], [p, '12', p])
  assert.match(await a.fails(422, 'POST', '/barcodes', { product_id: p, code: '0036000291452' }), /already belongs/)
  assert.match(await a.fails(422, 'POST', '/barcodes', { product_id: p, code: '036000291453' }), /check digit/)
  await a.fails(404, 'GET', '/scan?code=nope')
})

test('planning: stores pull from the depot, the depot buys, nothing is proposed twice', async () => {
  assert.deepEqual(fairShare(10, [6, 6, 6]).map(Number), [4, 3, 3])
  assert.equal(smooth([0, 0, 7, 7, 7]), 7)
  const p = await m.product({ sku: 'PLN', name: 'x', type: 'goods', purchase_price: 2, supplier_id: m.supplier, pack_qty: 12, lead_time_days: 7 })
  await a.post('/site-products', { warehouse_id: store, product_id: p, min_qty: 10, max_qty: 30 })
  await a.post('/site-products', { warehouse_id: store2, product_id: p, min_qty: 5, max_qty: 5 })
  const mine = async () => (await a.get('/planning')).filter((r: any) => r.product_id === p).map((r: any) => [r.warehouse_id, r.action, Number(r.qty)])
  assert.deepEqual(await mine(), [[store, 'move', 36], [store2, 'move', 12], [1, 'buy', 48]])
  const [r1, r2] = await Promise.all([a.post('/planning/run', {}), a.post('/planning/run', {})])
  assert.deepEqual([r1.created.length, r2.created.length].sort(), [0, Math.max(r1.created.length, r2.created.length)])
  assert.deepEqual(await mine(), [])
  const dist = await a.get(`/distribution?warehouse_id=1&product_id=${p}&qty=60&method=equal`)
  assert.deepEqual(dist.map((r: any) => Number(r.qty)).sort(), [24, 36])
  assert.equal((await a.post('/distribution', { warehouse_id: 1, product_id: p, sites: dist.map((s: any) => ({ id: s.id, qty: s.qty })) })).created.length, 2)
  await a.get('/supply/suppliers'); await a.get('/supply/abc'); await a.get('/mrp'); await a.get('/dashboard')
})

test('concurrent waves, allocations, transfers and sales stay reconciled without deadlocks', async () => {
  const ps = await Promise.all([0, 1, 2].map((i) => m.product({ sku: `CC${i}`, name: 'x', type: 'goods', track_lots: i !== 0 })))
  for (const [i, p] of ps.entries()) for (const wh of [1, store]) { await open(p, 60, i ? { lot: `CA${i}${wh}`, expiry_date: soon } : {}, wh); await open(p, 60, i ? { lot: `CB${i}${wh}`, expiry_date: later } : {}, wh) }
  let seed = 7, done = 0
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
  const tried = async (url: string, body: any = {}) => { const r = await a.call('POST', url, body); assert.ok(r.status < 500, `${url} ${JSON.stringify(r.body)}`); if (r.status === 200) done++; return r.status === 200 ? r.body : null }
  const lines = () => [...ps].sort(() => rnd(3) - 1).slice(0, 2).map((product_id) => ({ product_id, qty: 1 + rnd(9) }))
  const jobs = [
    async () => { const wh = rnd(2) ? 1 : store, o = await tried('/sales/orders', { partner_id: m.customer, warehouse_id: wh, date: D0, priority: 1 + rnd(9), lines: lines().map((l) => ({ ...l, price: 20 })) }); if (!o) return; await tried(`/sales/orders/${o.id}/confirm`); if (rnd(3) === 0) await tried(`/sales/orders/${o.id}/ship`, { date: D0 }); if (rnd(5) === 0) await tried(`/sales/orders/${o.id}/cancel`) },
    async () => { const back = rnd(2), t = await tried('/transfers', { from_id: back ? store : 1, to_id: back ? 1 : store, date: D0, lines: lines() }); if (!t) return; await tried(`/transfers/${t.id}/confirm`); if (rnd(2)) { await Promise.all([1, 2].map(() => tried(`/transfers/${t.id}/ship`, { date: D0 }))); await Promise.all([1, 2].map(() => tried(`/transfers/${t.id}/receive`, { date: D0 }))) } },
    async () => { const w = await tried('/waves', { warehouse_id: rnd(2) ? 1 : store, date: D0, strategy: rnd(2) ? 'fair' : 'priority' }); if (!w) return; const v = await a.get(`/waves/${w.id}`); if (rnd(4) === 0) return void (await tried(`/waves/${w.id}/cancel`)); await tried(`/waves/${w.id}/pick`, { lines: v.lines.map((l: any) => ({ id: l.id, qty: l.qty })) }); await tried(`/waves/${w.id}/ship`, { date: D0 }) },
    async () => { await tried('/allocations/run', { warehouse_id: rnd(2) ? 1 : store }) },
    async () => { await tried('/inventory/docs', { kind: 'damage', date: D0, warehouse_id: rnd(2) ? 1 : store, lines: [{ product_id: ps[rnd(3)], qty: 1 }] }) },
  ]
  await Promise.all(Array.from({ length: 8 }, async (_, k) => { for (let i = 0; i < 10; i++) await jobs[(i + k) % jobs.length]!() }))
  assert.ok(done > 120, `only ${done} operations succeeded`)
  await assertIntegrity(a)
  assert.equal((await db`select count(*)::int as n from wave_lines l join waves w on w.id = l.wave_id where w.status = 'open'`)[0]!.n, 0)
  assert.equal((await db`select deadlocks::int as n from pg_stat_database where datname = current_database()`)[0]!.n, 0, 'lock ordering must not produce deadlocks')
})
