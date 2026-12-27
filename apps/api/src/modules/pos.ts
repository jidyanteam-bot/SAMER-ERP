import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, can, fail, list, nextNumber, one, r2, route, today, zId, zList, zMoney, zPct, zPrice, zQty, zSigned, type Ctx } from '../core.ts'
import type { Tx } from '../db.ts'
import { assertBank, assertFreeAccounts, post } from '../ledger.ts'
import { invoiceQr } from './einvoice.ts'
import { pay } from './finance.ts'
import { invoiceOrder, returnInvoice, saveOrder, shipOrder, zCode } from './trade.ts'

const zRegister = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(200), warehouse_id: zId, customer_id: zId, cash_account_id: zId, card_account_id: zId, price_list_id: zId.nullish(), active: z.boolean().default(true) })
const zSale = z.object({
  session_id: zId, key: z.string().min(8).max(80).optional(), customer_id: zId.nullish(),
  lines: z.array(z.object({ product_id: zId, qty: zQty, price: zPrice.nullish(), discount: zPct.default('0'), lots: z.array(zCode).max(200).optional() })).min(1).max(200),
  card: zMoney.default('0'), tendered: zMoney.default('0'), // cash handed over; change is worked out
})
const zRefund = z.object({ session_id: zId, invoice_id: zId, method: z.enum(['cash', 'card']).default('cash'), blocked: z.boolean().default(false), reason: z.string().max(300).nullish(), lines: z.array(z.object({ invoice_line_id: zId, qty: zQty, lots: z.array(zCode).max(200).optional() })).min(1) })

/** Locks an open session; only the cashier who opened it (or a sales approver) may use it. */
async function openSession(ctx: Ctx, id: number) {
  const s = await one(ctx.sql, ctx.sql`select s.*, r.warehouse_id, r.customer_id, r.cash_account_id, r.card_account_id, r.price_list_id, r.name as register from pos_sessions s join pos_registers r on r.id = s.register_id where s.id = ${id} for no key update of s`)
  if (s.status !== 'open') fail('الوردية مغلقة', 'The session is closed')
  if (s.user_id !== ctx.user.id && !can(ctx.user, 'sales:approve')) fail('هذه وردية كاشير آخر', "This is another cashier's session", 403)
  return s
}
const cashIn = async (sql: Tx, id: number) => D((await sql`select s.opening_cash + coalesce((select sum(cash) from pos_sales where session_id = s.id), 0) + coalesce((select sum(amount) from pos_cash where session_id = s.id), 0) as v from pos_sessions s where id = ${id}`)[0]!.v)

/** One tap at the till is a complete set of documents: order, delivery, tax invoice and receipt, or nothing at all. */
async function sell(ctx: Ctx, b: z.output<typeof zSale>) {
  const { sql, user } = ctx
  const s = await openSession(ctx, b.session_id)
  if (b.key) { const [old] = await sql`select invoice_id from pos_sales where key = ${b.key}`; if (old) return receipt(sql, old.invoice_id) } // the till sent it twice
  if (b.lines.some((l) => l.price != null || D(l.discount).gt(0)) && !can(user, 'sales:approve')) fail('تغيير السعر أو الخصم يتطلب صلاحية الاعتماد', 'Changing a price or giving a discount needs approval permission', 403)
  const date = today()
  // the same product with different serials or prices stays on its own line
  const o = await saveOrder(ctx, 'sale', { partner_id: b.customer_id ?? s.customer_id, warehouse_id: s.warehouse_id, date, notes: s.number, lines: b.lines.map(({ lots, ...l }) => l) }, undefined, b.customer_id ? undefined : s.price_list_id)
  await sql`update orders set status = 'confirmed' where id = ${o.id}`
  const ids = await sql`select l.id, l.qty, p.type from order_lines l join products p on p.id = l.product_id where order_id = ${o.id} order by l.id`
  await shipOrder(ctx, 'sale', o.id, { date, lines: ids.map((l, i) => ({ order_line_id: l.id, qty: String(l.qty), ...(b.lines[i]!.lots?.length && { pick: b.lines[i]!.lots }) })) })
  const inv = await invoiceOrder(ctx, 'sale', o.id, { date, due_date: date })
  const total = D(inv.total), card = D(b.card), cash = total.minus(card)
  if (card.gt(total)) fail('مبلغ البطاقة أكبر من الفاتورة', 'The card amount exceeds the total')
  if (cash.gt(b.tendered)) fail(`المدفوع أقل من المطلوب بمقدار ${cash.minus(b.tendered)}`, `Short by ${cash.minus(b.tendered)}`)
  for (const [amount, account, method] of [[cash, s.cash_account_id, 'cash'], [card, s.card_account_id, 'card']] as const)
    if (amount.gt(0)) await pay(ctx, { direction: 'in', partner_id: inv.partner_id, date, bank_account_id: account, currency: inv.currency, amount: amount.toFixed(2), method, reference: s.number, allocations: [{ invoice_id: inv.id, amount: amount.toFixed(2) }], advance: false })
  const rate = D(inv.rate)
  if (!rate.eq(1)) fail('نقطة البيع تعمل بعملة الشركة فقط', 'The till works in the company currency only')
  await sql`insert into pos_sales ${sql({ session_id: s.id, invoice_id: inv.id, key: b.key ?? null, cash: cash.toFixed(2), card: card.toFixed(2), tendered: b.tendered })}`
  return receipt(sql, inv.id)
}

