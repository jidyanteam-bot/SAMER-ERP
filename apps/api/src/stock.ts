import { D, fail, prorate, r2, sum, type Ctx, type Num } from './core.ts'
import type { Row, Tx } from './db.ts'
import type { Decimal } from 'decimal.js'

export type LotQty = { lot_id: number; qty: Num }
export type BinQty = { bin_id: number; lot_id: number | null; qty: Num }
type Move = { product: number; warehouse: number; date: string; source: [string, number] }

/** Lock balance rows in a fixed order so that concurrent documents queue up instead of deadlocking. */
export async function lockStock({ sql }: Ctx, products: number[], warehouses: number[]) {
  const pairs = [...new Set(products)].flatMap((product_id) => [...new Set(warehouses)].map((warehouse_id) => ({ product_id, warehouse_id })))
    .sort((a, b) => a.product_id - b.product_id || a.warehouse_id - b.warehouse_id)
  for (const p of pairs) await sql`insert into stock_balances ${sql(p)} on conflict do nothing`
  for (const p of pairs) await sql`select 1 from stock_balances where product_id = ${p.product_id} and warehouse_id = ${p.warehouse_id} for no key update`
}

async function record(ctx: Ctx, m: Move & { bins?: BinQty[] }, qty: Decimal, value: Decimal, lots: LotQty[]) {
  const { sql, user } = ctx
  if (qty.lt(0)) await emptyBins(ctx, m, qty.neg(), lots)
  await sql`update stock_balances set qty = qty + ${qty.toString()}, value = value + ${value.toString()} where product_id = ${m.product} and warehouse_id = ${m.warehouse}`
  const [move] = await sql`insert into stock_moves ${sql({ date: m.date, product_id: m.product, warehouse_id: m.warehouse, qty: qty.toString(), value: value.toString(), source_type: m.source[0], source_id: m.source[1], created_by: user.id })} returning id`
  // lot rows are protected by the balance row of the same product and site, which the caller has locked
  for (const l of lots) {
    const q = D(l.qty).times(qty.s).toString()
    await sql`insert into lot_balances (lot_id, warehouse_id) values (${l.lot_id}, ${m.warehouse}) on conflict do nothing`
    await sql`update lot_balances set qty = qty + ${q} where lot_id = ${l.lot_id} and warehouse_id = ${m.warehouse}`
    await sql`insert into lot_moves (move_id, lot_id, qty) values (${move!.id}, ${l.lot_id}, ${q})`
  }
}

/** Changes what lies in one bin. The caller holds the stock balance lock of the product at that site. */
export async function binMove({ sql, user }: Ctx, bin: number, product: number, lot: number | null, qty: Num, source: [string, number | null]) {
  await sql`insert into bin_balances (bin_id, product_id, lot_id, qty) values (${bin}, ${product}, ${lot}, 0) on conflict do nothing`
  await sql`update bin_balances set qty = qty + ${String(qty)} where bin_id = ${bin} and product_id = ${product} and lot_id is not distinct from ${lot}`
  await sql`insert into bin_moves ${sql({ bin_id: bin, product_id: product, lot_id: lot, qty: String(qty), source_type: source[0], source_id: source[1], created_by: user.id })}`
}

