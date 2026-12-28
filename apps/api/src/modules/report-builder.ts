import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { can, fail, need, one, route, zDate, type Ctx } from '../core.ts'
import type { Tx } from '../db.ts'

type Kind = 'text' | 'date' | 'number'
type Source = { label: [string, string]; perm: string; view: (sql: Tx) => any; cols: Record<string, [ar: string, en: string, kind?: Kind]> }
const DATE: [string, string, Kind] = ['التاريخ', 'Date', 'date']

/** What a report may be built from. Only these columns can be asked for, so a report can never reach data its reader may not see. */
export const SOURCES: Record<string, Source> = {
  ...Object.fromEntries((['sale', 'purchase'] as const).map((side) => [`${side}s`, {
    label: side === 'sale' ? ['المبيعات', 'Sales'] : ['المشتريات', 'Purchases'], perm: side === 'sale' ? 'sales:read' : 'purchase:read',
    view: (sql: Tx) => sql`select i.date, i.number, p.name as partner, coalesce(d.sku || ' ' || d.name, l.description) as product, d.type as product_type, i.currency, c.name as cost_center, j.name as project, u.name as author, w.name as warehouse,
      l.qty * s.v as qty, round(l.net * i.rate, 2) * s.v as net, round(l.tax * i.rate, 2) * s.v as tax, round((l.net + l.tax) * i.rate, 2) * s.v as total
      from invoice_lines l join invoices i on i.id = l.invoice_id cross join lateral (select case i.kind when 'credit' then -1 else 1 end as v) s join partners p on p.id = i.partner_id left join products d on d.id = l.product_id left join orders o on o.id = i.order_id left join warehouses w on w.id = o.warehouse_id left join cost_centers c on c.id = l.cost_center_id left join projects j on j.id = l.project_id left join users u on u.id = i.created_by where i.side = ${side}`,
    cols: { date: DATE, number: ['رقم الفاتورة', 'Invoice'], partner: side === 'sale' ? ['العميل', 'Customer'] : ['المورد', 'Supplier'], product: ['الصنف', 'Product'], product_type: ['نوع الصنف', 'Product type'], warehouse: ['الموقع', 'Site'], cost_center: ['مركز التكلفة', 'Cost centre'], project: ['المشروع', 'Project'], author: ['المستخدم', 'User'], currency: ['العملة', 'Currency'], qty: ['الكمية', 'Quantity', 'number'], net: ['الصافي', 'Net', 'number'], tax: ['الضريبة', 'Tax', 'number'], total: ['الإجمالي', 'Total', 'number'] },
  } satisfies Source])),
  stock: { label: ['حركة المخزون', 'Stock movements'], perm: 'inventory:read', view: (sql) => sql`select m.date, p.sku || ' ' || p.name as product, p.type as product_type, w.name as warehouse, m.source_type as source, u.name as author, greatest(m.qty, 0) as qty_in, greatest(-m.qty, 0) as qty_out, m.qty, m.value from stock_moves m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id left join users u on u.id = m.created_by`,
    cols: { date: DATE, product: ['الصنف', 'Product'], product_type: ['نوع الصنف', 'Product type'], warehouse: ['الموقع', 'Site'], source: ['المصدر', 'Source'], author: ['المستخدم', 'User'], qty_in: ['وارد', 'In', 'number'], qty_out: ['صادر', 'Out', 'number'], qty: ['صافي الكمية', 'Net quantity', 'number'], value: ['القيمة', 'Value', 'number'] } },
  ledger: { label: ['القيود المحاسبية', 'Journal lines'], perm: 'finance:read', view: (sql) => sql`select e.date, e.number, a.code || ' ' || a.name as account, a.type as account_type, p.name as partner, c.name as cost_center, j.name as project, e.memo, l.debit, l.credit, l.debit - l.credit as net from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id left join partners p on p.id = l.partner_id left join cost_centers c on c.id = l.cost_center_id left join projects j on j.id = l.project_id where e.kind <> 'closing'`,
    cols: { date: DATE, number: ['القيد', 'Entry'], account: ['الحساب', 'Account'], account_type: ['نوع الحساب', 'Account type'], partner: ['الطرف', 'Partner'], cost_center: ['مركز التكلفة', 'Cost centre'], project: ['المشروع', 'Project'], memo: ['البيان', 'Memo'], debit: ['مدين', 'Debit', 'number'], credit: ['دائن', 'Credit', 'number'], net: ['الصافي', 'Net', 'number'] } },
  payroll: { label: ['الرواتب', 'Payroll'], perm: 'hr:read', view: (sql) => sql`select make_date(r.year, r.month, 1) as date, r.number, e.name as employee, d.name as department, e.job_title, l.salary, l.overtime, l.unpaid_leave, l.insurance, l.net from payroll_lines l join payroll_runs r on r.id = l.run_id join employees e on e.id = l.employee_id join departments d on d.id = e.department_id`,
    cols: { date: DATE, number: ['المسيّر', 'Run'], employee: ['الموظف', 'Employee'], department: ['القسم', 'Department'], job_title: ['الوظيفة', 'Job title'], salary: ['الراتب', 'Salary', 'number'], overtime: ['العمل الإضافي', 'Overtime', 'number'], unpaid_leave: ['إجازة بلا راتب', 'Unpaid leave', 'number'], insurance: ['التأمينات', 'Insurance', 'number'], net: ['الصافي', 'Net', 'number'] } },
  tickets: { label: ['تذاكر الخدمة', 'Service tickets'], perm: 'crm:read', view: (sql) => sql`select t.created_at::date as date, t.number, p.name as partner, t.priority, t.status, u.name as assignee, 1 as tickets, round((extract(epoch from t.solved_at - t.created_at) / 3600)::numeric, 1) as hours, t.rating from tickets t left join partners p on p.id = t.partner_id left join users u on u.id = t.assignee_id`,
    cols: { date: DATE, number: ['التذكرة', 'Ticket'], partner: ['العميل', 'Customer'], priority: ['الأولوية', 'Priority'], status: ['الحالة', 'Status'], assignee: ['المسؤول', 'Assignee'], tickets: ['العدد', 'Count', 'number'], hours: ['ساعات الحل', 'Hours to solve', 'number'], rating: ['التقييم', 'Rating', 'number'] } },
}