async function refund(ctx: Ctx, b: z.output<typeof zRefund>) {
  const { sql } = ctx
  const s = await openSession(ctx, b.session_id)
  const src = await one(sql, sql`select i.* from invoices i join pos_sales p on p.invoice_id = i.id where i.id = ${b.invoice_id} and kind = 'invoice'`)
  const cn = await returnInvoice(ctx, 'sale', src.id, { date: today(), reason: b.reason, blocked: b.blocked, lines: b.lines })
  const [open] = await sql`select total - settled as v from invoices where id = ${cn.id}`
  const amount = D(open!.v)
  if (b.method === 'cash' && amount.gt(await cashIn(sql, s.id))) fail('لا يوجد نقد كافٍ في الدرج', 'Not enough cash in the drawer')
  if (amount.gt(0)) await pay(ctx, { direction: 'out', partner_id: cn.partner_id, date: today(), bank_account_id: b.method === 'cash' ? s.cash_account_id : s.card_account_id, currency: cn.currency, amount: amount.toFixed(2), method: b.method, reference: s.number, allocations: [{ invoice_id: cn.id, amount: amount.toFixed(2) }], advance: false })
  await sql`insert into pos_sales ${sql({ session_id: s.id, invoice_id: cn.id, cash: b.method === 'cash' ? amount.neg().toFixed(2) : '0', card: b.method === 'card' ? amount.neg().toFixed(2) : '0' })}`
  return receipt(sql, cn.id)
}

async function receipt(sql: Tx, invoiceId: number) {
  const i = await one(sql, sql`select i.*, p.name as partner, p.tax_number as partner_tax, s.cash, s.card, s.tendered, x.number as session, r.name as register, u.name as cashier, o.number as original from invoices i join partners p on p.id = i.partner_id
    join pos_sales s on s.invoice_id = i.id join pos_sessions x on x.id = s.session_id join pos_registers r on r.id = x.register_id left join users u on u.id = i.created_by left join invoices o on o.id = i.credited_id where i.id = ${invoiceId}`)
  const change = i.kind === 'credit' ? D(0) : D(i.tendered).minus(i.cash)
  return { ...i, change: (change.lt(0) ? D(0) : change).toFixed(2), qr: await invoiceQr(sql, i), lines: await sql`select l.id, l.description, l.qty, l.price, l.net, l.tax, l.tax_rate, l.discount, l.returned_qty, p.track_serials from invoice_lines l left join products p on p.id = l.product_id where invoice_id = ${invoiceId} order by l.id` }
}

