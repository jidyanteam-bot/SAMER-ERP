import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, list, one, route, setting, today, zDate, zId, zList, zMoney, zPrice, zQty, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { desadv, invoic, orders as ediOrders, parseOrders } from '../edifact.ts'
import { binMove, lockStock } from '../stock.ts'
import { notify } from './comms.ts'
import { saveOrder } from './trade.ts'

const zBin = z.object({ warehouse_id: zId, code: z.string().trim().min(1).max(40), zone: z.string().max(40).nullish(), seq: z.coerce.number().int().min(0).max(1e6).default(100), active: z.boolean().default(true) })
const zPutaway = z.object({ warehouse_id: zId, lines: z.array(z.object({ product_id: zId, lot_id: zId.nullish(), from_bin_id: zId.nullish(), to_bin_id: zId.nullish(), qty: zQty })).min(1).max(500) })

/** Stock of a site that lies in no bin yet, per batch. Quantities on open wave lines are left out only when they name a bin. */
const loose = (sql: Tx, site: number, product?: number) => sql`
  select x.*, p.sku, p.name as product, p.name_en as product_en, p.uom, sp.bin as usual, (select b.id from bins b where b.warehouse_id = ${site} and b.active and b.code = sp.bin) as suggested_id,
    (select b.id from bin_balances bb join bins b on b.id = bb.bin_id where b.warehouse_id = ${site} and b.active and bb.product_id = x.product_id and bb.qty > 0 order by b.seq limit 1) as same_id
  from (
    select l.product_id, l.id as lot_id, l.code as lot, l.expiry_date, b.qty - coalesce((select sum(bb.qty) from bin_balances bb join bins k on k.id = bb.bin_id where k.warehouse_id = b.warehouse_id and bb.lot_id = l.id), 0) as qty from lot_balances b join lots l on l.id = b.lot_id where b.warehouse_id = ${site}
    union all
    select s.product_id, null, null, null, s.qty - coalesce((select sum(bb.qty) from bin_balances bb join bins k on k.id = bb.bin_id where k.warehouse_id = s.warehouse_id and bb.product_id = s.product_id), 0) from stock_balances s join products p on p.id = s.product_id where s.warehouse_id = ${site} and not p.track_lots
  ) x join products p on p.id = x.product_id left join site_products sp on sp.warehouse_id = ${site} and sp.product_id = x.product_id where x.qty > 0 ${product ? sql`and x.product_id = ${product}` : sql``} order by p.sku, x.expiry_date nulls last, x.lot_id`

/** Puts goods on the shelf, takes them off, or moves them between shelves. Stock, value and batches do not change. */
async function putaway(ctx: Ctx, b: z.output<typeof zPutaway>) {
  const { sql } = ctx
  await lockStock(ctx, b.lines.map((l) => l.product_id), [b.warehouse_id])
  const bins = await sql`select id, code, active from bins where warehouse_id = ${b.warehouse_id}`
  for (const l of b.lines) {
    const from = l.from_bin_id ?? null, to = l.to_bin_id ?? null
    if (from === to) fail('اختر رفّين مختلفين', 'Choose two different bins')
    for (const id of [from, to]) if (id && !bins.some((x) => x.id === id && (x.active || id === from))) fail('الرف غير موجود في هذا الموقع', 'The bin is not at this site')
    const [p] = await sql`select sku, name, track_lots from products where id = ${l.product_id}`
    if (!p) fail('الصنف غير موجود', 'No such product')
    if (p!.track_lots !== Boolean(l.lot_id)) fail(`${p!.sku}: حدّد التشغيلة`, `${p!.sku}: choose the batch`)
    const have = from ? (await sql`select qty from bin_balances where bin_id = ${from} and product_id = ${l.product_id} and lot_id is not distinct from ${l.lot_id ?? null}`)[0]?.qty : (await loose(sql, b.warehouse_id, l.product_id)).find((x) => x.lot_id === (l.lot_id ?? null))?.qty
    if (D(have).lt(l.qty)) fail(`${p!.sku} ${p!.name}: المتاح ${D(have)} فقط ${from ? 'في هذا الرف' : 'دون رف'}`, `${p!.sku}: only ${D(have)} ${from ? 'in this bin' : 'not put away'}`)
    if (from) await binMove(ctx, from, l.product_id, l.lot_id ?? null, D(l.qty).neg(), ['putaway', null])
    if (to) await binMove(ctx, to, l.product_id, l.lot_id ?? null, l.qty, ['putaway', null])
  }
}