/** Outgoing goods leave the bins the picker named, then stock not put away yet, then the other bins in walking order. */
async function emptyBins(ctx: Ctx, m: Move & { bins?: BinQty[] }, qty: Decimal, lots: LotQty[]) {
  const { sql } = ctx
  const rows = await sql`select b.bin_id, b.lot_id, b.qty from bin_balances b join bins x on x.id = b.bin_id where x.warehouse_id = ${m.warehouse} and b.product_id = ${m.product} and b.qty > 0 order by x.seq, x.code`
  if (!rows.length) return
  for (const l of lots.length ? lots : [{ lot_id: null, qty }]) {
    const mine = rows.filter((r) => r.lot_id === l.lot_id)
    const [held] = l.lot_id ? await sql`select qty from lot_balances where lot_id = ${l.lot_id} and warehouse_id = ${m.warehouse}` : await sql`select qty from stock_balances where product_id = ${m.product} and warehouse_id = ${m.warehouse}`
    let loose = D(held?.qty).minus(sum(mine.map((r) => r.qty))), left = D(l.qty)
    const take = async (r: Row, most: Num) => {
      const q = [left, D(r.qty), D(most)].reduce((a, x) => (x.lt(a) ? x : a))
      if (q.lte(0)) return
      await binMove(ctx, r.bin_id, m.product, l.lot_id, q.neg(), m.source)
      r.qty = D(r.qty).minus(q).toString(); left = left.minus(q)
    }
    for (const b of m.bins ?? []) if (b.lot_id === l.lot_id) { const r = mine.find((x) => x.bin_id === b.bin_id); if (r) await take(r, b.qty) }
    if (loose.gt(left)) loose = left
    left = left.minus(loose)
    for (const r of mine) await take(r, left)
  }
}

/** Changes the value of stock without moving it, e.g. freight that arrives after the goods. */
export async function revalue({ sql, user }: Ctx, m: Move & { value: Num }) {
  await sql`update stock_balances set value = value + ${String(m.value)} where product_id = ${m.product} and warehouse_id = ${m.warehouse}`
  await sql`insert into stock_moves ${sql({ date: m.date, product_id: m.product, warehouse_id: m.warehouse, qty: '0', value: String(m.value), source_type: m.source[0], source_id: m.source[1], created_by: user.id })}`
}

/** Finds or creates a batch. The same batch number can never carry two expiry dates. */
export async function lotFor(sql: Tx, product: number, code: string, expiry?: string | null): Promise<Row> {
  await sql`insert into lots (product_id, code, expiry_date) values (${product}, ${code}, ${expiry ?? null}) on conflict (product_id, code) do nothing`
  const [l] = await sql`select * from lots where product_id = ${product} and code = ${code}`
  if (expiry && l!.expiry_date !== expiry) fail(`التشغيلة ${code} مسجلة بتاريخ صلاحية آخر: ${l!.expiry_date ?? '—'}`, `Batch ${code} is already recorded with expiry ${l!.expiry_date ?? '—'}`)
  return l!
}

export async function stockIn(ctx: Ctx, m: Move & { qty: Num; value: Num; lots?: LotQty[] }) {
  const [p] = await ctx.sql`select sku, name, track_lots, track_serials from products where id = ${m.product}`
  if (p!.track_serials && m.lots?.some((l) => !D(l.qty).eq(1))) fail(`${p!.sku} ${p!.name}: لكل قطعة رقم تسلسلي واحد`, `${p!.sku}: every serial number is exactly one unit`)
  if (p!.track_lots && !sum((m.lots ?? []).map((l) => l.qty)).eq(m.qty)) fail(`${p!.sku} ${p!.name}: حدّد تشغيلات تساوي الكمية ${D(m.qty)}`, `${p!.sku}: batches must add up to the quantity ${D(m.qty)}`)
  await record(ctx, m, D(m.qty), r2(m.value), p!.track_lots ? m.lots! : [])
}

type Out = Move & {
  qty: Num
  own?: Num // part of the stock already allocated to the demand being served
  wave?: number // the wave whose picks are being shipped
  lots?: LotQty[] // exact batches; otherwise first-expired-first-out
  bins?: BinQty[] // where the picker took them from
  inspection?: boolean // releases goods held by quality inspection
  prefer?: number[] // batches to take first when available
  expired?: boolean // write-offs and moves may take expired batches, sales and production may not
}

