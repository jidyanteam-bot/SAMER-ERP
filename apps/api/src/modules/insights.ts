import type { FastifyInstance } from 'fastify'
import { D, can, route, today, type Ctx } from '../core.ts'
import type { Row } from '../db.ts'

type Insight = { key: string; level: 'bad' | 'warn' | 'info'; title: [string, string]; detail: [string, string]; link: string; amount?: string; rows?: Row[] }
const money = (v: any) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Number(v))

/** Thirteen weeks ahead: what is in the bank, plus what customers owe, less what is owed to others, each on its due date. Overdue amounts are expected this week. */
async function cash({ sql }: Ctx) {
  const start = today()
  const [bank] = await sql`select coalesce(sum(l.debit - l.credit), 0) as v from journal_lines l join accounts a on a.id = l.account_id where a.is_bank`
  const [pay] = await sql`select coalesce((select net from payroll_runs where status <> 'draft' order by year desc, month desc limit 1), 0) as net, coalesce((select sum(net) from payroll_runs where status = 'posted'), 0) as unpaid`
  const weeks = await sql`with w as (select n, ${start}::date + n * 7 as a, ${start}::date + n * 7 + 6 as b from generate_series(0, 12) n),
    o as (select side, greatest(due_date, ${start}::date) as due, (total - settled) * rate * case kind when 'credit' then -1 else 1 end as v from invoices where total > settled),
    r as (select g::date as due, r.lines, coalesce(c.rate, 1) as rate from recurring r left join currencies c on c.code = r.currency cross join lateral generate_series(r.next_date, ${start}::date + 90, r.every * interval '1 month') g where r.kind = 'sale' and r.status = 'active' and (r.end_date is null or g <= r.end_date)),
    p as (select g::date as due from generate_series(date_trunc('month', ${start}::date), ${start}::date + 90, interval '1 month') g)
    select w.a::text as from, w.b::text as to, coalesce((select sum(v) from o where side = 'sale' and due between w.a and w.b), 0)
        + coalesce((select sum((l->>'qty')::numeric * (l->>'price')::numeric * r.rate) from r, jsonb_array_elements(r.lines) l where greatest(r.due, ${start}::date) between w.a and w.b), 0) as cash_in,
      coalesce((select sum(v) from o where side = 'purchase' and due between w.a and w.b), 0) + (select count(*) from p where (date_trunc('month', p.due) + interval '1 month - 1 day')::date between w.a and w.b) * ${pay!.net}::numeric + case w.n when 0 then ${pay!.unpaid}::numeric else 0 end as cash_out from w order by n`
  let at = D(bank!.v)
  return { opening: at.toFixed(2), weeks: weeks.map((w) => { at = at.plus(w.cash_in).minus(w.cash_out); return { ...w, cash_in: D(w.cash_in).toFixed(2), cash_out: D(w.cash_out).toFixed(2), closing: at.toFixed(2) } as Row }) }
}

