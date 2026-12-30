import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, can, fail, list, need, nextNumber, one, r2, route, sum, today, zDate, zId, zList, zMoney, zPct, zPrice, zQty, type Ctx, type Num } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { blockedSite, lockStock, lotsByCode, relocate, takeLots, type LotQty } from '../stock.ts'
import { pay } from './finance.ts'
import { explain } from './import.ts'
import { clean } from './master.ts'
import { invoiceOrder, saveOrder, shipOrder, zCode } from './trade.ts'

/**
 * Shipping bills. A truck carries goods out on a daily route or to another state and is a site of its own while it does:
 *   request → load out → return / damage / perished → settlement.
 * Whatever is not brought back was sold to the route's customer, or arrived at our own site in that state.
 */
const KINDS = ['daily', 'state'] as const
const text = (n = 200) => z.string().trim().max(n).nullish()
const zRoute = z.object({
  code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(200), name_en: text(), kind: z.enum(KINDS).default('daily'), region: text(), division: text(20), prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,8}$/).nullish().or(z.literal('')),
  sales_code: text(40), salesperson: text(), driver: text(), track_no: text(40), truck: text(60), warehouse_id: zId, customer_id: zId.nullish(), to_warehouse_id: zId.nullish(), cash_account_id: zId.nullish(), price_list_id: zId.nullish(), cost_center_id: zId.nullish(),
  days: z.coerce.number().int().min(0).max(60).default(0), active: z.boolean().default(true),
})
const crew = { sales_code: text(40), salesperson: text(), driver: text(), track_no: text(40), truck: text(60), seal_no: text(60), checker: text(), note: text(1000) }
const zCount = z.coerce.number().int().min(0).max(100_000)
const zRequest = z.object({ product_id: zId, request_qty: zPrice.default('0'), carry_qty: zPrice.default('0'), free_qty: zPrice.default('0'), note: text(300) })
const zBill = z.object({ route_id: zId, date: zDate.default(today), trip: z.coerce.number().int().min(1).max(9).default(1), expected_date: zDate.nullish(), carry: z.boolean().default(false), crates_out: zCount.nullish(), ...crew, lines: z.array(zRequest).max(500).default([]) })
const zCodes = z.array(zCode).max(1000).nullish()
const zLoad = z.object({ date: zDate.nullish(), crates_out: zCount.nullish(), ...crew, lines: z.array(z.object({ product_id: zId, qty: zQty, pick: zCodes })).min(1).max(500).optional() })
const BACK = ['return', 'damage', 'perished'] as const
type Back = (typeof BACK)[number]
const zBack = z.object({
  date: zDate.nullish(), note: text(500), crates_back: zCount.default(0), crates_damaged: zCount.default(0),
  lines: z.array(z.object({ product_id: zId, return: zPrice.default('0'), damage: zPrice.default('0'), perished: zPrice.default('0'), pick: z.object({ return: zCodes, damage: zCodes, perished: zCodes }).partial().nullish() })).max(500).default([]),
})
const zSettle = z.object({
  date: zDate.nullish(), cash: zMoney.default('0'), bank_account_id: zId.nullish(), method: z.enum(['cash', 'card', 'transfer', 'cheque']).default('cash'), reference: text(100),
  lines: z.array(z.object({ product_id: zId, free_qty: zPrice.nullish(), price: zPrice.nullish(), discount: zPct.default('0') })).max(500).default([]),
})
const PREFIX = { load: 'LO', return: 'SHR', damage: 'SHD', perished: 'SHP', arrival: 'SHA' } as const
type Kind = keyof typeof PREFIX
const COLUMN = { load: 'load_qty', return: 'return_qty', damage: 'damage_qty', perished: 'perished_qty' } as const

// ── Reading ──
const left = (sql: Tx) => sql`l.load_qty - l.return_qty - l.damage_qty - l.perished_qty`
const view = (sql: Tx) => sql`select b.*, r.code as route, r.name as route_name, r.name_en as route_name_en, r.region, w.name as warehouse, c.name as customer, t.name as to_warehouse, u.name as creator, i.number as invoice_number, i.total as invoice_total, o.number as order_number, a.name as cash_account, y.number as payment_number,
    b.crates_out - b.crates_back - b.crates_damaged as crates_open, x.* from ship_bills b join ship_routes r on r.id = b.route_id join warehouses w on w.id = b.warehouse_id left join partners c on c.id = b.customer_id left join warehouses t on t.id = b.to_warehouse_id
  left join users u on u.id = b.created_by left join invoices i on i.id = b.invoice_id left join orders o on o.id = b.order_id left join payments y on y.id = b.payment_id left join accounts a on a.id = y.bank_account_id
  cross join lateral (select count(*)::int as items, coalesce(sum(request_qty + carry_qty), 0) as wanted, coalesce(sum(load_qty), 0) as loaded, coalesce(sum(return_qty), 0) as returned, coalesce(sum(damage_qty), 0) as damaged, coalesce(sum(perished_qty), 0) as perished, coalesce(sum(${left(sql)}), 0) as net from ship_bill_lines l where l.bill_id = b.id) x`
const linesOf = (sql: Tx, id: number) => sql`select l.*, ${left(sql)} as net_qty, p.sku, p.name as product, p.name_en as product_en, p.uom, p.type, p.track_lots, p.track_serials, p.crate_qty, p.pallet_qty, p.barcode, coalesce(s.qty, 0) as on_hand
  from ship_bill_lines l join ship_bills b on b.id = l.bill_id join products p on p.id = l.product_id left join stock_balances s on s.product_id = l.product_id and s.warehouse_id = b.warehouse_id where l.bill_id = ${id} order by p.sku`
/** Goods as they are packed: full pallets, then full crates, then single pieces. */
export function packing(qty: Num, crate: Num, pallet: Num) {
  let rest = D(qty)
  const take = (size: Num) => { if (!D(size).gt(0)) return 0; const n = rest.div(size).floor(); rest = rest.minus(n.times(size)); return n.toNumber() }
  const pallets = take(pallet), crates = take(crate)
  return { pallets, crates, pieces: rest.toString() }
}
const cratesFor = (rows: readonly Row[], key: string) => rows.reduce((n, l) => n + (D(l.crate_qty).gt(0) ? D(l[key]).div(l.crate_qty).ceil().toNumber() : 0), 0)

