import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { T, assertIntegrity, bal, db, masters, start, user, type Client } from './helpers.ts'

let app: any, admin: Client, stop: () => Promise<void>, m: Awaited<ReturnType<typeof masters>>, goods: number, milk: number
before(async () => {
  ({ app, admin, stop } = await start())
  m = await masters(admin)
  goods = await m.product({ sku: 'G', name: 'صنف', type: 'goods', sale_price: '100', purchase_price: '60' })
  milk = await m.product({ sku: 'M', name: 'حليب', type: 'goods', sale_price: '10', purchase_price: '6', track_lots: true })
  await admin.post('/inventory/docs', { kind: 'opening', date: T, warehouse_id: m.wh, lines: [{ product_id: goods, qty: '100', unit_cost: '60' }, { product_id: milk, qty: '10', unit_cost: '6', lot: 'A', expiry_date: '2027-01-01' }, { product_id: milk, qty: '10', unit_cost: '6', lot: 'B', expiry_date: '2027-06-01' }] })
})
after(() => stop())

const order = async (lines: any[], more: any = {}) => {
  const o = await admin.post('/sales/orders', { partner_id: m.customer, warehouse_id: m.wh, date: T, lines, ...more })
  await admin.post(`/sales/orders/${o.id}/confirm`)
  return admin.get(`/sales/orders/${o.id}`)
}
const same = (o: any, lines: any[], more: any = {}) => ({ partner_id: o.partner_id, warehouse_id: o.warehouse_id, date: o.date, currency: o.currency, lines, ...more })
const stock = async (p: number) => Number((await db`select coalesce(sum(qty), 0) as q from stock_balances where product_id = ${p}`)[0]!.q)

test('a delivery is created, changed (VL02N), posted, reversed (VL09) and posted again', async () => {
  const o = await order([{ product_id: goods, qty: '10' }, { product_id: milk, qty: '4' }]), [g, k] = o.lines, had = await stock(goods), cogs = await bal('5101')
  const d = await admin.post('/deliveries', { order_id: o.id, date: T })
  assert.match(d.number, /^DN/)
  assert.equal(await stock(goods), had, 'nothing moves before goods issue')
  assert.match(await admin.fails(422, 'POST', '/deliveries', { order_id: o.id, date: T }), /Nothing left/)
  assert.match(await admin.fails(422, 'POST', `/sales/orders/${o.id}/ship`, { date: T }), /open delivery/)
  assert.match(await admin.fails(422, 'POST', `/sales/orders/${o.id}/cancel`), /still open/)
  assert.match(await admin.fails(422, 'PUT', `/deliveries/${d.id}`, { lines: [{ order_line_id: g.id, qty: '11' }] }), /exceeds/)
  assert.match(await admin.fails(422, 'PUT', `/deliveries/${d.id}`, { lines: [{ order_line_id: k.id, qty: '1', picks: [{ code: 'NONE', qty: '1' }] }] }), /no batch/)
  await admin.put(`/deliveries/${d.id}`, { ship_to: 'مستودع العميل 2', phone: '050', lines: [{ order_line_id: g.id, qty: '6' }, { order_line_id: k.id, qty: '4', picks: [{ code: 'B', qty: '4' }] }] })
  const rest = await admin.post('/deliveries', { order_id: o.id, date: T }) // the remaining 4 fit on a second delivery
  assert.equal(Number((await admin.get(`/deliveries/${rest.id}`)).lines.find((l: any) => l.id === g.id).qty), 4)
  await admin.post(`/deliveries/${rest.id}/cancel`)

  const p = await admin.post(`/deliveries/${d.id}/post`, {})
  assert.equal(p.status, 'posted')
  assert.equal(await stock(goods), had - 6)
  const s = await admin.get(`/shipments/${p.shipment_id}`)
  assert.equal(s.number, d.number)
  assert.equal(s.address, 'مستودع العميل 2')
  assert.equal(s.lines.find((l: any) => l.sku === 'M').lots, 'B')
  assert.match(await admin.fails(422, 'PUT', `/deliveries/${d.id}`, { lines: [{ order_line_id: g.id, qty: '1' }] }), /Reverse/)
  await admin.put(`/deliveries/${d.id}`, { notes: 'اتصل قبل الوصول' })
  await assertIntegrity(admin)

  const r = await admin.post(`/deliveries/${d.id}/reverse`, { date: T })
  assert.match(r.number, /^RDN/)
  assert.equal(await stock(goods), had)
  assert.equal(await bal('5101'), cogs)
  assert.equal(Number((await db`select b.qty from lot_balances b join lots l on l.id = b.lot_id where l.code = 'B' and b.warehouse_id = ${m.wh}`)[0]!.qty), 10, 'back into the same batch')
  await assertIntegrity(admin)

  await admin.put(`/deliveries/${d.id}`, { lines: [{ order_line_id: g.id, qty: '10' }, { order_line_id: k.id, qty: '4' }] })
  const again = await admin.post(`/deliveries/${d.id}/post`, { date: T })
  assert.equal((await admin.get(`/shipments/${again.shipment_id}`)).number, `${d.number}/2`)
  const inv = await admin.post(`/sales/orders/${o.id}/invoice`, { date: T })
  assert.match(await admin.fails(422, 'POST', `/deliveries/${d.id}/reverse`, { date: T }), /already invoiced/)
  const line = (await admin.get(`/sales/invoices/${inv.id}`)).lines[0]
  await admin.post(`/sales/invoices/${inv.id}/return`, { date: T, lines: [{ invoice_line_id: line.id, qty: '2' }] })
  await assertIntegrity(admin)
})