/** Looks through the books for what deserves attention. Plain rules over your own data: nothing is guessed and nothing leaves the system. */
async function insights(c: Ctx): Promise<Insight[]> {
  const { sql } = c, on = today(), out: Insight[] = [], may = (m: string) => can(c.user, `${m}:read`)
  const add = (rows: readonly Row[], make: (rows: Row[]) => Omit<Insight, 'rows'>) => { if (rows.length) out.push({ ...make(rows as Row[]), rows: rows.slice(0, 8) as Row[] }) }
  const total = (rows: Row[], k: string) => rows.reduce((s, r) => s.plus(r[k]), D(0)).toFixed(2)

  if (may('finance')) {
    const f = await cash(c), low = f.weeks.find((w) => Number(w.closing) < 0)
    if (low) out.push({ key: 'cash', level: 'bad', title: ['النقد لا يكفي قريباً', 'Cash will run out'], detail: [`يتوقع أن يصبح رصيد البنك والصندوق سالباً في أسبوع ${low.from}. عجّل التحصيل أو أجّل بعض المدفوعات.`, `Bank and cash are expected to fall below zero in the week of ${low.from}. Collect sooner or delay some payments.`], link: '/advisor', amount: low.closing })
    add(await sql`select i.id, i.number as code, p.name, i.date::text as date, i.total * i.rate as amount, x.number as other from invoices i join partners p on p.id = i.partner_id join invoices x on x.partner_id = i.partner_id and x.side = 'purchase' and x.kind = 'invoice' and x.total = i.total and x.currency = i.currency and x.id < i.id and abs(x.date - i.date) <= 10
      where i.side = 'purchase' and i.kind = 'invoice' and i.origin in ('direct','order') and i.date > ${on}::date - 120 and not exists (select 1 from recurring_runs r where r.invoice_id = i.id) order by i.id desc`, (r) => ({ key: 'duplicates', level: 'warn', title: ['فواتير موردين قد تكون مكررة', 'Supplier invoices that may be duplicates'], detail: [`${r.length} فاتورة بالمورد والمبلغ نفسيهما خلال 10 أيام. راجعها قبل الدفع.`, `${r.length} invoices with the same supplier and amount within 10 days. Check them before paying.`], link: '/purchases/invoices', amount: total(r, 'amount') }))
    add(await sql`select a.code, a.name, cur.v as amount, round(prev.v / 3, 2) as usual from accounts a join lateral (select coalesce(sum(l.debit - l.credit), 0) as v from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = a.id and e.kind <> 'closing' and e.date > ${on}::date - 30) cur on true
      join lateral (select coalesce(sum(l.debit - l.credit), 0) as v from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = a.id and e.kind <> 'closing' and e.date > ${on}::date - 120 and e.date <= ${on}::date - 30) prev on true
      where a.type = 'expense' and prev.v > 0 and cur.v > prev.v / 3 * 1.4 and cur.v - prev.v / 3 > 500 and a.id <> (select account_id from account_map where key = 'cogs') order by cur.v - prev.v / 3 desc`, (r) => ({ key: 'expenses', level: 'warn', title: ['مصروفات ارتفعت فوق المعتاد', 'Expenses above their usual level'], detail: [`أعلاها «${r[0]!.name}»: ‏${money(r[0]!.amount)} في آخر 30 يوماً، والمعتاد ${money(r[0]!.usual)}.`, `Highest is ${r[0]!.name}: ${money(r[0]!.amount)} in the last 30 days against a usual ${money(r[0]!.usual)}.`], link: '/reports/income-statement' }))
  }
  if (may('sales')) {
    add(await sql`select p.id, p.code, p.name, sum((i.total - i.settled) * i.rate) as amount, max(${on}::date - i.due_date) as days from invoices i join partners p on p.id = i.partner_id where i.side = 'sale' and i.kind = 'invoice' and i.settled < i.total and i.due_date < ${on} group by p.id order by 4 desc`,
      (r) => ({ key: 'late', level: 'bad', title: ['عملاء تأخروا في السداد', 'Customers who are late'], detail: [`${r.length} عميلاً، وأكبرهم «${r[0]!.name}» بمبلغ ${money(r[0]!.amount)} وتأخر ${r[0]!.days} يوماً.`, `${r.length} customers. The largest is ${r[0]!.name}: ${money(r[0]!.amount)}, ${r[0]!.days} days late.`], link: '/reports/aging', amount: total(r, 'amount') }))
    add(await sql`select p.id, p.code, p.name, max(o.date)::text as last, count(*)::int as orders, round((max(o.date) - min(o.date))::numeric / nullif(count(*) - 1, 0)) as every, ${on}::date - max(o.date) as days from orders o join partners p on p.id = o.partner_id where o.side = 'sale' and o.status in ('confirmed','done') and p.id not in (select customer_id from pos_registers)
      group by p.id having count(*) >= 3 and ${on}::date - max(o.date) > 30 and ${on}::date - max(o.date) > 2 * (max(o.date) - min(o.date))::numeric / (count(*) - 1) order by count(*) desc`,
      (r) => ({ key: 'silent', level: 'info', title: ['عملاء توقفوا عن الشراء', 'Customers who stopped buying'], detail: [`«${r[0]!.name}» كان يطلب كل ${r[0]!.every} يوماً تقريباً، ومضى ${r[0]!.days} يوماً بلا طلب.`, `${r[0]!.name} ordered about every ${r[0]!.every} days, and has not ordered for ${r[0]!.days}.`], link: '/partners' }))
    if (may('inventory')) add(await sql`with s as (select l.product_id, i.date > ${on}::date - 30 as recent, sum(l.net * i.rate) as net, sum(l.qty) as qty from invoice_lines l join invoices i on i.id = l.invoice_id where i.side = 'sale' and i.kind = 'invoice' and l.product_id is not null and i.date > ${on}::date - 120 group by 1, 2),
        k as (select product_id, sum(value) / nullif(sum(qty), 0) as cost from stock_balances group by 1)
        select p.id, p.sku as code, p.name, round(n.net / n.qty, 2) as price, round(k.cost, 2) as cost, round((n.net / n.qty - k.cost) * 100 / nullif(n.net / n.qty, 0), 1) as margin, round((o.net / o.qty - k.cost) * 100 / nullif(o.net / o.qty, 0), 1) as before from s n join products p on p.id = n.product_id join k on k.product_id = p.id and k.cost > 0 left join s o on o.product_id = n.product_id and not o.recent
        where n.recent and n.qty > 0 and (n.net / n.qty < k.cost or n.net / n.qty < o.net / nullif(o.qty, 0) * 0.9) order by 6`, (r) => ({ key: 'margin', level: r.some((x) => Number(x.margin) < 0) ? 'bad' : 'warn', title: ['أصناف تراجع ربحها', 'Products earning less'], detail: [`${r.length} صنفاً يُباع تحت التكلفة أو بسعر أقل من السابق بعشرة بالمئة. أدناها «${r[0]!.name}» بهامش ${r[0]!.margin}%.`, `${r.length} products sell below cost or 10% below their earlier price. Lowest is ${r[0]!.name} with a margin of ${r[0]!.margin}%.`], link: '/products' }))
    add(await sql`select id, number as code, name, next_date::text as date from recurring where kind = 'sale' and status = 'active' and next_date <= ${on} order by next_date`, (r) => ({ key: 'subscriptions', level: 'warn', title: ['اشتراكات حان إصدار فواتيرها', 'Subscriptions to invoice'], detail: [`${r.length} اشتراكاً لم تصدر فاتورته بعد.`, `${r.length} subscriptions have an invoice due.`], link: '/subscriptions' }))
  }
  if (may('inventory')) {
    add(await sql`select p.id, p.sku as code, p.name, s.on_hand - s.reserved as free, round(u.q / 30, 2) as daily, floor(greatest(s.on_hand - s.reserved, 0) / (u.q / 30))::int as days from products p join stock_position s on s.product_id = p.id
      join (select m.product_id, -sum(m.qty) as q from stock_moves m join shipments h on m.source_type = 'shipment' and h.id = m.source_id where h.kind in ('delivery','reversal') and m.date > ${on}::date - 30 group by 1 having sum(m.qty) < 0) u on u.product_id = p.id where p.active and s.incoming = 0 and greatest(s.on_hand - s.reserved, 0) / (u.q / 30) < 10 order by 6`,
      (r) => ({ key: 'stockout', level: 'bad', title: ['أصناف ستنفد قريباً', 'Products about to run out'], detail: [`«${r[0]!.name}» يكفي ${r[0]!.days} يوماً بمعدل البيع الحالي، ولا يوجد وارد. عدد الأصناف ${r.length}.`, `${r[0]!.name} lasts ${r[0]!.days} days at the current rate and nothing is on order. ${r.length} products in all.`], link: '/planning' }))
    add(await sql`select p.id, p.sku as code, p.name, sum(b.qty) as qty, sum(b.value) as amount, (select max(date)::text from stock_moves where product_id = p.id and qty < 0) as last from stock_balances b join products p on p.id = b.product_id where b.qty > 0 and not exists (select 1 from stock_moves m where m.product_id = p.id and (m.qty < 0 or m.date > ${on}::date - 90) and m.date > ${on}::date - 90) group by p.id having sum(b.value) > 0 order by 5 desc`,
      (r) => ({ key: 'dead', level: 'info', title: ['بضاعة راكدة', 'Stock that does not move'], detail: [`${r.length} صنفاً بلا حركة منذ 90 يوماً. فكّر في عرض أو تصفية.`, `${r.length} products without movement for 90 days. Consider an offer or clearance.`], link: '/stock', amount: total(r, 'amount') }))
  }
  if (may('purchase')) add(await sql`select o.id, o.number as code, p.name, o.expected_date::text as date, ${on}::date - o.expected_date as days from orders o join partners p on p.id = o.partner_id where o.side = 'purchase' and o.status = 'confirmed' and o.expected_date < ${on} and exists (select 1 from order_lines where order_id = o.id and moved_qty < qty) order by o.expected_date`,
    (r) => ({ key: 'suppliers', level: 'warn', title: ['طلبات تأخر وصولها', 'Purchases that are late'], detail: [`${r.length} أمر شراء تجاوز موعده، وأقدمها ${r[0]!.code} من «${r[0]!.name}» منذ ${r[0]!.days} يوماً.`, `${r.length} purchase orders are past their date. The oldest is ${r[0]!.code} from ${r[0]!.name}, ${r[0]!.days} days.`], link: '/purchases/orders' }))
  if (may('assets')) add(await sql`select id, code, name, next_service::text as date from equipment where active and next_service < ${on} order by next_service`, (r) => ({ key: 'service', level: 'warn', title: ['صيانة فات موعدها', 'Overdue maintenance'], detail: [`${r.length} معدة تجاوزت موعد صيانتها، وأقدمها «${r[0]!.name}» منذ ${r[0]!.date}.`, `${r.length} machines are past their service date. The oldest is ${r[0]!.name}, due ${r[0]!.date}.`], link: '/equipment' }))
  if (may('crm')) add(await sql`select t.id, t.number as code, t.subject as name, p.name as partner from tickets t left join partners p on p.id = t.partner_id where t.status not in ('solved','closed') and t.due_at < now() order by t.due_at`, (r) => ({ key: 'tickets', level: 'bad', title: ['شكاوى عملاء تجاوزت وقتها', 'Tickets past their promise'], detail: [`${r.length} تذكرة مفتوحة تجاوزت وقت الحل المتفق عليه.`, `${r.length} open tickets have passed the time promised.`], link: '/tickets' }))
  const order = { bad: 0, warn: 1, info: 2 }
  return out.sort((a, b) => order[a.level] - order[b.level])
}

export function insightRoutes(app: FastifyInstance) {
  route(app, { method: 'GET', url: '/insights', perm: null, tag: 'Reports', summary: 'What deserves attention now' }, insights)
  route(app, { method: 'GET', url: '/insights/cash', perm: 'finance:read', tag: 'Reports', summary: 'Cash forecast for 13 weeks' }, cash)
}
