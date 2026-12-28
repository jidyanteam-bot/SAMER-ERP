import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, fourEyes, list, nextNumber, one, r2, route, sum, today, zDate, zId, zList, zPrice, zQty, zRate, zSigned, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { inventoryAccount, post, type Line } from '../ledger.ts'
import { lockStock, revalue } from '../stock.ts'
import { notify } from './comms.ts'
import { fxRate, saveOrder } from './trade.ts'

const cur = z.string().regex(/^[A-Z]{3}$/)
const supplier = async (sql: Tx, id: number) => { if (!(await sql`select 1 from partners where id = ${id} and is_supplier and active`).length) fail('الطرف المختار ليس مورداً نشطاً', 'Partner is not an active supplier') }

// ───────────── Price lists ─────────────
const zPrices = z.object({
  name: z.string().trim().min(1).max(200), currency: cur, includes_tax: z.boolean().default(false), valid_from: zDate.nullish(), valid_to: zDate.nullish(), active: z.boolean().default(true),
  lines: z.array(z.object({ product_id: zId, min_qty: zQty.default('1'), price: zPrice })).max(5000).default([]),
})
async function savePrices({ sql }: Ctx, { lines, ...b }: z.output<typeof zPrices>, id?: number) {
  const row = { ...b, valid_from: b.valid_from ?? null, valid_to: b.valid_to ?? null }
  const l = id ? await one(sql, sql`update price_lists set ${sql(row)} where id = ${id} returning *`) : (await sql`insert into price_lists ${sql(row)} returning *`)[0]!
  await sql`delete from price_list_items where price_list_id = ${l.id}`
  if (lines.length) await sql`insert into price_list_items ${sql(lines.map((x) => ({ ...x, price_list_id: l.id })))}`
  return l
}

// ───────────── Supplier contracts ─────────────
const zContract = z.object({
  partner_id: zId, date: zDate.default(today), start_date: zDate, end_date: zDate, currency: cur, notes: z.string().max(2000).nullish(),
  lines: z.array(z.object({ product_id: zId, price: zPrice, min_qty: zQty.default('1'), committed_qty: zPrice.default('0') })).min(1).max(1000),
})
async function saveContract({ sql, user }: Ctx, { lines, ...b }: z.output<typeof zContract>, id?: number) {
  await supplier(sql, b.partner_id)
  if (b.end_date < b.start_date) fail('تاريخ النهاية قبل البداية', 'End date is before start date')
  const row = { ...b, notes: b.notes ?? null }
  let c: Row
  if (id) {
    const old = await one(sql, sql`select * from contracts where id = ${id} for no key update`)
    if (old.status !== 'draft') fail('لا يُعدّل إلا العقد المسودة', 'Only draft contracts can be edited')
    c = (await sql`update contracts set ${sql(row)} where id = ${id} returning *`)[0]!
    await sql`delete from contract_lines where contract_id = ${id}`
  } else c = (await sql`insert into contracts ${sql({ ...row, number: await nextNumber(sql, 'CT', b.date), created_by: user.id })} returning *`)[0]!
  await sql`insert into contract_lines ${sql(lines.map((l) => ({ ...l, contract_id: c.id })))}`
  return c
}

// ───────────── Requests for quotation ─────────────
const zRfq = z.object({
  date: zDate.default(today), due_date: zDate.nullish(), warehouse_id: zId, requisition_id: zId.nullish(), notes: z.string().max(2000).nullish(), suppliers: z.array(zId).min(1).max(30),
  lines: z.array(z.object({ product_id: zId, qty: zQty })).max(500).default([]),
})
const zQuote = z.object({ partner_id: zId, currency: cur, rate: zRate.nullish(), lead_days: z.coerce.number().int().min(0).max(730).nullish(), valid_until: zDate.nullish(), notes: z.string().max(1000).nullish(), prices: z.array(z.object({ rfq_line_id: zId, price: zPrice })).min(1) })