test('a direct goods issue is listed as a posted delivery and can be reversed', async () => {
  const o = await order([{ product_id: goods, qty: '3' }])
  const s = await admin.post(`/sales/orders/${o.id}/ship`, { date: T })
  const d = (await admin.get(`/deliveries?order_id=${o.id}`)).rows[0]
  assert.equal(d.status, 'posted'); assert.equal(d.shipment_id, s.id)
  await admin.post(`/deliveries/${d.id}/reverse`, { date: T })
  await admin.post(`/deliveries/${d.id}/cancel`)
  await admin.post(`/sales/orders/${o.id}/cancel`)
  assert.equal((await admin.get(`/sales/orders/${o.id}`)).status, 'cancelled')
})

test('goods on an open delivery stay out of waves, goods in a wave out of deliveries', async () => {
  const a = await order([{ product_id: goods, qty: '5' }]), b = await order([{ product_id: goods, qty: '5' }])
  const d = await admin.post('/deliveries', { order_id: a.id, date: T })
  const w = await admin.post('/waves', { warehouse_id: m.wh, date: T })
  const wave = await admin.get(`/waves/${w.id}`)
  assert.equal(wave.lines.length, 1, 'only the order without a delivery')
  await admin.fails(422, 'POST', '/deliveries', { order_id: b.id, date: T, lines: [{ order_line_id: b.lines[0].id, qty: '1' }] })
  await admin.fails(422, 'PUT', `/sales/orders/${b.id}`, same(b, [{ id: b.lines[0].id, product_id: goods, qty: '2' }]))
  await admin.post(`/deliveries/${d.id}/post`, {})
  await admin.post(`/waves/${w.id}/pick`, { lines: wave.lines.map((l: any) => ({ id: l.id, qty: l.qty })) })
  await admin.post(`/waves/${w.id}/ship`, { date: T })
  for (const o of [a, b]) await admin.post(`/sales/orders/${o.id}/invoice`, { date: T })
  await assertIntegrity(admin)
})

