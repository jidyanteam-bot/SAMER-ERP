import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { assertIntegrity, bal, db, masters, start, type Client } from './helpers.ts'

const { addDays, today } = await import('../src/core.ts')
const { sampleFor } = await import('../src/modules/quality.ts')
const { parseOrders } = await import('../src/edifact.ts')

const D0 = today(), later = addDays(D0, 100)
let a: Client, env: Awaited<ReturnType<typeof start>>, m: Awaited<ReturnType<typeof masters>>
before(async () => {
  env = await start(); a = env.admin; m = await masters(a)
  await a.put('/settings', { four_eyes: false, po_approval_limit: 0 })
  await a.post('/currencies', { code: 'USD', name: 'دولار', rate: 3.75 })
})
after(() => env.stop())

const num = async (q: Promise<any>) => Number((await q)[0]?.v ?? 0)
const qty = (p: number, w: number) => num(db`select sum(qty) as v from stock_balances where product_id = ${p} and warehouse_id = ${w}`)
const blk = async (site = 1) => (await db`select id from warehouses where parent_id = ${site}`)[0]!.id as number
const po = async (lines: any[], more = {}) => { const o = await a.post('/purchases/orders', { partner_id: m.supplier, warehouse_id: 1, date: D0, lines, ...more }); await a.post(`/purchases/orders/${o.id}/confirm`); return a.get(`/purchases/orders/${o.id}`) }
const so = async (lines: any[], more = {}) => { const o = await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date: D0, lines, ...more }); await a.post(`/sales/orders/${o.id}/confirm`); return a.get(`/sales/orders/${o.id}`) }
const receive = (o: any, lots?: any[], n = 0) => a.post(`/purchases/orders/${o.id}/ship`, { date: D0, lines: o.lines.map((l: any, i: number) => ({ order_line_id: l.id, qty: l.qty, ...(lots && i === n && { lots }) })) })
const serials = (...c: string[]) => c.map((code) => ({ code, qty: 1 }))

test('prices: customer list with quantity breaks and tax inside, supplier contract, currency conversion', async () => {
  const p = await m.product({ sku: 'P1', name: 'أ', type: 'goods', sale_price: 20, purchase_price: 12 })
  const list = await a.post('/price-lists', { name: 'جملة', currency: 'SAR', lines: [{ product_id: p, price: 18 }, { product_id: p, min_qty: 10, price: 15 }] })
  const c = (await a.post('/partners', { code: 'W1', name: 'تاجر', is_customer: true, currency: 'SAR', price_list_id: list.id })).id
  const price = async (partner_id: number, n: number, more = {}) => Number((await a.get(`/sales/orders/${(await a.post('/sales/orders', { partner_id, warehouse_id: 1, date: D0, lines: [{ product_id: p, qty: n }], ...more })).id}`)).lines[0].price)
  assert.deepEqual([await price(c, 1), await price(c, 10), await price(m.customer, 10)], [18, 15, 20])
  assert.equal(await price(m.customer, 1, { currency: 'USD' }), 5.3333)
  assert.equal((await a.get(`/sales/price?partner_id=${c}&product_id=${p}&qty=12`)).source, 'list')
  await a.put(`/price-lists/${list.id}`, { name: 'جملة', currency: 'SAR', valid_to: addDays(D0, -1), lines: [{ product_id: p, price: 18 }] })
  assert.equal(await price(c, 1), 20)
  // a shelf price of 10.00 including 15% must cost exactly 10.00
  await a.put(`/price-lists/${list.id}`, { name: 'جملة', currency: 'SAR', includes_tax: true, lines: [{ product_id: p, price: 10 }] })
  const o = await a.get(`/sales/orders/${(await a.post('/sales/orders', { partner_id: c, warehouse_id: 1, date: D0, lines: [{ product_id: p, qty: 3 }] })).id}`)
  assert.deepEqual([o.total, o.subtotal, o.tax_total], ['30.00', '26.09', '3.91'])

  const ct = await a.post('/contracts', { partner_id: m.supplier, start_date: D0, end_date: later, currency: 'SAR', lines: [{ product_id: p, price: 9, committed_qty: 100 }, { product_id: p, min_qty: 50, price: 8 }] })
  const buy = async (n: number, more = {}) => (await po([{ product_id: p, qty: n, ...more }])).lines[0]
  assert.equal(Number((await buy(5)).price), 12) // still a draft
  await a.post(`/contracts/${ct.id}/activate`)
  await a.fails(422, 'PUT', `/contracts/${ct.id}`, { partner_id: m.supplier, start_date: D0, end_date: later, currency: 'SAR', lines: [{ product_id: p, price: 1 }] })
  assert.deepEqual([Number((await buy(5)).price), Number((await buy(60)).price), Number((await buy(5, { price: 11 })).price)], [9, 8, 11])
  assert.deepEqual((await a.get(`/contracts/${ct.id}`)).lines.map((l: any) => Number(l.ordered)), [5, 60])
})

