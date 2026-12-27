import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, list, need, one, r2, route, setting, sum, today, zDate, zId, zList, zMoney, zPrice, zQty } from '../core.ts'
import type { Tx } from '../db.ts'
import { accountId, post } from '../ledger.ts'
import { directInvoice, saveOrder } from './trade.ts'

export function crmProjectRoutes(app: FastifyInstance) {
  route(app, { method: 'POST', url: '/opportunities/:id/convert', perm: 'crm:write', tag: 'CRM', summary: 'Win: create the customer (if new) and a draft sales order', body: z.object({ warehouse_id: zId, lines: z.array(z.object({ product_id: zId, qty: zQty, price: zPrice.nullish() })).min(1) }) }, async (c) => {
    const { sql, id, body } = c
    need(c.user, 'sales:write')
    const o = await one(sql, sql`select * from opportunities where id = ${id} for no key update`)
    if (o.stage === 'won' || o.stage === 'lost') fail('الفرصة مغلقة', 'Opportunity is closed')
    const base = await setting(sql, 'base_currency')
    const partner = o.partner_id ?? (await sql`insert into partners ${sql({ code: `C-${String(1000 + id)}`, name: o.company, is_customer: true, email: o.email, phone: o.phone, currency: base })} returning id`)[0]!.id
    const order = await saveOrder(c, 'sale', { partner_id: partner, warehouse_id: body.warehouse_id, opportunity_id: id, notes: o.title, lines: body.lines })
    await sql`update opportunities set stage = 'won', probability = 100, partner_id = ${partner} where id = ${id}`
    return order
  })

  const tag = 'Projects'
  route(app, { method: 'GET', url: '/timesheets', perm: 'projects:read', tag, summary: 'Timesheets', query: zList }, ({ sql, query }) =>
    list(sql, sql`select t.id, t.project_id, t.task_id, t.employee_id, t.date, t.hours, t.description, t.status, p.name as project, e.name as employee, k.title as task, i.number as invoice from timesheets t join projects p on p.id = t.project_id join employees e on e.id = t.employee_id left join tasks k on k.id = t.task_id left join invoices i on i.id = t.invoice_id`,
      query, { search: ['project', 'employee', 'description'], filters: ['project_id', 'status', 'employee_id'] }))
  const zHours = z.object({ project_id: zId, task_id: zId.nullish(), employee_id: zId, date: zDate.default(today), hours: zMoney, description: z.string().max(500).nullish() })
  const checkHours = async (sql: Tx, b: z.output<typeof zHours>) => {
    const p = await one(sql, sql`select * from projects where id = ${b.project_id}`)
    if (p.status !== 'active') fail('المشروع غير نشط', 'Project is not active')
    if (b.task_id) await one(sql, sql`select 1 from tasks where id = ${b.task_id} and project_id = ${b.project_id}`)
    return { ...b, task_id: b.task_id ?? null, description: b.description ?? null }
  }
  route(app, { method: 'PUT', url: '/timesheets/:id', perm: 'projects:write', tag, summary: 'Change hours that are not approved yet', body: zHours }, async ({ sql, id, body }) => {
    const x = await one(sql, sql`select * from timesheets where id = ${id} for no key update`)
    if (x.status !== 'draft') fail('معتمدة مسبقاً', 'Already approved')
    return (await sql`update timesheets set ${sql(await checkHours(sql, body))} where id = ${id} returning id, project_id, employee_id, date, hours, status`)[0]
  })
  route(app, { method: 'POST', url: '/timesheets', perm: 'projects:write', tag, summary: 'Log hours', body: zHours }, async ({ sql, body }) => {
    return (await sql`insert into timesheets ${sql(await checkHours(sql, body))} returning id, project_id, employee_id, date, hours, status`)[0]
  })
  route(app, { method: 'POST', url: '/timesheets/:id/approve', perm: 'projects:approve', tag, summary: 'Approve: charges labour cost to the project' }, async (c) => {
    const { sql, id } = c
    const t = await one(sql, sql`select t.*, e.basic + e.housing + e.transport as monthly from timesheets t join employees e on e.id = t.employee_id where t.id = ${id} for no key update of t`)
    if (t.status !== 'draft') fail('معتمدة مسبقاً', 'Already approved')
    const cost = r2(D(t.monthly).div(240).times(t.hours))
    await sql`update timesheets set status = 'approved', cost = ${cost.toFixed(2)} where id = ${id}`
    // payroll already expensed the salary; this moves the share worked onto the project
    await post(c, { date: t.date, memo: `ساعات عمل على مشروع`, source: ['timesheet', id], lines: [{ account: 'project_labour', amount: cost, project: t.project_id }, { account: 'labour_absorbed', amount: cost.neg() }] })
  })
  route(app, { method: 'POST', url: '/projects/:id/bill', perm: 'sales:write', tag, summary: 'Invoice approved, unbilled hours', body: z.object({ date: zDate.default(today), tax_id: zId.nullish() }) }, async (c) => {
    const { sql, id, body } = c
    const p = await one(sql, sql`select * from projects where id = ${id} for no key update`)
    if (!p.partner_id) fail('حدد عميل المشروع أولاً', 'Set the project customer first')
    if (D(p.billing_rate).lte(0)) fail('حدد سعر ساعة الفوترة أولاً', 'Set the hourly billing rate first')
    const rows = await sql`select * from timesheets where project_id = ${id} and status = 'approved' and invoice_id is null for no key update`
    if (!rows.length) fail('لا توجد ساعات معتمدة غير مفوترة', 'No approved unbilled hours')
    const inv = await directInvoice(c, 'sale', { partner_id: p.partner_id, date: body.date, currency: await setting(sql, 'base_currency'), lines: [{ description: `${p.code} ${p.name} — ساعات عمل`, account_id: await accountId(sql, 'revenue_services'), qty: sum(rows.map((r) => r.hours)).toString(), price: p.billing_rate, tax_id: body.tax_id, project_id: id }] }, 'project')
    await sql`update timesheets set invoice_id = ${inv.id} where id = any(${rows.map((r) => r.id)})`
    return inv
  })
}
