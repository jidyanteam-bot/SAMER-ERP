import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, fail, list, need, nextNumber, one, route, today, zDate, zId, zList, zPrice, zQty, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { inventoryAccount, post, type Line } from '../ledger.ts'
import { closeReservations, issue, lockStock, lotsByCode } from '../stock.ts'
import { notify } from './comms.ts'

const text = z.string().trim().max(2000).nullish()
/** Hours to a solution by priority. */
const SLA = { urgent: 4, high: 8, normal: 24, low: 72 } as const

export function serviceRoutes(app: FastifyInstance) {
  // ───────────── Maintenance of machines and vehicles ─────────────
  const tag = 'Maintenance', read = 'assets:read', write = 'assets:write'
  const zEquipment = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(200), asset_id: zId.nullish(), location: text, serial: text, cost_center_id: zId.nullish(), every_days: z.coerce.number().int().min(1).max(3650).nullish(), next_service: zDate.nullish(), active: z.boolean().default(true) })
  const shape = (b: Row) => { if (b.every_days && !b.next_service) b.next_service = addDays(today(), b.every_days); return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v === '' || v === undefined ? null : v])) }
  route(app, { method: 'GET', url: '/equipment', perm: read, tag, summary: 'Equipment', query: zList }, ({ sql, query }) =>
    list(sql, sql`select e.*, a.name as asset, c.name as cost_center, e.next_service - ${today()}::date as days, w.jobs, w.cost, w.downtime from equipment e left join assets a on a.id = e.asset_id left join cost_centers c on c.id = e.cost_center_id
      cross join lateral (select count(*) filter (where status = 'open')::int as jobs, coalesce(sum(parts_cost), 0) as cost, coalesce(sum(downtime), 0) as downtime from work_orders where equipment_id = e.id) w`, query, { search: ['code', 'name', 'serial', 'location'], filters: ['active'], order: 'x.next_service nulls last, x.code' }))
  route(app, { method: 'POST', url: '/equipment', perm: write, tag, summary: 'New equipment', body: zEquipment }, async ({ sql, body }) => (await sql`insert into equipment ${sql(shape(body))} returning *`)[0])
  route(app, { method: 'PUT', url: '/equipment/:id', perm: write, tag, summary: 'Change equipment', body: zEquipment }, ({ sql, id, body }) => one(sql, sql`update equipment set ${sql(shape(body))} where id = ${id} returning *`))

  const orders = (sql: Tx) => sql`select w.*, e.code as equipment_code, e.name as equipment, e.cost_center_id, h.name as employee, w.status = 'open' and w.date < ${today()} as late from work_orders w join equipment e on e.id = w.equipment_id left join employees h on h.id = w.employee_id`
  const zOrder = z.object({ equipment_id: zId, kind: z.enum(['preventive', 'repair']).default('repair'), date: zDate.default(today), description: z.string().trim().min(1).max(2000), employee_id: zId.nullish() })
  const start = async ({ sql, user }: Ctx, b: Row) => (await sql`insert into work_orders ${sql({ ...b, employee_id: b.employee_id ?? null, number: await nextNumber(sql, 'WO', b.date), created_by: user.id } as Row)} returning *`)[0]!
  const openOrder = async (sql: Tx, id: number) => { const w = await one(sql, sql`select * from work_orders where id = ${id} for no key update`); if (w.status !== 'open') fail('أمر الصيانة مغلق', 'This work order is closed'); return w }
  route(app, { method: 'GET', url: '/work-orders', perm: read, tag, summary: 'Maintenance orders', query: zList }, ({ sql, query }) => list(sql, orders(sql), query, { search: ['number', 'equipment', 'equipment_code', 'description', 'employee'], filters: ['status', 'kind', 'equipment_id'] }))
  route(app, { method: 'GET', url: '/work-orders/:id', perm: read, tag, summary: 'Maintenance order' }, async ({ sql, id }) => ({ ...(await one(sql, sql`select * from (${orders(sql)}) x where id = ${id}`)),
    parts: await sql`select w.*, p.sku, p.name as product, p.name_en as product_en, p.uom, h.name as warehouse from work_order_parts w join products p on p.id = w.product_id join warehouses h on h.id = w.warehouse_id where work_order_id = ${id} order by w.id`,
    entries: await sql`select id, number from journal_entries where source_type = 'maintenance' and source_id = ${id} order by id` }))
  route(app, { method: 'POST', url: '/work-orders', perm: write, tag, summary: 'New maintenance order', body: zOrder }, async (c) => { await one(c.sql, c.sql`select 1 from equipment where id = ${c.body.equipment_id}`); return start(c, c.body) })
  route(app, { method: 'PUT', url: '/work-orders/:id', perm: write, tag, summary: 'Change an open maintenance order', body: zOrder }, async ({ sql, id, body }) => { await openOrder(sql, id); return one(sql, sql`update work_orders set ${sql({ ...body, employee_id: body.employee_id ?? null })} where id = ${id} returning *`) })
  route(app, { method: 'POST', url: '/work-orders/:id/cancel', perm: write, tag, summary: 'Cancel a maintenance order' }, async ({ sql, id }) => { const w = await openOrder(sql, id); if (D(w.parts_cost).gt(0)) fail('صُرفت قطع لهذا الأمر؛ أعدها إلى المخزون أولاً أو أنهِ الأمر', 'Parts were issued to this order; return them to stock first, or finish the order'); await closeReservations(sql, 'work_order_id', id); return one(sql, sql`update work_orders set status = 'cancelled' where id = ${id} returning *`) })
  route(app, { method: 'POST', url: '/work-orders/plan', perm: write, tag, summary: 'Open an order for every piece of equipment whose service is due', body: z.object({ until: zDate.default(() => addDays(today(), 7)) }) }, async (c) => {
    const due = await c.sql`select * from equipment e where active and every_days is not null and next_service <= ${c.body.until} and not exists (select 1 from work_orders where equipment_id = e.id and status = 'open' and kind = 'preventive') order by next_service, id for no key update`
    if (!due.length) fail('لا توجد صيانة مستحقة حتى هذا التاريخ', 'No service is due by that date')
    const made = []
    for (const e of due) made.push(await start(c, { equipment_id: e.id, kind: 'preventive', date: e.next_service, description: `صيانة دورية كل ${e.every_days} يوماً` }))
    return { created: made.map((w) => w.number) }
  })
  // spare parts leave the stock at cost and become an expense of the equipment's cost centre
  route(app, { method: 'POST', url: '/work-orders/:id/complete', perm: write, tag, summary: 'Finish the job: spare parts, hours and downtime', body: z.object({
    date: zDate.default(today), hours: zPrice.default('0'), downtime: zPrice.default('0'), notes: text, warehouse_id: zId.nullish(),
    parts: z.array(z.object({ product_id: zId, qty: zQty, lot: z.string().trim().max(60).nullish() })).max(100).default([]),
  }) }, async (c) => {
    const { sql, id, body: b } = c, w = await openOrder(sql, id), e = await one(sql, sql`select * from equipment where id = ${w.equipment_id} for no key update`), lines: Line[] = []
    if (b.parts.length) {
      need(c.user, 'inventory:write')
      const site = b.warehouse_id ?? fail('اختر مستودع قطع الغيار', 'Choose the warehouse of the spare parts'), types = await sql`select id, type, name from products where id = any(${b.parts.map((p) => p.product_id)})`
      if (types.some((p) => p.type === 'service')) fail('الخدمات ليست قطع غيار', 'Services are not spare parts')
      await lockStock(c, types.map((p) => p.id), [site])
      for (const p of b.parts) {
        const { value } = await issue(c, { product: p.product_id, warehouse: site, date: b.date, source: ['maintenance', id], qty: p.qty, ...(p.lot && { lots: await lotsByCode(sql, p.product_id, [{ code: p.lot, qty: p.qty }]) }) })
        await sql`insert into work_order_parts ${sql({ work_order_id: id, product_id: p.product_id, warehouse_id: site, qty: p.qty, value: value.toFixed(2) })}`
        lines.push({ account: 'maintenance_expense', amount: value, cc: e.cost_center_id }, { account: inventoryAccount(types.find((t) => t.id === p.product_id)?.type), amount: value.neg() })
      }
      await post(c, { date: b.date, memo: `صيانة ${w.number} — ${e.name}`, source: ['maintenance', id], lines })
    }
    if (w.kind === 'preventive' && e.every_days) await sql`update equipment set next_service = ${addDays(b.date, e.every_days)} where id = ${e.id}`
    const cost = lines.filter((l) => l.account === 'maintenance_expense').reduce((s, l) => s.plus(l.amount), D(w.parts_cost)) // with what was issued earlier
    await closeReservations(sql, 'work_order_id', id)
    return one(sql, sql`update work_orders set ${sql({ status: 'done', done_on: b.date, hours: b.hours, downtime: b.downtime, notes: b.notes || null, parts_cost: cost.toFixed(2) })} where id = ${id} returning *`)
  })

  // ───────────── Customer service tickets ─────────────
  const T = 'Customer service', tr = 'crm:read', tw = 'crm:write'
  const tickets = (sql: Tx) => sql`select t.*, p.name as partner, p.phone, u.name as assignee, t.status not in ('solved','closed') as is_open, t.status not in ('solved','closed') and t.due_at < now() as late, extract(epoch from t.due_at - now())::int / 3600 as hours_left from tickets t left join partners p on p.id = t.partner_id left join users u on u.id = t.assignee_id`
  const zTicket = z.object({ partner_id: zId.nullish(), contact: text, subject: z.string().trim().min(1).max(300), description: z.string().max(8000).nullish(), priority: z.enum(['urgent', 'high', 'normal', 'low']).default('normal'), assignee_id: zId.nullish() })
  const row = (b: Row) => ({ ...b, partner_id: b.partner_id ?? null, contact: b.contact || null, description: b.description || null, assignee_id: b.assignee_id ?? null })
  const tell = (c: Ctx, t: Row) => t.assignee_id && t.assignee_id !== c.user.id ? notify(c, { users: [t.assignee_id], ar: `أُسندت إليك التذكرة ${t.number}: ${t.subject}`, en: `Ticket ${t.number} was assigned to you: ${t.subject}`, link: `/tickets/${t.id}` }) : undefined
  route(app, { method: 'GET', url: '/tickets', perm: tr, tag: T, summary: 'Service tickets', query: zList }, ({ sql, query }) => list(sql, tickets(sql), query, { search: ['number', 'subject', 'partner', 'contact'], filters: ['status', 'priority', 'assignee_id', 'partner_id', 'late', 'is_open'], order: 'x.is_open desc, x.due_at, x.id desc' }))
  route(app, { method: 'GET', url: '/tickets/agents', perm: tr, tag: T, summary: 'Who can be given a ticket' }, ({ sql }) => sql`select u.id, u.name from users u join roles r on r.id = u.role_id where u.active and r.permissions && array['*', 'crm:write'] order by u.name`)
  route(app, { method: 'GET', url: '/tickets/summary', perm: tr, tag: T, summary: 'How well tickets are answered' }, ({ sql }) => one(sql, sql`select count(*) filter (where status not in ('solved','closed'))::int as open, count(*) filter (where status not in ('solved','closed') and due_at < now())::int as late,
    round(100.0 * count(*) filter (where solved_at <= due_at) / nullif(count(*) filter (where solved_at is not null), 0), 1) as on_time, round(avg(rating), 1) as rating, round((extract(epoch from avg(solved_at - created_at)) / 3600)::numeric, 1) as hours from tickets where created_at > now() - interval '90 days' or status not in ('solved','closed')`))
  route(app, { method: 'GET', url: '/tickets/:id', perm: tr, tag: T, summary: 'Service ticket' }, async ({ sql, id }) => ({ ...(await one(sql, sql`select * from (${tickets(sql)}) x where id = ${id}`)), notes: await sql`select n.*, u.name as author from ticket_notes n left join users u on u.id = n.user_id where ticket_id = ${id} order by n.id` }))
  route(app, { method: 'POST', url: '/tickets', perm: tw, tag: T, summary: 'New ticket', body: zTicket }, async (c) => {
    const { sql, body: b, user } = c
    const [t] = await sql`insert into tickets ${sql({ ...row(b), number: await nextNumber(sql, 'TK', today()), due_at: new Date(Date.now() + SLA[b.priority] * 36e5), created_by: user.id })} returning *`
    await tell(c, t!)
    return t
  })
  route(app, { method: 'PUT', url: '/tickets/:id', perm: tw, tag: T, summary: 'Change a ticket', body: zTicket }, async (c) => {
    const { sql, id, body: b } = c, old = await one(sql, sql`select * from tickets where id = ${id} for no key update`)
    if (old.status === 'closed') fail('التذكرة مغلقة', 'The ticket is closed')
    const t = await one(sql, sql`update tickets set ${sql(row(b))}, due_at = ${old.priority === b.priority ? sql`due_at` : sql`created_at + ${SLA[b.priority]} * interval '1 hour'`} where id = ${id} returning *`)
    if (t.assignee_id !== old.assignee_id) await tell(c, t)
    return t
  })
  route(app, { method: 'POST', url: '/tickets/:id/note', perm: tw, tag: T, summary: 'Add a note', body: z.object({ body: z.string().trim().min(1).max(8000) }) }, async (c) => {
    const t = await one(c.sql, c.sql`select * from tickets where id = ${c.id} for no key update`)
    if (t.status === 'closed') fail('التذكرة مغلقة', 'The ticket is closed')
    if (t.status === 'new') await c.sql`update tickets set status = 'doing' where id = ${c.id}`
    return (await c.sql`insert into ticket_notes ${c.sql({ ticket_id: c.id, body: c.body.body, user_id: c.user.id })} returning *`)[0]
  })
  route(app, { method: 'POST', url: '/tickets/:id/status', perm: tw, tag: T, summary: 'Move a ticket on', body: z.object({ status: z.enum(['doing', 'waiting', 'solved', 'closed']), rating: z.coerce.number().int().min(1).max(5).nullish() }) }, async ({ sql, id, body: b }) => {
    const t = await one(sql, sql`select * from tickets where id = ${id} for no key update`)
    if (t.status === 'closed') fail('التذكرة مغلقة', 'The ticket is closed')
    if (b.status === 'closed' && t.status !== 'solved') fail('حُلّ المشكلة أولاً ثم أغلق التذكرة', 'Solve the ticket before closing it')
    const done = b.status === 'solved' || b.status === 'closed'
    return one(sql, sql`update tickets set status = ${b.status}, solved_at = ${done ? sql`coalesce(solved_at, now())` : null}, rating = ${done ? b.rating ?? t.rating : null} where id = ${id} returning *`)
  })
}