test('quotation round: compared in one currency, awarded per line, tied to the requisition', async () => {
  const s2 = (await a.post('/partners', { code: 'S-US', name: 'US', is_supplier: true, currency: 'USD' })).id
  const p = await m.product({ sku: 'Q1', name: 'ق1', type: 'goods' }), q = await m.product({ sku: 'Q2', name: 'ق2', type: 'goods' })
  const pr = await a.post('/requisitions', { warehouse_id: 1, date: D0, lines: [{ product_id: p, qty: 10 }, { product_id: q, qty: 4 }] })
  assert.match(await a.fails(422, 'POST', '/rfqs', { warehouse_id: 1, requisition_id: pr.id, suppliers: [s2] }), /approved first/)
  await a.post(`/requisitions/${pr.id}/submit`); await a.post(`/requisitions/${pr.id}/approve`)
  const r = await a.post('/rfqs', { warehouse_id: 1, requisition_id: pr.id, suppliers: [m.supplier, s2] })
  let d = await a.get(`/rfqs/${r.id}`)
  const [l1, l2] = d.lines.map((l: any) => l.id)
  await a.post(`/rfqs/${r.id}/quote`, { partner_id: m.supplier, currency: 'SAR', prices: [{ rfq_line_id: l1, price: 40 }, { rfq_line_id: l2, price: 30 }] })
  await a.post(`/rfqs/${r.id}/quote`, { partner_id: s2, currency: 'USD', valid_until: later, prices: [{ rfq_line_id: l1, price: 10 }] })
  await a.fails(422, 'POST', `/rfqs/${r.id}/quote`, { partner_id: m.customer, currency: 'SAR', prices: [{ rfq_line_id: l1, price: 1 }] })
  d = await a.get(`/rfqs/${r.id}`)
  assert.equal(d.lines[0].quotes.find((x: any) => x.best).partner_id, s2) // 10 USD = 37.5
  assert.deepEqual(d.suppliers.map((s: any) => s.total).sort(), ['520.00', null].sort())
  await a.fails(422, 'POST', `/rfqs/${r.id}/award`, { awards: [{ rfq_line_id: l2, partner_id: s2 }] })
  const { created } = await a.post(`/rfqs/${r.id}/award`, { awards: [{ rfq_line_id: l1, partner_id: s2 }, { rfq_line_id: l2, partner_id: m.supplier }] })
  assert.equal(created.length, 2)
  const o = await a.get(`/purchases/orders/${created[0].id}`)
  assert.deepEqual([o.currency, Number(o.rate), Number(o.lines[0].price)], ['USD', 3.75, 10])
  assert.equal((await a.get(`/requisitions/${pr.id}`)).status, 'ordered')
  await a.fails(422, 'POST', `/rfqs/${r.id}/award`, { awards: [{ rfq_line_id: l1, partner_id: s2 }] })
})

