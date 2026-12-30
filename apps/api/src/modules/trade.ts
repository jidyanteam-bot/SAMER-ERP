import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, can, fail, fourEyes, list, need, nextNumber, one, prorate, r2, route, setting, sum, today, zDate, zId, zList, zPct, zPrice, zQty, zRate, type Ctx, type Num } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertFreeAccounts, inventoryAccount, post, type Line } from '../ledger.ts'
import { fromGross, priceFor } from '../pricing.ts'
import { blockedSite, issue, lockStock, lotFor, lotsByCode, relocate, stockIn, takeLots, type BinQty, type LotQty } from '../stock.ts'
import { notify } from './comms.ts'
import { invoiceQr, issueEInvoice } from './einvoice.ts'
import { holdForInspection, planFor } from './quality.ts'

export type Side = 'sale' | 'purchase'
const cfg = {
  sale: { mod: 'sales', path: 'sales', tag: 'Sales', order: 'SO', invoice: 'INV', credit: 'CN', shipment: 'DN', back: 'SR', ship: 'delivery', ret: 'sale_return', control: 'receivable', tax: 'tax_output', sign: 1 },
  purchase: { mod: 'purchase', path: 'purchases', tag: 'Purchasing', order: 'PO', invoice: 'BILL', credit: 'DBN', shipment: 'GRN', back: 'RTV', ship: 'receipt', ret: 'purchase_return', control: 'payable', tax: 'tax_input', sign: -1 },
} as const

const zOrder = z.object({
  partner_id: zId, warehouse_id: zId, date: zDate.default(today), expected_date: zDate.nullish(), currency: z.string().length(3).nullish(), rate: zRate.nullish(),
  cost_center_id: zId.nullish(), project_id: zId.nullish(), opportunity_id: zId.nullish(), priority: z.coerce.number().int().min(1).max(9).default(5), notes: z.string().max(2000).nullish(),
  lines: z.array(z.object({ id: zId.nullish(), product_id: zId, description: z.string().max(500).nullish(), qty: zQty, price: zPrice.nullish(), discount: zPct.default('0'), tax_id: zId.nullish() })).min(1).max(500), // id: the line being changed on a confirmed order
})
const zLotIn = z.object({ code: z.string().trim().min(1).max(60), expiry_date: zDate.nullish(), qty: zQty, damaged: zPrice.default('0') })
export const zCode = z.object({ code: z.string().trim().min(1).max(60), qty: zQty.default('1') })
export const zMoveLines = z.object({
  date: zDate.default(today), delivery_note: z.string().max(100).nullish(),
  // receipts: `qty` is everything taken in; the damaged part of it is set aside, not sold. Batches add up to `qty`.
  lines: z.array(z.object({ order_line_id: zId, qty: zQty, damaged_qty: zPrice.default('0'), lots: z.array(zLotIn).max(1000).optional(),
    pick: z.array(zCode).max(1000).optional() })).min(1).optional(), // deliveries: the batches or serial numbers handed over
})
const zInvoice = z.object({
  date: zDate.default(today), due_date: zDate.nullish(), external_ref: z.string().trim().min(1).max(100).nullish(), notes: z.string().max(2000).nullish(),
  lines: z.array(z.object({ order_line_id: zId, qty: zQty, price: zPrice.nullish() })).min(1).optional(),
})
export const zDirect = z.object({
  partner_id: zId, date: zDate.default(today), due_date: zDate.nullish(), external_ref: z.string().trim().min(1).max(100).nullish(), currency: z.string().length(3).nullish(), rate: zRate.nullish(),
  notes: z.string().max(2000).nullish(),
  lines: z.array(z.object({ description: z.string().min(1).max(500), account_id: zId, qty: zQty.default('1'), price: zPrice, tax_id: zId.nullish(), cost_center_id: zId.nullish(), project_id: zId.nullish() })).min(1).max(200),
})
export const zReturn = z.object({
  date: zDate.default(today), reason: z.string().max(500).nullish(),
  blocked: z.boolean().default(false), // sales: goods came back unfit for sale; purchases: send back goods that were set aside
  lines: z.array(z.object({ invoice_line_id: zId, qty: zQty, lots: z.array(zCode).max(1000).optional() })).min(1), // lots: which batches or serial numbers come back
})

const lineNet = (qty: Num, price: Num, discount: Num = 0) => r2(D(qty).times(price).times(D(100).minus(discount)).div(100))
const taxRate = async (sql: Tx, id?: number | null) => (id ? (await one(sql, sql`select rate from taxes where id = ${id} and active`)).rate as string : '0')

async function partnerFor(sql: Tx, side: Side, id: number) {
  const p = await one(sql, sql`select * from partners where id = ${id}`)
  if (!p.active || !(side === 'sale' ? p.is_customer : p.is_supplier))
    fail(side === 'sale' ? 'الطرف المختار ليس عميلاً نشطاً' : 'الطرف المختار ليس مورداً نشطاً', 'Partner is not active for this kind of document')
  return p
}
export async function fxRate(sql: Tx, currency: string, given?: Num | null) {
  if (currency === (await setting(sql, 'base_currency'))) return '1'
  return given ? String(given) : (await one(sql, sql`select rate from currencies where code = ${currency}`)).rate as string
}

// ───────────── Orders ─────────────
type LineIn = z.output<typeof zOrder>['lines'][number]
async function priceLine(sql: Tx, side: Side, l: LineIn, h: { partner: Row; currency: string; rate: string; date: string; list?: number | null }): Promise<Row> {
  const p = await one(sql, sql`select * from products where id = ${l.product_id}`)
  if (!p.active) fail(`المنتج ${p.name} موقوف`, `Product ${p.sku} is inactive`)
  const auto = l.price == null || side === 'purchase' ? await priceFor(sql, { side, product: p, qty: l.qty, ...h }) : null
  const tax_id = l.tax_id === undefined ? p.tax_id : l.tax_id
  const tax_rate = await taxRate(sql, tax_id)
  const shelf = l.price == null && auto?.gross ? fromGross(auto.gross, l.qty, l.discount, tax_rate) : null
  const price = shelf?.price ?? l.price ?? auto!.price
  const net = shelf?.net ?? lineNet(l.qty, price, l.discount), tax = shelf?.tax ?? r2(net.times(tax_rate).div(100))
  // an order at the contract price counts towards what was committed, whether the price was typed or filled in
  const contract_line_id = side === 'purchase' && auto?.contract_line_id && D(price).eq(auto.price) ? auto.contract_line_id : null
  return { product_id: l.product_id, description: l.description ?? null, qty: l.qty, price, discount: l.discount, tax_id, tax_rate, net: net.toFixed(2), tax: tax.toFixed(2), contract_line_id }
}
export async function saveOrder(ctx: Ctx, side: Side, body: z.input<typeof zOrder>, id?: number, list?: number | null, more: Row = {}): Promise<Row> {
  const { sql, user } = ctx
  const b = zOrder.parse(body)
  const partner = await partnerFor(sql, side, b.partner_id)
  const currency = b.currency ?? partner.currency
  const rate = await fxRate(sql, currency, b.rate)
  const lines: Row[] = []
  for (const l of b.lines) lines.push(await priceLine(sql, side, l, { partner, currency, rate, date: b.date, list }))
  const subtotal = sum(lines.map((l) => l.net)), tax_total = sum(lines.map((l) => l.tax))
  const head = {
    partner_id: b.partner_id, warehouse_id: b.warehouse_id, date: b.date, expected_date: b.expected_date ?? null, currency, rate,
    cost_center_id: b.cost_center_id ?? null, project_id: b.project_id ?? null, opportunity_id: b.opportunity_id ?? null, priority: b.priority, notes: b.notes ?? null,
    subtotal: subtotal.toFixed(2), tax_total: tax_total.toFixed(2), total: subtotal.plus(tax_total).toFixed(2),
  }
  let order: Row
  if (id) {
    const cur = await lockOrder(sql, side, id)
    if (cur.status !== 'draft') fail('لا يمكن تعديل الأمر بعد تأكيده', 'Only draft orders can be edited')
    order = (await sql`update orders set ${sql({ ...head, changed_by: user.id })} where id = ${id} returning *`)[0]!
    await sql`delete from order_lines where order_id = ${id}`
  } else {
    order = (await sql`insert into orders ${sql({ ...head, ...more, side, number: await nextNumber(sql, cfg[side].order, b.date), created_by: user.id })} returning *`)[0]!
  }
  await sql`insert into order_lines ${sql(lines.map((l) => ({ ...l, order_id: order.id })))}`
  return order
}

