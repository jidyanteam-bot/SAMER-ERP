import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, list, monthEnd, need, nextNumber, notFound, one, prorate, r2, route, sum, today, zAmount, zDate, zId, zList, zMoney, zRate, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertBank, assertFreeAccounts, post, reverse, type Line } from '../ledger.ts'
import { fxRate, settle } from './trade.ts'

export const zJournal = z.object({
  date: zDate.default(today), memo: z.string().trim().min(1).max(500),
  lines: z.array(z.object({ account_id: zId, debit: zMoney.default('0'), credit: zMoney.default('0'), partner_id: zId.nullish(), cost_center_id: zId.nullish(), project_id: zId.nullish(), memo: z.string().max(500).nullish() })).min(2).max(500),
})
const zPayment = z.object({
  direction: z.enum(['in', 'out']), partner_id: zId, date: zDate.default(today), bank_account_id: zId, currency: z.string().length(3), rate: zRate.nullish(),
  amount: zAmount, method: z.enum(['transfer', 'cash', 'cheque', 'card']).default('transfer'), reference: z.string().max(200).nullish(),
  allocations: z.array(z.object({ invoice_id: zId, amount: zAmount })).optional(),
  advance: z.boolean().default(false), // keep what no invoice takes up as an advance, instead of refusing it as a typing mistake
})

// money in settles customer invoices and supplier credits; money out the opposite
const openFor = (sql: Tx, partner: number, currency: string, direction: string) => sql`select * from invoices where partner_id = ${partner} and currency = ${currency} and settled < total
  and (side, kind) in ${direction === 'in' ? sql`(('sale','invoice'),('purchase','credit'))` : sql`(('purchase','invoice'),('sale','credit'))`} order by due_date, id for no key update`

/** Settles invoices out of a payment and returns the ledger lines that clear them. */
async function allocate(sql: Tx, p: Row, date: string, open: readonly Row[], allocations: { invoice_id: number; amount: string }[]) {
  if (new Set(allocations.map((a) => a.invoice_id)).size !== allocations.length) fail('فاتورة مكررة في التوزيع', 'Duplicate invoice in allocations')
  const gl: Line[] = [], s = p.direction === 'in' ? 1 : -1
  let relieved = D(0)
  for (const a of allocations) {
    const i = open.find((x) => x.id === a.invoice_id) ?? fail('الفاتورة غير مفتوحة لهذا الطرف أو بعملة أخرى', 'Invoice is not open for this partner in this currency')
    if (date < i.date) fail(`تاريخ الدفعة قبل تاريخ الفاتورة ${i.number}`, `Payment date is before invoice ${i.number}`)
    const base = await settle(sql, i.id, a.amount)
    await sql`insert into payment_allocations ${sql({ payment_id: p.id, invoice_id: i.id, date, amount: a.amount, base_amount: base.toFixed(2) })}`
    gl.push({ account: i.side === 'sale' ? 'receivable' : 'payable', amount: base.times(-s), partner: p.partner_id })
    relieved = relieved.plus(base)
  }
  return { gl, relieved, s }
}