/** Issues at moving-average cost. Emptying a site takes its whole value, so no cent is ever stranded. */
export async function issue(ctx: Ctx, m: Out): Promise<{ value: Decimal; lots: LotQty[] }> {
  const { sql } = ctx
  const [b] = await sql`select b.qty, b.value, p.name, p.sku, p.track_lots, p.track_serials, w.name as warehouse,
    coalesce((select sum(qty) from allocations a where a.product_id = b.product_id and a.warehouse_id = b.warehouse_id), 0) as allocated,
    coalesce((select sum(i.qty) from inspections i where i.product_id = b.product_id and w.kind = 'blocked' and i.warehouse_id = w.parent_id and i.status = 'open'), 0) as inspecting
    from stock_balances b join products p on p.id = b.product_id join warehouses w on w.id = b.warehouse_id
    where b.product_id = ${m.product} and b.warehouse_id = ${m.warehouse}`
  if (!b || D(b.qty).lt(m.qty)) {
    const [p] = b ? [b] : await sql`select sku, name from products where id = ${m.product}`
    fail(`الرصيد غير كافٍ: ${p?.sku} ${p?.name} — المتاح ${D(b?.qty)}، المطلوب ${D(m.qty)}`, `Insufficient stock: ${p?.sku} — available ${D(b?.qty)}, required ${D(m.qty)}`)
  }
  if (!m.inspection && D(b!.inspecting).gt(0) && D(b!.qty).minus(b!.inspecting).lt(m.qty)) fail(`${b!.sku} ${b!.name}: ‏${D(b!.inspecting)} تحت فحص الجودة؛ سجّل نتيجة الفحص أولاً`, `${b!.sku}: ${D(b!.inspecting)} is under quality inspection; record the result first`)
  if (b!.track_serials && !m.lots && !D(m.qty).eq(b!.qty)) fail(`${b!.sku} ${b!.name}: حدّد الأرقام التسلسلية`, `${b!.sku}: choose the serial numbers`)
  const others = D(b!.allocated).minus(m.own ?? 0), free = D(b!.qty).minus(others)
  if (free.lt(m.qty)) fail(`${b!.sku} ${b!.name}: ‏${others} مخصصة لطلبات أخرى، والمتاح ${free}. ألغِ التخصيص أولاً`, `${b!.sku}: ${others} is allocated to other demand, only ${free} is free. Release the allocation first`)
  const lots = b!.track_lots ? await pickLots(ctx, m, b!) : []
  const value = prorate(b!.value, m.qty, b!.qty)
  await record(ctx, m, D(m.qty).neg(), value.neg(), lots)
  return { value, lots }
}
export const stockOut = async (ctx: Ctx, m: Out) => (await issue(ctx, m)).value

/** Batches with free quantity at a site, first to expire first. Quantities held by open waves are not free. */
export const freeLots = (sql: Tx, product: number, warehouse: number, o: { date?: string; wave?: number; inspection?: boolean } = {}) => sql`
  select l.id, l.code, l.expiry_date, b.qty - coalesce((select sum(wl.qty) from wave_lines wl join waves w on w.id = wl.wave_id
    where wl.lot_id = l.id and w.warehouse_id = b.warehouse_id and w.status = 'open' and w.id <> ${o.wave ?? 0}), 0)
    ${o.inspection ? sql`` : sql`- coalesce((select sum(i.qty) from inspections i join warehouses w on w.id = b.warehouse_id and w.kind = 'blocked' and w.parent_id = i.warehouse_id where i.lot_id = l.id and i.status = 'open'), 0)`} as qty
  from lot_balances b join lots l on l.id = b.lot_id where l.product_id = ${product} and b.warehouse_id = ${warehouse} and b.qty > 0
  ${o.date ? sql`and (l.expiry_date is null or l.expiry_date >= ${o.date})` : sql``} order by l.expiry_date nulls last, l.id`