/**
 * Changes an order after it was confirmed. What has been delivered, received or put on a delivery stays as it is:
 * quantities can only shrink down to it, and prices are fixed once goods have moved. A higher value is approved again.
 */
export async function amendOrder(ctx: Ctx, side: Side, id: number, b: z.output<typeof zOrder>): Promise<Row> {
  const { sql, user } = ctx
  const o = await lockOrder(sql, side, id)
  if (!['pending', 'confirmed'].includes(o.status)) fail('الأمر مغلق ولا يمكن تعديله', 'The order is closed and cannot be changed')
  const fixed = [['partner_id', b.partner_id], ['warehouse_id', b.warehouse_id], ['date', b.date], ['currency', b.currency], ['cost_center_id', b.cost_center_id], ['project_id', b.project_id]] as const
  if (fixed.some(([k, v]) => v !== undefined && !(k === 'currency' && v === null) && v !== o[k]) || (b.rate && !D(b.rate).eq(o.rate)))
    fail('الطرف والمستودع والتاريخ والعملة لا تتغير بعد التأكيد؛ ألغِ الأمر وأنشئ غيره', 'Partner, site, date and currency are fixed once the order is confirmed; cancel it and create another')
  const all = await sql`select l.*, p.sku, a.id as allocation_id, a.qty as allocated, a.wave_id, coalesce((select sum(x.qty) from delivery_lines x join deliveries d on d.id = x.delivery_id where x.order_line_id = l.id and d.status = 'open'), 0) as waiting,
    exists (select 1 from shipment_lines where order_line_id = l.id) as used from order_lines l join products p on p.id = l.product_id left join allocations a on a.order_line_id = l.id where order_id = ${id} order by l.id`
  const ids = b.lines.flatMap((l) => l.id ?? [])
  if (new Set(ids).size !== ids.length) fail('سطر مكرر', 'Duplicate line')
  if (ids.some((x) => !all.some((l) => l.id === x))) fail('سطر لا ينتمي للأمر', 'Line does not belong to this order')
  const wave = (l: Row) => { if (l.wave_id) fail(`${l.sku}: الكمية ضمن موجة صرف مفتوحة؛ أكملها أو ألغها أولاً`, `${l.sku} is in an open picking wave; finish or cancel it first`) }
  let changed = false, added = false
  for (const l of all.filter((x) => !ids.includes(x.id))) {
    if (l.used || D(l.moved_qty).gt(0) || D(l.waiting).gt(0)) fail(`${l.sku}: لا يُحذف سطر نُفذ منه شيء أو عليه تسليم مفتوح`, `${l.sku}: a line that was processed or is on an open delivery cannot be removed`)
    wave(l)
    await sql`delete from order_lines where id = ${l.id}`
    changed = true
  }
  const partner = await one(sql, sql`select * from partners where id = ${o.partner_id}`), head = { partner, currency: o.currency, rate: o.rate, date: o.date }
  for (const l of b.lines) {
    const cur = all.find((x) => x.id === l.id)
    if (!cur) { await sql`insert into order_lines ${sql({ ...(await priceLine(sql, side, l, head)), order_id: id })}`; changed = added = true; continue }
    if (cur.product_id !== l.product_id) fail(`${cur.sku}: احذف السطر وأضف صنفاً غيره بدلاً من تبديل الصنف`, `${cur.sku}: remove the line and add another item instead of swapping it`)
    const price = l.price ?? cur.price, tax_id = l.tax_id === undefined ? cur.tax_id : l.tax_id
    const terms = !D(price).eq(cur.price) || !D(l.discount).eq(cur.discount) || tax_id !== cur.tax_id
    if (!terms && D(l.qty).eq(cur.qty)) continue
    const least = D(cur.moved_qty).plus(cur.waiting)
    if (D(l.qty).lt(least)) fail(`${cur.sku}: لا تقل الكمية عن ${least} (منفذة أو على تسليم مفتوح)`, `${cur.sku}: the quantity cannot go below ${least} (processed or on an open delivery)`)
    const moved = D(cur.moved_qty).gt(0) || cur.used
    if (terms && moved) fail(`${cur.sku}: السعر والخصم والضريبة ثابتة بعد بدء التنفيذ`, `${cur.sku}: price, discount and tax are fixed once goods have moved`)
    const room = D(l.qty).minus(cur.moved_qty)
    if (cur.allocation_id && room.lt(cur.allocated)) {
      wave(cur)
      await (room.gt(0) ? sql`update allocations set qty = ${room.toString()} where id = ${cur.allocation_id}` : sql`delete from allocations where id = ${cur.allocation_id}`)
    }
    const net = lineNet(l.qty, price, l.discount)
    const next = moved ? { qty: l.qty, net: net.toFixed(2), tax: r2(net.times(cur.tax_rate).div(100)).toFixed(2) } : await priceLine(sql, side, { ...l, price: String(price), tax_id, description: l.description ?? cur.description }, head)
    await sql`update order_lines set ${sql(next)} where id = ${cur.id}`
    changed = true
  }
  const [t] = await sql`select sum(net) as net, sum(tax) as tax from order_lines where order_id = ${id}`, total = D(t!.net).plus(t!.tax)
  let row = (await sql`update orders set ${sql({ expected_date: b.expected_date ?? null, priority: b.priority, notes: b.notes ?? null, subtotal: t!.net, tax_total: t!.tax, total: total.toFixed(2), changed_by: changed ? user.id : o.changed_by })} where id = ${id} returning *`)[0]!
  if (changed && (added || o.status === 'pending' || total.gt(o.total))) {
    await sql`update orders set status = 'draft', approved_by = null, pending_reason = null where id = ${id}`
    row = (await confirmOrder(ctx, side, id))!
  }
  await refreshOrder(sql, id)
  return row
}

const lockOrder = (sql: Tx, side: Side, id: number) => one(sql, sql`select * from orders where id = ${id} and side = ${side} for no key update`)

export async function confirmOrder(ctx: Ctx, side: Side, id: number) {
  const { sql } = ctx
  const o = await lockOrder(sql, side, id)
  if (o.status !== 'draft') fail('الأمر ليس مسودة', 'Order is not a draft')
  // after a change, what is already invoiced counts as the customer's debt, not as part of the order
  const value = side === 'purchase' ? r2(D(o.total).times(o.rate)) : r2((await sql`select coalesce(sum((net + tax) * (qty - invoiced_qty) / qty), 0) * ${o.rate}::numeric as v from order_lines where order_id = ${id}`)[0]!.v)
  let reason: string | null = null
  if (side === 'purchase') {
    const limit = D(await setting(sql, 'po_approval_limit'))
    if (limit.gt(0) && value.gt(limit)) reason = `يتجاوز حد الاعتماد ${limit}`
  } else {
    // lock the customer so two orders cannot both squeeze under the same credit limit
    const p = await one(sql, sql`select * from partners where id = ${o.partner_id} for no key update`)
    if (D(p.credit_limit).gt(0)) {
      const [x] = await sql`select
        coalesce((select sum(base) from open_balances where partner_id = ${p.id} and side = 'sale'), 0)
        + coalesce((select sum((l.net + l.tax) * (l.qty - l.invoiced_qty) / l.qty * o.rate) from order_lines l join orders o on o.id = l.order_id where o.partner_id = ${p.id} and o.side = 'sale' and o.status = 'confirmed'), 0) as exposure`
      const exposure = r2(x!.exposure)
      if (exposure.plus(value).gt(p.credit_limit)) reason = `يتجاوز الحد الائتماني ${D(p.credit_limit)} (التعرض الحالي ${exposure})`
    }
  }
  if (reason) await notify(ctx, { perm: `${cfg[side].mod}:approve`, ar: `${o.number} ينتظر الاعتماد: ${reason}`, en: `${o.number} is waiting for approval`, link: `/${cfg[side].path}/orders/${id}` })
  return (await sql`update orders set status = ${reason ? 'pending' : 'confirmed'}, pending_reason = ${reason} where id = ${id} returning *`)[0]
}

async function refreshOrder(sql: Tx, id: number) {
  await sql`update orders set status = 'done' where id = ${id} and status = 'confirmed' and not exists (select 1 from order_lines where order_id = ${id} and invoiced_qty < qty)`
}