async function detail(sql: Tx, id: number, user: Ctx['user']) {
  const b = await one(sql, sql`select * from (${view(sql)}) x where id = ${id}` as any)
  const [lines, docs, moved] = await Promise.all([linesOf(sql, id),
    sql`select d.*, u.name as creator, x.number as reverses, coalesce((select sum(qty) from ship_doc_lines where doc_id = d.id), 0) as qty, coalesce((select sum(value) from ship_doc_lines where doc_id = d.id), 0) as value, exists (select 1 from ship_docs where reverses_id = d.id) as reversed from ship_docs d left join users u on u.id = d.created_by left join ship_docs x on x.id = d.reverses_id where d.bill_id = ${id} order by d.id`,
    sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom from ship_doc_lines l join ship_docs d on d.id = l.doc_id join products p on p.id = l.product_id where d.bill_id = ${id} order by p.sku`])
  if (!can(user, 'sales:read')) for (const k of ['invoice_total', 'cash']) delete b[k]
  return { ...b, lines: (lines as readonly Row[]).map((l) => ({ ...l, ...packing(b.status === 'draft' ? D(l.request_qty).plus(l.carry_qty) : l.load_qty, l.crate_qty, l.pallet_qty) })), docs: (docs as readonly Row[]).map((d) => ({ ...d, lines: (moved as readonly Row[]).filter((l) => l.doc_id === d.id) })) }
}
const lockBill = (sql: Tx, id: number) => one(sql, sql`select * from ship_bills where id = ${id} for no key update`)
const mayRequest = (c: Ctx) => { if (!can(c.user, 'sales:write')) need(c.user, 'inventory:write') }

// ── Routes ──
async function saveRoute(c: Ctx, b: z.output<typeof zRoute>, id?: number) {
  const { sql } = c
  if (!b.customer_id === !b.to_warehouse_id) fail('اختر لمن تُسوّى الحمولة: عميل الخط، أو مستودعنا في الولاية', 'Choose who takes the load: the customer of the route, or our own site in the state')
  if (b.customer_id && !(await sql`select 1 from partners where id = ${b.customer_id} and is_customer and active`).length) fail('الطرف المختار ليس عميلاً نشطاً', 'Partner is not an active customer')
  if (b.to_warehouse_id === b.warehouse_id) fail('اختر مستودعاً مختلفاً للوصول', 'Choose a different site of arrival')
  if (b.cash_account_id && !(await sql`select 1 from accounts where id = ${b.cash_account_id} and is_bank and active`).length) fail('اختر حساب صندوق أو بنك', 'Choose a cash or bank account')
  const row = clean({ ...b, prefix: b.prefix || (b.kind === 'state' ? 'ST' : 'DD') })
  if (id) {
    const old = await one(sql, sql`select * from ship_routes where id = ${id} for no key update`)
    if (old.warehouse_id !== b.warehouse_id && (await sql`select 1 from ship_bills where route_id = ${id} and status = 'loaded'`).length) fail('على الخط فاتورة محمّلة؛ سوّها قبل تغيير المستودع', 'A bill of this route is loaded; settle it before changing the warehouse')
    await sql`update warehouses set name = ${`شاحنة ${b.code}`}, source_id = ${b.warehouse_id}, code = ${`VAN-${b.code}`} where id = ${old.van_id}`
    return one(sql, sql`update ship_routes set ${sql(row)} where id = ${id} returning *`)
  }
  const [van] = await sql`insert into warehouses ${sql({ code: `VAN-${b.code}`, name: `شاحنة ${b.code}`, kind: 'van', source_id: b.warehouse_id })} returning id`
  return (await sql`insert into ship_routes ${sql({ ...row, van_id: van!.id })} returning *`)[0]!
}

// ── Load request ──
/** What came back on the trip before this one: it goes out again first. */
async function carried(sql: Tx, route: number, date: string, trip: number): Promise<readonly Row[]> {
  const [last] = await sql`select id from ship_bills where route_id = ${route} and status in ('loaded', 'closed') and (date, trip) < (${date}::date, ${trip}::int) order by date desc, trip desc limit 1`
  // returned goods go out again only once: another bill of the route may already have them
  if (!last || (await sql`select 1 from ship_bills b join ship_bills l on l.id = ${last.id} where b.route_id = ${route} and b.status <> 'cancelled' and (b.date, b.trip) > (l.date, l.trip) and (b.date, b.trip) <> (${date}::date, ${trip}::int) and exists (select 1 from ship_bill_lines x where x.bill_id = b.id and x.carry_qty > 0) limit 1`).length) return []
  return sql`select l.product_id, l.return_qty as qty, p.sku, p.name as product, p.name_en as product_en, p.uom from ship_bill_lines l join products p on p.id = l.product_id where l.bill_id = ${last.id} and l.return_qty > 0 order by p.sku`
}
async function stockable(sql: Tx, ids: number[]) {
  if (new Set(ids).size !== ids.length) fail('الصنف مكرر في الفاتورة', 'An item is on the bill twice')
  const bad = (await sql`select sku from products where id = any(${ids}) and (type = 'service' or not active)`)[0]
  if (bad) fail(`${bad.sku}: خدمة أو صنف موقوف`, `${bad.sku} is a service or inactive`)
}
async function saveBill(c: Ctx, b: z.output<typeof zBill>, id?: number) {
  const { sql, user } = c
  mayRequest(c)
  const old = id ? await lockBill(sql, id) : null
  if (old && old.status !== 'draft') fail('حُمّلت الفاتورة؛ سجّل المرتجع أو اعكس التحميل', 'The bill is loaded; record what comes back, or reverse the load')
  const r = await one(sql, sql`select * from ship_routes where id = ${b.route_id} for no key update`)
  if (!r.active) fail('الخط موقوف', 'The route is inactive')
  if (old && old.route_id !== b.route_id) fail('لا يتغير الخط بعد إنشاء الفاتورة؛ ألغها وأنشئ غيرها', 'The route of a bill is fixed; cancel it and create another')
  if ((await sql`select 1 from ship_bills where route_id = ${r.id} and date = ${b.date} and trip = ${b.trip} and status <> 'cancelled' and id <> ${id ?? 0}`).length)
    fail(`للخط ${r.code} فاتورة في هذا اليوم للرحلة ${b.trip}؛ غيّر رقم الرحلة`, `Route ${r.code} already has a bill for trip ${b.trip} on this day; use another trip number`)
  const lines = new Map(b.lines.map((l) => [l.product_id, { ...l, note: l.note || null }]))
  if (lines.size !== b.lines.length) fail('الصنف مكرر في الفاتورة', 'An item is on the bill twice')
  if (b.carry) {
    for (const l of lines.values()) l.carry_qty = '0'
    for (const x of await carried(sql, r.id, b.date, b.trip)) lines.set(x.product_id, { ...(lines.get(x.product_id) ?? { product_id: x.product_id, request_qty: '0', free_qty: '0', note: null }), carry_qty: String(x.qty) })
  }
  const rows = [...lines.values()].filter((l) => D(l.request_qty).plus(l.carry_qty).gt(0))
  if (!rows.length) fail('أدخل كمية لصنف واحد على الأقل', 'Enter a quantity for at least one item')
  await stockable(sql, rows.map((l) => l.product_id))
  const own = (k: 'sales_code' | 'salesperson' | 'driver' | 'track_no' | 'truck') => b[k] || r[k]
  const expected = b.expected_date ?? (r.days ? new Date(Date.parse(b.date) + r.days * 864e5).toISOString().slice(0, 10) : null)
  if (expected && expected < b.date) fail('تاريخ الوصول قبل تاريخ التحميل', 'The arrival date is before the loading date')
  const packs = await sql`select id, crate_qty from products where id = any(${rows.map((l) => l.product_id)})`
  const crates = b.crates_out ?? cratesFor(rows.map((l) => ({ crate_qty: packs.find((p) => p.id === l.product_id)!.crate_qty, qty: D(l.request_qty).plus(l.carry_qty) })), 'qty')
  const head = { kind: r.kind, route_id: r.id, date: b.date, trip: b.trip, expected_date: expected, division: r.division, sales_code: own('sales_code'), salesperson: own('salesperson'), driver: own('driver'), track_no: own('track_no'), truck: own('truck'), seal_no: b.seal_no || null, checker: b.checker || null, note: b.note || null,
    warehouse_id: r.warehouse_id, van_id: r.van_id, customer_id: r.customer_id, to_warehouse_id: r.to_warehouse_id, crates_out: crates }
  let bill: Row
  if (old) {
    bill = await one(sql, sql`update ship_bills set ${sql(head)} where id = ${old.id} returning *`)
    await sql`delete from ship_bill_lines where bill_id = ${old.id}`
  } else bill = (await sql`insert into ship_bills ${sql({ ...head, number: await billNumber(sql, r.prefix, b.date), created_by: user.id })} returning *`)[0]!
  await sql`insert into ship_bill_lines ${sql(rows.map((l) => ({ bill_id: bill.id as number, product_id: l.product_id, request_qty: l.request_qty, carry_qty: l.carry_qty, free_qty: l.free_qty, note: l.note })))}`
  return bill
}
/** DD/261230-01: the letters of the route, the day, and a count that starts again every day. */
async function billNumber(sql: Tx, prefix: string, date: string) {
  const day = `${prefix}/${date.slice(2).replaceAll('-', '')}`
  const [r] = await sql`insert into sequences values (${day}, ${Number(date.slice(0, 4))}, 1) on conflict (prefix, year) do update set last = sequences.last + 1 returning last`
  return `${day}-${String(r!.last).padStart(2, '0')}`
}

// ── Goods on and off the truck ──
/** Batches of this very bill that are still on its truck, first to expire first. */
const onTruck = (sql: Tx, bill: Row, product: number) => sql`select lm.lot_id, l.code, l.expiry_date, sum(lm.qty) as qty from ship_docs d join stock_moves m on m.source_type = 'shipping' and m.source_id = d.id join lot_moves lm on lm.move_id = m.id join lots l on l.id = lm.lot_id
  where d.bill_id = ${bill.id} and m.warehouse_id = ${bill.van_id} and m.product_id = ${product} group by lm.lot_id, l.code, l.expiry_date having sum(lm.qty) > 0 order by l.expiry_date nulls last, lm.lot_id`

type Goods = { product_id: number; qty: Num; pick?: { code: string; qty: string }[] | null }
async function moveGoods(c: Ctx, bill: Row, kind: Kind, date: string, goods: Goods[], note?: string | null) {
  const { sql, user } = c
  if (date < bill.date) fail('التاريخ قبل تاريخ الفاتورة', 'The date is before the date of the bill')
  const load = kind === 'load', from = load ? bill.warehouse_id : bill.van_id
  const to = load ? bill.van_id : kind === 'return' ? bill.warehouse_id : kind === 'arrival' ? bill.to_warehouse_id : await blockedSite(sql, bill.warehouse_id)
  await lockStock(c, goods.map((g) => g.product_id), [from, to])
  const [doc] = await sql`insert into ship_docs ${sql({ number: await nextNumber(sql, PREFIX[kind], date), bill_id: bill.id, kind, date, note: note || null, created_by: user.id })} returning *`
  for (const g of [...goods].sort((a, b) => a.product_id - b.product_id)) {
    const p = await one(sql, sql`select sku, track_lots, track_serials from products where id = ${g.product_id}`)
    let lots: LotQty[] | undefined
    if (p.track_lots && !load) {
      const mine = await onTruck(sql, bill, g.product_id)
      if (g.pick?.length) {
        lots = await lotsByCode(sql, g.product_id, g.pick)
        if (!sum(lots.map((l) => l.qty)).eq(g.qty)) fail(`${p.sku}: مجموع التشغيلات لا يساوي الكمية`, `${p.sku}: batches do not add up to the quantity`)
        if (lots.some((l) => D(mine.find((x) => x.lot_id === l.lot_id)?.qty).lt(l.qty))) fail(`${p.sku}: تشغيلة لم تُحمّل على هذه الفاتورة بهذه الكمية`, `${p.sku}: a batch this bill did not load in that quantity`)
      } else {
        if (p.track_serials && !sum(mine.map((x) => x.qty)).eq(g.qty)) fail(`${p.sku}: حدّد الأرقام التسلسلية`, `${p.sku}: choose the serial numbers`)
        // the driver hands out what expires first, so what comes back is the later batch; what perished is the earlier one
        lots = takeLots(kind === 'return' || kind === 'damage' ? [...mine].reverse() : mine, g.qty) ?? undefined
      }
    } else if (p.track_lots && g.pick?.length) lots = await lotsByCode(sql, g.product_id, g.pick)
    const { value } = await relocate(c, { product: g.product_id, warehouse: from, to, date, qty: g.qty, source: ['shipping', doc!.id], lots, expired: !load })
    await sql`insert into ship_doc_lines ${sql({ doc_id: doc!.id, product_id: g.product_id, qty: String(g.qty), value: value.toFixed(2) })}`
    if (kind !== 'arrival') await sql`update ship_bill_lines set ${sql(COLUMN[kind])} = ${sql(COLUMN[kind])} + ${String(g.qty)} where bill_id = ${bill.id} and product_id = ${g.product_id}`
  }
  return doc!
}

async function loadOut(c: Ctx, id: number, b: z.output<typeof zLoad>) {
  const { sql } = c, bill = await lockBill(sql, id)
  if (!['draft', 'loaded'].includes(bill.status)) fail('الفاتورة مغلقة أو ملغاة', 'The bill is closed or cancelled')
  if (bill.status === 'loaded' && !b.lines) fail('الفاتورة محمّلة؛ حدّد ما يُضاف إليها', 'The bill is loaded; say what is added to it')
  const plan = await sql`select product_id, request_qty + carry_qty as qty from ship_bill_lines where bill_id = ${id}`
  const goods: Goods[] = b.lines ?? plan.map((l) => ({ product_id: l.product_id, qty: String(l.qty) }))
  await stockable(sql, goods.map((g) => g.product_id))
  for (const g of goods) if (!plan.some((l) => l.product_id === g.product_id)) await sql`insert into ship_bill_lines ${sql({ bill_id: id, product_id: g.product_id })}`
  const doc = await moveGoods(c, bill, 'load', b.date ?? bill.date, goods, null)
  const facts = Object.fromEntries((['sales_code', 'salesperson', 'driver', 'track_no', 'truck', 'seal_no', 'checker', 'note'] as const).filter((k) => b[k] !== undefined).map((k) => [k, b[k] || null]))
  const crates = b.crates_out ?? (b.lines && bill.status === 'draft' ? cratesFor(await linesOf(sql, id), 'load_qty') : bill.crates_out)
  await sql`update ship_bills set ${sql({ ...facts, status: 'loaded', crates_out: crates })}, loaded_at = coalesce(loaded_at, now()) where id = ${id}`
  return { ...doc, id, doc_id: doc.id }
}

async function takeBack(c: Ctx, id: number, b: z.output<typeof zBack>) {
  const { sql } = c, bill = await lockBill(sql, id)
  if (bill.status !== 'loaded') fail('سجّل التحميل أولاً؛ أو الفاتورة مغلقة', 'Load the bill first, or it is already closed')
  const date = b.date ?? today() // comes back when it comes back
  if (new Set(b.lines.map((l) => l.product_id)).size !== b.lines.length) fail('الصنف مكرر في الفاتورة', 'An item is on the bill twice')
  const mine = await linesOf(sql, id)
  for (const l of b.lines) {
    const x = mine.find((m) => m.product_id === l.product_id) ?? fail('صنف غير محمّل على هذه الفاتورة', 'An item that this bill did not load'), all = sum(BACK.map((k) => l[k]))
    if (all.gt(x.net_qty)) fail(`${x.sku} ${x.product}: المسجل ${all} والمتبقي على الشاحنة ${D(x.net_qty)}`, `${x.sku}: ${all} entered, only ${D(x.net_qty)} is left on the truck`)
  }
  const crates = b.crates_back + b.crates_damaged
  if (crates > bill.crates_out - bill.crates_back - bill.crates_damaged) fail('الصناديق العائدة أكثر مما خرج', 'More crates came back than went out')
  const docs: Row[] = []
  for (const kind of BACK) {
    const goods = b.lines.filter((l) => D(l[kind]).gt(0)).map((l) => ({ product_id: l.product_id, qty: l[kind], pick: l.pick?.[kind] }))
    if (goods.length) docs.push(await moveGoods(c, bill, kind as Back, date < bill.date ? bill.date : date, goods, b.note))
  }
  if (!docs.length && !crates) fail('أدخل كمية مرتجعة أو تالفة أو منتهية، أو عدد الصناديق', 'Enter a returned, damaged or perished quantity, or a number of crates')
  if (crates) await sql`update ship_bills set crates_back = crates_back + ${b.crates_back}, crates_damaged = crates_damaged + ${b.crates_damaged} where id = ${id}`
  return { id, number: bill.number, docs: docs.map((d) => ({ id: d.id, number: d.number, kind: d.kind })) }
}

/** Undoes one load, return, damage or perished document: the very batches go back where they came from. */
async function reverseDoc(c: Ctx, id: number, given?: string | null) {
  const { sql, user } = c, d = await one(sql, sql`select * from ship_docs where id = ${id}`)
  const bill = await lockBill(sql, d.bill_id)
  if (bill.status !== 'loaded') fail('أُغلقت الفاتورة؛ صحّح بالمرتجع على فاتورة البيع', 'The bill is closed; correct it with a return on the invoice')
  if (d.reverses_id || (await sql`select 1 from ship_docs where reverses_id = ${id}`).length) fail('عُكس هذا المستند من قبل', 'This document is already reversed')
  const date = given ?? (today() < d.date ? d.date : today())
  if (date < d.date) fail('تاريخ العكس قبل تاريخ المستند', 'The reversal date is before the document')
  const rows = await sql`select l.*, p.sku, ${left(sql)} as net from ship_doc_lines x join ship_bill_lines l on l.product_id = x.product_id and l.bill_id = ${bill.id} join products p on p.id = x.product_id where x.doc_id = ${id}`
  const moves = await sql`select m.*, (select jsonb_agg(jsonb_build_object('lot_id', lot_id, 'qty', qty)) from lot_moves where move_id = m.id) as lots from stock_moves m where source_type = 'shipping' and source_id = ${id} and qty > 0 order by product_id`
  const from = moves[0]!.warehouse_id as number, back = (await sql`select warehouse_id from stock_moves where source_type = 'shipping' and source_id = ${id} and qty < 0 limit 1`)[0]!.warehouse_id as number
  await lockStock(c, moves.map((m) => m.product_id), [from, back])
  const [doc] = await sql`insert into ship_docs ${sql({ number: await nextNumber(sql, PREFIX[d.kind as Kind], date), bill_id: bill.id, kind: d.kind, date, reverses_id: id, note: d.number, created_by: user.id })} returning *`
  for (const m of moves) {
    const l = rows.find((r) => r.product_id === m.product_id)!
    if (d.kind === 'load' && D(l.net).lt(m.qty)) fail(`${l.sku}: رجع جزء من هذه الكمية؛ اعكس المرتجع أو التالف أولاً`, `${l.sku}: part of it came back already; reverse the return or damage first`)
    const { value } = await relocate(c, { product: m.product_id, warehouse: from, to: back, date, qty: m.qty, source: ['shipping', doc!.id], lots: m.lots?.map((x: Row) => ({ lot_id: x.lot_id, qty: String(x.qty) })), expired: true })
    await sql`insert into ship_doc_lines ${sql({ doc_id: doc!.id, product_id: m.product_id, qty: m.qty, value: value.toFixed(2) })}`
    const col = COLUMN[d.kind as keyof typeof COLUMN]
    await sql`update ship_bill_lines set ${sql(col)} = ${sql(col)} - ${m.qty} where bill_id = ${bill.id} and product_id = ${m.product_id}`
  }
  // nothing is on the bill any more: it is a request again
  if (d.kind === 'load' && !(await sql`select 1 from ship_bill_lines where bill_id = ${bill.id} and load_qty > 0`).length) await sql`update ship_bills set status = 'draft', loaded_at = null, crates_back = 0, crates_damaged = 0 where id = ${bill.id}`
  return doc!
}

async function cancelBill(c: Ctx, id: number) {
  const { sql } = c, bill = await lockBill(sql, id)
  if (!['draft', 'loaded'].includes(bill.status)) fail('الفاتورة مغلقة أو ملغاة', 'The bill is closed or cancelled')
  if (bill.status === 'loaded') {
    need(c.user, 'inventory:write')
    for (const d of await sql`select d.id from ship_docs d where d.bill_id = ${id} and d.reverses_id is null and not exists (select 1 from ship_docs where reverses_id = d.id) order by d.kind = 'load', d.id desc`) await reverseDoc(c, d.id)
  } else mayRequest(c)
  return one(sql, sql`update ship_bills set status = 'cancelled' where id = ${id} returning *`)
}

// ── Settlement ──
async function settleBill(c: Ctx, id: number, b: z.output<typeof zSettle>) {
  const { sql, user } = c, bill = await lockBill(sql, id)
  if (bill.status !== 'loaded') fail('سجّل التحميل أولاً؛ أو الفاتورة مغلقة', 'Load the bill first, or it is already closed')
  const date = b.date ?? (bill.kind === 'daily' ? bill.date : today()), done: Row = { status: 'closed', closed_on: date, closed_by: user.id }
  if (date < bill.date) fail('التاريخ قبل تاريخ الفاتورة', 'The date is before the date of the bill')
  const lines = (await linesOf(sql, id)).filter((l) => D(l.net_qty).gt(0))
  if (bill.to_warehouse_id) {
    need(user, 'inventory:write')
    if (D(b.cash).gt(0)) fail('الحمولة تذهب إلى مستودعنا؛ لا تحصيل عليها', 'The load goes to our own site; there is nothing to collect')
    if (lines.length) await moveGoods(c, bill, 'arrival', date, lines.map((l) => ({ product_id: l.product_id, qty: String(l.net_qty) })))
    return one(sql, sql`update ship_bills set ${sql(done)} where id = ${id} returning *`)
  }
  need(user, 'sales:write')
  if (b.lines.some((l) => l.price != null || D(l.discount).gt(0)) && !can(user, 'sales:approve')) fail('تغيير السعر أو الخصم يتطلب صلاحية الاعتماد', 'Changing a price or giving a discount needs approval permission', 403)
  const stray = b.lines.find((x) => !lines.some((l) => l.product_id === x.product_id))
  if (stray) fail('صنف لم يُبع منه شيء على هذه الفاتورة', 'An item of which nothing was sold on this bill')
  const r = await one(sql, sql`select * from ship_routes where id = ${bill.route_id}`)
  const wanted: { product_id: number; qty: string; price?: string | null; discount: string }[] = [], picks: (LotQty[] | undefined)[] = []
  for (const l of lines) {
    const x = b.lines.find((y) => y.product_id === l.product_id), sold = D(l.net_qty), free = D(x?.free_qty ?? (D(l.free_qty).gt(sold) ? sold : l.free_qty))
    if (free.gt(sold)) fail(`${l.sku}: المجاني أكثر من المباع`, `${l.sku}: more given free than was sold`)
    let lots = l.track_lots ? (await onTruck(sql, bill, l.product_id)).map((o) => ({ ...o }) as Row) : undefined
    const expired = lots?.find((o) => o.expiry_date && o.expiry_date < date)
    if (expired) fail(`${l.sku}: ‏${D(expired.qty)} من التشغيلة ${expired.code} انتهت صلاحيتها ولم تُسجل راجعة؛ سجّلها منتهية الصلاحية أولاً`, `${l.sku}: ${D(expired.qty)} of batch ${expired.code} has expired and is not recorded as brought back; record it as perished first`)
    for (const [qty, discount] of [[sold.minus(free), x?.discount ?? '0'], [free, '100']] as const) if (qty.gt(0)) {
      wanted.push({ product_id: l.product_id, qty: qty.toString(), price: x?.price, discount })
      const take = lots && takeLots(lots, qty)
      picks.push(take ?? undefined)
      if (lots) lots = lots.map((o) => ({ ...o, qty: D(o.qty).minus(take?.find((t) => t.lot_id === o.lot_id)?.qty ?? 0).toString() }) as Row).filter((o) => D(o.qty).gt(0))
    }
    await sql`update ship_bill_lines set free_qty = ${free.toString()} where id = ${l.id}`
  }
  if (wanted.length) {
    const o = await saveOrder(c, 'sale', { partner_id: bill.customer_id, warehouse_id: bill.van_id, date, cost_center_id: r.cost_center_id, notes: bill.number, lines: wanted }, undefined, r.price_list_id, { ship_bill_id: id })
    await sql`update orders set status = 'confirmed' where id = ${o.id}`
    const ids = await sql`select id, qty from order_lines where order_id = ${o.id} order by id`
    await shipOrder(c, 'sale', o.id, { date, delivery_note: bill.number, lines: ids.map((l, i) => ({ order_line_id: l.id, qty: String(l.qty), ...(picks[i] && { pick: picks[i] }) })) })
    const inv = await invoiceOrder(c, 'sale', o.id, { date, notes: bill.number })
    Object.assign(done, { order_id: o.id, invoice_id: inv.id })
    if (D(b.cash).gt(0)) {
      const due = D(b.cash).gt(inv.total) ? D(inv.total) : D(b.cash)
      const p = await pay(c, { direction: 'in', partner_id: bill.customer_id, date, bank_account_id: b.bank_account_id ?? r.cash_account_id ?? fail('اختر حساب الصندوق الذي استلم النقد', 'Choose the account that received the cash'), currency: inv.currency, amount: b.cash, method: b.method, reference: b.reference || bill.number, allocations: due.gt(0) ? [{ invoice_id: inv.id, amount: r2(due).toFixed(2) }] : [], advance: true })
      Object.assign(done, { payment_id: p.id, cash: b.cash })
    }
  } else if (D(b.cash).gt(0)) fail('لم يُبع شيء على هذه الفاتورة؛ سجّل التحصيل كسند قبض', 'Nothing was sold on this bill; record the money as a receipt')
  return one(sql, sql`update ship_bills set ${sql(done)} where id = ${id} returning *`)
}

// ── Bills from a workbook ──
const zCell = z.string().trim().max(1000).nullish()
const zFile = z.object({ trial: z.boolean().default(true), load: z.boolean().default(false), bills: z.array(z.object({
  sheet: z.string().max(100), route: zCell, number: zCell, date: zCell, trip: zCell, expected_date: zCell, back_date: zCell, sales_code: zCell, salesperson: zCell, driver: zCell, track_no: zCell, truck: zCell, seal_no: zCell, checker: zCell, note: zCell,
  crates_out: zCell, crates_back: zCell, crates_damaged: zCell, lines: z.array(z.object({ row: z.number().int(), code: zCell, load: zCell, damage: zCell, perished: zCell, return: zCell, free: zCell, batch: zCell })).max(500),
})).min(1).max(100) })
type FileBill = z.output<typeof zFile>['bills'][number]
class Undo extends Error {}
class Wrong extends Error { list: Row[]; constructor(list: Row[]) { super(); this.list = list } }

/** One sheet of the workbook: a new bill, a change to a request, a load, or what came back. The figures of the sheet are the whole of it, so the same file read twice changes nothing. */
async function importBill(c: Ctx, f: FileBill, load: boolean, products: Map<string, Row>) {
  const { sql, user } = c, wrong: Row[] = [], bad = (row: number, ar: string, en: string) => { wrong.push({ row, ar, en }) }
  const [, code = '', part] = /^(.*?)(?:\/([1-9]))?$/.exec(f.route ?? '') ?? []
  const [r] = f.route ? await sql`select * from ship_routes where lower(code) in (${f.route.toLowerCase()}, ${code.trim().toLowerCase()}) order by lower(code) = ${f.route.toLowerCase()} desc limit 1` : []
  if (!r) return fail(f.route ? `لا يوجد خط شحن بالرمز ${f.route}` : 'اكتب رمز الخط', f.route ? `No route with the code ${f.route}` : 'Enter the code of the route')
  const day = (v: string | null | undefined, ar: string, en: string) => { if (!v) return null; const x = zDate.safeParse(v); if (!x.success) bad(0, `${ar}: تاريخ غير صحيح ${v}`, `${en}: ${v} is not a date`); return x.success ? x.data : null }
  const number = (row: number, v: string | null | undefined, ar: string, en: string, whole = false) => { if (!v) return null; const x = (whole ? zCount : zPrice).safeParse(v); if (!x.success) { bad(row, `${ar}: قيمة غير صحيحة ${v}`, `${en}: ${v} is not a valid quantity`); return null } return String(x.data) }
  const date = day(f.date, 'تاريخ الفاتورة', 'Delivery date'), expected = day(f.expected_date, 'تاريخ الوصول', 'Arrival date'), backOn = day(f.back_date, 'تاريخ العودة', 'Return date')
  const trip = Number(f.trip || (r.code.toLowerCase() === code.trim().toLowerCase() && part) || 1)
  if (!Number.isInteger(trip) || trip < 1 || trip > 9) bad(0, `رقم الرحلة ${f.trip} غير صحيح`, `Trip ${f.trip} is not a number from 1 to 9`)
  if (!f.date) bad(0, 'اكتب تاريخ الفاتورة', 'Enter the delivery date')
  const crates = { out: number(0, f.crates_out, 'الصناديق', 'Crates', true), back: number(0, f.crates_back, 'الصناديق العائدة', 'Crates returned', true), damaged: number(0, f.crates_damaged, 'الصناديق التالفة', 'Damaged crates', true) }
  const lines: Row[] = []
  for (const l of f.lines) {
    const x: Row = { row: l.row, load: number(l.row, l.load, 'التحميل', 'Load'), damage: number(l.row, l.damage, 'التالف', 'Damage'), perished: number(l.row, l.perished, 'المنتهي', 'Perished'), return: number(l.row, l.return, 'المرتجع', 'Return'), free: number(l.row, l.free, 'المجاني', 'Free') }
    if (![x.load, x.damage, x.perished, x.return].some((v) => D(v).gt(0))) continue // an item the route did not take
    const p = l.code ? products.get(l.code.toLowerCase()) : undefined
    if (!p) { bad(l.row, l.code ? `لا يوجد صنف بالرمز ${l.code}` : 'كمية بلا رمز صنف', l.code ? `No item with the code ${l.code}` : 'A quantity without the code of an item'); continue }
    if (lines.some((y) => y.product_id === p.id)) { bad(l.row, `${p.sku}: الصنف مكرر في الفاتورة`, `${p.sku} is on the bill twice`); continue }
    const picks = (l.batch ?? '').split(/[,،;\n]+/).map((s) => s.trim()).filter(Boolean), pick = picks.map((s) => { const [a, n] = s.split('='); return { code: a!.trim(), qty: n?.trim() || (p.track_serials ? '1' : picks.length === 1 ? x.load ?? '0' : '') } })
    const ok = zCodes.safeParse(pick.length ? pick : null)
    if (!ok.success) bad(l.row, `${p.sku}: اكتب التشغيلات هكذا: ‏A=20, B=4`, `${p.sku}: write the batches like this: A=20, B=4`)
    lines.push({ ...x, product_id: p.id, sku: p.sku, pick: ok.success ? ok.data : null })
  }
  if (wrong.length) throw new Wrong(wrong)

  const [old] = await sql`select * from ship_bills b where route_id = ${r.id} and status <> 'cancelled' and ${f.number ? sql`(number = ${f.number} or (date = ${date} and trip = ${trip})) ` : sql`date = ${date} and trip = ${trip}`} order by ${f.number ? sql`number = ${f.number} desc` : sql`id`} limit 1`
  if (f.number && old?.number !== f.number) fail(`لا توجد فاتورة ${f.number} لهذا الخط واليوم؛ امسح الرقم لإنشاء فاتورة جديدة`, `There is no bill ${f.number} for this route and day; clear the number to create a new one`)
  if (old && (old.date !== date || old.trip !== trip) && old.status !== 'draft') fail(`${old.number}: لا يتغير تاريخ الفاتورة أو رحلتها بعد التحميل`, `${old.number}: the day and trip of a loaded bill are fixed`)
  const done: string[] = [], has = (k: Back) => lines.some((l) => D(l[k]).gt(0)), cameBack = BACK.some(has) || Number(crates.back) + Number(crates.damaged) > 0
  let id = old?.id as number | undefined
  if (!old || old.status === 'draft') {
    const had = old ? await sql`select * from ship_bill_lines where bill_id = ${old.id}` : []
    const own = (k: 'sales_code' | 'salesperson' | 'driver' | 'track_no' | 'truck' | 'seal_no' | 'checker' | 'note') => f[k] || old?.[k]
    const wanted = lines.filter((l) => D(l.load).gt(0)).map((l) => { const h = had.find((x) => x.product_id === l.product_id), carry = D(h?.carry_qty).gt(l.load) ? D(l.load) : D(h?.carry_qty); return { product_id: l.product_id as number, request_qty: D(l.load).minus(carry).toString(), carry_qty: carry.toString(), free_qty: l.free ?? h?.free_qty ?? '0', note: h?.note } })
    if (!wanted.length) fail('أدخل كمية تحميل لصنف واحد على الأقل', 'Enter a load for at least one item')
    const head = { route_id: r.id, date: date!, trip, expected_date: expected ?? (old?.date === date ? old.expected_date : null), crates_out: crates.out ?? undefined, ...Object.fromEntries((['sales_code', 'salesperson', 'driver', 'track_no', 'truck', 'seal_no', 'checker', 'note'] as const).map((k) => [k, own(k)])) }
    const same = old && had.length === wanted.length && wanted.every((l) => { const h = had.find((x) => x.product_id === l.product_id); return h && D(h.request_qty).eq(l.request_qty) && D(h.carry_qty).eq(l.carry_qty) && D(h.free_qty).eq(l.free_qty) }) && (crates.out === null || Number(crates.out) === old.crates_out) && Object.entries(head).every(([k, v]) => ['route_id', 'crates_out'].includes(k) || (v ?? null) === (old[k] ?? null))
    if (!same) { id = (await saveBill(c, zBill.parse(head.crates_out === undefined && old ? { ...head, crates_out: old.crates_out, lines: wanted } : { ...head, lines: wanted }), id)).id; done.push(old ? 'change' : 'create') }
    if (load || cameBack) {
      need(user, 'inventory:write')
      await loadOut(c, id!, zLoad.parse({ lines: lines.filter((l) => D(l.load).gt(0)).map((l) => ({ product_id: l.product_id, qty: l.load, pick: l.pick })), crates_out: (await one(sql, sql`select crates_out from ship_bills where id = ${id!}`)).crates_out }))
      done.push('load')
    }
  }
  const bill = await one(sql, sql`select * from ship_bills where id = ${id!}`)
  if (bill.status !== 'draft') {
    const now = await linesOf(sql, id!), back: Row[] = []
    for (const l of lines) {
      const x = now.find((n) => n.product_id === l.product_id)
      if (l.load !== null && !D(l.load).eq(x?.load_qty)) { bad(l.row, `${l.sku}: التحميل في الملف ${D(l.load)} والمسجل ${D(x?.load_qty)}؛ غيّر التحميل من شاشة الفاتورة`, `${l.sku}: the file says ${D(l.load)} loaded, the bill ${D(x?.load_qty)}; change the load on the screen of the bill`); continue }
      const more: Row = { product_id: l.product_id }
      for (const [k, ar, en] of [['return', 'المرتجع', 'returned'], ['damage', 'التالف', 'damaged'], ['perished', 'المنتهي', 'perished']] as const) {
        const d = l[k] === null ? D(0) : D(l[k]).minus(x?.[COLUMN[k]])
        if (d.lt(0)) bad(l.row, `${l.sku}: ${ar} المسجل ${D(x?.[COLUMN[k]])} أكثر مما في الملف؛ اعكس المستند أولاً`, `${l.sku}: ${D(x?.[COLUMN[k]])} already recorded as ${en}, more than in the file; reverse the document first`)
        else if (d.gt(0)) more[k] = d.toString()
      }
      if (Object.keys(more).length > 1) back.push(more)
    }
    const good = crates.back === null ? 0 : Number(crates.back) - bill.crates_back, lost = crates.damaged === null ? 0 : Number(crates.damaged) - bill.crates_damaged
    if (good < 0 || lost < 0) bad(0, 'الصناديق المسجلة أكثر مما في الملف', 'More crates are recorded than the file says')
    if (wrong.length) throw new Wrong(wrong)
    // who drove and who checked may still be corrected on the road, and what is given free until the bill is settled
    if (bill.status === 'loaded') {
      const facts = Object.fromEntries((['sales_code', 'salesperson', 'driver', 'track_no', 'truck', 'seal_no', 'checker', 'note'] as const).filter((k) => f[k] && f[k] !== bill[k]).map((k) => [k, f[k]])), free = lines.filter((l) => l.free !== null && !D(l.free).eq(now.find((n) => n.product_id === l.product_id)?.free_qty))
      if (Object.keys(facts).length) await sql`update ship_bills set ${sql(facts)} where id = ${id!}`
      for (const l of free) await sql`update ship_bill_lines set free_qty = ${l.free} where bill_id = ${id!} and product_id = ${l.product_id}`
      if ((Object.keys(facts).length || free.length) && !done.length) done.push('change')
    }
    if (back.length || good || lost) {
      need(user, 'inventory:write')
      if (bill.status === 'closed') fail(`${bill.number}: الفاتورة مغلقة؛ صحّح بالمرتجع على فاتورة البيع`, `${bill.number} is closed; correct it with a return on the invoice`)
      await takeBack(c, id!, zBack.parse({ date: backOn ?? (bill.kind === 'daily' ? bill.date : today()), crates_back: good, crates_damaged: lost, lines: back }))
      done.push('back')
    }
  }
  const total = (k: string) => sum(lines.map((l) => D(l[k]))).toString()
  return { id, number: old?.number ?? bill.number, isNew: !old, route: r.code, route_name: r.name, route_name_en: r.name_en, date, trip, items: lines.length, done, load: total('load'), return: total('return'), damage: total('damage'), perished: total('perished'), status: (await one(sql, sql`select status from ship_bills where id = ${id!}`)).status }
}

/** Every sheet is tried for real by the rules of the screens; if any fails, or it is only a trial, nothing is kept. */
async function importBills(c: Ctx, b: z.output<typeof zFile>) {
  mayRequest(c)
  if (b.load) need(c.user, 'inventory:write')
  const errors: Row[] = [], bills: Row[] = []
  try {
    await (c.sql as any).savepoint(async (outer: Tx) => {
      const products = new Map((await outer`select id, sku, barcode, track_serials from products where active and type <> 'service'`).flatMap((p) => [...(p.barcode ? [[p.barcode.toLowerCase(), p]] : []), [p.sku.toLowerCase(), p]] as [string, Row][]))
      for (const f of b.bills) {
        try {
          const x = await (outer as any).savepoint((s: Tx) => importBill({ ...c, sql: s } as Ctx, f, b.load, products))
          if (bills.some((y) => y.id === x.id)) errors.push({ sheet: f.sheet, row: 0, ar: `ورقتان للفاتورة نفسها: الخط ${x.route} الرحلة ${x.trip}`, en: `Two sheets for the same bill: route ${x.route}, trip ${x.trip}` })
          bills.push({ sheet: f.sheet, ...x })
        } catch (e) { if (e instanceof Wrong) errors.push(...e.list.map((x) => ({ sheet: f.sheet, ...x }))); else errors.push({ sheet: f.sheet, row: 0, ...explain(e) }) }
      }
      if (errors.length || b.trial) throw new Undo()
    })
  } catch (e) { if (!(e instanceof Undo)) throw e }
  const saved = !errors.length && !b.trial
  return { saved, errors, bills: bills.map(({ isNew, ...x }) => (saved ? x : { ...x, ...(isNew && { id: null, number: null }) })) }
}

/** For the control screen: what lies on the trucks must be what their open bills say, and the bills what their documents say. */
export const truckDifferences = (sql: Tx) => sql`select count(*) as v from (select b.van_id, l.product_id, sum(${left(sql)}) as q from ship_bill_lines l join ship_bills b on b.id = l.bill_id where b.status = 'loaded' group by 1, 2) x
  full join (select s.warehouse_id as van_id, s.product_id, s.qty from stock_balances s join warehouses w on w.id = s.warehouse_id where w.kind = 'van') y using (van_id, product_id) where coalesce(x.q, 0) <> coalesce(y.qty, 0)`
export const billDifferences = (sql: Tx) => sql`select count(*) as v from ship_bill_lines l left join (select d.bill_id, x.product_id, ${sql.unsafe(Object.entries(COLUMN).map(([k, c]) => `coalesce(sum(case when d.reverses_id is null then x.qty else -x.qty end) filter (where d.kind = '${k}'), 0) as ${c}`).join(', '))}
  from ship_docs d join ship_doc_lines x on x.doc_id = d.id group by 1, 2) y on y.bill_id = l.bill_id and y.product_id = l.product_id where (l.load_qty, l.return_qty, l.damage_qty, l.perished_qty) is distinct from (coalesce(y.load_qty, 0), coalesce(y.return_qty, 0), coalesce(y.damage_qty, 0), coalesce(y.perished_qty, 0))`

const zDay = z.object({ date: zDate.default(today), kind: z.enum(KINDS).optional(), trip: z.coerce.number().int().min(1).max(9).default(1) })
const zSpan = z.object({ from: zDate.default(() => `${today().slice(0, 7)}-01`), to: zDate.default(today), kind: z.enum(KINDS).optional(), route_id: zId.optional(), product_id: zId.optional() })

export function shippingRoutes(app: FastifyInstance) {
  const tag = 'Shipping', read = 'inventory:read', write = 'inventory:write'
  const where = (sql: Tx, q: { kind?: string; route_id?: number }) => sql`${q.kind ? sql`b.kind = ${q.kind}` : sql`true`} and ${q.route_id ? sql`b.route_id = ${q.route_id}` : sql`true`}`

  route(app, { method: 'GET', url: '/ship-routes', perm: read, tag, summary: 'Daily routes and routes to the states', query: zList }, ({ sql, query }) => list(sql, sql`select r.*, w.name as warehouse, c.name as customer, t.name as to_warehouse, coalesce(c.name, t.name) as receiver, a.name as cash_account,
      coalesce((select sum(crates_out - crates_back - crates_damaged) from ship_bills where route_id = r.id and status in ('loaded', 'closed')), 0)::int as crates, (select count(*)::int from ship_bills where route_id = r.id and status = 'loaded') as loaded, (select max(date) from ship_bills where route_id = r.id and status in ('loaded', 'closed')) as last_trip
      from ship_routes r join warehouses w on w.id = r.warehouse_id left join partners c on c.id = r.customer_id left join warehouses t on t.id = r.to_warehouse_id left join accounts a on a.id = r.cash_account_id`, query, { search: ['code', 'name', 'name_en', 'region', 'salesperson', 'sales_code', 'driver', 'track_no'], filters: ['kind', 'region'], order: 'x.kind, x.code' }))
  route(app, { method: 'POST', url: '/ship-routes', perm: write, tag, summary: 'Create a route with its truck', body: zRoute }, (c) => saveRoute(c, c.body))
  route(app, { method: 'PUT', url: '/ship-routes/:id', perm: write, tag, summary: 'Change a route', body: zRoute }, (c) => saveRoute(c, c.body, c.id))

  route(app, { method: 'GET', url: '/ship-bills', perm: read, tag, summary: 'Shipping bills', query: zList }, ({ sql, query, user }) => list(sql, can(user, 'sales:read') ? view(sql) : sql`select v.*, null as invoice_total, null as cash from (select ${sql.unsafe('id, number, kind, route_id, date, trip, expected_date, status, sales_code, salesperson, driver, track_no, truck, note, route, route_name, route_name_en, region, warehouse, customer, to_warehouse, creator, crates_out, crates_back, crates_damaged, crates_open, items, wanted, loaded, returned, damaged, perished, net')} from (${view(sql)}) i) v`,
    query, { search: ['number', 'route', 'route_name', 'salesperson', 'sales_code', 'driver', 'track_no', 'region'], filters: ['kind', 'status', 'route_id', 'date'], order: 'x.date desc, x.id desc' }))
  route(app, { method: 'GET', url: '/ship-bills/:id', perm: read, tag, summary: 'Shipping bill with its goods and documents' }, ({ sql, id, user }) => detail(sql, id, user))
  route(app, { method: 'POST', url: '/ship-bills', perm: read, tag, summary: 'Create a shipping bill (load request)', body: zBill }, (c) => saveBill(c, c.body))
  route(app, { method: 'PUT', url: '/ship-bills/:id', perm: read, tag, summary: 'Change a shipping bill that is not loaded', body: zBill }, (c) => saveBill(c, c.body, c.id))
  route(app, { method: 'POST', url: '/ship-bills/:id/load', perm: write, tag, summary: 'Load out: goods go from the warehouse onto the truck', body: zLoad }, (c) => loadOut(c, c.id, c.body))
  route(app, { method: 'POST', url: '/ship-bills/:id/back', perm: write, tag, summary: 'Load in: returned, damaged and perished goods, and crates', body: zBack }, (c) => takeBack(c, c.id, c.body))
  route(app, { method: 'POST', url: '/ship-bills/:id/settle', perm: read, tag, summary: 'Settle: invoice what was sold, or receive the rest at our own site', body: zSettle }, (c) => settleBill(c, c.id, c.body))
  route(app, { method: 'POST', url: '/ship-bills/:id/cancel', perm: read, tag, summary: 'Cancel a bill; loaded goods go back to the warehouse' }, (c) => cancelBill(c, c.id))
  route(app, { method: 'POST', url: '/ship-docs/:id/reverse', perm: write, tag, summary: 'Reverse a load, return, damage or perished document', body: z.object({ date: zDate.nullish() }) }, (c) => reverseDoc(c, c.id, c.body.date))
  route(app, { method: 'GET', url: '/ship-bills/:id/batches', perm: read, tag, summary: 'Batches of the bill still on the truck' }, async ({ sql, id }) => {
    const b = await one(sql, sql`select * from ship_bills where id = ${id}`)
    return (await Promise.all((await sql`select l.product_id from ship_bill_lines l join products p on p.id = l.product_id where l.bill_id = ${id} and p.track_lots`).map(async (l) => (await onTruck(sql, b, l.product_id)).map((x) => ({ ...x, product_id: l.product_id }))))).flat()
  })
  route(app, { method: 'GET', url: '/shipping/carry', perm: read, tag, summary: 'What came back on the trip before', query: z.object({ route_id: zId, date: zDate.default(today), trip: z.coerce.number().int().min(1).max(9).default(1) }) }, ({ sql, query: q }) => carried(sql, q.route_id, q.date, q.trip))

  // The load request sheet: every route of the day beside the other
  route(app, { method: 'GET', url: '/shipping/requests', perm: read, tag, summary: 'Load requests of a day, routes by items', query: zDay }, async ({ sql, query: q }) => {
    const routes = await sql`select r.id, r.code, r.name, r.name_en, r.kind, r.salesperson, b.id as bill_id, b.number, b.status from ship_routes r left join ship_bills b on b.route_id = r.id and b.date = ${q.date} and b.trip = ${q.trip} and b.status <> 'cancelled'
      where (r.active or b.id is not null) and ${q.kind ? sql`r.kind = ${q.kind}` : sql`true`} order by r.kind, r.code`
    const cells = await sql`select b.route_id, l.product_id, l.request_qty, l.carry_qty, l.load_qty from ship_bill_lines l join ship_bills b on b.id = l.bill_id where b.date = ${q.date} and b.trip = ${q.trip} and b.status <> 'cancelled'`
    const carry = (await Promise.all(routes.filter((r) => !r.status || r.status === 'draft').map(async (r) => (await carried(sql, r.id, q.date, q.trip)).map((x) => ({ route_id: r.id, product_id: x.product_id, qty: x.qty }))))).flat()
    // items that these routes usually take come first; the rest can be added
    const items = await sql`select p.id, p.sku, p.name, p.name_en, p.uom, p.crate_qty, p.pallet_qty from products p where p.active and p.type <> 'service' and (p.id = any(${[...cells, ...carry].map((x) => x.product_id as number)}::int[]) or exists (select 1 from ship_bill_lines l join ship_bills b on b.id = l.bill_id where l.product_id = p.id and b.date > ${q.date}::date - 30)) order by p.sku limit 500`
    return { routes, items, cells, carry }
  })
  route(app, { method: 'POST', url: '/shipping/requests', perm: read, tag, summary: 'Save the load requests of a day: one bill for every route', body: z.object({ date: zDate.default(today), trip: z.coerce.number().int().min(1).max(9).default(1), carry: z.boolean().default(true), rows: z.array(z.object({ route_id: zId, lines: z.array(z.object({ product_id: zId, qty: zPrice })).max(500) })).min(1).max(200) }) }, async (c) => {
    const { sql, body: b } = c, out: Row[] = []
    mayRequest(c)
    if (new Set(b.rows.map((r) => r.route_id)).size !== b.rows.length) fail('الخط مكرر', 'A route is in the sheet twice')
    for (const r of b.rows) {
      const [old] = await sql`select b.*, r.code from ship_bills b join ship_routes r on r.id = b.route_id where b.route_id = ${r.route_id} and b.date = ${b.date} and b.trip = ${b.trip} and b.status <> 'cancelled'`
      const lines = r.lines.filter((l) => D(l.qty).gt(0)), back = b.carry ? await carried(sql, r.route_id, b.date, b.trip) : []
      if (old && old.status !== 'draft') fail(`${old.code}: حُمّلت الفاتورة ${old.number}؛ استعمل رحلة أخرى`, `${old.code}: bill ${old.number} is already loaded; use another trip`)
      if (!lines.length && !back.length) { if (old) await cancelBill(c, old.id); continue }
      const kept = old ? await sql`select product_id, free_qty, note from ship_bill_lines where bill_id = ${old.id}` : []
      const facts = old ? { expected_date: old.expected_date, sales_code: old.sales_code, salesperson: old.salesperson, driver: old.driver, track_no: old.track_no, truck: old.truck, seal_no: old.seal_no, checker: old.checker, note: old.note } : {}
      const bill = await saveBill(c, zBill.parse({ ...facts, route_id: r.route_id, date: b.date, trip: b.trip, carry: b.carry, lines: lines.map((l) => { const k = kept.find((x) => x.product_id === l.product_id); return { product_id: l.product_id, request_qty: l.qty, free_qty: k?.free_qty ?? '0', note: k?.note } }) }), old?.id)
      out.push({ id: bill.id, number: bill.number, route_id: r.route_id })
    }
    return { bills: out }
  })
  route(app, { method: 'POST', url: '/shipping/load', perm: write, tag, summary: 'Load out several bills as requested', body: z.object({ ids: z.array(zId).min(1).max(200) }) }, async (c) => { for (const id of [...new Set(c.body.ids)].sort((a, b) => a - b)) await loadOut(c, id, zLoad.parse({})); return { loaded: new Set(c.body.ids).size } })

  // Bills kept in a workbook
  route(app, { method: 'GET', url: '/shipping/template', perm: read, tag, summary: 'What the Excel template of a day is filled with', query: zDay }, async ({ sql, query: q, user }) => {
    const routes = await sql`select r.*, b.id as bill_id from ship_routes r left join ship_bills b on b.route_id = r.id and b.date = ${q.date} and b.trip = ${q.trip} and b.status <> 'cancelled' where (r.active or b.id is not null) and ${q.kind ? sql`r.kind = ${q.kind}` : sql`true`} order by r.kind, r.code limit 100`
    const items = await sql`select id, sku, name, name_en, uom from products where active and type <> 'service' order by sku limit 5000`
    const usual = await sql`select b.route_id, l.product_id from ship_bills b join ship_bill_lines l on l.bill_id = b.id where b.date between ${q.date}::date - 60 and ${q.date}::date and b.status <> 'cancelled' group by 1, 2`
    const out: Row[] = []
    for (const r of routes) {
      const mine = usual.filter((x) => x.route_id === r.id).map((x) => x.product_id)
      out.push({ ...r, bill: r.bill_id ? await detail(sql, r.bill_id, user) : null, usual: items.filter((p) => mine.includes(p.id)).map((p) => p.id) })
    }
    return { routes: out, items }
  })
  route(app, { method: 'POST', url: '/shipping/import', perm: read, tag, summary: 'Create, load and close out shipping bills from a workbook', body: zFile }, (c) => importBills(c, c.body))

  // Reports
  route(app, { method: 'GET', url: '/shipping/plan', perm: read, tag, summary: 'Loading plan of a day: pallets, crates and pieces to prepare', query: zDay.omit({ trip: true }) }, async ({ sql, query: q }) =>
    (await sql`select p.id, p.sku, p.name as product, p.name_en as product_en, p.uom, p.crate_qty, p.pallet_qty, b.warehouse_id, w.name as warehouse, sum(l.request_qty) as request, sum(l.carry_qty) as carry, sum(l.load_qty) as loaded, sum(case when b.status = 'draft' then l.request_qty + l.carry_qty else l.load_qty end) as total,
        sum(case when b.status = 'draft' then l.request_qty + l.carry_qty else 0 end) as open, coalesce(max(s.qty), 0) as on_hand, count(distinct b.route_id)::int as routes from ship_bill_lines l join ship_bills b on b.id = l.bill_id join products p on p.id = l.product_id join warehouses w on w.id = b.warehouse_id
        left join stock_balances s on s.product_id = p.id and s.warehouse_id = b.warehouse_id where b.date = ${q.date} and b.status <> 'cancelled' and ${where(sql, q)} group by p.id, b.warehouse_id, w.name order by w.name, p.sku`)
      .map((r) => ({ ...r, ...packing(r.total, r.crate_qty, r.pallet_qty), short: D(r.open).gt(r.on_hand) ? D(r.open).minus(r.on_hand).toString() : '0' })))
  route(app, { method: 'GET', url: '/shipping/warehouse', perm: read, tag, summary: 'What every warehouse gave to trucks and got back', query: zSpan }, ({ sql, query: q }) =>
    sql`select p.id, p.sku, p.name as product, p.name_en as product_en, p.uom, w.id as warehouse_id, w.name as warehouse, x.*, coalesce(s.qty, 0) as on_hand from (select b.warehouse_id as site, l.product_id, count(distinct b.id)::int as trips, coalesce(sum(l.request_qty + l.carry_qty) filter (where b.status = 'draft'), 0) as open, sum(l.load_qty) as load, sum(l.return_qty) as return, sum(l.damage_qty) as damage, sum(l.perished_qty) as perished, sum(${left(sql)}) as net,
        coalesce(sum(${left(sql)}) filter (where b.status = 'loaded'), 0) as on_truck from ship_bill_lines l join ship_bills b on b.id = l.bill_id where b.status <> 'cancelled' and b.date between ${q.from} and ${q.to} and ${where(sql, q)} group by b.warehouse_id, l.product_id) x
      join products p on p.id = x.product_id join warehouses w on w.id = x.site left join stock_balances s on s.product_id = x.product_id and s.warehouse_id = x.site order by w.name, p.sku`)
  route(app, { method: 'GET', url: '/shipping/day', perm: read, tag, summary: 'Items by routes for a day', query: zDay.omit({ trip: true }) }, async ({ sql, query: q }) => ({
    routes: await sql`select b.id, b.trip, b.number, b.status, r.code, r.name, r.name_en, b.crates_out, b.crates_back, b.crates_damaged from ship_bills b join ship_routes r on r.id = b.route_id where b.date = ${q.date} and b.status <> 'cancelled' and ${where(sql, q)} order by r.kind, r.code, b.trip`,
    rows: await sql`select l.bill_id, l.product_id, p.sku, p.name as product, p.name_en as product_en, p.uom, l.request_qty + l.carry_qty as wanted, l.load_qty as load, l.return_qty as return, l.damage_qty as damage, l.perished_qty as perished, ${left(sql)} as net from ship_bill_lines l join ship_bills b on b.id = l.bill_id join products p on p.id = l.product_id where b.date = ${q.date} and b.status <> 'cancelled' and ${where(sql, q)} order by p.sku`,
  }))
  route(app, { method: 'GET', url: '/shipping/report', perm: read, tag, summary: 'Load-out and return report', query: zSpan }, ({ sql, query: q }) =>
    sql`select l.id, b.id as bill_id, b.date, b.number, b.kind, b.status, r.code as route, r.name as route_name, r.name_en as route_name_en, b.salesperson, p.sku, p.name as product, p.name_en as product_en, p.uom, l.load_qty as load, l.return_qty as return, l.damage_qty as damage, l.perished_qty as perished, ${left(sql)} as net, l.free_qty as free
      from ship_bill_lines l join ship_bills b on b.id = l.bill_id join ship_routes r on r.id = b.route_id join products p on p.id = l.product_id where b.status in ('loaded', 'closed') and l.load_qty > 0 and b.date between ${q.from} and ${q.to} and ${where(sql, q)} and ${q.product_id ? sql`l.product_id = ${q.product_id}` : sql`true`} order by b.date desc, r.code, b.trip, p.sku limit 5000`)
  route(app, { method: 'GET', url: '/shipping/performance', perm: read, tag, summary: 'How the routes are doing', query: zSpan }, async ({ sql, query: q, user }) => {
    const rows = await sql`select r.id, r.code, r.name, r.name_en, r.kind, r.region, r.salesperson, x.*, y.damage_value, y.perished_value, coalesce(z.sales, 0) as sales, coalesce(z.cash, 0) as cash, coalesce(z.cost, 0) as cost from ship_routes r
      join lateral (select count(distinct b.id)::int as trips, coalesce(sum(l.load_qty), 0) as load, coalesce(sum(l.return_qty), 0) as return, coalesce(sum(l.damage_qty), 0) as damage, coalesce(sum(l.perished_qty), 0) as perished, coalesce(sum(${left(sql)}), 0) as net from ship_bills b join ship_bill_lines l on l.bill_id = b.id where b.route_id = r.id and b.status in ('loaded', 'closed') and b.date between ${q.from} and ${q.to}) x on x.trips > 0
      cross join lateral (select coalesce(sum(case when d.reverses_id is null then v.value else -v.value end) filter (where d.kind = 'damage'), 0) as damage_value, coalesce(sum(case when d.reverses_id is null then v.value else -v.value end) filter (where d.kind = 'perished'), 0) as perished_value from ship_bills b join ship_docs d on d.bill_id = b.id join ship_doc_lines v on v.doc_id = d.id where b.route_id = r.id and b.status in ('loaded', 'closed') and b.date between ${q.from} and ${q.to}) y
      cross join lateral (select sum(i.subtotal * i.rate) as sales, sum(b.cash) as cash, sum((select sum(moved_value) from order_lines where order_id = b.order_id)) as cost from ship_bills b join invoices i on i.id = b.invoice_id where b.route_id = r.id and b.date between ${q.from} and ${q.to}) z
      where ${q.kind ? sql`r.kind = ${q.kind}` : sql`true`} and ${q.route_id ? sql`r.id = ${q.route_id}` : sql`true`} order by r.kind, r.code`
    const pct = (a: Num, of: Num) => (D(of).gt(0) ? D(a).div(of).times(100).toDecimalPlaces(1).toString() : '0'), money = can(user, 'sales:read')
    return rows.map(({ sales, cash, cost, ...r }) => ({ ...r, return_pct: pct(r.return, r.load), loss_pct: pct(D(r.damage).plus(r.perished), r.load), ...(money && { sales, cash, margin: D(sales).minus(cost).toFixed(2) }) }))
  })
  route(app, { method: 'GET', url: '/shipping/crates', perm: read, tag, summary: 'Crates that routes still hold' }, ({ sql }) => sql`select r.id, r.code, r.name, r.name_en, r.kind, r.salesperson, sum(b.crates_out)::int as out, sum(b.crates_back)::int as back, sum(b.crates_damaged)::int as damaged, sum(b.crates_out - b.crates_back - b.crates_damaged)::int as open, max(b.date) as last_trip
    from ship_routes r join ship_bills b on b.route_id = r.id and b.status in ('loaded', 'closed') group by r.id order by 10 desc, r.code`)
  route(app, { method: 'POST', url: '/ship-routes/:id/crates', perm: write, tag, summary: 'Crates a route brings back later', body: z.object({ back: zCount.default(0), damaged: zCount.default(0) }) }, async ({ sql, id, body: b }) => {
    let back = b.back, damaged = b.damaged
    if (!back && !damaged) fail('أدخل عدد الصناديق', 'Enter the number of crates')
    await one(sql, sql`select 1 from ship_routes where id = ${id} for no key update`)
    for (const x of await sql`select id, crates_out - crates_back - crates_damaged as open from ship_bills where route_id = ${id} and status in ('loaded', 'closed') and crates_out > crates_back + crates_damaged order by date, trip for no key update`) { // the oldest trip first
      const good = Math.min(back, x.open), bad = Math.min(damaged, x.open - good)
      if (good + bad) await sql`update ship_bills set crates_back = crates_back + ${good}, crates_damaged = crates_damaged + ${bad} where id = ${x.id}`
      back -= good; damaged -= bad
    }
    if (back + damaged) fail('الصناديق العائدة أكثر مما خرج', 'More crates came back than went out')
  })
}