export async function pay(ctx: Ctx, b: z.output<typeof zPayment>) {
  const { sql, user } = ctx
  await assertBank(sql, b.bank_account_id)
  const partner = await one(sql, sql`select * from partners where id = ${b.partner_id} for no key update`)
  const open = await openFor(sql, b.partner_id, b.currency, b.direction)
  let allocations = b.allocations
  if (!allocations) { // oldest first
    let left = D(b.amount)
    allocations = []
    for (const i of open) {
      if (left.lte(0)) break
      const due = D(i.total).minus(i.settled), take = left.lt(due) ? left : due
      if (i.date > b.date) continue
      allocations.push({ invoice_id: i.id, amount: take.toFixed(2) })
      left = left.minus(take)
    }
    if (left.gt(0) && !b.advance) fail(`المبلغ يزيد عن المستحق بمقدار ${left}`, `Amount exceeds what is due by ${left}`)
  }
  const rest = D(b.amount).minus(sum(allocations.map((a) => a.amount)))
  if (rest.lt(0) || (rest.gt(0) && !b.advance)) fail('مجموع التوزيع لا يساوي مبلغ الدفعة', 'Allocations do not add up to the payment amount')

  const rate = await fxRate(sql, b.currency, b.rate)
  const cash = r2(D(b.amount).times(rate)), restBase = allocations.length ? r2(rest.times(rate)) : cash
  if (cash.lte(0)) fail('قيمة الدفعة بالعملة الأساسية صفر', 'Payment is worth nothing in base currency')
  // an advance from a customer sits with receivables, an advance to a supplier with payables
  const side = (b.direction === 'in' ? partner.is_customer : !partner.is_supplier) ? 'sale' : 'purchase'
  const [p] = await sql`insert into payments ${sql({ number: await nextNumber(sql, b.direction === 'in' ? 'RCT' : 'PAY', b.date), direction: b.direction, partner_id: b.partner_id, date: b.date, bank_account_id: b.bank_account_id, currency: b.currency, rate, amount: b.amount, base_amount: cash.toFixed(2), method: b.method, reference: b.reference ?? null, created_by: user.id,
    unallocated: rest.toFixed(2), unallocated_base: restBase.toFixed(2), advance_side: rest.gt(0) ? side : null })} returning *`
  const { gl, relieved, s } = await allocate(sql, p!, b.date, open, allocations)
  gl.push({ account: b.bank_account_id, amount: cash.times(s) }, { account: side === 'sale' ? 'receivable' : 'payable', amount: restBase.times(-s), partner: b.partner_id }, { account: 'fx_difference', amount: relieved.plus(restBase).minus(cash).times(s) })
  await post(ctx, { date: b.date, memo: `${b.direction === 'in' ? 'سند قبض' : 'سند صرف'} ${p!.number}`, source: ['payment', p!.id], lines: gl })
  return p!
}

/** Uses an advance that is already in the books to settle invoices that came later. */
async function applyAdvance(ctx: Ctx, id: number, b: { date: string; allocations?: { invoice_id: number; amount: string }[] }) {
  const { sql } = ctx
  const [who] = await sql`select partner_id from payments where id = ${id}`
  if (!who) return notFound()
  await sql`select 1 from partners where id = ${who.partner_id} for no key update`
  const p = await one(sql, sql`select * from payments where id = ${id} for no key update`)
  if (p.status !== 'posted' || D(p.unallocated).isZero()) fail('لا يوجد رصيد غير موزع في هذه الدفعة', 'This payment has nothing left to allocate')
  if (b.date < p.date) fail('التاريخ قبل تاريخ الدفعة', 'The date is before the payment')
  const open = await openFor(sql, p.partner_id, p.currency, p.direction)
  let allocations = b.allocations
  if (!allocations) {
    let left = D(p.unallocated)
    allocations = []
    for (const i of open) { const due = D(i.total).minus(i.settled), take = left.lt(due) ? left : due; if (take.gt(0) && i.date <= b.date) { allocations.push({ invoice_id: i.id, amount: take.toFixed(2) }); left = left.minus(take) } }
    if (!allocations.length) fail('لا توجد فواتير مفتوحة لهذا الطرف بهذه العملة', 'This partner has no open invoices in this currency')
  }
  const used = sum(allocations.map((a) => a.amount))
  if (used.gt(p.unallocated)) fail(`المتبقي من الدفعة ${D(p.unallocated)} فقط`, `Only ${D(p.unallocated)} of the payment is left`)
  const base = prorate(p.unallocated_base, used, p.unallocated)
  const { gl, relieved, s } = await allocate(sql, p, b.date, open, allocations)
  gl.push({ account: p.advance_side === 'sale' ? 'receivable' : 'payable', amount: base.times(s), partner: p.partner_id }, { account: 'fx_difference', amount: relieved.minus(base).times(s) })
  await post(ctx, { date: b.date, memo: `توزيع دفعة مقدمة ${p.number}`, source: ['payment', id], lines: gl })
  return (await sql`update payments set unallocated = unallocated - ${used.toFixed(2)}, unallocated_base = unallocated_base - ${base.toFixed(2)} where id = ${id} returning *`)[0]
}