/** Gives stock promised to an order back to everyone; refuses while pickers are working on it. */
export async function releaseAllocations(sql: Tx, where: any) {
  const [w] = await sql`select w.number from allocations a join waves w on w.id = a.wave_id where ${where} limit 1`
  if (w) fail(`الكمية ضمن موجة الصرف ${w.number}؛ أكملها أو ألغها أولاً`, `The stock is in picking wave ${w.number}; finish or cancel it first`)
  await sql`delete from allocations a where ${where}`
}

/** Reduces what is still promised to a demand line after part of it has left. */
export async function consumeAllocation(sql: Tx, id: number, qty: Num) {
  await sql`delete from allocations where id = ${id} and qty <= ${String(qty)}`
  await sql`update allocations set qty = qty - ${String(qty)} where id = ${id}`
}

/** Goods issue / goods receipt: stock quantity, stock value and GL move together. */
type ShipBody = { date: string; delivery_note?: string | null; lines?: { order_line_id: number; qty: string; damaged_qty?: string; lots?: z.output<typeof zLotIn>[]; pick?: ({ code: string; qty: Num } | LotQty)[]; bins?: BinQty[] }[] }
export async function shipOrder(ctx: Ctx, side: Side, id: number, b: ShipBody, wave?: number, delivery?: Row) {
  const { sql, user } = ctx
  const c = cfg[side]
  const o = await lockOrder(sql, side, id)
  if (o.status !== 'confirmed') fail('يجب تأكيد الأمر أولاً', 'Order must be confirmed first')
  const all = await sql`select l.*, p.type, p.sku, p.track_lots, p.track_serials, p.shelf_life_days, a.id as allocation_id, coalesce(a.qty, 0) as allocated, a.wave_id,
    coalesce((select sum(x.qty) from delivery_lines x join deliveries d on d.id = x.delivery_id where x.order_line_id = l.id and d.status = 'open' and d.id is distinct from ${delivery?.id ?? null}::int), 0) as waiting
    from order_lines l join products p on p.id = l.product_id left join allocations a on a.order_line_id = l.id where order_id = ${id} order by l.product_id, l.id`
  const free = (l: Row) => D(l.qty).minus(l.moved_qty).minus(l.waiting)
  if (all.some((l) => D(l.waiting).gt(0)) && (b.lines ? b.lines.some((w) => { const l = all.find((x) => x.id === w.order_line_id); return l && D(l.waiting).gt(0) && D(w.qty).gt(free(l)) }) : !all.some((l) => free(l).gt(0))))
    fail('الكمية على تسليم مفتوح لهذا الأمر؛ رحّله أو عدّله', 'The quantity is on an open delivery of this order; post or change that delivery')
  const picked = pick(all, b.lines, free)
  const inWave = picked.find((l) => l.wave_id && l.wave_id !== wave)
  if (inWave) fail(`${inWave.sku}: الكمية ضمن موجة صرف مفتوحة؛ سلّم من الموجة`, `${inWave.sku} is in an open picking wave; ship it from the wave`)
  const damagedOf = (l: Row) => (l.lots?.length ? sum(l.lots.map((x: Row) => x.damaged)) : D(l.damaged_qty))
  if (side === 'purchase') for (const l of picked) if (l.type !== 'service') l.plan = await planFor(sql, l.product_id, 'receipt', o.partner_id)
  const blocked = side === 'purchase' && picked.some((l) => l.plan || damagedOf(l).gt(0)) ? await blockedSite(sql, o.warehouse_id) : null
  await lockStock(ctx, picked.filter((l) => l.type !== 'service').map((l) => l.product_id), blocked ? [o.warehouse_id, blocked] : [o.warehouse_id])
  const [s] = await sql`insert into shipments ${sql({ number: delivery ? await issueNumber(sql, delivery.number) : await nextNumber(sql, c.shipment, b.date), kind: c.ship, order_id: id, warehouse_id: o.warehouse_id, date: b.date, delivery_note: b.delivery_note ?? null, wave_id: wave ?? null, created_by: user.id })} returning *`
  const gl: Line[] = []
  const dims = { cc: o.cost_center_id, project: o.project_id }
  for (const l of picked) {
    const move = { product: l.product_id, warehouse: o.warehouse_id, date: b.date, qty: l.take, source: ['shipment', s!.id] as [string, number] }
    let value = D(0), damaged = D(0)
    if (side === 'sale') {
      if (l.type !== 'service') {
        const lots = l.pick?.length ? ('code' in l.pick[0] ? await lotsByCode(sql, l.product_id, l.pick) : l.pick as LotQty[]) : undefined
        value = (await issue(ctx, { ...move, own: l.allocated, wave, lots: l.track_lots ? lots : undefined, bins: l.bins })).value
        if (l.allocation_id) await consumeAllocation(sql, l.allocation_id, l.take)
        gl.push({ account: 'cogs', amount: value, ...dims }, { account: inventoryAccount(l.type), amount: value.neg() })
      }
    } else {
      value = r2(D(l.net).times(l.take).div(l.qty).times(o.rate))
      if (l.type === 'service') gl.push({ account: 'service_expense', amount: value, ...dims })
      else {
        damaged = damagedOf(l)
        if (damaged.gt(l.take)) fail(`${l.sku}: التالف أكبر من المستلم`, `${l.sku}: damaged quantity exceeds the received quantity`)
        const lots: LotQty[] = [], bad: LotQty[] = []
        if (l.track_lots) {
          if (!l.lots?.length) fail(`${l.sku}: رقم التشغيلة مطلوب عند الاستلام`, `${l.sku}: a batch number is required on receipt`)
          if (new Set(l.lots.map((x: Row) => x.code)).size !== l.lots.length) fail(`${l.sku}: تشغيلة مكررة`, `${l.sku}: duplicate batch`)
          for (const x of l.lots) {
            if (D(x.damaged).gt(x.qty)) fail(`${l.sku}: التالف أكبر من المستلم`, `${l.sku}: damaged quantity exceeds the received quantity`)
            const expiry = x.expiry_date ?? (l.shelf_life_days ? addDays(b.date, l.shelf_life_days) : null)
            if (expiry && expiry < b.date && !D(x.damaged).eq(x.qty)) fail(`${l.sku}: التشغيلة ${x.code} منتهية الصلاحية؛ ارفضها أو استلمها كتالف`, `${l.sku}: batch ${x.code} has expired; refuse it or receive it as damaged`)
            const lot = await lotFor(sql, l.product_id, x.code, expiry)
            lots.push({ lot_id: lot.id, qty: x.qty })
            if (D(x.damaged).gt(0)) bad.push({ lot_id: lot.id, qty: x.damaged })
          }
        }
        await stockIn(ctx, { ...move, value, lots })
        if (damaged.gt(0)) await relocate(ctx, { ...move, qty: damaged, to: blocked!, expired: true, ...(l.track_lots && { lots: bad }) })
        if (l.plan) await holdForInspection(ctx, l.plan, { ...move, partner: o.partner_id, qty: l.take.minus(damaged), lots: lots.map((x) => ({ lot_id: x.lot_id, qty: D(x.qty).minus(bad.find((y) => y.lot_id === x.lot_id)?.qty ?? 0) })).filter((x) => x.qty.gt(0)) })
        gl.push({ account: inventoryAccount(l.type), amount: value })
      }
      gl.push({ account: 'grni', amount: value.neg(), partner: o.partner_id })
    }
    await sql`insert into shipment_lines ${sql({ shipment_id: s!.id, order_line_id: l.id, product_id: l.product_id, qty: l.take.toString(), value: value.toFixed(2), damaged_qty: damaged.toString() })}`
    await sql`update order_lines set moved_qty = moved_qty + ${l.take.toString()}, moved_value = moved_value + ${value.toFixed(2)} where id = ${l.id}`
  }
  await post(ctx, { date: b.date, memo: `${side === 'sale' ? 'تسليم' : 'استلام'} ${s!.number} — ${o.number}`, source: ['shipment', s!.id], lines: gl })
  if (side === 'sale' && !delivery) {
    const [d] = await sql`insert into deliveries ${sql({ number: s!.number, order_id: id, warehouse_id: o.warehouse_id, date: b.date, status: 'posted', shipment_id: s!.id, created_by: user.id })} returning id`
    await sql`insert into delivery_lines ${sql(picked.map((l) => ({ delivery_id: d!.id, order_line_id: l.id, qty: l.take.toString() })))}`
  }
  return s!
}
/** A goods issue carries the number of its delivery; posted again after a reversal it gets a suffix. */
async function issueNumber(sql: Tx, number: string) {
  const [x] = await sql`select count(*)::int as n from shipments where number = ${number} or number like ${`${number}/%`}`
  return x!.n ? `${number}/${x!.n + 1}` : number
}