test('a confirmed sales order can be changed within what already happened (VA02)', async () => {
  const o = await order([{ product_id: goods, qty: '10' }, { product_id: milk, qty: '2' }]), [g, k] = o.lines
  await admin.post(`/sales/orders/${o.id}/ship`, { date: T, lines: [{ order_line_id: g.id, qty: '4' }] })
  await admin.post('/allocations/run', { warehouse_id: m.wh, order_id: o.id })
  const url = `/sales/orders/${o.id}`, keep = { id: g.id, product_id: goods, qty: '10', price: g.price, discount: g.discount, tax_id: g.tax_id }
  assert.match(await admin.fails(422, 'PUT', url, { ...same(o, [keep]), partner_id: m.supplier }), /fixed/)
  assert.match(await admin.fails(422, 'PUT', url, same(o, [{ ...keep, qty: '3' }])), /below 4/)
  assert.match(await admin.fails(422, 'PUT', url, same(o, [{ ...keep, price: '90' }])), /once goods have moved/)
  assert.match(await admin.fails(422, 'PUT', url, same(o, [{ id: k.id, product_id: milk, qty: '2' }])), /cannot be removed/)
  await admin.put(url, same(o, [{ ...keep, qty: '6' }, { product_id: goods, qty: '1', price: '95' }], { expected_date: '2026-04-01', priority: 2, notes: 'معدل' }))
  const n = await admin.get(url)
  assert.deepEqual(n.lines.map((l: any) => [l.sku, Number(l.qty), Number(l.price)]), [['G', 6, 100], ['G', 1, 95]])
  assert.equal(Number(n.subtotal), 695); assert.equal(Number(n.lines[0].allocated), 2, 'the promise shrinks with the line')
  assert.equal(n.priority, 2); assert.equal(n.status, 'confirmed')
  await admin.post(`${url}/ship`, { date: T })
  const i = await admin.post(`${url}/invoice`, { date: T })
  assert.equal(Number(i.subtotal), 695)
  assert.match(await admin.fails(422, 'PUT', url, same(o, [keep])), /closed/)
  await assertIntegrity(admin)
})

test('raising a purchase order above the limit needs a new approval, by someone else than the changer', async () => {
  await admin.put('/settings', { four_eyes: true, po_approval_limit: 1000 })
  const buyer = await user(app, admin, 'buyer', 'Buyer')
  const o = await buyer.post('/purchases/orders', { partner_id: m.supplier, warehouse_id: m.wh, date: T, lines: [{ product_id: goods, qty: '10' }] })
  assert.equal((await buyer.post(`/purchases/orders/${o.id}/confirm`)).status, 'confirmed')
  const url = `/purchases/orders/${o.id}`, l = (await buyer.get(url)).lines[0]
  await buyer.put(url, same(o, [{ id: l.id, product_id: goods, qty: '9', price: l.price }]))
  assert.equal((await buyer.get(url)).status, 'confirmed', 'a lower value needs nobody')
  await admin.put(url, same(o, [{ id: l.id, product_id: goods, qty: '100', price: l.price }]))
  assert.equal((await admin.get(url)).status, 'pending')
  await admin.fails(403, 'POST', `${url}/approve`)
  await admin.put('/settings', { four_eyes: false })
  await admin.post(`${url}/approve`)
  await admin.post(`${url}/ship`, { date: T, delivery_note: 'خطأ' })
  const s = (await admin.get(url)).flow.shipments[0]
  await admin.put(`/shipments/${s.id}`, { delivery_note: 'SN-77' })
  assert.equal((await admin.get(`/shipments/${s.id}`)).delivery_note, 'SN-77')
  const bill = await admin.post(`${url}/invoice`, { date: T, external_ref: 'X1' })
  await admin.put(`/purchases/invoices/${bill.id}`, { due_date: '2026-06-01', notes: 'ملاحظة', external_ref: 'X2' })
  const b = await admin.get(`/purchases/invoices/${bill.id}`)
  assert.deepEqual([b.due_date, b.external_ref, b.notes], ['2026-06-01', 'X2', 'ملاحظة'])
  assert.match(await admin.fails(422, 'PUT', `/purchases/invoices/${bill.id}`, { due_date: '2026-01-01' }), /before/)
  await assertIntegrity(admin)
})

test('the credit check of a changed order does not count what is invoiced twice', async () => {
  const c = (await admin.post('/partners', { code: 'C9', name: 'محدود', is_customer: true, currency: 'SAR', credit_limit: '1200' })).id
  const o = await order([{ product_id: goods, qty: '8' }], { partner_id: c }) // 920 with tax
  assert.equal(o.status, 'confirmed')
  const l = o.lines[0], url = `/sales/orders/${o.id}`
  await admin.post(`${url}/ship`, { date: T, lines: [{ order_line_id: l.id, qty: '4' }] }); await admin.post(`${url}/invoice`, { date: T })
  assert.equal((await admin.put(url, same(o, [{ id: l.id, product_id: goods, qty: '10' }]))).status, 'confirmed') // 1150
  assert.equal((await admin.put(url, same(o, [{ id: l.id, product_id: goods, qty: '11' }]))).status, 'pending') // 1265
  assert.equal((await admin.put(url, same(o, [{ id: l.id, product_id: goods, qty: '5' }]))).status, 'confirmed')
})