test('landed cost: stock on hand gets dearer, the sold part goes to cost, clearing ends at zero', async () => {
  const p = await m.product({ sku: 'LC1', name: 'ل1', type: 'goods', weight: 1 }), q = await m.product({ sku: 'LC2', name: 'ل2', type: 'goods' })
  const g = await receive(await po([{ product_id: p, qty: 10, price: 10 }, { product_id: q, qty: 10, price: 30 }]))
  const s = await so([{ product_id: p, qty: 4, price: 50 }]); await a.post(`/sales/orders/${s.id}/ship`, { date: D0 })
  const [inv0, cogs0] = [await bal('1130'), await bal('5101')]
  assert.match(await a.fails(422, 'POST', '/landed-costs', { memo: 'شحن', method: 'weight', amount: 100, shipments: [g.id] }), /weight of LC2/)
  const d = await a.post('/landed-costs', { memo: 'شحن', amount: 100, shipments: [g.id] })
  assert.deepEqual([d.to_stock, d.to_cost], ['90.00', '10.00']) // 25 on p of which 4/10 sold, 75 on q
  assert.deepEqual([(await bal('1130')) - inv0, (await bal('5101')) - cogs0], [90, 10])
  await a.post('/purchases/invoices', { partner_id: m.supplier, date: D0, external_ref: 'FRT-1', lines: [{ description: 'شحن', account_id: m.acc['2117'], price: 100 }] })
  assert.equal(await bal('2117'), 0)
  for (const amount of ['0.01', '33.33', '-0.02', '7.77']) await a.post('/landed-costs', { memo: 'تقريب', amount, method: 'qty', shipments: [g.id] })
  await a.fails(422, 'POST', '/landed-costs', { memo: 'خطأ', amount: -100000, shipments: [g.id] })
  await assertIntegrity(a)
})

test('serial numbers: one unit in one place, named on every issue, back only if they left', async () => {
  const p = await m.product({ sku: 'SN', name: 'جوال', type: 'goods', purchase_price: 100, track_serials: true })
  const o = await po([{ product_id: p, qty: 4, price: 100 }])
  assert.match(JSON.stringify((await a.call('POST', `/purchases/orders/${o.id}/ship`, { date: D0, lines: [{ order_line_id: o.lines[0].id, qty: 4, lots: [{ code: 'A', qty: 4 }] }] })).body), /exactly one unit/)
  await receive(o, serials('A', 'B', 'C', 'D'))
  const again = await po([{ product_id: p, qty: 1, price: 100 }])
  assert.match(await a.fails(422, 'POST', `/purchases/orders/${again.id}/ship`, { date: D0, lines: [{ order_line_id: again.lines[0].id, qty: 1, lots: serials('A') }] }), /already in stock/)
  assert.equal((await a.get('/scan?code=C')).lot, 'C')

  const s = await so([{ product_id: p, qty: 2, price: 150 }]), line = s.lines[0].id
  assert.match(await a.fails(422, 'POST', `/sales/orders/${s.id}/ship`, { date: D0 }), /choose the serial/)
  await a.post(`/sales/orders/${s.id}/ship`, { date: D0, lines: [{ order_line_id: line, qty: 2, pick: serials('B', 'C') }] })
  const inv = await a.post(`/sales/orders/${s.id}/invoice`, { date: D0 }), il = (await a.get(`/sales/invoices/${inv.id}`)).lines[0].id
  const back = (lots?: any[]) => ({ date: D0, lines: [{ invoice_line_id: il, qty: 1, lots }] })
  assert.match(await a.fails(422, 'POST', `/sales/invoices/${inv.id}/return`, back()), /which serial/)
  assert.match(await a.fails(422, 'POST', `/sales/invoices/${inv.id}/return`, back(serials('A'))), /did not move/)
  await a.post(`/sales/invoices/${inv.id}/return`, back(serials('C')))
  assert.match(await a.fails(422, 'POST', `/sales/invoices/${inv.id}/return`, back(serials('C'))), /did not move/)

  // between sites: named when shipped, and again where they turn out good, damaged or missing
  const shop = (await a.post('/warehouses', { code: 'SH', name: 'فرع', kind: 'store', source_id: 1 })).id
  const tr = await a.post('/transfers', { from_id: 1, to_id: shop, date: D0, lines: [{ product_id: p, qty: 2 }] }); await a.post(`/transfers/${tr.id}/confirm`)
  const tl = (await a.get(`/transfers/${tr.id}`)).lines[0].id
  await a.post(`/transfers/${tr.id}/ship`, { date: D0, lines: [{ line_id: tl, qty: 2, pick: serials('A', 'C') }] })
  assert.match((await a.get(`/transfers/${tr.id}`)).lines[0].lots, /A, C/)
  assert.match(await a.fails(422, 'POST', `/transfers/${tr.id}/receive`, { date: D0, lines: [{ line_id: tl, qty: 1, damaged_qty: 1 }] }), /which serial/)
  await a.post(`/transfers/${tr.id}/receive`, { date: D0, lines: [{ line_id: tl, qty: 1, damaged_qty: 1, codes: { good: serials('C'), damaged: serials('A') } }] })

  // two tills selling the same handset: one wins
  const two = await Promise.all([1, 2].map(() => so([{ product_id: p, qty: 1, price: 150 }])))
  const r = await Promise.all(two.map((x) => a.call('POST', `/sales/orders/${x.id}/ship`, { date: D0, lines: [{ order_line_id: x.lines[0].id, qty: 1, pick: serials('D') }] })))
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 422])
  await assertIntegrity(a)
})