// ───────────── Outbound deliveries: create, change, post, reverse ─────────────
const zDeliveryLines = z.array(z.object({ order_line_id: zId, qty: zPrice, picks: z.array(zCode).max(1000).nullish() })).min(1).max(500)
const shipTo = { ship_to: z.string().max(500).nullish(), contact: z.string().max(200).nullish(), phone: z.string().max(50).nullish(), notes: z.string().max(2000).nullish() }
const zDelivery = z.object({ order_id: zId, date: zDate.default(today), lines: zDeliveryLines.optional(), ...shipTo })
export const zDeliveryChange = z.object({ date: zDate.optional(), lines: zDeliveryLines.optional(), ...shipTo })

/** Lines of the order with what is delivered, and what this and other open deliveries hold. */
const deliverable = (sql: Tx, order: number, delivery: number | null) => sql`select l.id, l.id as order_line_id, l.product_id, l.description, l.qty as ordered, l.moved_qty, p.sku, p.name as product, p.name_en as product_en, p.uom, p.type, p.weight, p.track_lots, p.track_serials, a.wave_id, coalesce(a.qty, 0) as allocated, coalesce(b.qty, 0) as on_hand,
  coalesce(x.qty, 0) as qty, x.picks, l.qty - l.moved_qty - coalesce((select sum(y.qty) from delivery_lines y join deliveries d on d.id = y.delivery_id where y.order_line_id = l.id and d.status = 'open' and d.id is distinct from ${delivery}::int), 0) as open
  from order_lines l join orders o on o.id = l.order_id join products p on p.id = l.product_id left join allocations a on a.order_line_id = l.id left join stock_balances b on b.product_id = l.product_id and b.warehouse_id = o.warehouse_id
  left join delivery_lines x on x.order_line_id = l.id and x.delivery_id = ${delivery}::int where l.order_id = ${order} order by l.id`

async function saveDeliveryLines(sql: Tx, d: Row, wanted: z.output<typeof zDeliveryLines> | undefined) {
  const all = await deliverable(sql, d.order_id, d.id)
  if (wanted && new Set(wanted.map((w) => w.order_line_id)).size !== wanted.length) fail('سطر مكرر', 'Duplicate line')
  if (wanted?.some((w) => !all.some((l) => l.id === w.order_line_id))) fail('سطر لا ينتمي للأمر', 'Line does not belong to this order')
  const lines = (wanted ?? all.filter((l) => !l.wave_id).map((l) => ({ order_line_id: l.id as number, qty: l.open as string, picks: null }))).filter((w) => D(w.qty).gt(0))
  if (!lines.length) fail(wanted ? 'اترك سطراً واحداً على الأقل، أو ألغِ التسليم' : 'لا توجد كميات متبقية للتسليم', wanted ? 'Keep at least one line, or cancel the delivery' : 'Nothing left to deliver')
  for (const w of lines) {
    const l = all.find((x) => x.id === w.order_line_id)!
    if (D(w.qty).gt(l.open)) fail(`${l.sku}: الكمية ${D(w.qty)} تتجاوز المتبقي ${D(l.open)}`, `${l.sku}: quantity ${D(w.qty)} exceeds the open ${D(l.open)}`)
    if (l.wave_id) fail(`${l.sku}: الكمية ضمن موجة صرف مفتوحة؛ سلّم من الموجة`, `${l.sku} is in an open picking wave; ship it from the wave`)
    if (w.picks?.length) {
      if (!l.track_lots) fail(`${l.sku}: الصنف لا يُتابع بالتشغيلات`, `${l.sku} is not tracked by batch`)
      await lotsByCode(sql, l.product_id, w.picks)
      if (D(sum(w.picks.map((x) => x.qty))).gt(w.qty)) fail(`${l.sku}: التشغيلات أكثر من الكمية`, `${l.sku}: batches exceed the quantity`)
    }
  }
  await sql`delete from delivery_lines where delivery_id = ${d.id}`
  await sql`insert into delivery_lines ${sql(lines.map((w) => ({ delivery_id: d.id, order_line_id: w.order_line_id, qty: w.qty, picks: w.picks?.length ? sql.json(w.picks as any) : null })))}`
}

export async function createDelivery(ctx: Ctx, b: z.output<typeof zDelivery>) {
  const { sql, user } = ctx
  const o = await lockOrder(sql, 'sale', b.order_id)
  if (o.status !== 'confirmed') fail('يجب تأكيد الأمر أولاً', 'Order must be confirmed first')
  const { lines, order_id, date, ...to } = b
  const [d] = await sql`insert into deliveries ${sql({ number: await nextNumber(sql, cfg.sale.shipment, date), order_id, warehouse_id: o.warehouse_id, date, created_by: user.id, ...blankToNull(to) })} returning *`
  await saveDeliveryLines(sql, d!, lines)
  return d!
}
const blankToNull = (o: Row) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, typeof v === 'string' && !v.trim() ? null : v]))

/** Locks the order first, then the delivery: the same order as every other flow. */
async function lockDelivery(sql: Tx, id: number) {
  const { order_id } = await one(sql, sql`select order_id from deliveries where id = ${id}`)
  await lockOrder(sql, 'sale', order_id)
  return one(sql, sql`select * from deliveries where id = ${id} for no key update`)
}
async function changeDelivery(ctx: Ctx, id: number, b: z.output<typeof zDeliveryChange>) {
  const { sql } = ctx
  const d = await lockDelivery(sql, id)
  if (d.status === 'cancelled') fail('التسليم ملغى', 'The delivery is cancelled')
  const { lines, date, ...to } = b
  if (d.status === 'posted' && (lines || (date && date !== d.date))) fail('رُحّل صرف البضاعة؛ لا يتغير إلا العنوان والملاحظات. لتعديل الكميات اعكس الصرف أولاً', 'Goods issue is posted: only the address and notes can change. Reverse the goods issue to change quantities')
  if (lines) await saveDeliveryLines(sql, d, lines)
  const patch = { ...blankToNull(to), ...(date && { date }) }
  return Object.keys(patch).length ? (await sql`update deliveries set ${sql(patch)} where id = ${id} returning *`)[0]! : d
}
export async function postDelivery(ctx: Ctx, id: number, b: z.output<typeof zDeliveryChange>) {
  const { sql } = ctx
  if ((await lockDelivery(sql, id)).status !== 'open') fail('التسليم ليس مفتوحاً', 'The delivery is not open')
  const d = await changeDelivery(ctx, id, b), date = d.date // changes made on the screen are saved and posted together
  const lines = await sql`select * from delivery_lines where delivery_id = ${id} order by id`
  const s = await shipOrder(ctx, 'sale', d.order_id, { date, lines: lines.map((l) => ({ order_line_id: l.order_line_id, qty: String(l.qty), ...(l.picks?.length && { pick: l.picks }) })) }, undefined, d)
  return (await sql`update deliveries set status = 'posted', shipment_id = ${s.id} where id = ${id} returning *`)[0]!
}
/** Undoes a goods issue that is not invoiced yet: the same batches come back at the value they left with, and the delivery is open again. */
async function reverseDelivery(ctx: Ctx, id: number, date: string) {
  const { sql, user } = ctx
  const d = await lockDelivery(sql, id)
  if (d.status !== 'posted') fail('لم يُرحّل صرف البضاعة لهذا التسليم', 'Goods issue is not posted for this delivery')
  if (date < d.date) fail('تاريخ العكس قبل تاريخ الصرف', 'The reversal date is before the goods issue')
  const o = await lockOrder(sql, 'sale', d.order_id)
  const s = await one(sql, sql`select * from shipments where id = ${d.shipment_id}`)
  if ((await sql`select 1 from parcels where shipment_id = ${s.id} and status in ('shipped', 'delivered')`).length) fail('البضاعة مع الناقل أو وصلت؛ سجّل إعادة الطرود أولاً', 'The goods are with the carrier or delivered; record the parcels as returned first')
  const lines = await sql`select l.*, p.type, p.sku, p.track_lots, x.moved_qty, x.invoiced_qty from shipment_lines l join products p on p.id = l.product_id join order_lines x on x.id = l.order_line_id where l.shipment_id = ${s.id} order by l.product_id, l.id`
  const billed = lines.find((l) => D(l.moved_qty).minus(l.qty).lt(l.invoiced_qty))
  if (billed || o.status !== 'confirmed') fail(`${billed?.sku ?? o.number}: صدرت به فاتورة؛ استخدم المرتجع بدلاً من العكس`, `${billed?.sku ?? o.number} is already invoiced; use a return instead of a reversal`)
  const goods = lines.filter((l) => l.type !== 'service')
  await lockStock(ctx, goods.map((l) => l.product_id), [s.warehouse_id])
  const [r] = await sql`insert into shipments ${sql({ number: await nextNumber(sql, 'RDN', date), kind: 'reversal', reverses_id: s.id, order_id: o.id, warehouse_id: s.warehouse_id, date, created_by: user.id })} returning *`
  const gl: Line[] = [], source: [string, number] = ['shipment', r!.id]
  const lots = (await sql`select m.product_id, lm.lot_id, -sum(lm.qty) as qty from stock_moves m join lot_moves lm on lm.move_id = m.id where m.source_type = 'shipment' and m.source_id = ${s.id} group by 1, 2 order by 1, 2`).map((x) => ({ ...x, qty: D(x.qty) }) as Row)
  for (const l of lines) {
    if (l.type !== 'service') {
      let need = D(l.qty)
      const back: LotQty[] = []
      if (l.track_lots) for (const x of lots.filter((x) => x.product_id === l.product_id)) { const q = need.lt(x.qty) ? need : x.qty; if (q.gt(0)) { back.push({ lot_id: x.lot_id, qty: q.toString() }); x.qty = x.qty.minus(q); need = need.minus(q) } }
      await stockIn(ctx, { product: l.product_id, warehouse: s.warehouse_id, date, qty: l.qty, value: l.value, source, lots: back })
      gl.push({ account: inventoryAccount(l.type), amount: D(l.value) }, { account: 'cogs', amount: D(l.value).neg(), cc: o.cost_center_id, project: o.project_id })
    }
    await sql`insert into shipment_lines ${sql({ shipment_id: r!.id, order_line_id: l.order_line_id, product_id: l.product_id, qty: l.qty, value: l.value })}`
    await sql`update order_lines set moved_qty = moved_qty - ${l.qty}, moved_value = moved_value - ${l.value} where id = ${l.order_line_id}`
  }
  await post(ctx, { date, memo: `عكس تسليم ${s.number} — ${o.number}`, source, lines: gl })
  await sql`update deliveries set status = 'open', shipment_id = null where id = ${id}`
  return r!
}
const deliveriesView = (sql: Tx) => sql`select d.*, o.number as order_number, o.partner_id, p.name as partner, w.name as warehouse, u.name as creator, coalesce(d.ship_to, p.address) as address, coalesce(d.phone, p.phone) as to_phone, x.items, x.qty, k.tracking, k.delivery
  from deliveries d join orders o on o.id = d.order_id join partners p on p.id = o.partner_id join warehouses w on w.id = d.warehouse_id left join users u on u.id = d.created_by
  cross join lateral (select count(*)::int as items, sum(qty) as qty from delivery_lines where delivery_id = d.id) x
  left join lateral (select string_agg(tracking_no, ', ') as tracking, min(status) as delivery from parcels where shipment_id = d.shipment_id) k on true`
