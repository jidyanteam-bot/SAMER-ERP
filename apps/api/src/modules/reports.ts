import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, can, one, route, sum, today, zDate, zId } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { billDifferences, truckDifferences } from './shipping.ts'

const yearStart = () => `${today().slice(0, 4)}-01-01`
const zRange = z.object({ from: zDate.default(yearStart), to: zDate.default(today), cost_center_id: zId.optional(), project_id: zId.optional() })
const zAsOf = z.object({ to: zDate.default(today) })

/** Every sub-ledger must equal its control account in the GL, always. Any difference is a bug or tampering. */
export async function integrity(sql: Tx): Promise<Row[]> {
  const gl = async (...keys: string[]) => (await sql`select coalesce(sum(debit - credit), 0) as v from journal_lines where account_id in (select account_id from account_map where key = any(${keys}))`)[0]!.v
  const val = async (q: Promise<any>) => (await q)[0].v
  const open = (side: string) => val(sql`select coalesce(sum(base), 0) as v from open_balances where side = ${side}`)
  const row = (key: string, name: string, name_en: string, sub: any, ledger: any) => ({ key, name, name_en, subledger: D(sub).toFixed(2), ledger: D(ledger).toFixed(2), difference: D(sub).minus(ledger).toFixed(2), ok: D(sub).eq(ledger) })
  return [
    row('ar', 'العملاء: الفواتير المفتوحة والدفعات المقدمة = الذمم المدينة', 'Customers: open invoices and advances = receivables account', await open('sale'), await gl('receivable')),
    row('ap', 'الموردون: الفواتير المفتوحة والدفعات المقدمة = الذمم الدائنة', 'Suppliers: open invoices and advances = payables account', await open('purchase'), D(await gl('payable')).neg()),
    row('stock', 'المخزون: قيمة الأرصدة = حسابات المخزون', 'Stock valuation = inventory accounts', await val(sql`select coalesce(sum(value), 0) as v from stock_balances`), await gl('inventory_goods', 'inventory_raw', 'inventory_finished')),
    row('grni', 'المشتريات: مستلم غير مفوتر = الحساب الوسيط', 'Received not invoiced = GR/IR account', await val(sql`select coalesce(sum(moved_value - relieved_value), 0) as v from order_lines l join orders o on o.id = l.order_id where o.side = 'purchase'`), D(await gl('grni')).neg()),
    row('wip', 'التصنيع: أوامر مفتوحة = إنتاج تحت التشغيل', 'Open production = work in progress account', await val(sql`select coalesce(sum(wip_value), 0) as v from production_orders`), await gl('wip')),
    row('assets', 'الأصول: التكلفة = حساب الأصول الثابتة', 'Asset register cost = fixed assets account', await val(sql`select coalesce(sum(cost), 0) as v from assets where status = 'active'`), await gl('asset_cost')),
    row('depreciation', 'الأصول: مجمع الإهلاك = حساب المجمع', 'Accumulated depreciation = GL account', await val(sql`select coalesce(sum(accumulated), 0) as v from assets where status = 'active'`), D(await gl('asset_accumulated')).neg()),
    row('payroll', 'الرواتب: مسيّرات غير مصروفة = رواتب مستحقة', 'Unpaid payroll = salaries payable account', await val(sql`select coalesce(sum(net), 0) as v from payroll_runs where status = 'posted'`), D(await gl('salaries_payable')).neg()),
    row('moves', 'المخزون: مجموع الحركات = الأرصدة (قيمة)', 'Sum of stock moves = balances (value)', await val(sql`select coalesce(sum(value), 0) as v from stock_moves`), await val(sql`select coalesce(sum(value), 0) as v from stock_balances`)),
    row('quantities', 'المخزون: أصناف تختلف كمياتها عن حركاتها', 'Products whose quantity differs from their moves', await val(sql`select count(*) as v from (select product_id, warehouse_id, sum(qty) as q from stock_moves group by 1, 2) m full join stock_balances b using (product_id, warehouse_id) where coalesce(m.q, 0) <> coalesce(b.qty, 0)`), 0),
    row('lots', 'المخزون: أصناف تختلف تشغيلاتها عن رصيدها', 'Products whose batches differ from their balance', await val(sql`select count(*) as v from stock_balances b join products p on p.id = b.product_id where p.track_lots and b.qty <> coalesce((select sum(x.qty) from lot_balances x join lots l on l.id = x.lot_id where l.product_id = b.product_id and x.warehouse_id = b.warehouse_id), 0)`), 0),
    row('transit', 'النقل: أصناف تختلف كميتها بالطريق عن أوامر النقل', 'Products whose stock on the road differs from open transfers', await val(sql`select count(*) as v from (select product_id, sum(shipped_qty - received_qty - damaged_qty - lost_qty) as q from transfer_lines group by 1) t full join (select b.product_id, b.qty from stock_balances b join warehouses w on w.id = b.warehouse_id where w.kind = 'transit') s using (product_id) where coalesce(t.q, 0) <> coalesce(s.qty, 0)`), 0),
    row('trucks', 'الشحن: أصناف يختلف رصيدها على الشاحنات عن فواتير الشحن المفتوحة', 'Products whose stock on the trucks differs from the open shipping bills', await val(truckDifferences(sql)), 0),
    row('ship_bills', 'الشحن: أسطر تخالف كمياتها مستندات التحميل والمرتجع والتالف', 'Shipping bill lines that differ from their load, return and damage documents', await val(billDifferences(sql)), 0),
    row('allocated', 'التخصيص: أصناف خُصص منها أكثر من الرصيد', 'Products allocated beyond their stock', await val(sql`select count(*) as v from (select product_id, warehouse_id, sum(qty) as q from allocations group by 1, 2) a left join stock_balances b using (product_id, warehouse_id) where a.q > coalesce(b.qty, 0)`), 0),
    row('reservations', 'الحجوزات: أسطر تخالف كميتها المصروفة مستنداتها', 'Reservation lines whose issued quantity differs from their documents', await val(sql`select count(*) as v from (select l.id from reservation_lines l left join inventory_doc_lines x on x.reservation_line_id = l.id group by l.id having l.issued_qty <> coalesce(sum(x.qty - x.returned_qty), 0)) z`), 0),
    row('bins', 'الأرفف: أصناف في الأرفف أكثر من رصيدها', 'Products with more in bins than in stock', await val(sql`select count(*) as v from (select k.warehouse_id, b.product_id, b.lot_id, sum(b.qty) as q from bin_balances b join bins k on k.id = b.bin_id group by 1, 2, 3) x
      where x.q > coalesce(case when x.lot_id is null then (select qty from stock_balances s where s.product_id = x.product_id and s.warehouse_id = x.warehouse_id) else (select qty from lot_balances l where l.lot_id = x.lot_id and l.warehouse_id = x.warehouse_id) end, 0)`), 0),
    row('inspections', 'الجودة: كميات تحت الفحص غير موجودة في المعزول', 'Quantities under inspection missing from blocked stock', await val(sql`select count(*) as v from (select product_id, warehouse_id, sum(qty) as q from inspections where status = 'open' group by 1, 2) i left join warehouses w on w.kind = 'blocked' and w.parent_id = i.warehouse_id left join stock_balances b on b.product_id = i.product_id and b.warehouse_id = w.id where i.q > coalesce(b.qty, 0)`), 0),
    row('claims', 'المصروفات: مطالبات معتمدة غير مصروفة = مستحقات الموظفين', 'Unpaid expense claims = employee expenses payable', await val(sql`select coalesce(sum(total), 0) as v from claims where status = 'approved'`), D(await gl('staff_payable')).neg()),
    row('eos', 'نهاية الخدمة: مخصص الموظفين = حساب المخصص', 'End of service: provision per employee = provision account', await val(sql`select coalesce(sum(amount), 0) as v from eos_entries`), D(await gl('eos_provision')).neg()),
    row('einvoices', 'الفوترة الإلكترونية: فواتير انقطعت سلسلتها', 'E-invoices whose chain is broken', await val(sql`select count(*) as v from (select previous_hash, lag(hash) over (order by icv) as h, icv, lag(icv) over (order by icv) as p from einvoices) x where h is not null and (h <> previous_hash or icv <> p + 1)`), 0),
    row('trial', 'الأستاذ العام: إجمالي المدين = إجمالي الدائن', 'General ledger: total debit = total credit', await val(sql`select coalesce(sum(debit), 0) as v from journal_lines`), await val(sql`select coalesce(sum(credit), 0) as v from journal_lines`)),
  ]
}