test('bins: put away, picked in walking order, wave tells the bin, pickers share the route', async () => {
  const p = await m.product({ sku: 'BN', name: 'ر', type: 'goods' }), l = await m.product({ sku: 'BL', name: 'ر2', type: 'goods', track_lots: true })
  assert.equal((await a.post('/bins/generate', { warehouse_id: 1, aisle: 'A', bays: 2, levels: 2 })).created, 4)
  const bins = Object.fromEntries((await a.get('/bins?warehouse_id=1')).rows.map((b: any) => [b.code, b.id]))
  await receive(await po([{ product_id: p, qty: 20, price: 5 }]))
  await receive(await po([{ product_id: l, qty: 6, price: 5 }]), [{ code: 'X1', expiry_date: later, qty: 6 }])
  const wait = (await a.get('/putaway?warehouse_id=1')).filter((x: any) => ['BN', 'BL'].includes(x.sku)), lot = wait.find((x: any) => x.sku === 'BL').lot_id
  assert.deepEqual(wait.map((x: any) => Number(x.qty)), [6, 20])
  const put = (lines: any[]) => ({ warehouse_id: 1, lines })
  assert.match(await a.fails(422, 'POST', '/putaway', put([{ product_id: l, to_bin_id: bins['A-01-1'], qty: 1 }])), /choose the batch/)
  assert.match(await a.fails(422, 'POST', '/putaway', put([{ product_id: p, to_bin_id: bins['A-01-1'], qty: 21 }])), /only 20/)
  await a.post('/putaway', put([{ product_id: p, to_bin_id: bins['A-02-1'], qty: 10 }, { product_id: p, to_bin_id: bins['A-01-1'], qty: 6 }, { product_id: l, lot_id: lot, to_bin_id: bins['A-01-2'], qty: 6 }]))
  await a.fails(422, 'PUT', `/bins/${bins['A-01-1']}`, { warehouse_id: 1, code: 'A-01-1', active: false })
  const at = async () => Object.fromEntries((await a.get(`/bins/stock?product_id=${p}`)).rows.map((x: any) => [x.bin, Number(x.qty)]))
  // 4 are loose: a plain issue takes those first, then the first bin on the route
  const s = await so([{ product_id: p, qty: 5, price: 9 }]); await a.post(`/sales/orders/${s.id}/ship`, { date: D0 })
  assert.deepEqual(await at(), { 'A-01-1': 5, 'A-02-1': 10 })

  const big = await so([{ product_id: p, qty: 8, price: 9 }, { product_id: l, qty: 2, price: 9 }])
  const w = await a.post('/waves', { warehouse_id: 1, order_id: big.id })
  let wl = (await a.get(`/waves/${w.id}`)).lines
  assert.deepEqual(wl.map((x: any) => [x.bin, x.sku, Number(x.qty)]), [['A-01-1', 'BN', 5], ['A-01-2', 'BL', 2], ['A-02-1', 'BN', 3]])
  const { user } = await import('./helpers.ts')
  const k1 = await user(env.app, a, 'pick1', 'Storekeeper'), k2 = await user(env.app, a, 'pick2', 'Storekeeper')
  const ids = Object.fromEntries((await a.get('/pickers')).map((u: any) => [u.name, u.id]))
  await a.post(`/waves/${w.id}/assign`, { users: [ids.pick1, ids.pick2] })
  wl = (await a.get(`/waves/${w.id}`)).lines
  assert.deepEqual(wl.map((x: any) => x.assignee), ['pick1', 'pick1', 'pick2'])
  assert.equal((await k2.get('/notifications')).unread, 1)
  assert.match(await k2.fails(403, 'POST', `/waves/${w.id}/pick`, { lines: [{ id: wl[0].id, qty: 5 }] }), /assigned to pick1/)
  await k1.post(`/waves/${w.id}/pick`, { lines: wl.slice(0, 2).map((x: any) => ({ id: x.id, qty: x.qty })) })
  await k2.post(`/waves/${w.id}/pick`, { lines: [{ id: wl[2].id, qty: 3 }] })
  await a.post(`/waves/${w.id}/ship`, { date: D0 })
  assert.deepEqual(await at(), { 'A-02-1': 7 })
  // counting less than the bins hold empties bins too
  await a.post('/inventory/docs', { kind: 'count', date: D0, warehouse_id: 1, lines: [{ product_id: p, qty: 2 }] })
  assert.deepEqual(await at(), { 'A-02-1': 2 })
  await assertIntegrity(a)
})