export function deliveryRoutes(app: FastifyInstance) {
  const tag = 'Deliveries', read = 'inventory:read', write = 'inventory:write'
  route(app, { method: 'GET', url: '/deliveries', perm: read, tag, summary: 'Outbound deliveries', query: zList }, ({ sql, query }) => list(sql, deliveriesView(sql), query, { search: ['number', 'partner', 'order_number', 'tracking'], filters: ['status', 'order_id', 'warehouse_id', 'delivery'] }))
  route(app, { method: 'GET', url: '/deliveries/:id', perm: read, tag, summary: 'Delivery with what can be delivered on it' }, async ({ sql, id }) => {
    const d = await one(sql, sql`select * from (${deliveriesView(sql)}) x where id = ${id}`)
    return { ...d, lines: await deliverable(sql, d.order_id, id), issues: await sql`select id, number, kind, date from shipments where order_id = ${d.order_id} and (id = ${d.shipment_id}::int or number = ${d.number} or number like ${`${d.number}/%`} or reverses_id in (select id from shipments where number = ${d.number} or number like ${`${d.number}/%`})) order by id` }
  })
  route(app, { method: 'POST', url: '/deliveries', perm: write, tag, summary: 'Create a delivery for a sales order; stock moves when it is posted', body: zDelivery }, (c) => createDelivery(c, c.body))
  route(app, { method: 'PUT', url: '/deliveries/:id', perm: write, tag, summary: 'Change quantities, batches, date or address', body: zDeliveryChange }, (c) => changeDelivery(c, c.id, c.body))
  route(app, { method: 'POST', url: '/deliveries/:id/post', perm: write, tag, summary: 'Post goods issue, with any last changes', body: zDeliveryChange }, (c) => postDelivery(c, c.id, c.body))
  route(app, { method: 'POST', url: '/deliveries/:id/cancel', perm: write, tag, summary: 'Cancel an open delivery' }, async ({ sql, id }) => {
    const d = await lockDelivery(sql, id)
    if (d.status !== 'open') fail('لا يُلغى إلا التسليم المفتوح', 'Only an open delivery can be cancelled')
    return (await sql`update deliveries set status = 'cancelled' where id = ${id} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/deliveries/:id/reverse', perm: write, tag, summary: 'Reverse a goods issue that is not invoiced', body: z.object({ date: zDate.default(today) }) }, (c) => reverseDelivery(c, c.id, c.body.date))
}

/** Batches of a product that an order moved in (+1) or out (−1), net of what already came back. */
const orderLots = (sql: Tx, order: number, product: number, sign: 1 | -1) => sql`select lm.lot_id, sum(lm.qty) * ${sign}::int as qty from lot_moves lm join stock_moves m on m.id = lm.move_id join shipments s on m.source_type = 'shipment' and s.id = m.source_id
  where s.order_id = ${order} and m.product_id = ${product} group by lm.lot_id having sum(lm.qty) * ${sign}::int > 0 order by lm.lot_id`

function pick(all: Row[], wanted: { order_line_id: number; qty: string }[] | undefined, open: (l: Row) => ReturnType<typeof D>): Row[] {
  if (!wanted) {
    const rest = all.filter((l) => open(l).gt(0)).map((l) => ({ ...l, take: open(l) }))
    return rest.length ? rest : fail('لا توجد كميات متبقية', 'Nothing left to process')
  }
  if (new Set(wanted.map((w) => w.order_line_id)).size !== wanted.length) fail('سطر مكرر', 'Duplicate line')
  return all.flatMap((l) => {
    const w = wanted.find((x) => x.order_line_id === l.id)
    if (!w) return []
    if (D(w.qty).gt(open(l))) fail(`الكمية ${D(w.qty)} تتجاوز المتبقي ${open(l)}`, `Quantity ${D(w.qty)} exceeds the open ${open(l)}`)
    const { price, damaged_qty, lots, pick, bins } = w as Row
    return [{ ...l, take: D(w.qty), newPrice: price, damaged_qty, lots, pick, bins }]
  }).concat(wanted.some((w) => !all.find((l) => l.id === w.order_line_id)) ? fail('سطر لا ينتمي للأمر', 'Line does not belong to this order') : [])
}

// ───────────── Invoices ─────────────
type InvLine = Row & { qty: Num; price: Num; net: string; tax: string }
async function insertInvoice(ctx: Ctx, side: Side, h: { kind: 'invoice' | 'credit'; origin: string; partner: Row; date: string; due_date?: string | null; external_ref?: string | null; currency: string; rate: string; order_id?: number; credited_id?: number; notes?: string | null }, lines: InvLine[]) {
  const { sql, user } = ctx
  const subtotal = sum(lines.map((l) => l.net)), tax_total = sum(lines.map((l) => l.tax))
  // convert per line so that the GL lines add up to the base total to the cent
  const base_net = sum(lines.map((l) => r2(D(l.net).times(h.rate)))), base_tax = sum(lines.map((l) => r2(D(l.tax).times(h.rate))))
  const due = h.due_date ?? addDays(h.date, h.partner.payment_days)
  if (due < h.date) fail('تاريخ الاستحقاق قبل تاريخ الفاتورة', 'Due date is before the invoice date')
  const [inv] = await sql`insert into invoices ${sql({
    number: await nextNumber(sql, h.kind === 'credit' ? cfg[side].credit : cfg[side].invoice, h.date), side, kind: h.kind, origin: h.origin, order_id: h.order_id ?? null, credited_id: h.credited_id ?? null,
    partner_id: h.partner.id, date: h.date, due_date: due, external_ref: h.external_ref ?? null, currency: h.currency, rate: h.rate,
    subtotal: subtotal.toFixed(2), tax_total: tax_total.toFixed(2), total: subtotal.plus(tax_total).toFixed(2),
    base_net: base_net.toFixed(2), base_tax: base_tax.toFixed(2), base_total: base_net.plus(base_tax).toFixed(2), notes: h.notes ?? null, created_by: user.id,
  })} returning *`
  await sql`insert into invoice_lines ${sql(lines.map((l) => ({
    invoice_id: inv!.id, order_line_id: l.order_line_id ?? null, product_id: l.product_id ?? null, description: l.description, account_id: l.account_id ?? null,
    cost_center_id: l.cost_center_id ?? null, project_id: l.project_id ?? null, qty: String(l.qty), price: String(l.price), discount: String(l.discount ?? 0), tax_rate: String(l.tax_rate), net: l.net, tax: l.tax,
  })))}`
  return inv!
}
const priced = (l: Row, qty: Num, price: Num): InvLine => {
  const net = lineNet(qty, price, l.discount ?? 0)
  return { ...l, qty: String(qty), price: String(price), net: net.toFixed(2), tax: r2(net.times(l.tax_rate).div(100)).toFixed(2) } as InvLine
}

export async function invoiceOrder(ctx: Ctx, side: Side, id: number, body: z.input<typeof zInvoice>) {
  const { sql, user } = ctx
  const b = zInvoice.parse(body)
  const o = await lockOrder(sql, side, id)
  if (!['confirmed', 'done'].includes(o.status)) fail('الأمر غير مؤكد', 'Order is not confirmed')
  const partner = await one(sql, sql`select * from partners where id = ${o.partner_id}`)
  if (side === 'purchase' && !b.external_ref) fail('رقم فاتورة المورد مطلوب', 'Supplier invoice number is required')
  const all = await sql`select l.*, p.type, p.name from order_lines l join products p on p.id = l.product_id where order_id = ${id} order by l.id`
  // three-way match: only quantities actually delivered/received can be invoiced
  const picked = pick(all, b.lines, (l) => D(l.moved_qty).minus(l.invoiced_qty))
  const gl: Line[] = [], lines: InvLine[] = []
  for (const l of picked) {
    const price = l.newPrice ?? l.price
    if (!D(price).eq(l.price)) {
      if (side === 'sale') fail('السعر يحدده أمر البيع', 'Price is fixed by the sales order')
      const tolerance = D(await setting(sql, 'price_tolerance_pct'))
      if (D(price).minus(l.price).abs().gt(D(l.price).times(tolerance).div(100)) && !can(user, 'purchase:approve'))
        fail(`فرق السعر يتجاوز التفاوت المسموح ${tolerance}% ويتطلب صلاحية الاعتماد`, `Price difference exceeds the ${tolerance}% tolerance and needs approval permission`, 403)
    }
    const il = priced({ order_line_id: l.id, product_id: l.product_id, description: l.description ?? l.name, discount: l.discount, tax_rate: l.tax_rate, cost_center_id: o.cost_center_id, project_id: o.project_id }, l.take, price)
    if (l.take.eq(l.qty) && D(price).eq(l.price)) { il.net = l.net; il.tax = l.tax } // the invoice repeats what the order said, to the cent
    lines.push(il)
    const net = r2(D(il.net).times(o.rate))
    const dims = { cc: o.cost_center_id, project: o.project_id }
    let relief = D(0)
    if (side === 'sale') gl.push({ account: l.type === 'service' ? 'revenue_services' : 'revenue_goods', amount: net.neg(), ...dims })
    else {
      relief = prorate(D(l.moved_value).minus(l.relieved_value), l.take, D(l.moved_qty).minus(l.invoiced_qty))
      gl.push({ account: 'grni', amount: relief, partner: o.partner_id }, { account: 'price_variance', amount: net.minus(relief), ...dims })
    }
    await sql`update order_lines set invoiced_qty = invoiced_qty + ${l.take.toString()}, relieved_value = relieved_value + ${relief.toFixed(2)} where id = ${l.id}`
  }
  const inv = await insertInvoice(ctx, side, { kind: 'invoice', origin: 'order', partner, date: b.date, due_date: b.due_date, external_ref: b.external_ref, currency: o.currency, rate: o.rate, order_id: id, notes: b.notes }, lines)
  await postInvoice(ctx, inv, gl)
  await refreshOrder(sql, id)
  return inv
}

async function postInvoice(ctx: Ctx, inv: Row, gl: Line[]) {
  const c = cfg[inv.side as Side]
  const s = c.sign * (inv.kind === 'credit' ? -1 : 1)
  await post(ctx, {
    date: inv.date, memo: `${inv.kind === 'credit' ? 'إشعار' : 'فاتورة'} ${inv.number}${inv.external_ref ? ` (${inv.external_ref})` : ''}`, source: ['invoice', inv.id],
    lines: [{ account: c.control, amount: D(inv.base_total).times(s), partner: inv.partner_id }, { account: c.tax, amount: D(inv.base_tax).times(-s) }, ...gl],
  })
  if (inv.side === 'sale') await issueEInvoice(ctx, inv)
}

/** Invoice without an order: expenses, opening balances, asset purchases, project billing. */
export async function directInvoice(ctx: Ctx, side: Side, body: z.input<typeof zDirect>, origin: 'direct' | 'asset' | 'project' = 'direct') {
  const { sql } = ctx
  const b = zDirect.parse(body)
  const partner = await partnerFor(sql, side, b.partner_id)
  if (origin === 'direct') await assertFreeAccounts(sql, b.lines.map((l) => l.account_id), false)
  const currency = b.currency ?? partner.currency
  const rate = await fxRate(sql, currency, b.rate)
  const lines: InvLine[] = []
  for (const l of b.lines) lines.push(priced({ ...l, tax_rate: await taxRate(sql, l.tax_id) }, l.qty, l.price))
  const inv = await insertInvoice(ctx, side, { kind: 'invoice', origin, partner, date: b.date, due_date: b.due_date, external_ref: b.external_ref, currency, rate, notes: b.notes }, lines)
  await postInvoice(ctx, inv, lines.map((l) => ({ account: l.account_id, amount: r2(D(l.net).times(rate)).times(-cfg[side].sign), cc: l.cost_center_id, project: l.project_id, memo: l.description })))
  return inv
}

/** Return against an invoice: goods move back, a credit note is raised and applied to what is still open. */
export async function returnInvoice(ctx: Ctx, side: Side, id: number, b: z.output<typeof zReturn>) {
  const { sql, user } = ctx
  const c = cfg[side]
  const src = await one(sql, sql`select * from invoices where id = ${id} and side = ${side} and kind = 'invoice'`)
  if (src.origin === 'asset') fail('استخدم استبعاد الأصل بدلاً من المرتجع', 'Dispose of the asset instead of returning it')
  if (b.date < src.date) fail('تاريخ المرتجع قبل تاريخ الفاتورة', 'Return date is before the invoice date')
  // lock order first, then invoice: same order as every other flow
  const order = src.order_id ? await lockOrder(sql, side, src.order_id) : null
  await sql`select 1 from invoices where id = ${id} for no key update`
  const partner = await one(sql, sql`select * from partners where id = ${src.partner_id}`)
  const all = await sql`select l.*, p.type, p.sku, p.track_lots, p.track_serials from invoice_lines l left join products p on p.id = l.product_id where invoice_id = ${id} order by l.product_id, l.id`
  if (new Set(b.lines.map((l) => l.invoice_line_id)).size !== b.lines.length) fail('سطر مكرر', 'Duplicate line')
  const stocked = b.lines.map((w) => all.find((l) => l.id === w.invoice_line_id)).filter((l) => l?.product_id && l.type !== 'service')
  let ship: Row | undefined
  if (stocked.length) {
    const [truck] = await sql`select source_id from warehouses where id = ${order!.warehouse_id} and kind = 'van'` // sold from a truck: comes back to its warehouse
    const home = truck?.source_id ?? order!.warehouse_id, site = b.blocked ? await blockedSite(sql, home) : home
    await lockStock(ctx, stocked.map((l) => l!.product_id), [site])
    ship = (await sql`insert into shipments ${sql({ number: await nextNumber(sql, c.back, b.date), kind: c.ret, order_id: order!.id, warehouse_id: site, date: b.date, created_by: user.id })} returning *`)[0]
  }
  const lines: InvLine[] = [], gl: Line[] = [], stockGl: Line[] = []
  for (const l of all) {
    const w = b.lines.find((x) => x.invoice_line_id === l.id)
    if (!w) continue
    const open = D(l.qty).minus(l.returned_qty)
    if (D(w.qty).gt(open)) fail(`الكمية المرتجعة تتجاوز المتاح ${open}`, `Return quantity exceeds the returnable ${open}`)
    const net = prorate(D(l.net).minus(l.returned_net), w.qty, open), tax = prorate(D(l.tax).minus(l.returned_tax), w.qty, open)
    await sql`update invoice_lines set returned_qty = returned_qty + ${w.qty}, returned_net = returned_net + ${net.toFixed(2)}, returned_tax = returned_tax + ${tax.toFixed(2)} where id = ${l.id}`
    lines.push({ ...l, qty: w.qty, price: l.price, net: net.toFixed(2), tax: tax.toFixed(2) })
    const base = r2(net.times(src.rate))
    const dims = { cc: l.cost_center_id, project: l.project_id }
    if (l.account_id) gl.push({ account: l.account_id, amount: base.times(c.sign), ...dims })
    else if (side === 'sale') gl.push({ account: 'sales_returns', amount: base, ...dims })
    else gl.push({ account: l.type === 'service' ? 'service_expense' : 'price_variance', amount: base.neg(), ...dims })
    if (!l.order_line_id) continue
    const [ol] = await sql`select * from order_lines where id = ${l.order_line_id}`
    let value = D(0)
    // batches this order moved and that have not come back yet
    const moved = ship && l.track_lots ? await orderLots(sql, order!.id, l.product_id, side === 'sale' ? -1 : 1) : []
    const named = l.track_lots && w.lots?.length ? await lotsByCode(sql, l.product_id, w.lots) : null
    for (const x of named ?? []) if (D(moved.find((y) => y.lot_id === x.lot_id)?.qty).lt(x.qty)) fail(`${l.sku}: تشغيلة أو رقم تسلسلي لم يخرج في هذا الأمر`, `${l.sku}: a batch or serial number that this order did not move`)
    if (named && !sum(named.map((x) => x.qty)).eq(w.qty)) fail(`${l.sku}: مجموع التشغيلات لا يساوي الكمية`, `${l.sku}: batches do not add up to the quantity`)
    if (l.track_serials && !named && !sum(moved.map((x) => x.qty)).eq(w.qty)) fail(`${l.sku}: حدّد الأرقام التسلسلية المرتجعة`, `${l.sku}: say which serial numbers come back`)
    if (ship && l.type !== 'service') {
      const move = { product: l.product_id, warehouse: ship.warehouse_id, date: b.date, qty: w.qty, source: ['shipment', ship.id] as [string, number] }
      if (side === 'sale') {
        // comes back at the cost it left with
        value = prorate(D(ol!.moved_value).minus(ol!.returned_value), w.qty, D(ol!.moved_qty).minus(ol!.returned_qty))
        // tracked goods return into the very batches they were delivered from
        const lots = l.track_lots ? named ?? takeLots(moved, w.qty) ?? [{ lot_id: (await lotFor(sql, l.product_id, ship.number)).id, qty: w.qty }] : []
        await stockIn(ctx, { ...move, value, lots })
        stockGl.push({ account: inventoryAccount(l.type), amount: value }, { account: 'cogs', amount: value.neg(), ...dims })
      } else {
        const lots = named ?? (l.track_serials ? takeLots(moved, w.qty) ?? undefined : undefined)
        value = (await issue(ctx, { ...move, prefer: moved.map((x) => x.lot_id as number), lots, expired: true })).value
        stockGl.push({ account: inventoryAccount(l.type), amount: value.neg() }, { account: 'price_variance', amount: value, ...dims })
      }
      await sql`insert into shipment_lines ${sql({ shipment_id: ship.id, order_line_id: ol!.id, product_id: l.product_id, qty: w.qty, value: value.toFixed(2) })}`
    }
    await sql`update order_lines set returned_qty = returned_qty + ${w.qty}, returned_value = returned_value + ${value.toFixed(2)} where id = ${ol!.id}`
  }
  if (lines.length !== b.lines.length) fail('سطر لا ينتمي للفاتورة', 'Line does not belong to this invoice')
  const cn = await insertInvoice(ctx, side, { kind: 'credit', origin: src.origin, partner, date: b.date, due_date: b.date, currency: src.currency, rate: src.rate, order_id: src.order_id, credited_id: id, notes: b.reason }, lines)
  await postInvoice(ctx, cn, gl)
  if (ship) await post(ctx, { date: b.date, memo: `مرتجع ${ship.number} — ${src.number}`, source: ['shipment', ship.id], lines: stockGl })
  const amount = [D(cn.total), D(src.total).minus(src.settled)].reduce((a, x) => (x.lt(a) ? x : a))
  if (amount.gt(0)) {
    const invoice_base = await settle(sql, id, amount), credit_base = await settle(sql, cn.id, amount)
    await sql`insert into settlements ${sql({ invoice_id: id, credit_id: cn.id, amount: amount.toFixed(2), invoice_base: invoice_base.toFixed(2), credit_base: credit_base.toFixed(2) })}`
    const d = invoice_base.minus(credit_base).times(c.sign) // at most a rounding cent
    await post(ctx, { date: b.date, memo: `فرق تقريب ${cn.number}`, source: ['invoice', cn.id], lines: [{ account: c.control, amount: d.neg(), partner: partner.id }, { account: 'fx_difference', amount: d }] })
  }
  return cn
}

/** Marks part of an invoice as settled; returns the company-currency value it was carried at. */
export async function settle(sql: Tx, invoiceId: number, amount: Num) {
  const i = await one(sql, sql`select * from invoices where id = ${invoiceId} for no key update`)
  const open = D(i.total).minus(i.settled)
  if (D(amount).gt(open)) fail(`المبلغ يتجاوز المتبقي على ${i.number}: ${open}`, `Amount exceeds the open balance of ${i.number}: ${open}`)
  const base = prorate(D(i.base_total).minus(i.settled_base), amount, open)
  await sql`update invoices set settled = settled + ${String(amount)}, settled_base = settled_base + ${base.toFixed(2)} where id = ${invoiceId}`
  return base
}

// ───────────── Routes ─────────────
export function tradeRoutes(app: FastifyInstance) {
  for (const side of ['sale', 'purchase'] as const) {
    const { mod, path, tag } = cfg[side]
    const read = `${mod}:read`, write = `${mod}:write`, approve = `${mod}:approve`
    const orders = (sql: Tx) => sql`select o.*, p.name as partner, u.name as creator, r.number as requisition, w.name as warehouse, e.name as approver from orders o join warehouses w on w.id = o.warehouse_id left join users e on e.id = o.approved_by join partners p on p.id = o.partner_id left join requisitions r on r.id = o.requisition_id left join users u on u.id = o.created_by where o.side = ${side}`

    route(app, { method: 'GET', url: `/${path}/orders`, perm: read, tag, summary: 'List orders', query: zList }, ({ sql, query }) => list(sql, orders(sql), query, { search: ['number', 'partner', 'notes'], filters: ['status', 'partner_id', 'project_id'] }))
    route(app, { method: 'GET', url: `/${path}/orders/:id`, perm: read, tag, summary: 'Order with lines and document flow' }, async ({ sql, id }) => {
      const order = await one(sql, sql`select * from (${orders(sql)}) x where id = ${id}`)
      const [lines, shipments, invoices, payments, deliveries] = await Promise.all([
        sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom, p.type, p.track_lots, p.track_serials, p.shelf_life_days, coalesce(b.qty, 0) as on_hand, coalesce(a.qty, 0) as allocated,
          coalesce((select sum(x.qty) from delivery_lines x join deliveries d on d.id = x.delivery_id where x.order_line_id = l.id and d.status = 'open'), 0) as waiting from order_lines l join products p on p.id = l.product_id left join allocations a on a.order_line_id = l.id left join stock_balances b on b.product_id = l.product_id and b.warehouse_id = ${order.warehouse_id} where order_id = ${id} order by l.id`,
        sql`select s.*, (select sum(value) from shipment_lines where shipment_id = s.id) as value, (select sum(damaged_qty) from shipment_lines where shipment_id = s.id) as damaged,
          (select string_agg(distinct t.code, ', ') from stock_moves m join lot_moves lm on lm.move_id = m.id join lots t on t.id = lm.lot_id where m.source_type = 'shipment' and m.source_id = s.id) as lots from shipments s where order_id = ${id} order by id`,
        sql`select id, number, kind, date, due_date, total, settled, currency from invoices where order_id = ${id} order by id`,
        sql`select p.id, p.number, p.date, p.status, a.amount, p.currency, i.number as invoice from payment_allocations a join payments p on p.id = a.payment_id join invoices i on i.id = a.invoice_id where i.order_id = ${id} order by p.id`,
        sql`select id, number, date, status, shipment_id, (select sum(qty) from delivery_lines where delivery_id = d.id) as qty from deliveries d where order_id = ${id} order by id`,
      ])
      const entries = await sql`select e.id, e.number, e.date, e.memo, (select sum(debit) from journal_lines where entry_id = e.id) as total from journal_entries e
        where (source_type = 'shipment' and source_id = any(${shipments.map((s) => s.id)}::int[])) or (source_type = 'invoice' and source_id = any(${invoices.map((s) => s.id)}::int[])) or (source_type = 'payment' and source_id = any(${payments.map((s) => s.id)}::int[])) order by e.id`
      const partner_info = await one(sql, sql`select name, code, tax_number, address, phone, email from partners where id = ${order.partner_id}`)
      return { ...order, partner_info, lines, flow: { deliveries, shipments, invoices, payments, entries } }
    })
    route(app, { method: 'GET', url: `/${path}/price`, perm: read, tag, summary: 'Price that applies to a partner, quantity and date', query: z.object({ partner_id: zId, product_id: zId, qty: zQty.default('1'), currency: z.string().length(3).optional(), date: zDate.default(today) }) }, async ({ sql, query: q }) => {
      const partner = await one(sql, sql`select * from partners where id = ${q.partner_id}`), product = await one(sql, sql`select * from products where id = ${q.product_id}`), currency = q.currency ?? partner.currency
      return priceFor(sql, { side, partner, product, qty: q.qty, currency, rate: await fxRate(sql, currency), date: q.date })
    })
    route(app, { method: 'POST', url: `/${path}/orders`, perm: write, tag, summary: 'Create order', body: zOrder }, (c) => saveOrder(c, side, c.body))
    route(app, { method: 'PUT', url: `/${path}/orders/:id`, perm: write, tag, summary: 'Change order: anything on a draft; quantities, dates and open lines after that', body: zOrder }, async (c) => {
      const o = await lockOrder(c.sql, side, c.id)
      return o.status === 'draft' ? saveOrder(c, side, c.body, c.id) : amendOrder(c, side, c.id, c.body)
    })
    route(app, { method: 'POST', url: `/${path}/orders/:id/confirm`, perm: write, tag, summary: 'Confirm (may require approval)' }, (c) => confirmOrder(c, side, c.id))
    route(app, { method: 'POST', url: `/${path}/orders/:id/approve`, perm: approve, tag, summary: 'Approve a pending order' }, async (c) => {
      const o = await lockOrder(c.sql, side, c.id)
      if (o.status !== 'pending') fail('الأمر لا ينتظر الاعتماد', 'Order is not awaiting approval')
      await fourEyes(c, o.created_by)
      if (o.changed_by) await fourEyes(c, o.changed_by)
      return (await c.sql`update orders set status = 'confirmed', approved_by = ${c.user.id} where id = ${c.id} returning *`)[0]
    })
    route(app, { method: 'POST', url: `/${path}/orders/:id/cancel`, perm: write, tag, summary: 'Cancel, or close the undelivered remainder' }, async ({ sql, id }) => {
      const o = await lockOrder(sql, side, id)
      if (!['draft', 'pending', 'confirmed'].includes(o.status)) fail('لا يمكن إلغاء هذا الأمر', 'This order cannot be cancelled')
      const [d] = await sql`select number from deliveries where order_id = ${id} and status = 'open'`
      if (d) fail(`على الأمر تسليم مفتوح ${d.number}؛ رحّله أو ألغه أولاً`, `Delivery ${d.number} is still open; post or cancel it first`)
      const [t] = await sql`select coalesce(sum(moved_qty), 0) as moved, coalesce(sum(moved_qty - invoiced_qty), 0) as uninvoiced from order_lines where order_id = ${id}`
      if (D(t!.uninvoiced).gt(0)) fail('توجد كميات منفذة غير مفوترة؛ أصدر الفاتورة أولاً', 'Some moved quantities are not invoiced yet; invoice them first')
      await releaseAllocations(sql, sql`a.order_line_id in (select id from order_lines where order_id = ${id})`)
      return (await sql`update orders set status = ${D(t!.moved).gt(0) ? 'done' : 'cancelled'} where id = ${id} returning *`)[0]
    })
    route(app, { method: 'POST', url: `/${path}/orders/:id/ship`, perm: 'inventory:write', tag, summary: side === 'sale' ? 'Deliver goods' : 'Receive goods', body: zMoveLines }, (c) => shipOrder(c, side, c.id, c.body))
    route(app, { method: 'POST', url: `/${path}/orders/:id/invoice`, perm: write, tag, summary: 'Invoice moved quantities', body: zInvoice }, (c) => invoiceOrder(c, side, c.id, c.body))

    const invoices = (sql: Tx) => sql`select i.*, p.name as partner, i.total - i.settled as open, o.number as order_number,
      case when i.settled = i.total then 'paid' when i.due_date < ${today()} then 'overdue' when i.settled > 0 then 'partial' else 'open' end as status
      from invoices i join partners p on p.id = i.partner_id left join orders o on o.id = i.order_id where i.side = ${side}`
    route(app, { method: 'GET', url: `/${path}/invoices`, perm: read, tag, summary: 'List invoices and credit notes', query: zList }, ({ sql, query }) => list(sql, invoices(sql), query, { search: ['number', 'partner', 'external_ref', 'order_number'], filters: ['status', 'partner_id', 'kind', 'currency'] }))
    route(app, { method: 'GET', url: `/${path}/invoices/:id`, perm: read, tag, summary: 'Invoice details' }, async ({ sql, id }) => {
      const inv = await one(sql, sql`select * from (${invoices(sql)}) x where id = ${id}`)
      const partner = await one(sql, sql`select name, tax_number, address, phone, email from partners where id = ${inv.partner_id}`)
      return {
        ...inv, partner_info: partner,
        lines: await sql`select l.*, p.sku, p.track_lots, p.track_serials, a.code as account_code from invoice_lines l left join products p on p.id = l.product_id left join accounts a on a.id = l.account_id where invoice_id = ${id} order by l.id`,
        einvoice: (await sql`select icv, uuid, hash, qr from einvoices where invoice_id = ${id}`)[0] ?? null,
        qr: side === 'sale' ? await invoiceQr(sql, inv) : null,
        payments: await sql`select p.number, a.date, p.status, a.amount from payment_allocations a join payments p on p.id = a.payment_id where a.invoice_id = ${id} order by p.id`,
      }
    })
    route(app, { method: 'POST', url: `/${path}/invoices`, perm: write, tag, summary: 'Direct invoice (no order)', body: zDirect }, (c) => directInvoice(c, side, c.body))
    route(app, { method: 'PUT', url: `/${path}/invoices/:id`, perm: 'finance:write', tag, summary: 'Change what is not posted: due date, notes and, on bills, the supplier number', body: z.object({ due_date: zDate, notes: z.string().max(2000).nullish(), external_ref: z.string().trim().min(1).max(100).nullish() }) }, async ({ sql, id, body: b }) => {
      const i = await one(sql, sql`select * from invoices where id = ${id} and side = ${side} for no key update`), notes = b.notes || null
      if (b.due_date < i.date) fail('تاريخ الاستحقاق قبل تاريخ الفاتورة', 'Due date is before the invoice date')
      if (notes !== i.notes && (await sql`select 1 from einvoices where invoice_id = ${id}`).length) fail('الملاحظات جزء من الفاتورة الإلكترونية الصادرة ولا تتغير', 'The notes are part of the issued e-invoice and cannot change')
      if (side === 'purchase' && i.kind === 'invoice' && b.external_ref === null) fail('رقم فاتورة المورد مطلوب', 'Supplier invoice number is required')
      return (await sql`update invoices set ${sql({ due_date: b.due_date, notes, external_ref: b.external_ref === undefined ? i.external_ref : b.external_ref })} where id = ${id} returning *`)[0]
    })
    route(app, { method: 'POST', url: `/${path}/invoices/:id/return`, perm: write, tag, summary: 'Return goods and raise a credit note', body: zReturn }, (c) => { need(c.user, 'inventory:write'); return returnInvoice(c, side, c.id, c.body) })
  }
}