export function financeRoutes(app: FastifyInstance) {
  const tag = 'Finance'
  // ── Journal ──
  const entries = (sql: Tx) => sql`select e.*, u.name as creator, (select sum(debit) from journal_lines where entry_id = e.id) as total, r.number as reversed_by
    from journal_entries e left join users u on u.id = e.created_by left join journal_entries r on r.reverses_id = e.id`
  route(app, { method: 'GET', url: '/journal', perm: 'finance:read', tag, summary: 'Journal entries', query: zList }, ({ sql, query }) => list(sql, entries(sql), query, { search: ['number', 'memo'], filters: ['kind', 'source_type'], order: 'x.id desc' }))
  route(app, { method: 'GET', url: '/journal/:id', perm: 'finance:read', tag, summary: 'Journal entry' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select * from (${entries(sql)}) x where id = ${id}`)),
    lines: await sql`select l.*, a.code, a.name as account, a.name_en as account_en, p.name as partner, c.name as cost_center, j.name as project from journal_lines l join accounts a on a.id = l.account_id
      left join partners p on p.id = l.partner_id left join cost_centers c on c.id = l.cost_center_id left join projects j on j.id = l.project_id where entry_id = ${id} order by l.id`,
  }))
  route(app, { method: 'POST', url: '/journal', perm: 'finance:write', tag, summary: 'Post a manual entry', body: zJournal }, async (c) => {
    const { body: b } = c
    for (const l of b.lines) if (D(l.debit).isZero() === D(l.credit).isZero()) fail('كل سطر يجب أن يكون مديناً أو دائناً فقط', 'Each line must be either a debit or a credit')
    await assertFreeAccounts(c.sql, b.lines.map((l) => l.account_id))
    return post(c, { date: b.date, memo: b.memo, kind: 'manual', lines: b.lines.map((l) => ({ account: l.account_id, amount: D(l.debit).minus(l.credit), partner: l.partner_id, cc: l.cost_center_id, project: l.project_id, memo: l.memo })) })
  })
  route(app, { method: 'PUT', url: '/journal/:id', perm: 'finance:approve', tag, summary: 'Correct the text of an entry; figures, accounts and dates never change', body: z.object({ memo: z.string().trim().min(1).max(500) }) }, ({ sql, id, body: b }) => one(sql, sql`update journal_entries set memo = ${b.memo} where id = ${id} returning *`))
  route(app, { method: 'POST', url: '/journal/:id/reverse', perm: 'finance:approve', tag, summary: 'Reverse a manual entry', body: z.object({ date: zDate.default(today) }) }, async (c) => {
    const e = await one(c.sql, c.sql`select * from (${entries(c.sql)}) x where id = ${c.id}`)
    if (e.kind !== 'manual') fail('القيود الآلية تُعكس من مستندها الأصلي', 'Automatic entries are reversed from their source document')
    if (e.reversed_by) fail(`سبق عكس القيد بالقيد ${e.reversed_by}`, `Already reversed by ${e.reversed_by}`)
    return reverse(c, c.id, c.body.date, `عكس ${e.number}: ${e.memo}`)
  })

  // ── Payments ──
  const payments = (sql: Tx) => sql`select p.*, p.unallocated > 0 as has_advance, x.name as partner, a.name as bank, a.name_en as bank_en from payments p join partners x on x.id = p.partner_id join accounts a on a.id = p.bank_account_id`
  route(app, { method: 'GET', url: '/payments', perm: 'finance:read', tag, summary: 'Receipts and payments', query: zList }, ({ sql, query }) => list(sql, payments(sql), query, { search: ['number', 'partner', 'reference'], filters: ['direction', 'status', 'partner_id', 'has_advance'] }))
  route(app, { method: 'GET', url: '/payments/:id', perm: 'finance:read', tag, summary: 'Payment details' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select * from (${payments(sql)}) x where id = ${id}`)),
    allocations: await sql`select a.*, i.number, i.side from payment_allocations a join invoices i on i.id = a.invoice_id where payment_id = ${id}`,
  }))
  route(app, { method: 'PUT', url: '/payments/:id', perm: 'finance:write', tag, summary: 'Change method and reference of a voucher', body: z.object({ method: zPayment.shape.method, reference: z.string().max(200).nullish() }) }, async ({ sql, id, body: b }) => {
    const p = await one(sql, sql`select * from payments where id = ${id} for no key update`)
    if (p.status !== 'posted') fail('السند ملغى', 'The voucher is void')
    return (await sql`update payments set ${sql({ method: b.method, reference: b.reference || null })} where id = ${id} returning *`)[0]
  })
  route(app, { method: 'GET', url: '/open-items', perm: 'finance:read', tag, summary: 'Open invoices of a partner', query: z.object({ partner_id: zId }) }, ({ sql, query }) =>
    sql`select id, number, side, kind, date, due_date, currency, total, total - settled as open, case when (side = 'sale') = (kind = 'invoice') then 'in' else 'out' end as direction from invoices where partner_id = ${query.partner_id} and settled < total order by due_date, id`)
  route(app, { method: 'POST', url: '/payments', perm: 'finance:write', tag, summary: 'Record a receipt or payment', body: zPayment }, (c) => pay(c, c.body))
  route(app, { method: 'POST', url: '/payments/:id/allocate', perm: 'finance:write', tag, summary: 'Use an advance to settle invoices (oldest first unless told otherwise)', body: z.object({ date: zDate.default(today), allocations: z.array(z.object({ invoice_id: zId, amount: zAmount })).min(1).optional() }) }, (c) => applyAdvance(c, c.id, c.body))
  route(app, { method: 'POST', url: '/payments/:id/void', perm: 'finance:approve', tag, summary: 'Void a payment', body: z.object({ date: zDate.default(today) }) }, async (c) => {
    const { sql, id } = c
    const p = await one(sql, sql`select * from payments where id = ${id} for no key update`)
    if (p.status !== 'posted') fail('الدفعة ملغاة مسبقاً', 'Payment is already void')
    const entries = await sql`select id, date from journal_entries where source_type = 'payment' and source_id = ${id} and kind = 'auto' order by id`
    if (entries.some((e) => c.body.date < e.date)) fail('تاريخ الإلغاء قبل تاريخ الدفعة أو توزيعها', 'Void date is before the payment date')
    if ((await sql`select 1 from bank_matches m join journal_lines l on l.id = m.journal_line_id where l.entry_id = any(${entries.map((e) => e.id as number)})`).length) fail('الدفعة مطابقة مع كشف البنك؛ ألغِ المطابقة أولاً', 'The payment is matched to a bank statement; undo the match first')
    await sql`update invoices i set settled = settled - a.amount, settled_base = settled_base - a.base_amount from (select invoice_id, sum(amount) as amount, sum(base_amount) as base_amount from payment_allocations where payment_id = ${id} group by 1) a where i.id = a.invoice_id`
    for (const e of entries) await reverse(c, e.id, c.body.date, `إلغاء ${p.number}`)
    return (await sql`update payments set status = 'void', unallocated = 0, unallocated_base = 0 where id = ${id} returning *`)[0]
  })

  // ── Periods ──
  route(app, { method: 'GET', url: '/periods', perm: 'finance:read', tag, summary: 'Fiscal periods of a year', query: z.object({ year: z.coerce.number().int().min(2000).max(2100) }) }, ({ sql, query }) =>
    sql`select ${query.year}::int as year, m as month, p.closed_at, u.name as closed_by, (select count(*)::int from journal_entries where extract(year from date) = ${query.year} and extract(month from date) = m) as entries
      from generate_series(1, 12) m left join periods p on p.year = ${query.year} and p.month = m left join users u on u.id = p.closed_by order by m`)
  const zPeriod = z.object({ year: z.coerce.number().int().min(2000).max(2100), month: z.coerce.number().int().min(1).max(12) })
  route(app, { method: 'POST', url: '/periods/close', perm: 'finance:approve', tag, summary: 'Close a month', body: zPeriod }, async (c) => closeMonth(c, c.body.year, c.body.month))
  route(app, { method: 'POST', url: '/periods/reopen', perm: 'finance:approve', tag, summary: 'Reopen a month', body: zPeriod }, async ({ sql, body, user }) => {
    need(user, 'admin:write')
    await sql`delete from periods where year = ${body.year} and month = ${body.month}`
  })
  route(app, { method: 'POST', url: '/periods/close-year', perm: 'finance:approve', tag, summary: 'Year-end: move profit to retained earnings and lock the year', body: z.object({ year: z.coerce.number().int().min(2000).max(2100) }) }, async (c) => {
    const { sql, body: { year } } = c
    const end = monthEnd(year, 12)
    if (end > today()) fail('لم تنتهِ السنة بعد', 'The year is not over yet')
    for (let m = 1; m <= 12; m++) await sql`select pg_advisory_xact_lock(4711, ${year * 100 + m}::int)`
    // balances since inception net of earlier closings: a re-run after reopening only moves the difference
    const rows = await sql`select l.account_id, sum(l.debit - l.credit) as bal from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
      where a.type in ('income','expense') and e.date <= ${end} group by l.account_id having sum(l.debit - l.credit) <> 0`
    const entry = rows.length ? await post(c, { date: end, memo: `إقفال سنة ${year}`, kind: 'closing', lines: [...rows.map((r) => ({ account: r.account_id as number, amount: D(r.bal).neg() })), { account: 'retained_earnings', amount: sum(rows.map((r) => r.bal)) }] }) : null
    for (let m = 1; m <= 12; m++) await sql`insert into periods (year, month, closed_by) values (${year}, ${m}, ${c.user.id}) on conflict do nothing`
    return entry
  })

  // ── Account determination ──
  route(app, { method: 'GET', url: '/account-map', perm: 'finance:read', tag, summary: 'Which account each business event posts to' }, ({ sql }) => sql`select m.*, a.code, a.name as account, a.name_en as account_en from account_map m join accounts a on a.id = m.account_id order by a.code`)
  route(app, { method: 'PUT', url: '/account-map/:key', perm: 'admin:write', tag, summary: 'Change account determination', body: z.object({ account_id: zId }) }, async ({ sql, params, body }) => {
    const m = await one(sql, sql`select m.*, a.type, a.is_control from account_map m join accounts a on a.id = m.account_id where key = ${params.key} for no key update of m`)
    const n = await one(sql, sql`select * from accounts where id = ${body.account_id}`)
    if (n.is_group || !n.active || n.type !== m.type || n.is_control !== m.is_control) fail('الحساب البديل يجب أن يكون من نفس الطبيعة', 'The replacement account must be of the same nature')
    const [b] = await sql`select coalesce(sum(debit - credit), 0) as b from journal_lines where account_id = ${m.account_id}`
    if (m.is_control && !D(b!.b).isZero()) fail('للحساب الحالي رصيد؛ لا يمكن تغييره', 'The current account carries a balance and cannot be replaced')
    return (await sql`update account_map set account_id = ${body.account_id} where key = ${params.key} returning *`)[0]
  })
}

async function closeMonth({ sql, user }: Ctx, year: number, month: number): Promise<Row | undefined> {
  await sql`select pg_advisory_xact_lock(4711, ${year * 100 + month}::int)`
  return (await sql`insert into periods (year, month, closed_by) values (${year}, ${month}, ${user.id}) on conflict do nothing returning *`)[0]
}
