import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { AppError, D, can, fail, list, need, one, route, today, zDate, zId, zList, zPrice, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { stockDoc, zDoc } from './inventory.ts'
import { completeProduction, issueMaterials } from './manufacturing.ts'
import { PURPOSES, goodsIssue, issueReservation, reservationLines, returnIssue, zFromReservation, zGiveBack, zGoodsIssue } from './reservations.ts'
import { receiveTransfer, shipTransfer, zReceive } from './supply.ts'
import { postDelivery, returnInvoice, shipOrder, zCode, zDeliveryChange, zMoveLines, zReturn } from './trade.ts'

/**
 * One screen for every goods movement: what happens (action) and which document it belongs to (reference).
 * Nothing is posted here; each pair hands over to the module that owns the document, in the same transaction.
 */
export const PAIRS: Record<string, readonly string[]> = {
  receipt: ['purchase', 'production', 'transfer', 'other'],
  issue: ['reservation', 'delivery', 'sale', 'production', 'transfer', 'other'],
  transfer: ['reservation', 'other'],
  block: ['other'], release: ['other'], scrap: ['other'],
  return: ['supplier', 'customer', 'issue'],
}
const zLot = z.object({ code: z.string().trim().min(1).max(60), qty: zPrice, expiry_date: zDate.nullish(), damaged: zPrice.default('0'), lost: zPrice.default('0') })
const zLine = z.object({ line_id: zId.nullish(), product_id: zId.nullish(), qty: zPrice.default('0'), damaged_qty: zPrice.default('0'), lost_qty: zPrice.default('0'), unit_cost: zPrice.nullish(), final: z.boolean().default(false), lots: z.array(zLot).max(1000).default([]) })
const zMovement = z.object({
  action: z.enum(['receipt', 'issue', 'transfer', 'block', 'release', 'scrap', 'return']), ref: z.string().max(20).default('other'), id: zId.nullish(), check: z.boolean().default(false), date: zDate.default(today),
  warehouse_id: zId.nullish(), to_warehouse_id: zId.nullish(), purpose: z.enum(PURPOSES).nullish(), cost_center_id: zId.nullish(), project_id: zId.nullish(), production_id: zId.nullish(), work_order_id: zId.nullish(), account_id: zId.nullish(),
  recipient: z.string().max(200).nullish(), note: z.string().max(500).nullish(), delivery_note: z.string().max(100).nullish(), opening: z.boolean().default(false), blocked: z.boolean().default(false),
  lines: z.array(zLine).min(1).max(500),
})
type Movement = z.output<typeof zMovement>
type Posted = { source: string; id: number; number: string }

const codes = (l: Movement['lines'][number]) => { const c = l.lots.filter((x) => D(x.qty).gt(0)).map((x) => ({ code: x.code, qty: x.qty })); return c.length ? z.array(zCode).parse(c) : undefined }

async function move(c: Ctx, b: Movement): Promise<Posted> {
  const { sql } = c, { date } = b
  if (!PAIRS[b.action]!.includes(b.ref)) fail('هذه العملية لا تُجرى على هذا المستند', 'This action is not possible for this document')
  const lines = b.lines.filter((l) => D(l.qty).gt(0) || D(l.damaged_qty).gt(0) || D(l.lost_qty).gt(0))
  if (!lines.length) fail('أدخل كمية لسطر واحد على الأقل', 'Enter a quantity for at least one line')
  const id = b.ref === 'other' ? 0 : b.id ?? fail('اختر المستند المرجعي', 'Choose the reference document')
  const shipment = (s: Row): Posted => ({ source: 'shipment', id: s.id, number: s.number }), stock = (d: Row): Posted => ({ source: 'inventory', id: d.id, number: d.number })
  const of = (l: Movement['lines'][number]) => l.line_id ?? fail('سطر لا ينتمي للمستند', 'Line does not belong to this document')
  const document = (kind: 'adjustment' | 'opening' | 'transfer' | 'damage' | 'restore' | 'scrap') => stockDoc(c, zDoc.parse({
    kind, date, warehouse_id: b.warehouse_id ?? fail('اختر المستودع', 'Choose the warehouse'), to_warehouse_id: kind === 'transfer' ? b.to_warehouse_id : null, reason: b.note,
    // a stock document names one batch per line
    lines: lines.flatMap((l) => (l.lots.length ? l.lots.map((x) => ({ product_id: l.product_id, qty: x.qty, unit_cost: l.unit_cost, lot: x.code, expiry_date: x.expiry_date })) : [{ product_id: l.product_id, qty: l.qty, unit_cost: l.unit_cost }])),
  })).then(stock)
  switch (`${b.action}/${b.ref}`) {
    case 'receipt/purchase': return shipment(await shipOrder(c, 'purchase', id, zMoveLines.parse({ date, delivery_note: b.delivery_note, lines: lines.map((l) => ({ order_line_id: of(l), qty: l.qty, damaged_qty: l.damaged_qty, ...(l.lots.length && { lots: l.lots }) })) }) as any))
    case 'receipt/production': { need(c.user, 'manufacturing:write'); const m = await completeProduction(c, id, { date, qty: lines[0]!.qty, serials: lines[0]!.lots.map((x) => x.code) }); return { source: 'production', id, number: m!.number } }
    case 'receipt/transfer': {
      const part = (l: Movement['lines'][number], k: 'qty' | 'damaged' | 'lost') => { const x = l.lots.map((y) => ({ code: y.code, qty: k === 'qty' ? D(y.qty).minus(y.damaged).minus(y.lost).toString() : y[k] })).filter((y) => D(y.qty).gt(0)); return x.length ? x : undefined }
      const t = await receiveTransfer(c, id, zReceive.parse({ date, lines: lines.map((l) => ({ line_id: of(l), qty: D(l.qty).minus(l.damaged_qty).toString(), damaged_qty: l.damaged_qty, lost_qty: l.lost_qty, codes: { good: part(l, 'qty'), damaged: part(l, 'damaged'), lost: part(l, 'lost') } })) }))
      return { source: 'transfer', id, number: t.number }
    }
    case 'receipt/other': return document(b.opening ? 'opening' : 'adjustment')
    case 'issue/reservation': case 'transfer/reservation': return stock(await issueReservation(c, id, zFromReservation.parse({ date, reason: b.note, lines: lines.map((l) => ({ reservation_line_id: of(l), qty: l.qty, final: l.final, pick: codes(l) })) })))
    case 'issue/delivery': {
      const d = await postDelivery(c, id, zDeliveryChange.parse({ date, lines: lines.map((l) => ({ order_line_id: of(l), qty: l.qty, picks: codes(l) })) }))
      return { source: 'shipment', id: d.shipment_id, number: d.number }
    }
    case 'issue/sale': return shipment(await shipOrder(c, 'sale', id, zMoveLines.parse({ date, delivery_note: b.delivery_note, lines: lines.map((l) => ({ order_line_id: of(l), qty: l.qty, pick: codes(l) })) }) as any))
    case 'issue/production': {
      need(c.user, 'manufacturing:write')
      const parts = await sql`select id, product_id, qty from production_components where production_id = ${id}`
      if (parts.length !== lines.length || lines.some((l) => { const p = parts.find((x) => x.id === l.line_id); return !p || !D(p.qty).eq(l.qty) })) fail('مواد القائمة تُصرف كاملة مرة واحدة؛ للزيادة احجز مواد إضافية للأمر', 'The materials of the order are issued completely in one step; reserve extra material for more')
      const m = await issueMaterials(c, id, { date, picks: lines.flatMap((l) => (codes(l) ?? []).map((x) => ({ ...x, product_id: parts.find((p) => p.id === l.line_id)!.product_id as number }))) })
      return { source: 'production', id, number: m!.number }
    }
    case 'issue/transfer': { const t = await shipTransfer(c, id, { date, lines: lines.map((l) => ({ line_id: of(l), qty: l.qty, pick: codes(l) })) }); return { source: 'transfer', id, number: t.number } }
    case 'issue/other': return stock(await goodsIssue(c, zGoodsIssue.parse({ ...b, reason: b.note, lines: lines.map((l) => ({ product_id: l.product_id, qty: l.qty, pick: codes(l) })) })))
    case 'transfer/other': return document('transfer')
    case 'block/other': return document('damage')
    case 'release/other': return document('restore')
    case 'scrap/other': return document('scrap')
    case 'return/supplier': case 'return/customer': {
      const side = b.ref === 'customer' ? 'sale' : 'purchase'
      need(c.user, side === 'sale' ? 'sales:write' : 'purchase:write')
      const [last] = await sql`select coalesce(max(id), 0) as id from shipments`
      const note = await returnInvoice(c, side, id, zReturn.parse({ date, reason: b.note, blocked: b.blocked, lines: lines.map((l) => ({ invoice_line_id: of(l), qty: l.qty, lots: codes(l) })) }))
      const [s] = await sql`select * from shipments where id > ${last!.id} and kind in ('sale_return', 'purchase_return') and created_by = ${c.user.id} order by id desc limit 1`
      return s ? shipment(s) : { source: 'invoice', id: (note as Row).id, number: (note as Row).number }
    }
    default: return stock(await returnIssue(c, id, zGiveBack.parse({ date, reason: b.note, lines: lines.map((l) => ({ line_id: of(l), qty: l.qty, pick: codes(l) })) })))
  }
}

const movesOf = (sql: Tx, source: string, id: number, after = 0) => sql`select m.id, m.date, m.qty, m.value, m.product_id, p.sku, p.name as product, p.name_en as product_en, p.uom, w.name as warehouse, w.kind as site_kind, (select string_agg(l.code || coalesce(' (' || l.expiry_date || ')', ''), ', ') from lot_moves x join lots l on l.id = x.lot_id where x.move_id = m.id) as lots, sp.bin,
  u.name as creator, m.created_at from stock_moves m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id left join site_products sp on sp.product_id = m.product_id and sp.warehouse_id = m.warehouse_id left join users u on u.id = m.created_by
  where m.source_type = ${source} and m.source_id = ${id} and m.id > ${after} order by m.id`
const entriesOf = (sql: Tx, source: string, id: number, after = 0) => sql`select e.id, e.number, e.date, a.code, a.name, a.name_en, l.debit, l.credit, c.name as cost_center, j.name as project from journal_entries e join journal_lines l on l.entry_id = e.id join accounts a on a.id = l.account_id
  left join cost_centers c on c.id = l.cost_center_id left join projects j on j.id = l.project_id where e.source_type = ${source} and e.source_id = ${id} and e.id > ${after} order by e.id, l.id`

/** Posts, and says exactly what it did. With `check` everything is undone again: a rehearsal with the real rules. */
async function run(c: Ctx, b: Movement) {
  const { sql } = c, before = (await sql`select (select coalesce(max(id), 0) from stock_moves) as moves, (select coalesce(max(id), 0) from journal_entries) as entries`)[0]!
  if (b.check) await sql`savepoint rehearsal`
  let out: Row
  try {
    const doc = await move(c, b)
    if (b.check) await sql`set constraints all immediate`
    const sees = can(c.user, 'finance:read')
    out = { ok: true, checked: b.check, doc, moves: await movesOf(sql, doc.source, doc.id, before.moves), entries: sees ? await entriesOf(sql, doc.source, doc.id, before.entries) : [] }
    if (b.check) out.doc = { ...doc, number: null }
  } catch (e) {
    if (!b.check || !(e instanceof AppError)) throw e
    out = { ok: false, checked: true, error: { ar: e.ar, en: e.message } }
  }
  if (b.check) await sql`rollback to savepoint rehearsal`
  return out
}

// ── What a reference document still has to move ──
const line = (r: Row) => ({ on_hand: null, bin: null, allocated: '0', lots: null, ...r })
const place = (sql: Tx, site: any) => sql`coalesce((select qty from stock_balances where product_id = p.id and warehouse_id = ${site}), 0) as on_hand, (select bin from site_products where product_id = p.id and warehouse_id = ${site}) as bin`
const head = (sql: Tx, ref: string, action: string, like: string | null, id: number | null, user: Ctx['user']) => {
  const hit = (n: any, more: any = sql``) => (id ? sql`d.id = ${id}` : sql`(concat_ws(' ', ${n}, ${more}) ilike ${like ?? '%'})`)
  switch (ref) {
    case 'purchase': return sql`select d.id, d.number, d.date, d.expected_date as due, p.name as party, d.warehouse_id, w.name as warehouse, d.status, null::text as note from orders d join partners p on p.id = d.partner_id join warehouses w on w.id = d.warehouse_id where d.side = 'purchase' and d.status = 'confirmed' and exists (select 1 from order_lines where order_id = d.id and moved_qty < qty) and ${hit(sql`d.number`, sql`p.name`)}`
    case 'sale': return sql`select d.id, d.number, d.date, d.expected_date as due, p.name as party, d.warehouse_id, w.name as warehouse, d.status, null::text as note from orders d join partners p on p.id = d.partner_id join warehouses w on w.id = d.warehouse_id where d.side = 'sale' and d.status = 'confirmed' and exists (select 1 from order_lines where order_id = d.id and moved_qty < qty) and ${hit(sql`d.number`, sql`p.name`)}`
    case 'delivery': return sql`select d.id, d.number, d.date, null::date as due, p.name as party, d.warehouse_id, w.name as warehouse, d.status, o.number as note from deliveries d join orders o on o.id = d.order_id join partners p on p.id = o.partner_id join warehouses w on w.id = d.warehouse_id where d.status = 'open' and ${hit(sql`d.number`, sql`o.number, p.name`)}`
    case 'production': return sql`select d.id, d.number, d.date, d.due_date as due, x.name as party, d.warehouse_id, w.name as warehouse, d.status, null::text as note from production_orders d join products x on x.id = d.product_id join warehouses w on w.id = d.warehouse_id where d.status = ${action === 'issue' ? 'draft' : 'issued'} and ${hit(sql`d.number`, sql`x.sku, x.name`)}`
    case 'transfer': return sql`select d.id, d.number, d.date, d.expected_date as due, ${action === 'issue' ? sql`t.name` : sql`f.name`} as party, ${action === 'issue' ? sql`d.from_id` : sql`d.to_id`} as warehouse_id, ${action === 'issue' ? sql`f.name` : sql`t.name`} as warehouse, d.status, d.notes as note from transfers d join warehouses f on f.id = d.from_id join warehouses t on t.id = d.to_id
      where d.status = 'confirmed' and exists (select 1 from transfer_lines where transfer_id = d.id and ${action === 'issue' ? sql`shipped_qty < qty` : sql`received_qty + damaged_qty + lost_qty < shipped_qty`}) and ${hit(sql`d.number`, sql`f.name, t.name`)}`
    case 'reservation': return sql`select d.id, d.number, d.date, d.need_date as due, coalesce(d.recipient, c.name, j.name, m.number, o.number, t.name) as party, d.warehouse_id, w.name as warehouse, d.status, d.notes as note, d.purpose from reservations d join warehouses w on w.id = d.warehouse_id left join warehouses t on t.id = d.to_warehouse_id left join cost_centers c on c.id = d.cost_center_id left join projects j on j.id = d.project_id
      left join production_orders m on m.id = d.production_id left join work_orders o on o.id = d.work_order_id where d.status = 'open' and (d.purpose = 'transfer') = ${action === 'transfer'} and ${hit(sql`d.number`, sql`d.recipient, c.name, j.name, m.number, o.number, t.name`)}`
    case 'supplier': case 'customer': {
      need(user, ref === 'customer' ? 'sales:read' : 'purchase:read')
      return sql`select d.id, d.number, d.date, d.due_date as due, p.name as party, o.warehouse_id, w.name as warehouse, 'posted' as status, d.external_ref as note from invoices d join partners p on p.id = d.partner_id join orders o on o.id = d.order_id join warehouses w on w.id = o.warehouse_id where d.side = ${ref === 'customer' ? 'sale' : 'purchase'} and d.kind = 'invoice'
        and exists (select 1 from invoice_lines l join products x on x.id = l.product_id where l.invoice_id = d.id and x.type <> 'service' and l.returned_qty < l.qty) and ${hit(sql`d.number`, sql`d.external_ref, p.name`)}`
    }
    default: return sql`select d.id, d.number, d.date, null::date as due, coalesce(d.recipient, c.name, j.name, m.number, o.number, t.name) as party, d.warehouse_id, w.name as warehouse, 'posted' as status, d.reason as note from inventory_docs d join warehouses w on w.id = d.warehouse_id left join warehouses t on t.id = d.to_warehouse_id left join cost_centers c on c.id = d.cost_center_id left join projects j on j.id = d.project_id
      left join production_orders m on m.id = d.production_id left join work_orders o on o.id = d.work_order_id where d.kind in ('issue', 'transfer') and exists (select 1 from inventory_doc_lines where doc_id = d.id and returned_qty < qty) and ${hit(sql`d.number`, sql`d.recipient, d.reason, c.name, j.name, m.number, o.number`)}`
  }
}
async function linesOf(sql: Tx, ref: string, action: string, d: Row): Promise<readonly Row[]> {
  const site = d.warehouse_id, id = d.id, item = sql`p.id as product_id, p.sku, p.name as product, p.name_en as product_en, p.uom, p.type, p.track_lots, p.track_serials, p.shelf_life_days, p.barcode`
  switch (ref) {
    case 'purchase': case 'sale': return sql`select l.id as line_id, ${item}, l.qty as ordered, l.moved_qty as done, l.qty - l.moved_qty - coalesce((select sum(x.qty) from delivery_lines x join deliveries dv on dv.id = x.delivery_id where x.order_line_id = l.id and dv.status = 'open'), 0) as open, coalesce(a.qty, 0) as allocated, ${place(sql, site)}
      from order_lines l join products p on p.id = l.product_id left join allocations a on a.order_line_id = l.id where order_id = ${id} and l.moved_qty < l.qty order by l.id`
    case 'delivery': return sql`select l.order_line_id as line_id, ${item}, l.qty as ordered, 0 as done, l.qty as open, coalesce(a.qty, 0) as allocated, l.picks, ${place(sql, site)} from delivery_lines l join order_lines o on o.id = l.order_line_id join products p on p.id = o.product_id left join allocations a on a.order_line_id = o.id where l.delivery_id = ${id} order by l.id`
    case 'production': return action === 'issue'
      ? sql`select l.id as line_id, ${item}, l.qty as ordered, 0 as done, l.qty as open, ${place(sql, site)} from production_components l join products p on p.id = l.product_id where production_id = ${id} order by l.id`
      : sql`select m.id as line_id, ${item}, m.qty as ordered, m.produced_qty as done, m.qty as open, ${place(sql, site)} from production_orders m join products p on p.id = m.product_id where m.id = ${id}`
    case 'transfer': return sql`select l.id as line_id, ${item}, l.qty as ordered, ${action === 'issue' ? sql`l.shipped_qty as done, l.qty - l.shipped_qty as open` : sql`l.received_qty as done, l.shipped_qty - l.received_qty - l.damaged_qty - l.lost_qty as open`}, coalesce(a.qty, 0) as allocated,
      (select jsonb_agg(jsonb_build_object('code', t.code, 'qty', x.qty, 'expiry_date', t.expiry_date) order by t.expiry_date nulls last, t.id) from transfer_lots x join lots t on t.id = x.lot_id where x.line_id = l.id and x.qty > 0) as road, ${place(sql, site)}
      from transfer_lines l join products p on p.id = l.product_id left join allocations a on a.transfer_line_id = l.id where transfer_id = ${id} and ${action === 'issue' ? sql`l.shipped_qty < l.qty` : sql`l.received_qty + l.damaged_qty + l.lost_qty < l.shipped_qty`} order by l.id`
    case 'reservation': return (await reservationLines(sql, id)).filter((l) => D(l.open).gt(0)).map((l) => ({ ...l, line_id: l.id, ordered: l.qty, done: l.issued_qty }))
    case 'supplier': case 'customer': return sql`select l.id as line_id, ${item}, l.qty as ordered, l.returned_qty as done, l.qty - l.returned_qty as open, ${place(sql, site)} from invoice_lines l join products p on p.id = l.product_id where l.invoice_id = ${id} and p.type <> 'service' and l.returned_qty < l.qty order by l.id`
    default: return sql`select l.id as line_id, ${item}, l.qty as ordered, l.returned_qty as done, l.qty - l.returned_qty as open, ${place(sql, site)} from inventory_doc_lines l join products p on p.id = l.product_id where l.doc_id = ${id} and l.returned_qty < l.qty order by l.id`
  }
}
const zRef = z.object({ action: z.string().max(20), ref: z.string().max(20) })
const pair = (q: z.output<typeof zRef>) => { if (!PAIRS[q.action]?.includes(q.ref) || q.ref === 'other') fail('هذه العملية لا تُجرى على هذا المستند', 'This action is not possible for this document') }

// ── The document a movement left behind ──
const HEADS: Record<string, (sql: Tx) => any> = {
  shipment: (sql) => sql`select s.id, s.number, s.date, s.kind, w.name as warehouse, null::text as to_warehouse, p.name as party, o.number as reference, s.delivery_note as note, u.name as creator, o.side || '/' || o.id as origin from shipments s join orders o on o.id = s.order_id join partners p on p.id = o.partner_id join warehouses w on w.id = s.warehouse_id left join users u on u.id = s.created_by`,
  inventory: (sql) => sql`select d.id, d.number, d.date, d.kind, w.name as warehouse, t.name as to_warehouse, coalesce(d.recipient, c.name, j.name, m.number, o.number) as party, coalesce(r.number, b.number) as reference, d.reason as note, u.name as creator, 'inventory/' || d.id as origin, d.purpose, d.reservation_id, c.name as cost_center, j.name as project, m.number as production, o.number as work_order,
    exists (select 1 from inventory_doc_lines where doc_id = d.id and returned_qty < qty) and d.kind in ('issue', 'transfer') as returnable
    from inventory_docs d join warehouses w on w.id = d.warehouse_id left join warehouses t on t.id = d.to_warehouse_id left join users u on u.id = d.created_by left join cost_centers c on c.id = d.cost_center_id left join projects j on j.id = d.project_id left join production_orders m on m.id = d.production_id left join work_orders o on o.id = d.work_order_id
    left join reservations r on r.id = d.reservation_id left join inventory_docs b on b.id = d.reverses_id`,
  production: (sql) => sql`select m.id, m.number, m.date, 'production' as kind, w.name as warehouse, null::text as to_warehouse, p.name as party, null::text as reference, null::text as note, u.name as creator, 'production/' || m.id as origin from production_orders m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id left join users u on u.id = m.created_by`,
  transfer: (sql) => sql`select t.id, t.number, t.date, 'transfer' as kind, f.name as warehouse, d.name as to_warehouse, null::text as party, null::text as reference, t.notes as note, u.name as creator, 'transfers/' || t.id as origin from transfers t join warehouses f on f.id = t.from_id join warehouses d on d.id = t.to_id left join users u on u.id = t.created_by`,
  shipping: (sql) => sql`select d.id, d.number, d.date, 'ship_' || d.kind as kind, case when d.kind = 'load' then w.name else v.name end as warehouse, case d.kind when 'load' then v.name when 'arrival' then t.name else w.name end as to_warehouse, r.code || ' ' || r.name as party, coalesce(x.number || ' ← ' || b.number, b.number) as reference, d.note, u.name as creator, 'shipping/' || b.id as origin
    from ship_docs d join ship_bills b on b.id = d.bill_id join ship_routes r on r.id = b.route_id join warehouses w on w.id = b.warehouse_id join warehouses v on v.id = b.van_id left join warehouses t on t.id = b.to_warehouse_id left join ship_docs x on x.id = d.reverses_id left join users u on u.id = d.created_by`,
}

export function movementRoutes(app: FastifyInstance) {
  const tag = 'Goods movements', read = 'inventory:read', write = 'inventory:write'
  route(app, { method: 'GET', url: '/migo/open', perm: read, tag, summary: 'Documents that wait for this kind of movement', query: zRef.extend({ q: z.string().max(100).optional() }) }, async ({ sql, query: q, user }) => {
    pair(q)
    return sql`select * from (${head(sql, q.ref, q.action, q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : null, null, user)}) x order by due nulls last, id desc limit 50`
  })
  route(app, { method: 'GET', url: '/migo/ref', perm: read, tag, summary: 'What a document still has to move', query: zRef.extend({ id: zId }) }, async ({ sql, query: q, user }) => {
    pair(q)
    const d = await one(sql, head(sql, q.ref, q.action, null, q.id, user) as any)
    return { ...d, lines: (await linesOf(sql, q.ref, q.action, d)).map(line) }
  })
  route(app, { method: 'POST', url: '/migo', perm: write, tag, summary: 'Post a goods movement, or rehearse it with check', body: zMovement }, (c) => run(c, c.body))
  route(app, { method: 'GET', url: '/migo/batches', perm: read, tag, summary: 'Batches of an item at a site, first to expire first', query: z.object({ product_id: zId, warehouse_id: zId, blocked: z.string().optional() }) }, ({ sql, query: q }) =>
    sql`select l.code, l.expiry_date, b.qty, l.expiry_date < ${today()} as expired from lot_balances b join lots l on l.id = b.lot_id join warehouses w on w.id = b.warehouse_id where l.product_id = ${q.product_id} and b.qty > 0 and ${q.blocked ? sql`w.parent_id = ${q.warehouse_id} and w.kind = 'blocked'` : sql`w.id = ${q.warehouse_id}`} order by l.expiry_date nulls last, l.id limit 500`)

  route(app, { method: 'GET', url: '/material-docs', perm: read, tag, summary: 'Material documents: every posting that moved stock', query: zList }, ({ sql, query }) => list(sql, sql`
    select g.source_type || '/' || g.source_id as id, g.source_type as source, coalesce(s.number, d.number, o.number, t.number, sh.number) as number, coalesce(s.kind, d.kind, 'ship_' || sh.kind, g.source_type) as kind, g.date, g.items, g.value, u.name as creator, w.name as warehouse, coalesce(p.name, d.recipient, d.reason, sb.number || ' ' || sr.name) as party, g.last
    from (select source_type, source_id, date, count(distinct product_id)::int as items, coalesce(nullif(sum(value), 0), sum(greatest(value, 0))) as value, max(id) as last, max(created_by) as created_by, min(warehouse_id) as site from stock_moves where source_type in ('shipment','inventory','production','transfer','shipping') group by 1, 2, 3) g
    left join shipments s on g.source_type = 'shipment' and s.id = g.source_id left join orders so on so.id = s.order_id left join partners p on p.id = so.partner_id left join inventory_docs d on g.source_type = 'inventory' and d.id = g.source_id left join production_orders o on g.source_type = 'production' and o.id = g.source_id
    left join transfers t on g.source_type = 'transfer' and t.id = g.source_id left join ship_docs sh on g.source_type = 'shipping' and sh.id = g.source_id left join ship_bills sb on sb.id = sh.bill_id left join ship_routes sr on sr.id = sb.route_id left join users u on u.id = g.created_by left join warehouses w on w.id = coalesce(s.warehouse_id, d.warehouse_id, g.site)`,
  query, { search: ['number', 'party', 'warehouse', 'creator'], filters: ['kind', 'source', 'date'], order: 'x.last desc' }))
  route(app, { method: 'GET', url: '/material-docs/:source/:id', perm: read, tag, summary: 'Material document with its accounting' }, async ({ sql, id, params, user }) => {
    const h = Object.hasOwn(HEADS, params.source) ? HEADS[params.source]! : fail('السجل غير موجود', 'Record not found', 404)
    return { ...(await one(sql, sql`select * from (${h(sql)}) x where id = ${id}` as any)), source: params.source, moves: await movesOf(sql, params.source, id), entries: can(user, 'finance:read') ? await entriesOf(sql, params.source, id) : [],
      returns: params.source === 'inventory' ? await sql`select id, number, date from inventory_docs where reverses_id = ${id} order by id` : [] }
  })
  // Work put aside, by each user for himself
  route(app, { method: 'GET', url: '/held', perm: null, tag, summary: 'Documents I put on hold', query: z.object({ kind: z.string().max(40).optional() }) }, ({ sql, user, query: q }) => sql`select * from held_docs where user_id = ${user.id} and ${q.kind ? sql`kind = ${q.kind}` : sql`true`} order by id desc`)
  route(app, { method: 'POST', url: '/held', perm: null, tag, summary: 'Put a document on hold', body: z.object({ id: zId.nullish(), kind: z.string().min(1).max(40), title: z.string().trim().min(1).max(200), data: z.record(z.string(), z.any()) }) }, async ({ sql, user, body: b }) => {
    if (JSON.stringify(b.data).length > 500_000) fail('المستند كبير جداً', 'The document is too large')
    if (b.id) return one(sql, sql`update held_docs set title = ${b.title}, data = ${sql.json(b.data as any)}, at = now() where id = ${b.id} and user_id = ${user.id} returning id, title`)
    if ((await sql`select count(*)::int as n from held_docs where user_id = ${user.id}`)[0]!.n >= 200) fail('لديك 200 مستند معلّق؛ احذف القديم أولاً', 'You have 200 documents on hold; delete old ones first')
    return (await sql`insert into held_docs ${sql({ user_id: user.id, kind: b.kind, title: b.title, data: sql.json(b.data as any) } as Row)} returning id, title`)[0]
  })
  route(app, { method: 'POST', url: '/held/:id/delete', perm: null, tag, summary: 'Delete a document on hold' }, async ({ sql, user, id }) => { await one(sql, sql`delete from held_docs where id = ${id} and user_id = ${user.id} returning id`) })
}