async function profit(sql: Tx, q: { from: string; to: string; cost_center_id?: number; project_id?: number }) {
  const rows = await sql`select a.id, a.code, a.name, a.name_en, a.type, sum(l.credit - l.debit) as amount from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
    where a.type in ('income','expense') and e.kind <> 'closing' and e.date between ${q.from} and ${q.to}
    ${q.cost_center_id ? sql`and l.cost_center_id = ${q.cost_center_id}` : sql``} ${q.project_id ? sql`and l.project_id = ${q.project_id}` : sql``}
    group by a.id having sum(l.credit - l.debit) <> 0 order by a.code`
  const income = rows.filter((r) => r.type === 'income'), expenses = rows.filter((r) => r.type === 'expense').map((r) => ({ ...r, amount: D(r.amount).neg().toFixed(2) } as Row))
  const ti = sum(income.map((r) => r.amount)), te = sum(expenses.map((r) => r.amount))
  return { income, expenses, total_income: ti.toFixed(2), total_expenses: te.toFixed(2), net: ti.minus(te).toFixed(2) }
}

export function reportRoutes(app: FastifyInstance) {
  const tag = 'Reports', perm = 'finance:read'
  route(app, { method: 'GET', url: '/reports/integrity', perm, tag, summary: 'Sub-ledger to GL reconciliation' }, ({ sql }) => integrity(sql))
  route(app, { method: 'GET', url: '/reports/trial-balance', perm, tag, summary: 'Trial balance', query: zRange }, ({ sql, query: q }) =>
    sql`select a.id, a.code, a.name, a.name_en, a.type, coalesce(sum(l.debit - l.credit) filter (where e.date < ${q.from}), 0) as opening, coalesce(sum(l.debit) filter (where e.date >= ${q.from}), 0) as debit, coalesce(sum(l.credit) filter (where e.date >= ${q.from}), 0) as credit, sum(l.debit - l.credit) as closing
      from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.date <= ${q.to} group by a.id order by a.code`)
  route(app, { method: 'GET', url: '/reports/income-statement', perm, tag, summary: 'Income statement', query: zRange }, ({ sql, query }) => profit(sql, query))
  route(app, { method: 'GET', url: '/reports/balance-sheet', perm, tag, summary: 'Balance sheet', query: zAsOf }, async ({ sql, query: q }) => {
    const rows = await sql`select a.id, a.code, a.name, a.name_en, a.type, sum(l.debit - l.credit) as bal from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where e.date <= ${q.to} group by a.id having sum(l.debit - l.credit) <> 0 order by a.code`
    const part = (t: string, s: number) => rows.filter((r) => r.type === t).map(({ bal, ...r }) => ({ ...r, amount: D(bal).times(s).toFixed(2) }))
    const assets = part('asset', 1), liabilities = part('liability', -1), equity: Row[] = part('equity', -1)
    const earnings = sum(rows.filter((r) => ['income', 'expense'].includes(r.type)).map((r) => D(r.bal).neg()))
    if (!earnings.isZero()) equity.push({ id: 0, code: '', name: 'أرباح غير مقفلة', name_en: 'Unclosed earnings', amount: earnings.toFixed(2) })
    const t = (x: Row[]) => sum(x.map((r) => r.amount)).toFixed(2)
    return { assets, liabilities, equity, total_assets: t(assets), total_liabilities: t(liabilities), total_equity: t(equity), balanced: D(t(assets)).eq(D(t(liabilities)).plus(t(equity))) }
  })
  route(app, { method: 'GET', url: '/reports/statement', perm, tag, summary: 'Account or partner statement', query: zRange.extend({ account_id: zId.optional(), partner_id: zId.optional() }).refine((q) => q.account_id || q.partner_id, 'account_id or partner_id is required') }, async ({ sql, query: q }) => {
    const where = q.partner_id ? sql`l.partner_id = ${q.partner_id} and l.account_id in (select account_id from account_map where key in ('receivable','payable'))` : sql`l.account_id = ${q.account_id!}`
    const [o] = await sql`select coalesce(sum(debit - credit), 0) as v from journal_lines l join journal_entries e on e.id = l.entry_id where ${where} and e.date < ${q.from}`
    const rows = await sql`select l.id, e.id as entry_id, e.date, e.number, e.memo, l.debit, l.credit, ${o!.v}::numeric + sum(l.debit - l.credit) over (order by e.date, l.id) as balance from journal_lines l join journal_entries e on e.id = l.entry_id where ${where} and e.date between ${q.from} and ${q.to} order by e.date, l.id`
    return { opening: o!.v, rows, closing: rows.at(-1)?.balance ?? o!.v }
  })
  route(app, { method: 'GET', url: '/reports/aging', perm, tag, summary: 'Receivables / payables aging (company currency)', query: z.object({ side: z.enum(['sale', 'purchase']) }) }, ({ sql, query: q }) => {
    const t = today()
    const v = sql`base`
    const b = (from: string | null, to: string | null) => sql`coalesce(sum(${v}) filter (where ${to ? sql`due_date <= ${to}` : sql`true`} and ${from ? sql`due_date > ${from}` : sql`true`}), 0)`
    return sql`select p.id, p.code, p.name, ${b(addDays(t, -1), null)} as current, ${b(addDays(t, -31), addDays(t, -1))} as d30, ${b(addDays(t, -61), addDays(t, -31))} as d60, ${b(addDays(t, -91), addDays(t, -61))} as d90, ${b(null, addDays(t, -91))} as older, sum(${v}) as total
      from open_balances i join partners p on p.id = i.partner_id where i.side = ${q.side} group by p.id order by total desc`
  })
  route(app, { method: 'GET', url: '/reports/vat', perm, tag, summary: 'VAT return', query: zRange }, async ({ sql, query: q }) => {
    const rows = await sql`select side, tax_rate, sum(round(l.net * i.rate, 2) * case kind when 'credit' then -1 else 1 end) as net, sum(round(l.tax * i.rate, 2) * case kind when 'credit' then -1 else 1 end) as tax
      from invoice_lines l join invoices i on i.id = l.invoice_id where i.date between ${q.from} and ${q.to} group by side, tax_rate order by side desc, tax_rate desc`
    const t = (s: string) => sum(rows.filter((r) => r.side === s).map((r) => r.tax))
    return { rows, output: t('sale').toFixed(2), input: t('purchase').toFixed(2), payable: t('sale').minus(t('purchase')).toFixed(2) }
  })
  route(app, { method: 'GET', url: '/reports/cost-centers', perm, tag, summary: 'Profitability by cost center', query: zRange }, ({ sql, query: q }) =>
    sql`select coalesce(c.code, '—') as code, coalesce(c.name, 'غير موزع') as name, coalesce(sum(l.credit - l.debit) filter (where a.type = 'income'), 0) as income, coalesce(sum(l.debit - l.credit) filter (where a.type = 'expense'), 0) as expense, sum(l.credit - l.debit) as net
      from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id left join cost_centers c on c.id = l.cost_center_id where a.type in ('income','expense') and e.kind <> 'closing' and e.date between ${q.from} and ${q.to} group by c.id order by c.code nulls last`)
  route(app, { method: 'GET', url: '/reports/budget', perm, tag, summary: 'Budget vs actual', query: z.object({ year: z.coerce.number().int().min(2000).max(2100) }) }, ({ sql, query: q }) =>
    sql`select b.id, a.code, a.name, a.name_en, c.name as cost_center, b.amount as budget, x.actual, b.amount - x.actual as remaining, case when b.amount > 0 then round(x.actual / b.amount * 100, 1) else 0 end as used_pct
      from budgets b join accounts a on a.id = b.account_id left join cost_centers c on c.id = b.cost_center_id
      cross join lateral (select coalesce(sum((l.debit - l.credit) * case when a.type in ('income','liability','equity') then -1 else 1 end), 0) as actual from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = b.account_id and (b.cost_center_id is null or l.cost_center_id = b.cost_center_id) and e.kind <> 'closing' and extract(year from e.date) = b.year) x
      where b.year = ${q.year} order by a.code`)
  route(app, { method: 'GET', url: '/reports/cash-flow', perm, tag, summary: 'Cash movements by source', query: zRange }, async ({ sql, query: q }) => {
    const [o] = await sql`select coalesce(sum(l.debit - l.credit), 0) as v from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where a.is_bank and e.date < ${q.from}`
    const rows = await sql`select coalesce(e.source_type, 'manual') as source, sum(l.debit) as inflow, sum(l.credit) as outflow, sum(l.debit - l.credit) as net from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id where a.is_bank and e.date between ${q.from} and ${q.to} group by 1 order by 1`
    return { opening: o!.v, rows, closing: sum([o!.v, ...rows.map((r) => r.net)]).toFixed(2) }
  })

  // Each tile appears only when the user may read that department.
  route(app, { method: 'GET', url: '/dashboard', perm: null, tag, summary: 'Dashboard' }, async ({ sql, user }) => {
    const r = (m: string) => can(user, `${m}:read`)
    const out: Row = {}, due = async (kind: string) => (await sql`select count(*)::int as n from recurring where kind = ${kind} and status = 'active' and next_date <= ${today()}`)[0]!.n
    if (r('finance')) {
      out.finance = {
        ...(await profit(sql, { from: yearStart(), to: today() })), income: undefined, expenses: undefined,
        ...(await one(sql, sql`select coalesce(sum(l.debit - l.credit) filter (where a.is_bank), 0) as cash, coalesce(sum(l.debit - l.credit) filter (where a.id = (select account_id from account_map where key = 'receivable')), 0) as receivable, coalesce(sum(l.credit - l.debit) filter (where a.id = (select account_id from account_map where key = 'payable')), 0) as payable from journal_lines l join accounts a on a.id = l.account_id`)),
        months: await sql`select to_char(m, 'YYYY-MM') as month, coalesce(sum(l.credit - l.debit) filter (where a.type = 'income'), 0)::float as income, coalesce(sum(l.debit - l.credit) filter (where a.type = 'expense'), 0)::float as expense
          from generate_series(date_trunc('month', ${today()}::date) - interval '5 months', date_trunc('month', ${today()}::date), interval '1 month') m left join journal_entries e on date_trunc('month', e.date) = m and e.kind <> 'closing' left join journal_lines l on l.entry_id = e.id left join accounts a on a.id = l.account_id group by m order by m`,
        integrity: (await integrity(sql)).every((x) => x.ok),
        recurring: await due('journal'),
      }
    }
    if (r('sales')) out.sales = {
      subscriptions: await due('sale'),
      ...(await one(sql, sql`select count(*) filter (where status = 'pending')::int as pending, count(*) filter (where status = 'confirmed')::int as open from orders where side = 'sale'`)),
      overdue: (await sql`select count(*)::int as n from invoices where side = 'sale' and kind = 'invoice' and settled < total and due_date < ${today()}`)[0]!.n,
      top: await sql`select p.name, sum(l.net * i.rate * case i.kind when 'credit' then -1 else 1 end)::float as value from invoice_lines l join invoices i on i.id = l.invoice_id join products p on p.id = l.product_id where i.side = 'sale' and i.date >= ${yearStart()} group by p.id order by 2 desc limit 5`,
    }
    if (r('purchase')) out.purchase = await one(sql, sql`select count(*) filter (where status = 'pending')::int as pending, count(*) filter (where status = 'confirmed')::int as open from orders where side = 'purchase'`)
    if (r('inventory')) out.inventory = {
      value: (await sql`select coalesce(sum(value), 0) as v from stock_balances`)[0]!.v,
      low: await sql`select p.id, p.sku, p.name, s.on_hand, s.reserved, p.reorder_point from products p join stock_position s on s.product_id = p.id where p.active and s.on_hand - s.reserved < p.reorder_point order by p.sku limit 8`,
      supply: await one(sql, sql`select (select count(*)::int from requisitions where status = 'pending') as requisitions, (select count(*)::int from waves where status = 'open') as waves,
        (select count(distinct transfer_id)::int from transfer_lines where shipped_qty > received_qty + damaged_qty + lost_qty) as in_transit,
        (select count(distinct l.id)::int from lot_balances b join lots l on l.id = b.lot_id join warehouses w on w.id = b.warehouse_id where b.qty > 0 and w.kind <> 'blocked' and l.expiry_date < ${today()}) as expired,
        (select count(distinct l.id)::int from lot_balances b join lots l on l.id = b.lot_id join warehouses w on w.id = b.warehouse_id where b.qty > 0 and w.kind <> 'blocked' and l.expiry_date between ${today()} and ${today()}::date + 30) as near,
        (select count(*)::int from reservations where status = 'open') as reservations, (select count(*)::int from reservations where status = 'open' and need_date <= ${today()}) as reservations_due,
        (select count(*)::int from ship_bills where status = 'draft' and date <= ${today()}) as ship_load, (select count(*)::int from ship_bills where status = 'loaded' and coalesce(expected_date, date) < ${today()}) as ship_settle, (select count(*)::int from ship_bills where status = 'loaded') as ship_road,
        (select coalesce(sum(b.value), 0) from stock_balances b join warehouses w on w.id = b.warehouse_id where w.kind = 'blocked') as blocked`),
    }
    if (r('manufacturing')) out.manufacturing = await one(sql, sql`select count(*) filter (where status = 'draft')::int as draft, count(*) filter (where status = 'issued')::int as running from production_orders`)
    if (r('hr')) out.hr = await one(sql, sql`select (select count(*)::int from employees where status = 'active') as employees, (select count(*)::int from leaves where status = 'pending') as pending_leaves, (select count(*)::int from claims where status = 'pending') as claims`)
    if (r('assets')) out.assets = await one(sql, sql`select (select count(*)::int from equipment where active and next_service <= ${today()}) as service, (select count(*)::int from work_orders where status = 'open') as jobs`)
    if (r('crm')) out.crm = await one(sql, sql`select count(*)::int as open, (select count(*)::int from tickets where status not in ('solved','closed')) as tickets, coalesce(sum(expected_value * probability / 100), 0)::numeric(18,2) as weighted from opportunities where stage not in ('won','lost')`)
    return out
  })
}