export function posRoutes(app: FastifyInstance) {
  const tag = 'Point of sale', read = 'sales:read', write = 'sales:write'
  route(app, { method: 'GET', url: '/pos/registers', perm: read, tag, summary: 'Registers', query: zList }, ({ sql, query }) =>
    list(sql, sql`select r.*, w.name as warehouse, p.name as customer, l.name as price_list, s.id as session_id, u.name as cashier, s.user_id from pos_registers r join warehouses w on w.id = r.warehouse_id join partners p on p.id = r.customer_id left join price_lists l on l.id = r.price_list_id left join pos_sessions s on s.register_id = r.id and s.status = 'open' left join users u on u.id = s.user_id`, query, { search: ['code', 'name', 'warehouse'], order: 'x.code' }))
  const check = async ({ sql }: Ctx, b: z.output<typeof zRegister>) => {
    await assertBank(sql, b.cash_account_id); await assertBank(sql, b.card_account_id)
    if (!(await sql`select 1 from partners where id = ${b.customer_id} and is_customer and active and currency = (select value #>> '{}' from settings where key = 'base_currency')`).length) fail('العميل الافتراضي يجب أن يكون عميلاً نشطاً بعملة الشركة', 'The default customer must be an active customer in the company currency')
    return { ...b, price_list_id: b.price_list_id ?? null }
  }
  route(app, { method: 'POST', url: '/pos/registers', perm: 'sales:approve', tag, summary: 'Create register', body: zRegister }, async (c) => (await c.sql`insert into pos_registers ${c.sql(await check(c, c.body))} returning *`)[0])
  route(app, { method: 'PUT', url: '/pos/registers/:id', perm: 'sales:approve', tag, summary: 'Change register', body: zRegister }, async (c) => {
    if ((await c.sql`select 1 from pos_sessions where register_id = ${c.id} and status = 'open'`).length) fail('أغلق الوردية أولاً', 'Close the session first')
    return one(c.sql, c.sql`update pos_registers set ${c.sql(await check(c, c.body))} where id = ${c.id} returning *`)
  })
  route(app, { method: 'GET', url: '/pos/sessions', perm: read, tag, summary: 'Cashier sessions', query: zList }, ({ sql, query }) =>
    list(sql, sql`select s.*, r.name as register, u.name as cashier, x.*, s.counted_cash - s.expected_cash as difference from pos_sessions s join pos_registers r on r.id = s.register_id join users u on u.id = s.user_id
      cross join lateral (select count(*)::int as sales, coalesce(sum(cash), 0) as cash, coalesce(sum(card), 0) as card from pos_sales where session_id = s.id) x`, query, { search: ['number', 'register', 'cashier'], filters: ['status', 'register_id'] }))
  route(app, { method: 'POST', url: '/pos/sessions', perm: write, tag, summary: 'Open a session', body: z.object({ register_id: zId, opening_cash: zMoney.default('0') }) }, async ({ sql, body: b, user }) => {
    const r = await one(sql, sql`select * from pos_registers where id = ${b.register_id} for no key update`)
    if (!r.active) fail('نقطة البيع موقوفة', 'The register is inactive')
    if ((await sql`select 1 from pos_sessions where register_id = ${r.id} and status = 'open'`).length) fail('توجد وردية مفتوحة على هذه النقطة', 'This register already has an open session')
    return (await sql`insert into pos_sessions ${sql({ number: await nextNumber(sql, 'POS', today()), register_id: r.id, user_id: user.id, opening_cash: b.opening_cash })} returning *`)[0]
  })
  route(app, { method: 'GET', url: '/pos/sessions/:id', perm: read, tag, summary: 'Session with its sales' }, async ({ sql, id, user }) => {
    const s = await one(sql, sql`select s.*, r.name as register, r.warehouse_id, r.price_list_id, r.customer_id, u.name as cashier from pos_sessions s join pos_registers r on r.id = s.register_id join users u on u.id = s.user_id where s.id = ${id}`)
    const own = s.user_id === user.id && !can(user, 'sales:approve')
    return {
      ...s, expected_now: s.status === 'open' && own ? null : (await cashIn(sql, id)).toFixed(2), // a cashier counts the drawer without knowing what it should hold
      sales: await sql`select p.*, i.number, i.kind, i.total, i.id as invoice_id from pos_sales p join invoices i on i.id = p.invoice_id where session_id = ${id} order by p.id desc limit 200`, cash_moves: await sql`select * from pos_cash where session_id = ${id} order by id`,
    }
  })
  route(app, { method: 'GET', url: '/pos/items', perm: read, tag, summary: 'What the till sells, with shelf price including tax', query: z.object({ register_id: zId }) }, async ({ sql, query }) => {
    const r = await one(sql, sql`select * from pos_registers where id = ${query.register_id}`)
    return sql`select p.id, p.sku, p.name, p.name_en, p.uom, p.type, p.barcode, p.track_lots, p.track_serials, coalesce(b.qty, 0) as on_hand, coalesce(t.rate, 0) as tax_rate, coalesce(i.price, p.sale_price) as price, coalesce(i.includes_tax, false) as includes_tax,
        case when i.includes_tax then i.price else round(coalesce(i.price, p.sale_price) * (1 + coalesce(t.rate, 0) / 100), 2) end as shelf from products p left join taxes t on t.id = p.tax_id left join stock_balances b on b.product_id = p.id and b.warehouse_id = ${r.warehouse_id}
      left join lateral (select x.price, l.includes_tax from price_list_items x join price_lists l on l.id = x.price_list_id where l.id = ${r.price_list_id} and l.active and x.product_id = p.id and x.min_qty <= 1 and (l.valid_from is null or l.valid_from <= ${today()}) and (l.valid_to is null or l.valid_to >= ${today()}) order by x.min_qty desc limit 1) i on true
      where p.active and p.type in ('goods', 'finished', 'service') order by p.sku limit 5000`
  })
  route(app, { method: 'POST', url: '/pos/sales', perm: write, tag, summary: 'Sell: order, delivery, invoice and payment at once', body: zSale }, (c) => sell(c, c.body))
  route(app, { method: 'POST', url: '/pos/refunds', perm: write, tag, summary: 'Take goods back and refund', body: zRefund }, (c) => refund(c, c.body))
  route(app, { method: 'GET', url: '/pos/receipts/:number', perm: read, tag, summary: 'Receipt by invoice number' }, async ({ sql, params }) => receipt(sql, (await one(sql, sql`select i.id from invoices i join pos_sales p on p.invoice_id = i.id where upper(i.number) = upper(${params.number})`)).id))
  route(app, { method: 'POST', url: '/pos/sessions/:id/cash', perm: write, tag, summary: 'Put cash in or take cash out (petty expense, bank deposit)', body: z.object({ amount: zSigned, account_id: zId, memo: z.string().trim().min(1).max(300) }) }, async (c) => {
    const { sql, id, body: b, user } = c, s = await openSession(c, id), amount = r2(b.amount)
    if (amount.isZero()) fail('مبلغ غير صالح', 'Invalid amount')
    if (b.account_id === s.cash_account_id) fail('اختر حساباً آخر', 'Choose another account')
    await assertFreeAccounts(sql, [b.account_id])
    if (amount.neg().gt(await cashIn(sql, id))) fail('لا يوجد نقد كافٍ في الدرج', 'Not enough cash in the drawer')
    const [m] = await sql`insert into pos_cash ${sql({ session_id: id, amount: amount.toFixed(2), memo: b.memo, created_by: user.id })} returning *`
    await post(c, { date: today(), memo: `${s.number} — ${b.memo}`, source: ['pos', id], lines: [{ account: s.cash_account_id, amount }, { account: b.account_id, amount: amount.neg() }] })
    return m
  })
  route(app, { method: 'POST', url: '/pos/sessions/:id/close', perm: write, tag, summary: 'Count the drawer and close', body: z.object({ counted_cash: zMoney }) }, async (c) => {
    const { sql, id, body: b } = c, s = await openSession(c, id), expected = await cashIn(sql, id), diff = D(b.counted_cash).minus(expected)
    await post(c, { date: today(), memo: `فرق درج ${s.number}`, source: ['pos', id], lines: [{ account: s.cash_account_id, amount: diff }, { account: 'cash_difference', amount: diff.neg() }] })
    return { ...(await sql`update pos_sessions set status = 'closed', closed_at = now(), expected_cash = ${expected.toFixed(2)}, counted_cash = ${b.counted_cash} where id = ${id} returning *`)[0], difference: diff.toFixed(2) }
  })
}