test('wave with serial numbers: the picker may take another unit than the one suggested', async () => {
  const p = await m.product({ sku: 'SW', name: 'لوحي', type: 'goods', track_serials: true })
  await receive(await po([{ product_id: p, qty: 3, price: 10 }]), serials('S1', 'S2', 'S3'))
  const o = await so([{ product_id: p, qty: 2, price: 20 }])
  const w = await a.post('/waves', { warehouse_id: 1, order_id: o.id }), l = (await a.get(`/waves/${w.id}`)).lines
  assert.deepEqual(l.map((x: any) => x.lot), ['S1', 'S2'])
  assert.match(await a.fails(422, 'POST', `/waves/${w.id}/pick`, { lines: [{ id: l[0].id, qty: 1, lot: 'S2' }] }), /not available/)
  await a.post(`/waves/${w.id}/pick`, { lines: [{ id: l[0].id, qty: 1, lot: 'S3' }, { id: l[1].id, qty: 1 }] })
  await a.post(`/waves/${w.id}/ship`, { date: D0 })
  assert.deepEqual((await db`select l.code from lot_balances b join lots l on l.id = b.lot_id where l.product_id = ${p} and b.qty > 0`).map((x) => x.code), ['S1'])
  await assertIntegrity(a)
})

test('quality: sampling tables, goods held until decided, failures need a concession', async () => {
  const s = (sampling: string, sample_value: number, lot: number) => { const r = sampleFor({ sampling, sample_value }, lot); return [Number(r.size), r.accept] }
  assert.deepEqual([s('aql', 2.5, 1000), s('aql', 1, 400), s('aql', 4, 10), s('percent', 10, 45), s('fixed', 5, 3), s('all', 0, 7)], [[80, 5], [50, 1], [3, 0], [5, 0], [3, 0], [7, 0]])
  const p = await m.product({ sku: 'QC', name: 'ج', type: 'goods', track_lots: true })
  await a.post('/quality/plans', { product_id: p, sampling: 'fixed', sample_value: 5, lines: [{ name: 'الوزن', kind: 'measure', min: 9.5, max: 10.5 }, { name: 'المظهر' }] })
  const o = await po([{ product_id: p, qty: 20, price: 10 }])
  await a.post(`/purchases/orders/${o.id}/ship`, { date: D0, lines: [{ order_line_id: o.lines[0].id, qty: 20, lots: [{ code: 'L1', qty: 12, damaged: 2 }, { code: 'L2', qty: 8 }] }] })
  assert.deepEqual([await qty(p, 1), await qty(p, await blk())], [0, 20])
  const rows = (await a.get(`/quality/inspections?product_id=${p}`)).rows, [i2, i1] = await Promise.all(rows.map((x: any) => a.get(`/quality/inspections/${x.id}`)))
  assert.deepEqual([i1.lot, Number(i1.qty), Number(i1.sample_size)], ['L1', 10, 5])
  // nobody can slip past the inspection by restoring blocked stock, but the damaged two are free to scrap
  assert.match(await a.fails(422, 'POST', '/inventory/docs', { kind: 'restore', date: D0, warehouse_id: 1, lines: [{ product_id: p, lot: 'L1', qty: 5 }] }), /quality inspection|free quantity/)
  await a.post('/inventory/docs', { kind: 'scrap', date: D0, warehouse_id: 1, lines: [{ product_id: p, lot: 'L1', qty: 2 }] })
  const res = (i: any, low: number, failed = 0) => i.results.map((r: any) => (r.kind === 'measure' ? { id: r.id, low, high: 10 } : { id: r.id, failed }))
  assert.match(await a.fails(422, 'POST', `/quality/inspections/${i1.id}/decide`, { results: [], accepted_qty: 10 }), /Enter a result/)
  await a.post(`/quality/inspections/${i1.id}/decide`, { results: res(i1, 9.8), accepted_qty: 10 })
  const { user } = await import('./helpers.ts'), k = await user(env.app, a, 'qc', 'Storekeeper')
  await k.fails(403, 'POST', `/quality/inspections/${i2.id}/decide`, { results: res(i2, 9), accepted_qty: 8 })
  await k.post(`/quality/inspections/${i2.id}/decide`, { results: res(i2, 9), accepted_qty: 0, notes: 'خفيف' })
  assert.deepEqual([await qty(p, 1), await qty(p, await blk())], [10, 8])
  assert.deepEqual((await a.get(`/quality/inspections/${i2.id}`)).results.map((r: any) => r.ok), [false, true])
  await assertIntegrity(a)
})