test('texts and references change, posted figures never do', async () => {
  const e = await admin.post('/journal', { date: T, memo: 'قديم', lines: [{ account_id: m.acc['1101'], debit: '5' }, { account_id: m.acc['3100'] ?? m.acc['4101'], credit: '5' }] })
  await admin.put(`/journal/${e.id}`, { memo: 'جديد' })
  assert.equal((await admin.get(`/journal/${e.id}`)).memo, 'جديد')
  assert.equal((await db`select old ->> 'memo' as v from audit_log where table_name = 'journal_entries' and action = 'update'`)[0]!.v, 'قديم')
  await assert.rejects(db`update journal_entries set date = '2026-01-01' where id = ${e.id}`, /ERP_IMMUTABLE/)
  await assert.rejects(db`delete from journal_entries where id = ${e.id}`, /ERP_IMMUTABLE/)
  const p = await admin.post('/payments', { direction: 'in', partner_id: m.customer, date: T, bank_account_id: m.acc['1101'], currency: 'SAR', amount: '10', advance: true })
  assert.equal((await admin.put(`/payments/${p.id}`, { method: 'cheque', reference: 'CH-9' })).reference, 'CH-9')
  const lot = (await admin.get('/inventory/lots?q=A')).rows.find((l: any) => l.code === 'A')
  await admin.put(`/inventory/lots/${lot.id}`, { expiry_date: '2027-02-01' })
  const doc = (await admin.get('/inventory/docs')).rows[0]
  assert.equal((await admin.put(`/inventory/docs/${doc.id}`, { reason: 'افتتاحي' })).reason, 'افتتاحي')
})