const shipmentsView = (sql: Tx) => sql`select s.*, w.name as warehouse, o.number as order_number, o.side, o.partner_id, p.name as partner, coalesce(d.ship_to, p.address) as address, coalesce(d.phone, p.phone) as phone, d.contact, d.id as delivery_id, d.notes, rv.number as reversed_by, v.number as wave, x.parcels, x.tracking, x.status as delivery
  from shipments s join warehouses w on w.id = s.warehouse_id join orders o on o.id = s.order_id join partners p on p.id = o.partner_id left join waves v on v.id = s.wave_id left join deliveries d on d.shipment_id = s.id left join shipments rv on rv.reverses_id = s.id
  left join lateral (select sum(boxes)::int as parcels, string_agg(tracking_no, ', ') as tracking, min(status) as status from parcels where shipment_id = s.id) x on true`
const company = async (sql: Tx): Promise<Row> => setting(sql, 'company')
const partner = (sql: Tx, id: number) => one(sql, sql`select name, gln, tax_number from partners where id = ${id}`)

export function warehouseRoutes(app: FastifyInstance) {
  const tag = 'Warehouse', read = 'inventory:read', write = 'inventory:write'
  // ── Bins ──
  route(app, { method: 'GET', url: '/bins', perm: read, tag, summary: 'Storage bins', query: zList }, ({ sql, query }) =>
    list(sql, sql`select b.*, w.name as warehouse, coalesce(x.items, 0) as items, coalesce(x.qty, 0) as qty from bins b join warehouses w on w.id = b.warehouse_id left join lateral (select count(*)::int as items, sum(qty) as qty from bin_balances where bin_id = b.id and qty > 0) x on true`, query, { search: ['code', 'zone', 'warehouse'], filters: ['warehouse_id', 'zone'], order: 'x.warehouse, x.seq, x.code' }))
  route(app, { method: 'POST', url: '/bins', perm: write, tag, summary: 'Create bin', body: zBin }, async ({ sql, body: b }) => (await sql`insert into bins ${sql({ ...b, zone: b.zone ?? null })} returning *`)[0])
  route(app, { method: 'PUT', url: '/bins/:id', perm: write, tag, summary: 'Change bin', body: zBin }, ({ sql, id, body: b }) => one(sql, sql`update bins set ${sql({ ...b, zone: b.zone ?? null })} where id = ${id} returning *`))
  route(app, { method: 'POST', url: '/bins/generate', perm: write, tag, summary: 'Create a rack of bins: aisle, bays and levels', body: z.object({ warehouse_id: zId, aisle: z.string().trim().min(1).max(10), bays: z.coerce.number().int().min(1).max(200), levels: z.coerce.number().int().min(1).max(20) }) }, async ({ sql, body: b }) => {
    const [last] = await sql`select coalesce(max(seq), 0) as seq from bins where warehouse_id = ${b.warehouse_id}`
    const rows = Array.from({ length: b.bays * b.levels }, (_, i) => ({ warehouse_id: b.warehouse_id, zone: b.aisle, code: `${b.aisle}-${String(Math.floor(i / b.levels) + 1).padStart(2, '0')}-${(i % b.levels) + 1}`, seq: last!.seq + i + 1 }))
    return { created: (await sql`insert into bins ${sql(rows)} on conflict (warehouse_id, code) do nothing returning id`).length }
  })
  route(app, { method: 'GET', url: '/bins/stock', perm: read, tag, summary: 'What lies where', query: zList }, ({ sql, query }) =>
    list(sql, sql`select row_number() over ()::int as id, b.bin_id, k.code as bin, k.seq, k.warehouse_id, w.name as warehouse, b.product_id, p.sku, p.name as product, p.name_en as product_en, p.uom, b.lot_id, l.code as lot, l.expiry_date, b.qty from bin_balances b join bins k on k.id = b.bin_id join warehouses w on w.id = k.warehouse_id join products p on p.id = b.product_id left join lots l on l.id = b.lot_id where b.qty > 0`,
      query, { search: ['bin', 'sku', 'product', 'lot'], filters: ['warehouse_id', 'product_id', 'bin_id'], order: 'x.warehouse, x.seq, x.bin, x.sku' }))
  route(app, { method: 'GET', url: '/putaway', perm: read, tag, summary: 'Goods waiting for a shelf, with a suggested bin', query: z.object({ warehouse_id: zId }) }, ({ sql, query }) => loose(sql, query.warehouse_id))
  route(app, { method: 'POST', url: '/putaway', perm: write, tag, summary: 'Move goods into, out of or between bins', body: zPutaway }, (c) => putaway(c, c.body))

  // ── Pickers ──
  route(app, { method: 'GET', url: '/pickers', perm: read, tag, summary: 'Users who can pick' }, ({ sql }) => sql`select u.id, u.name, (select count(*)::int from wave_lines l join waves w on w.id = l.wave_id where w.status = 'open' and l.assigned_to = u.id and l.picked_qty is null) as open from users u join roles r on r.id = u.role_id where u.active and r.permissions && ${['*', write]} order by u.name`)
  route(app, { method: 'POST', url: '/waves/:id/assign', perm: write, tag, summary: 'Split what is left to pick among pickers, each getting one stretch of the route', body: z.object({ users: z.array(zId).min(1).max(50) }) }, async (c) => {
    const { sql, id, body } = c, users = [...new Set(body.users)]
    const w = await one(sql, sql`select * from waves where id = ${id} for no key update`)
    if (w.status !== 'open') fail('الموجة ليست مفتوحة', 'The wave is not open')
    if ((await sql`select 1 from users u join roles r on r.id = u.role_id where u.id = any(${users}) and u.active and r.permissions && ${['*', write]}`).length !== users.length) fail('أحد المستخدمين لا يملك صلاحية المخزون', 'One of the users has no inventory permission')
    const lines = await sql`select l.id from wave_lines l join waves w on w.id = l.wave_id left join bins b on b.id = l.bin_id left join site_products sp on sp.product_id = l.product_id and sp.warehouse_id = w.warehouse_id join products p on p.id = l.product_id where wave_id = ${id} and picked_qty is null order by b.seq nulls last, b.code, sp.bin nulls last, p.sku, l.id`
    if (!lines.length) fail('لا توجد أسطر للالتقاط', 'Nothing left to pick')
    const per = Math.ceil(lines.length / users.length)
    for (const [i, u] of users.entries()) await sql`update wave_lines set assigned_to = ${u} where id = any(${lines.slice(i * per, (i + 1) * per).map((l) => l.id as number)})`
    await notify(c, { users, ar: `أُسندت إليك أسطر في موجة الصرف ${w.number}`, en: `You were assigned lines of wave ${w.number}`, link: `/waves/${id}?mine=1` })
    return { lines: lines.length }
  })

  // ── Carriers and parcels ──
  const zCarrier = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(200), phone: z.string().max(50).nullish(), tracking_url: z.string().max(500).regex(/^https:\/\//, 'https:// expected').nullish().or(z.literal('')), active: z.boolean().default(true) })
  const carrier = (b: z.output<typeof zCarrier>) => ({ ...b, phone: b.phone ?? null, tracking_url: b.tracking_url || null })
  route(app, { method: 'GET', url: '/carriers', perm: read, tag, summary: 'Carriers', query: zList }, ({ sql, query }) => list(sql, sql`select c.*, (select count(*)::int from parcels where carrier_id = c.id and status = 'shipped') as on_road, (select round(avg(delivered_on - shipped_on), 1) from parcels where carrier_id = c.id and status = 'delivered') as avg_days from carriers c`, query, { search: ['code', 'name'] }))
  route(app, { method: 'POST', url: '/carriers', perm: write, tag, summary: 'Create carrier', body: zCarrier }, async ({ sql, body }) => (await sql`insert into carriers ${sql(carrier(body))} returning *`)[0])
  route(app, { method: 'PUT', url: '/carriers/:id', perm: write, tag, summary: 'Change carrier', body: zCarrier }, ({ sql, id, body }) => one(sql, sql`update carriers set ${sql(carrier(body))} where id = ${id} returning *`))
  route(app, { method: 'GET', url: '/shipments', perm: read, tag, summary: 'Deliveries, receipts and returns', query: zList }, ({ sql, query }) => list(sql, shipmentsView(sql), query, { search: ['number', 'partner', 'order_number', 'tracking'], filters: ['kind', 'warehouse_id', 'delivery'] }))
  route(app, { method: 'GET', url: '/shipments/:id', perm: read, tag, summary: 'Shipment with contents and parcels' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select * from (${shipmentsView(sql)}) x where id = ${id}`)),
    lines: await sql`select l.id, l.qty, l.damaged_qty, p.sku, p.name as product, p.name_en as product_en, p.uom, p.weight * l.qty as weight, (select string_agg(t.code, ', ') from stock_moves m join lot_moves lm on lm.move_id = m.id join lots t on t.id = lm.lot_id where m.source_type = 'shipment' and m.source_id = ${id} and m.product_id = l.product_id) as lots from shipment_lines l join products p on p.id = l.product_id where shipment_id = ${id} order by l.id`,
    parcels: await sql`select x.*, c.name as carrier, c.tracking_url from parcels x join carriers c on c.id = x.carrier_id where shipment_id = ${id} order by x.id`,
  }))
  route(app, { method: 'PUT', url: '/shipments/:id', perm: write, tag, summary: "Change the supplier's delivery note of a receipt", body: z.object({ delivery_note: z.string().trim().max(100).nullish() }) }, async ({ sql, id, body: b }) => {
    const s = await one(sql, sql`select * from shipments where id = ${id} for no key update`)
    if (s.kind !== 'receipt') fail('للاستلام فقط؛ عدّل التسليم من شاشته', 'For receipts only; change a delivery on its own screen')
    return (await sql`update shipments set delivery_note = ${b.delivery_note || null} where id = ${id} returning *`)[0]
  })
  const zParcel = z.object({ carrier_id: zId, tracking_no: z.string().trim().max(100).nullish(), boxes: z.coerce.number().int().min(1).max(999).default(1), weight: zPrice.default('0'), cost: zMoney.default('0') })
  for (const [path, col] of [['shipments', 'shipment_id'], ['transfers', 'transfer_id']] as const)
    route(app, { method: 'POST', url: `/${path}/:id/parcels`, perm: write, tag, summary: 'Hand boxes to a carrier', body: zParcel }, async ({ sql, id, body: b, user }) => (await sql`insert into parcels ${sql({ ...b, tracking_no: b.tracking_no || null, [col]: id, created_by: user.id })} returning *`)[0])
  route(app, { method: 'PUT', url: '/parcels/:id', perm: write, tag, summary: 'Change carrier, tracking number, boxes, weight and cost', body: zParcel }, async ({ sql, id, body: b }) => {
    const p = await one(sql, sql`select * from parcels where id = ${id} for no key update`)
    if (!['packed', 'shipped'].includes(p.status)) fail('وصلت الشحنة أو أعيدت ولا تُعدّل', 'The parcel has arrived or come back and cannot be changed')
    return (await sql`update parcels set ${sql({ ...b, tracking_no: b.tracking_no || null })} where id = ${id} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/parcels/:id/status', perm: write, tag, summary: 'Shipped, delivered or returned', body: z.object({ status: z.enum(['shipped', 'delivered', 'returned']), date: zDate.default(today), tracking_no: z.string().trim().max(100).nullish() }) }, async ({ sql, id, body: b }) => {
    const p = await one(sql, sql`select * from parcels where id = ${id} for no key update`)
    if (!({ packed: ['shipped'], shipped: ['delivered', 'returned'] } as Record<string, string[]>)[p.status]?.includes(b.status)) fail('الحالة لا تسمح بهذا', 'Not possible in the current status')
    if (p.shipped_on && b.date < p.shipped_on) fail('التاريخ قبل تاريخ الشحن', 'The date is before it was shipped')
    return (await sql`update parcels set ${sql({ status: b.status, ...(b.status === 'shipped' ? { shipped_on: b.date } : { delivered_on: b.date }), ...(b.tracking_no && { tracking_no: b.tracking_no }) })} where id = ${id} returning *`)[0]
  })

  // ── EDI: files in the format retailers and suppliers exchange ──
  const file = (name: string, content: string) => ({ name: `${name}.edi`, content })
  route(app, { method: 'GET', url: '/edi/orders/:id', perm: 'purchase:read', tag: 'EDI', summary: 'Purchase order as EDIFACT ORDERS' }, async ({ sql, id }) => {
    const o = await one(sql, sql`select * from orders where id = ${id} and side = 'purchase'`)
    return file(o.number, ediOrders(o, await sql`select l.*, p.sku, p.name, p.barcode from order_lines l join products p on p.id = l.product_id where order_id = ${id} order by l.id`, await company(sql), await partner(sql, o.partner_id)))
  })
  route(app, { method: 'GET', url: '/edi/desadv/:id', perm: read, tag: 'EDI', summary: 'Delivery as EDIFACT DESADV' }, async ({ sql, id }) => {
    const s = await one(sql, sql`select s.*, o.number as order_number, o.notes, o.partner_id from shipments s join orders o on o.id = s.order_id where s.id = ${id} and s.kind = 'delivery'`)
    const lines = await sql`select l.qty, p.sku, p.name, p.barcode, (select json_agg(json_build_object('code', t.code, 'expiry', t.expiry_date)) from stock_moves m join lot_moves lm on lm.move_id = m.id join lots t on t.id = lm.lot_id where m.source_type = 'shipment' and m.source_id = ${id} and m.product_id = l.product_id) as lots from shipment_lines l join products p on p.id = l.product_id where shipment_id = ${id} order by l.id`
    return file(s.number, desadv({ ...s, customer_ref: /^EDI (.+)$/.exec(s.notes ?? '')?.[1] }, lines, await company(sql), await partner(sql, s.partner_id)))
  })
  route(app, { method: 'GET', url: '/edi/invoic/:id', perm: 'sales:read', tag: 'EDI', summary: 'Sales invoice as EDIFACT INVOIC' }, async ({ sql, id }) => {
    const i = await one(sql, sql`select i.*, o.number as order_number, o.notes as order_notes from invoices i left join orders o on o.id = i.order_id where i.id = ${id} and i.side = 'sale'`)
    return file(i.number, invoic({ ...i, order_ref: /^EDI (.+)$/.exec(i.order_notes ?? '')?.[1] ?? i.order_number }, await sql`select l.*, coalesce(p.sku, '') as sku, l.description as name, p.barcode from invoice_lines l left join products p on p.id = l.product_id where invoice_id = ${id} order by l.id`, await company(sql), await partner(sql, i.partner_id)))
  })
  route(app, { method: 'POST', url: '/edi/import', perm: 'sales:write', tag: 'EDI', summary: 'Turn a customer ORDERS file into draft sales orders', body: z.object({ content: z.string().min(10).max(900000), warehouse_id: zId, partner_id: zId.nullish() }) }, async (c) => {
    const { sql, body: b } = c, created: Row[] = [], warnings: string[] = []
    for (const o of parseOrders(b.content)) {
      const [p] = b.partner_id ? await sql`select id, name from partners where id = ${b.partner_id}` : o.buyer.gln ? await sql`select id, name from partners where gln = ${o.buyer.gln} and is_customer order by id limit 1` : []
      if (!p) fail(`العميل ${o.buyer.gln || o.buyer.name} غير معروف؛ أدخل رقم GLN في بطاقته أو اختره`, `Unknown customer ${o.buyer.gln || o.buyer.name}; enter the GLN on their card or choose them`)
      const ref = `EDI ${o.number}`
      await sql`select 1 from partners where id = ${p!.id} for no key update`
      if ((await sql`select 1 from orders where partner_id = ${p!.id} and side = 'sale' and notes = ${ref} and status <> 'cancelled'`).length) fail(`سبق استيراد أمر العميل ${o.number}`, `Customer order ${o.number} was already imported`)
      const lines = []
      for (const l of o.lines) {
        const [d] = await sql`select p.id, x.factor from (select id as product_id, 1::numeric as factor, 1 as o from products where norm_barcode(barcode) = norm_barcode(${l.ean}) union all select product_id, factor, 2 from product_barcodes where norm_barcode(code) = norm_barcode(${l.ean}) union all select id, 1, 3 from products where upper(sku) = upper(${l.sku})) x join products p on p.id = x.product_id where p.active order by x.o limit 1`
        if (!d) fail(`الصنف ${l.ean || l.sku} ${l.name} غير معروف`, `Unknown item ${l.ean || l.sku} ${l.name}`)
        const qty = zQty.safeParse(l.qty)
        if (!qty.success) fail(`كمية غير صالحة للصنف ${l.ean || l.sku}`, `Invalid quantity for ${l.ean || l.sku}`)
        lines.push({ product_id: d!.id as number, qty: D(qty.data!).times(d!.factor).toString(), asked: l.price && D(d!.factor).eq(1) ? l.price : null, code: l.ean || l.sku })
      }
      const date = o.date && zDate.safeParse(o.date).success ? o.date : today()
      const order = await saveOrder(c, 'sale', { partner_id: p!.id, warehouse_id: b.warehouse_id, date, expected_date: o.expected && zDate.safeParse(o.expected).success && o.expected >= date ? o.expected : null, currency: o.currency && /^[A-Z]{3}$/.test(o.currency) ? o.currency : null, notes: ref, lines: lines.map(({ product_id, qty }) => ({ product_id, qty })) })
      // our own price stands; a customer who expected another one is reported, not obeyed
      const ours = await sql`select product_id, price from order_lines where order_id = ${order.id} order by id`
      for (const [i, l] of lines.entries()) if (l.asked && /^\d+(\.\d+)?$/.test(l.asked) && !D(l.asked).eq(ours[i]!.price)) warnings.push(`${o.number} / ${l.code}: ${l.asked} ≠ ${D(ours[i]!.price)}`)
      created.push({ id: order.id, number: order.number, partner: p!.name })
    }
    return { created, warnings }
  })
}