test('carriers and EDI: parcels move one way, a customer order survives the round trip', async () => {
  await a.put('/settings', { company: { name: 'شركة الاختبار', tax_number: '300000000000003', address: '', phone: '', gln: '6281000000006' } })
  await db`update partners set gln = '6281000000013' where id = ${m.customer}`
  const p = await m.product({ sku: 'EDI', name: "O'Neil + شاي", type: 'goods', sale_price: 7, barcode: '6281007023498' })
  await a.post('/barcodes', { code: '16281007023495', product_id: p, uom: 'كرتون', factor: 12 })
  await a.post('/inventory/docs', { kind: 'opening', date: D0, warehouse_id: 1, lines: [{ product_id: p, qty: 100, unit_cost: 3 }] })
  const file = ["UNA:+.? '", "UNB+UNOW:4+6281000000013:14+6281000000006:14+260101:1000+1'", "UNH+1+ORDERS:D:96A:UN:EAN008'", "BGM+220+CUST?'99+9'", `DTM+137:${D0.replaceAll('-', '')}:102'`, "NAD+BY+6281000000013::9'", "CUX+2:SAR:9'", "LIN+1++6281007023498:EN'", "QTY+21:5'", "PRI+AAA:6.5'", "LIN+2++16281007023495:EN'", "QTY+21:2'", "UNS+S'", "UNT+12+1'", "UNZ+1+1'"].join('\r\n')
  const r = await a.post('/edi/import', { content: file, warehouse_id: 1 })
  assert.equal(r.warnings.length, 1)
  const o = await a.get(`/sales/orders/${r.created[0].id}`)
  assert.deepEqual([o.notes, ...o.lines.map((l: any) => [Number(l.qty), Number(l.price)])], ["EDI CUST'99", [5, 7], [24, 7]])
  assert.match(await a.fails(422, 'POST', '/edi/import', { content: file, warehouse_id: 1 }), /already imported/)
  await a.post(`/sales/orders/${o.id}/confirm`)
  const dn = await a.post(`/sales/orders/${o.id}/ship`, { date: D0 }), inv = await a.post(`/sales/orders/${o.id}/invoice`, { date: D0 })
  assert.match((await a.get(`/edi/desadv/${dn.id}`)).content, /RFF\+ON:CUST\?'99'[\s\S]*QTY\+12:24'/)
  assert.match((await a.get(`/edi/invoic/${inv.id}`)).content, /MOA\+77:233\.45'/)
  const out = (await a.get(`/edi/orders/${(await po([{ product_id: p, qty: 3, price: 2.5 }])).id}`)).content
  const [back] = parseOrders(out)
  assert.deepEqual([back!.buyer.gln, back!.lines[0]!.name, back!.lines[0]!.qty, back!.lines[0]!.price], ['6281000000006', "O'Neil + شاي", '3', '2.5'])

  const c = await a.post('/carriers', { code: 'X', name: 'ناقل', tracking_url: 'https://track.example/{no}' })
  const box = await a.post(`/shipments/${dn.id}/parcels`, { carrier_id: c.id, boxes: 2, weight: 3.5 })
  await a.fails(422, 'POST', `/parcels/${box.id}/status`, { status: 'delivered' })
  await a.post(`/parcels/${box.id}/status`, { status: 'shipped', tracking_no: 'T1' })
  await a.post(`/parcels/${box.id}/status`, { status: 'delivered' })
  assert.deepEqual([(await a.get(`/shipments/${dn.id}`)).delivery, (await a.get('/shipments?q=T1')).total], ['delivered', 1])
  await a.fails(400, 'POST', '/carriers', { code: 'Y', name: 'x', tracking_url: 'javascript:alert(1)' })
})