const key = z.string().max(40)
export const zReport = z.object({
  source: key, from: zDate.nullish(), to: zDate.nullish(), group: z.array(key).max(3).default([]), period: z.enum(['day', 'month', 'quarter', 'year']).default('month'),
  values: z.array(z.object({ key, how: z.enum(['sum', 'avg', 'min', 'max', 'count']) })).min(1).max(6),
  filters: z.array(z.object({ key, op: z.enum(['is', 'not', 'has', 'gte', 'lte']), value: z.string().max(200) })).max(8).default([]),
  sort: z.object({ by: z.number().int().min(0).max(8), desc: z.boolean() }).nullish(), limit: z.number().int().min(1).max(1000).default(200),
})
type Report = z.output<typeof zReport>

async function run({ sql, user }: Ctx, r: Report) {
  const s = Object.hasOwn(SOURCES, r.source) ? SOURCES[r.source]! : fail('مصدر غير معروف', 'Unknown source')
  need(user, s.perm)
  const col = (k: string) => { if (!Object.hasOwn(s.cols, k)) fail(`لا يوجد عمود ${k}`, `There is no column ${k}`); return sql`x.${sql(k)}` }, kind = (k: string) => s.cols[k]?.[2] ?? 'text'
  let where = sql`true`
  if (r.from) where = sql`${where} and x.date >= ${r.from}`
  if (r.to) where = sql`${where} and x.date <= ${r.to}`
  for (const f of r.filters) {
    const c = col(f.key), n = kind(f.key) === 'number', like = `%${f.value.replace(/[\\%_]/g, '\\$&')}%`
    if (n && !/^-?\d{1,15}(\.\d+)?$/.test(f.value)) fail(`اكتب رقماً في تصفية «${s.cols[f.key]![0]}»`, `Enter a number for the filter on ${s.cols[f.key]![1]}`)
    if (kind(f.key) === 'date' && f.op !== 'has' && !zDate.safeParse(f.value).success) fail('تاريخ غير صالح', 'Invalid date')
    const cast = n ? sql`${f.value}::text::numeric` : kind(f.key) === 'date' ? sql`${f.value}::text::date` : sql`${f.value}::text`
    where = sql`${where} and ${f.op === 'has' ? sql`${c}::text ilike ${like}` : f.op === 'is' ? sql`${c} = ${cast}` : f.op === 'not' ? sql`${c} is distinct from ${cast}` : f.op === 'gte' ? sql`${c} >= ${cast}` : sql`${c} <= ${cast}`}`
  }
  const patterns = { day: 'YYYY-MM-DD', month: 'YYYY-MM', quarter: 'YYYY-"Q"Q', year: 'YYYY' }
  const dims = r.group.map((k, i) => sql`${kind(k) === 'date' ? sql`to_char(${col(k)}, ${sql.unsafe(`'${patterns[r.period]}'`)})` : col(k)} as ${sql(`g${i}`)}`)
  const vals = r.values.map((v, i) => {
    if (v.how !== 'count' && kind(v.key) !== 'number') fail('الجمع والمتوسط للأرقام فقط', 'Only numbers can be added or averaged')
    return sql`${v.how === 'count' ? sql`count(distinct ${col(v.key)})` : sql`round(${sql.unsafe(v.how)}(${col(v.key)})::numeric, 2)`} as ${sql(`v${i}`)}`
  })
  const names = [...dims.map((_, i) => `g${i}`), ...vals.map((_, i) => `v${i}`)], by = r.sort ? names[r.sort.by] ?? 'v0' : dims.length && kind(r.group[0]!) === 'date' ? 'g0' : 'v0', desc = r.sort ? r.sort.desc : by !== 'g0'
  const join = (parts: any[]) => parts.map((p, i) => (i ? sql`, ${p}` : p))
  const rows = await sql`select ${join([...dims, ...vals])}, count(*) over ()::int as _n from (${s.view(sql)}) x where ${where} ${dims.length ? sql`group by ${sql.unsafe(dims.map((_, i) => i + 1).join(', '))}` : sql``} order by ${sql(by)} ${desc ? sql`desc nulls last` : sql`asc nulls last`} ${dims.length && by !== 'g0' ? sql`, g0` : sql``} limit ${r.limit}`
  const [sums] = await sql`select ${join(vals)} from (${s.view(sql)}) x where ${where}`
  return { rows: rows.map(({ _n, ...x }) => x), groups: rows[0]?._n ?? 0, totals: sums }
}