async function pickLots({ sql }: Ctx, m: Out, p: Row): Promise<LotQty[]> {
  const rows = await freeLots(sql, m.product, m.warehouse, { date: m.expired ? undefined : m.date, wave: m.wave, inspection: m.inspection })
  if (m.lots) {
    if (!sum(m.lots.map((l) => l.qty)).eq(m.qty)) fail(`${p.sku}: مجموع التشغيلات لا يساوي الكمية`, `${p.sku}: batches do not add up to the quantity`)
    for (const l of m.lots) {
      const r = rows.find((x) => x.id === l.lot_id)
      if (!r || D(r.qty).lt(l.qty)) fail(`${p.sku} ${p.name}: التشغيلة المحددة غير متاحة بهذه الكمية أو منتهية الصلاحية`, `${p.sku}: the chosen batch is expired or lacks free quantity`)
    }
    return m.lots
  }
  if (m.prefer) rows.sort((a, b) => Number(m.prefer!.includes(b.id)) - Number(m.prefer!.includes(a.id)))
  const out = takeLots(rows, m.qty)
  return out ?? fail(`${p.sku} ${p.name}: الكمية الصالحة وغير المحجوزة ${sum(rows.map((r) => r.qty))} فقط`, `${p.sku}: only ${sum(rows.map((r) => r.qty))} is unexpired and free`)
}
export function takeLots(rows: readonly Row[], qty: Num): LotQty[] | null {
  let need = D(qty)
  const out: LotQty[] = []
  for (const r of rows) {
    const q = need.lt(r.qty) ? need : D(r.qty)
    if (q.lte(0)) continue
    out.push({ lot_id: r.lot_id ?? r.id, qty: q.toString() })
    need = need.minus(q)
  }
  return need.isZero() ? out : null
}

/** Moves goods between sites with their cost and batches; same GL account on both ends. */
export async function relocate(ctx: Ctx, m: Out & { to: number }) {
  const r = await issue(ctx, m)
  await stockIn(ctx, { product: m.product, warehouse: m.to, date: m.date, source: m.source, qty: m.qty, value: r.value, lots: r.lots })
  return r
}

/** Turns batch or serial codes typed or scanned by a user into batches of the product. */
export async function lotsByCode(sql: Tx, product: number, items: { code: string; qty: Num }[]): Promise<LotQty[]> {
  if (new Set(items.map((i) => i.code)).size !== items.length) fail('تشغيلة أو رقم تسلسلي مكرر', 'Duplicate batch or serial number')
  const out: LotQty[] = []
  for (const i of items) {
    const [l] = await sql`select id from lots where product_id = ${product} and code = ${i.code}`
    out.push({ lot_id: l?.id ?? fail(`لا توجد تشغيلة أو رقم تسلسلي ${i.code} لهذا الصنف`, `This product has no batch or serial number ${i.code}`), qty: i.qty })
  }
  return out
}

// ── System sites, created when first needed ──
export async function transitSite(sql: Tx): Promise<number> {
  await sql`insert into warehouses (code, name, kind) values ('SYS-TRANSIT', 'بضاعة بالطريق', 'transit') on conflict (kind) where kind = 'transit' do nothing`
  return (await sql`select id from warehouses where kind = 'transit'`)[0]!.id
}
export async function blockedSite(sql: Tx, site: number): Promise<number> {
  await sql`insert into warehouses (code, name, kind, parent_id) select code || '-BLK', name || ' – محجوز (تالف/منتهي)', 'blocked', id from warehouses where id = ${site} on conflict (parent_id) where kind = 'blocked' do nothing`
  return (await sql`select id from warehouses where parent_id = ${site} and kind = 'blocked'`)[0]!.id
}

/** The document that needed the goods is finished: what is still reserved for it goes back to everyone. */
export async function closeReservations(sql: Tx, column: 'production_id' | 'work_order_id', id: number) {
  await sql`delete from allocations a using reservation_lines l join reservations r on r.id = l.reservation_id where a.reservation_line_id = l.id and r.status = 'open' and r.${sql(column)} = ${id}`
  await sql`update reservations r set status = case when exists (select 1 from reservation_lines where reservation_id = r.id and issued_qty > 0) then 'done' else 'cancelled' end where status = 'open' and ${sql(column)} = ${id}`
}