test('RFQ, production order, BOM, transfer, requisition, parcel, leave, hours and asset change screens', async () => {
  const s2 = (await admin.post('/partners', { code: 'S2', name: 'مورد 2', is_supplier: true, currency: 'SAR' })).id
  const r = await admin.post('/rfqs', { date: T, warehouse_id: m.wh, suppliers: [m.supplier], lines: [{ product_id: goods, qty: '5' }] })
  await admin.put(`/rfqs/${r.id}`, { due_date: '2026-03-20', suppliers: [m.supplier, s2] })
  let q = await admin.get(`/rfqs/${r.id}`)
  assert.equal(q.suppliers.length, 2)
  await admin.post(`/rfqs/${r.id}/quote`, { partner_id: s2, currency: 'SAR', prices: [{ rfq_line_id: q.lines[0].id, price: '50' }] })
  assert.match(await admin.fails(422, 'PUT', `/rfqs/${r.id}`, { suppliers: [m.supplier] }), /already quoted/)

  const raw = await m.product({ sku: 'R', name: 'خام', type: 'raw', purchase_price: '1' }), fin = await m.product({ sku: 'F', name: 'منتج', type: 'finished', sale_price: '50' })
  await admin.post('/inventory/docs', { kind: 'opening', date: T, warehouse_id: m.wh, lines: [{ product_id: raw, qty: '100', unit_cost: '1' }] })
  const bom = await admin.post('/boms', { product_id: fin, lines: [{ product_id: raw, qty: '2' }] })
  const mo = await admin.post('/production', { product_id: fin, warehouse_id: m.wh, qty: '5', date: T }), body = { product_id: fin, warehouse_id: m.wh, date: T }
  const v2 = await admin.put(`/boms/${bom.id}`, { product_id: fin, lines: [{ product_id: raw, qty: '3' }] })
  assert.match(await admin.fails(422, 'PUT', `/boms/${bom.id}`, { product_id: fin, lines: [{ product_id: raw, qty: '3' }] }), /newer version/)
  assert.notEqual(v2.id, bom.id)
  await admin.put(`/production/${mo.id}`, { ...body, qty: '8', due_date: '2026-03-30' })
  assert.equal(Number((await admin.get(`/production/${mo.id}`)).components[0].qty), 16, 'keeps the recipe it was created with')
  await admin.post(`/production/${mo.id}/issue`, { date: T })
  assert.match(await admin.fails(422, 'PUT', `/production/${mo.id}`, { ...body, qty: '9' }), /only the due date/)
  assert.equal((await admin.put(`/production/${mo.id}`, { ...body, qty: '8', due_date: '2026-04-30' })).due_date, '2026-04-30')

  const to = (await admin.post('/warehouses', { code: 'B2', name: 'فرع' })).id
  const t = await admin.post('/transfers', { from_id: m.wh, to_id: to, date: T, lines: [{ product_id: goods, qty: '5' }] })
  await admin.post(`/transfers/${t.id}/confirm`)
  const line = (await admin.get(`/transfers/${t.id}`)).lines[0]
  await admin.post(`/transfers/${t.id}/ship`, { date: T, lines: [{ line_id: line.id, qty: '3' }] })
  const sto = { from_id: m.wh, to_id: to, date: T }
  assert.match(await admin.fails(422, 'PUT', `/transfers/${t.id}`, { ...sto, lines: [{ product_id: goods, qty: '2' }] }), /was shipped/)
  await admin.post(`/transfers/${t.id}/receive`, { date: T })
  assert.equal((await admin.put(`/transfers/${t.id}`, { ...sto, lines: [{ product_id: goods, qty: '3' }] })).status, 'done', 'nothing is left to ship')

  const pr = await admin.post('/requisitions', { warehouse_id: m.wh, date: T, lines: [{ product_id: goods, qty: '1' }] })
  await admin.post(`/requisitions/${pr.id}/submit`); await admin.post(`/requisitions/${pr.id}/reject`)
  assert.equal((await admin.put(`/requisitions/${pr.id}`, { warehouse_id: m.wh, date: T, lines: [{ product_id: goods, qty: '2' }] })).status, 'draft')

  const o = await order([{ product_id: goods, qty: '1' }]), s = await admin.post(`/sales/orders/${o.id}/ship`, { date: T }), car = (await admin.post('/carriers', { code: 'K', name: 'ناقل' })).id
  const box = await admin.post(`/shipments/${s.id}/parcels`, { carrier_id: car })
  assert.equal((await admin.put(`/parcels/${box.id}`, { carrier_id: car, tracking_no: 'T1', boxes: 2 })).boxes, 2)
  await admin.post(`/parcels/${box.id}/status`, { status: 'shipped', date: T })
  const d = (await admin.get(`/deliveries?order_id=${o.id}`)).rows[0]
  assert.match(await admin.fails(422, 'POST', `/deliveries/${d.id}/reverse`, { date: T }), /carrier/)

  const dep = (await admin.post('/departments', { name: 'قسم' })).id
  const emp = (await admin.post('/employees', { code: 'E1', name: 'موظف', department_id: dep, job_title: 'فني', hire_date: '2025-01-01', basic: '5000' })).id
  const lv = { employee_id: emp, type: 'annual', from_date: '2026-04-01', to_date: '2026-04-03' }, leave = await admin.post('/leaves', lv)
  assert.equal((await admin.put(`/leaves/${leave.id}`, { ...lv, to_date: '2026-04-05' })).days, 5)
  await admin.post(`/leaves/${leave.id}/decide`, { approve: true })
  assert.match(await admin.fails(422, 'PUT', `/leaves/${leave.id}`, { ...lv, from_date: '2026-05-01', to_date: '2026-05-02' }), /Already decided/)
  const pj = (await admin.post('/projects', { code: 'P', name: 'مشروع', start_date: T })).id
  const ts = await admin.post('/timesheets', { project_id: pj, employee_id: emp, date: T, hours: '3' })
  assert.equal(Number((await admin.put(`/timesheets/${ts.id}`, { project_id: pj, employee_id: emp, date: T, hours: '4' })).hours), 4)
  const as = await admin.post('/assets', { code: 'A1', name: 'جهاز', category: 'أجهزة', acquired_on: T, cost: '1000', life_months: 12, supplier_id: m.supplier, external_ref: 'AS1' })
  assert.equal((await admin.put(`/assets/${as.id}`, { name: 'حاسب', category: 'أجهزة' })).name, 'حاسب')
  await assertIntegrity(admin)
})