async function rfqDetail(sql: Tx, id: number) {
  const r = await one(sql, sql`select r.*, w.name as warehouse, q.number as requisition from rfqs r join warehouses w on w.id = r.warehouse_id left join requisitions q on q.id = r.requisition_id where r.id = ${id}`)
  const suppliers = await sql`select s.*, p.name, p.email, p.currency as own_currency from rfq_suppliers s join partners p on p.id = s.partner_id where rfq_id = ${id} order by p.name`
  const lines = await sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom, p.purchase_price from rfq_lines l join products p on p.id = l.product_id where rfq_id = ${id} order by l.id`
  const quotes = await sql`select q.*, q.price * s.rate as base_price from rfq_quotes q join rfq_lines l on l.id = q.rfq_line_id join rfq_suppliers s on s.rfq_id = l.rfq_id and s.partner_id = q.partner_id where l.rfq_id = ${id}`
  return {
    ...r, lines: lines.map((l) => {
      const q = quotes.filter((x) => x.rfq_line_id === l.id), best = q.reduce<Row | null>((a, x) => (!a || D(x.base_price).lt(a.base_price) ? x : a), null)
      return { ...l, quotes: q.map((x) => ({ partner_id: x.partner_id, price: x.price, base_price: D(x.base_price).toDecimalPlaces(4).toString(), awarded: x.awarded, best: x.partner_id === best?.partner_id })) }
    }),
    // only a supplier who priced everything can be compared on the total
    suppliers: suppliers.map((s) => { const q = lines.map((l) => ({ l, q: quotes.find((x) => x.rfq_line_id === l.id && x.partner_id === s.partner_id) })); return { ...s, quoted: q.filter((x) => x.q).length, total: q.every((x) => x.q) ? sum(q.map((x) => r2(D(x.q!.base_price).times(x.l.qty)))).toFixed(2) : null } }),
    orders: await sql`select o.id, o.number, o.status, o.total, o.currency, p.name as partner from orders o join partners p on p.id = o.partner_id where o.rfq_id = ${id} order by o.id`,
  }
}

// ───────────── Landed cost ─────────────
const zLanded = z.object({ date: zDate.default(today), method: z.enum(['value', 'qty', 'weight']).default('value'), memo: z.string().trim().min(1).max(300), amount: zSigned, shipments: z.array(zId).min(1).max(100) })
/** Spreads freight, customs and the like over the receipts they belong to: what is still in stock gets dearer, what was sold adds to its cost. */
async function landCost(ctx: Ctx, b: z.output<typeof zLanded>) {
  const { sql, user } = ctx
  const amount = r2(b.amount)
  if (amount.isZero() || !amount.eq(b.amount)) fail('مبلغ غير صالح', 'Invalid amount')
  const docs = await sql`select id, number, date from shipments where id = any(${b.shipments}) and kind = 'receipt'`
  if (docs.length !== new Set(b.shipments).size) fail('اختر إيصالات استلام صحيحة', 'Choose valid goods receipts')
  if (docs.some((d) => d.date > b.date)) fail('تاريخ التوزيع قبل تاريخ الاستلام', 'The date is before the goods were received')
  const lines = await sql`select l.id, l.product_id, l.qty, l.value, s.warehouse_id, p.type, p.sku, p.weight from shipment_lines l join shipments s on s.id = l.shipment_id join products p on p.id = l.product_id where l.shipment_id = any(${b.shipments}) and p.type <> 'service' order by l.product_id, l.id`
  if (!lines.length) fail('لا توجد أصناف مخزنية في هذه الإيصالات', 'These receipts have no stocked items')
  const light = b.method === 'weight' ? lines.find((l) => D(l.weight).isZero()) : null
  if (light) fail(`أدخل وزن الصنف ${light.sku} أو اختر طريقة أخرى`, `Enter the weight of ${light.sku} or choose another method`)
  const basis = lines.map((l) => (b.method === 'value' ? D(l.value) : b.method === 'qty' ? D(l.qty) : D(l.qty).times(l.weight))), whole = sum(basis)
  if (whole.isZero()) fail('قيمة الإيصالات صفر؛ وزّع بالكمية', 'The receipts have no value; allocate by quantity')
  const products = [...new Set(lines.map((l) => l.product_id as number))]
  const sites = (await sql`select distinct warehouse_id from stock_balances where product_id = any(${products})`).map((r) => r.warehouse_id as number)
  await lockStock(ctx, products, sites)
  const [doc] = await sql`insert into landed_costs ${sql({ number: await nextNumber(sql, 'LC', b.date), date: b.date, method: b.method, memo: b.memo, amount: amount.toFixed(2), created_by: user.id })} returning *`
  const gl: Line[] = [{ account: 'landed_clearing', amount: amount.neg() }]
  let rest = amount, stocked = D(0)
  const used = new Map<string, ReturnType<typeof D>>() // quantity already charged by an earlier line of the same product
  for (const [i, l] of lines.entries()) {
    const share = i === lines.length - 1 ? rest : r2(amount.times(basis[i]!).div(whole))
    rest = rest.minus(share)
    const held = await sql`select warehouse_id, qty, value from stock_balances where product_id = ${l.product_id} and qty > 0 order by warehouse_id <> ${l.warehouse_id}, warehouse_id`
    let left = D(l.qty), inStock = D(0)
    for (const h of held) {
      const k = `${l.product_id}|${h.warehouse_id}`, free = D(h.qty).minus(used.get(k) ?? 0), take = free.lt(left) ? free : left
      if (take.lte(0)) continue
      used.set(k, (used.get(k) ?? D(0)).plus(take)); left = left.minus(take)
      const v = left.isZero() && take.eq(l.qty) ? share : r2(share.times(take).div(l.qty))
      if (v.isZero()) continue
      if (D(h.value).plus(v).lt(0)) fail(`${l.sku}: التخفيض أكبر من قيمة المخزون`, `${l.sku}: the reduction exceeds the value in stock`)
      await revalue(ctx, { product: l.product_id, warehouse: h.warehouse_id, date: b.date, source: ['landed', doc!.id], value: v })
      inStock = inStock.plus(v)
    }
    if (left.isZero() && !inStock.eq(share)) { // rounding across sites
      const h = held[0]!, d = share.minus(inStock)
      await revalue(ctx, { product: l.product_id, warehouse: h.warehouse_id, date: b.date, source: ['landed', doc!.id], value: d }); inStock = share
    }
    stocked = stocked.plus(inStock)
    gl.push({ account: inventoryAccount(l.type), amount: inStock }, { account: l.type === 'goods' ? 'cogs' : 'price_variance', amount: share.minus(inStock) })
    await sql`insert into landed_cost_lines ${sql({ landed_cost_id: doc!.id, shipment_line_id: l.id, amount: share.toFixed(2), to_stock: inStock.toFixed(2) })}`
  }
  await post(ctx, { date: b.date, memo: `تكاليف إضافية ${doc!.number} — ${b.memo}`, source: ['landed', doc!.id], lines: gl })
  return (await sql`update landed_costs set to_stock = ${stocked.toFixed(2)}, to_cost = ${amount.minus(stocked).toFixed(2)} where id = ${doc!.id} returning *`)[0]
}

export function sourcingRoutes(app: FastifyInstance) {
  const tag = 'Prices and sourcing', read = 'purchase:read', write = 'purchase:write'
  route(app, { method: 'GET', url: '/price-lists', perm: 'sales:read', tag, summary: 'Price lists', query: zList }, ({ sql, query }) =>
    list(sql, sql`select l.*, (select count(*)::int from partners where price_list_id = l.id) as customers, coalesce((select json_agg(json_build_object('product_id', i.product_id, 'product', p.name, 'product_en', p.name_en, 'min_qty', i.min_qty::text, 'price', i.price::text) order by p.sku, i.min_qty) from price_list_items i join products p on p.id = i.product_id where price_list_id = l.id), '[]') as lines from price_lists l`, query, { search: ['name'], filters: ['currency'] }))
  route(app, { method: 'POST', url: '/price-lists', perm: 'sales:approve', tag, summary: 'Create price list', body: zPrices }, (c) => savePrices(c, c.body))
  route(app, { method: 'PUT', url: '/price-lists/:id', perm: 'sales:approve', tag, summary: 'Change price list', body: zPrices }, (c) => savePrices(c, c.body, c.id))

  const contracts = (sql: Tx) => sql`select c.id, c.number, c.partner_id, c.date, c.start_date, c.end_date, c.currency, c.notes, c.created_by, p.name as partner, u.name as creator, case when c.status = 'active' and c.end_date < ${today()} then 'expired' else c.status end as status,
    (select json_agg(json_build_object('product_id', l.product_id, 'product', d.name, 'product_en', d.name_en, 'price', l.price::text, 'min_qty', l.min_qty::text, 'committed_qty', l.committed_qty::text,
      'ordered', coalesce((select sum(case when o.status = 'done' then ol.moved_qty else ol.qty end) from order_lines ol join orders o on o.id = ol.order_id where ol.contract_line_id = l.id and o.status in ('pending','confirmed','done')), 0)::text) order by l.id) from contract_lines l join products d on d.id = l.product_id where contract_id = c.id) as lines
    from contracts c join partners p on p.id = c.partner_id left join users u on u.id = c.created_by`
  route(app, { method: 'GET', url: '/contracts', perm: read, tag, summary: 'Supplier contracts and what was ordered against them', query: zList }, ({ sql, query }) => list(sql, contracts(sql), query, { search: ['number', 'partner', 'notes'], filters: ['status', 'partner_id'] }))
  route(app, { method: 'GET', url: '/contracts/:id', perm: read, tag, summary: 'Contract' }, ({ sql, id }) => one(sql, sql`select * from (${contracts(sql)}) x where id = ${id}`))
  route(app, { method: 'POST', url: '/contracts', perm: write, tag, summary: 'Create contract', body: zContract }, (c) => saveContract(c, c.body))
  route(app, { method: 'PUT', url: '/contracts/:id', perm: write, tag, summary: 'Edit draft contract', body: zContract }, (c) => saveContract(c, c.body, c.id))
  route(app, { method: 'POST', url: '/contracts/:id/activate', perm: 'purchase:approve', tag, summary: 'Approve: its prices apply from now on' }, async (c) => {
    const x = await one(c.sql, c.sql`select * from contracts where id = ${c.id} for no key update`)
    if (x.status !== 'draft') fail('العقد ليس مسودة', 'The contract is not a draft')
    await fourEyes(c, x.created_by)
    return (await c.sql`update contracts set status = 'active', approved_by = ${c.user.id} where id = ${c.id} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/contracts/:id/close', perm: write, tag, summary: 'Stop using the contract' }, ({ sql, id }) => one(sql, sql`update contracts set status = 'closed' where id = ${id} and status <> 'closed' returning *`))

  route(app, { method: 'GET', url: '/rfqs', perm: read, tag, summary: 'Requests for quotation', query: zList }, ({ sql, query }) =>
    list(sql, sql`select r.*, w.name as warehouse, q.number as requisition, u.name as creator, (select count(*)::int from rfq_lines where rfq_id = r.id) as items, (select count(*)::int from rfq_suppliers where rfq_id = r.id) as suppliers, (select count(quoted_at)::int from rfq_suppliers where rfq_id = r.id) as quoted
      from rfqs r join warehouses w on w.id = r.warehouse_id left join requisitions q on q.id = r.requisition_id left join users u on u.id = r.created_by`, query, { search: ['number', 'warehouse', 'notes', 'requisition'], filters: ['status'] }))
  route(app, { method: 'GET', url: '/rfqs/:id', perm: read, tag, summary: 'Quotes side by side' }, ({ sql, id }) => rfqDetail(sql, id))
  route(app, { method: 'POST', url: '/rfqs', perm: write, tag, summary: 'Ask suppliers for prices, from scratch or from a requisition', body: zRfq }, async (c) => {
    const { sql, body: b, user } = c
    let lines: { product_id: number; qty: string }[] = b.lines
    if (b.requisition_id) {
      const r = await one(sql, sql`select * from requisitions where id = ${b.requisition_id} for no key update`)
      if (r.status !== 'approved') fail('يجب اعتماد الطلب أولاً', 'The requisition must be approved first')
      if (!lines.length) lines = (await sql`select product_id, qty - ordered_qty as qty from requisition_progress where requisition_id = ${r.id} and ordered_qty < qty`).map((l) => ({ product_id: l.product_id, qty: String(l.qty) }))
    }
    if (!lines.length) fail('لا توجد أصناف', 'No items')
    const [r] = await sql`insert into rfqs ${sql({ number: await nextNumber(sql, 'RFQ', b.date), date: b.date, due_date: b.due_date ?? null, warehouse_id: b.warehouse_id, requisition_id: b.requisition_id ?? null, notes: b.notes ?? null, created_by: user.id })} returning *`
    await sql`insert into rfq_lines ${sql(lines.map((l) => ({ rfq_id: r!.id, product_id: l.product_id, qty: l.qty })))}`
    for (const s of new Set(b.suppliers)) { await supplier(sql, s); await sql`insert into rfq_suppliers (rfq_id, partner_id, currency) select ${r!.id}, id, currency from partners where id = ${s}` }
    return r
  })
  const openRfq = async (sql: Tx, id: number) => { const r = await one(sql, sql`select * from rfqs where id = ${id} for no key update`); return r.status === 'open' ? r : fail('طلب العروض مغلق', 'The request is closed') }
  route(app, { method: 'PUT', url: '/rfqs/:id', perm: write, tag, summary: 'Change deadline, notes and the suppliers asked', body: z.object({ due_date: zDate.nullish(), notes: z.string().max(2000).nullish(), suppliers: z.array(zId).min(1).max(30) }) }, async ({ sql, id, body: b }) => {
    const r = await openRfq(sql, id), asked = await sql`select s.partner_id, s.quoted_at, p.name from rfq_suppliers s join partners p on p.id = s.partner_id where rfq_id = ${id}`
    if (b.due_date && b.due_date < r.date) fail('آخر موعد قبل تاريخ الطلب', 'The deadline is before the request date')
    const gone = asked.filter((s) => !b.suppliers.includes(s.partner_id)), quoted = gone.find((s) => s.quoted_at)
    if (quoted) fail(`وصل عرض ${quoted.name}؛ لا يمكن حذفه`, `${quoted.name} has already quoted and cannot be removed`)
    await sql`delete from rfq_suppliers where rfq_id = ${id} and partner_id = any(${gone.map((s) => s.partner_id as number)}::int[])`
    for (const s of new Set(b.suppliers)) if (!asked.some((x) => x.partner_id === s)) { await supplier(sql, s); await sql`insert into rfq_suppliers (rfq_id, partner_id, currency) select ${id}, id, currency from partners where id = ${s}` }
    return (await sql`update rfqs set ${sql({ due_date: b.due_date ?? null, notes: b.notes || null })} where id = ${id} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/rfqs/:id/quote', perm: write, tag, summary: 'Record (or replace) what a supplier offered', body: zQuote }, async ({ sql, id, body: b }) => {
    await openRfq(sql, id)
    const { prices, partner_id, ...head } = b
    const [s] = await sql`update rfq_suppliers set ${sql({ currency: head.currency, rate: await fxRate(sql, head.currency, head.rate), lead_days: head.lead_days ?? null, valid_until: head.valid_until ?? null, notes: head.notes ?? null })}, quoted_at = now() where rfq_id = ${id} and partner_id = ${partner_id} returning *`
    if (!s) fail('هذا المورد ليس ضمن الطلب', 'This supplier was not asked')
    await sql`delete from rfq_quotes where partner_id = ${partner_id} and rfq_line_id in (select id from rfq_lines where rfq_id = ${id})`
    const known = (await sql`select id from rfq_lines where rfq_id = ${id}`).map((l) => l.id)
    if (prices.some((p) => !known.includes(p.rfq_line_id))) fail('سطر لا ينتمي للطلب', 'Line does not belong to this request')
    await sql`insert into rfq_quotes ${sql(prices.map((p) => ({ ...p, partner_id })))}`
  })
  route(app, { method: 'POST', url: '/rfqs/:id/award', perm: write, tag, summary: 'Choose a supplier per line and create the purchase orders', body: z.object({ date: zDate.default(today), awards: z.array(z.object({ rfq_line_id: zId, partner_id: zId })).min(1) }) }, async (c) => {
    const { sql, id, body: b } = c
    const r = await openRfq(sql, id), d = await rfqDetail(sql, id)
    if (new Set(b.awards.map((a) => a.rfq_line_id)).size !== b.awards.length) fail('سطر مكرر', 'Duplicate line')
    const created: Row[] = []
    for (const [partner, awards] of Map.groupBy(b.awards, (a) => a.partner_id)) {
      const s = d.suppliers.find((x) => (x as Row).partner_id === partner) as Row | undefined
      if (s?.valid_until && s.valid_until < b.date) fail(`انتهت صلاحية عرض ${s.name} في ${s.valid_until}`, `The offer from ${s.name} expired on ${s.valid_until}`)
      const lines = awards.map((a) => {
        const l = d.lines.find((x) => (x as Row).id === a.rfq_line_id) as Row | undefined, q = l?.quotes.find((x: Row) => x.partner_id === partner)
        return q ? { product_id: l!.product_id as number, qty: String(l!.qty), price: String(q.price) } : fail('لا يوجد سعر من هذا المورد لأحد الأصناف', 'This supplier did not price one of the items')
      })
      for (const a of awards) await sql`update rfq_quotes set awarded = true where rfq_line_id = ${a.rfq_line_id} and partner_id = ${partner}`
      const o = await saveOrder(c, 'purchase', { partner_id: partner, warehouse_id: r.warehouse_id, date: b.date, currency: s!.currency, rate: String(s!.rate), notes: r.number, lines })
      await sql`update orders set rfq_id = ${id}, requisition_id = ${r.requisition_id} where id = ${o.id}`
      created.push({ id: o.id, number: o.number })
    }
    await sql`update rfqs set status = 'awarded' where id = ${id}`
    await notify(c, { perm: 'purchase:approve', ar: `تمت ترسية ${r.number}: ${created.map((x) => x.number).join('، ')}`, en: `${r.number} was awarded`, link: `/rfqs/${id}` })
    return { created }
  })
  route(app, { method: 'POST', url: '/rfqs/:id/cancel', perm: write, tag, summary: 'Cancel the request' }, async ({ sql, id }) => { await openRfq(sql, id); return (await sql`update rfqs set status = 'cancelled' where id = ${id} returning *`)[0] })

  route(app, { method: 'GET', url: '/landed-costs', perm: 'inventory:read', tag, summary: 'Landed cost documents', query: zList }, ({ sql, query }) =>
    list(sql, sql`select c.*, u.name as creator, (select string_agg(distinct s.number, ', ') from landed_cost_lines l join shipment_lines sl on sl.id = l.shipment_line_id join shipments s on s.id = sl.shipment_id where l.landed_cost_id = c.id) as receipts,
      (select json_agg(json_build_object('product', p.name, 'product_en', p.name_en, 'qty', sl.qty::text, 'amount', l.amount::text, 'to_stock', l.to_stock::text) order by l.id) from landed_cost_lines l join shipment_lines sl on sl.id = l.shipment_line_id join products p on p.id = sl.product_id where l.landed_cost_id = c.id) as lines
      from landed_costs c left join users u on u.id = c.created_by`, query, { search: ['number', 'memo', 'receipts'] }))
  route(app, { method: 'GET', url: '/landed-costs/receipts', perm: 'inventory:read', tag, summary: 'Recent receipts to choose from' }, ({ sql }) =>
    sql`select s.id, s.number, s.date, p.name as partner, sum(l.value) as value, coalesce(sum(x.amount), 0) as landed from shipments s join orders o on o.id = s.order_id join partners p on p.id = o.partner_id join shipment_lines l on l.shipment_id = s.id
      left join lateral (select sum(amount) as amount from landed_cost_lines where shipment_line_id = l.id) x on true where s.kind = 'receipt' group by s.id, p.name order by s.id desc limit 200`)
  route(app, { method: 'POST', url: '/landed-costs', perm: 'finance:write', tag, summary: 'Allocate an additional cost to receipts', body: zLanded }, (c) => landCost(c, c.body))
}