export function reportBuilderRoutes(app: FastifyInstance) {
  const tag = 'Reports', perm = null
  const zSave = z.object({ name: z.string().trim().min(1).max(200), shared: z.boolean().default(false), definition: zReport })
  const mine = async ({ sql, user, id }: Ctx & { id: number }) => { const r = await one(sql, sql`select * from saved_reports where id = ${id}`); if (r.user_id !== user.id && !can(user, 'admin:write')) fail('هذا تقرير مستخدم آخر', "This is another user's report", 403); return r }
  route(app, { method: 'GET', url: '/report-builder/sources', perm, tag, summary: 'What reports can be built from' }, async ({ user }) => Object.entries(SOURCES).filter(([, s]) => can(user, s.perm)).map(([k, s]) => ({ key: k, label: s.label, cols: Object.entries(s.cols).map(([c, [ar, en, kind = 'text']]) => ({ key: c, label: [ar, en], kind })) })))
  route(app, { method: 'POST', url: '/report-builder/run', perm, tag, summary: 'Run a report', body: zReport }, (c) => run(c, c.body))
  route(app, { method: 'GET', url: '/saved-reports', perm, tag, summary: 'Saved reports' }, async ({ sql, user }) => (await sql`select r.*, u.name as author, r.user_id = ${user.id} as mine from saved_reports r join users u on u.id = r.user_id where r.user_id = ${user.id} or r.shared order by r.name`).filter((r) => can(user, SOURCES[r.definition.source]?.perm ?? '*')))
  const store = (b: z.output<typeof zSave>) => ({ name: b.name, shared: b.shared })
  route(app, { method: 'POST', url: '/saved-reports', perm, tag, summary: 'Save a report', body: zSave }, async (c) => { await run(c, { ...c.body.definition, limit: 1 }); return (await c.sql`insert into saved_reports ${c.sql({ ...store(c.body), definition: c.sql.json(c.body.definition as any) as any, user_id: c.user.id })} returning *`)[0] })
  route(app, { method: 'PUT', url: '/saved-reports/:id', perm, tag, summary: 'Change a saved report', body: zSave }, async (c) => { await mine(c); await run(c, { ...c.body.definition, limit: 1 }); return one(c.sql, c.sql`update saved_reports set ${c.sql({ ...store(c.body), definition: c.sql.json(c.body.definition as any) as any })} where id = ${c.id} returning *`) })
  route(app, { method: 'POST', url: '/saved-reports/:id/delete', perm, tag, summary: 'Delete a saved report' }, async (c) => { await mine(c); await c.sql`delete from saved_reports where id = ${c.id}` })
}
