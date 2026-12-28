import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, fail, list, nextNumber, one, r2, route, today, zDate, zId, zList, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertFreeAccounts, post } from '../ledger.ts'
import { zJournal } from './finance.ts'
import { nextDate } from './personal.ts'
import { directInvoice, zDirect } from './trade.ts'

const head = z.object({ name: z.string().trim().min(1).max(200), every: z.coerce.number().int().min(1).max(60).default(1), start_date: zDate.default(today), end_date: zDate.nullish() })
const zSale = head.extend({ partner_id: zId, currency: z.string().length(3).nullish(), lines: zDirect.shape.lines })
const zEntry = head.extend({ lines: zJournal.shape.lines })
type Kind = 'sale' | 'journal'

/** Documents that repeat every month, quarter or year: customer subscriptions and standing journal entries such as rent or amortisation. */
export function recurringRoutes(app: FastifyInstance) {
  const base = (sql: Tx, kind: Kind) => sql`select r.*, p.name as partner, (select count(*)::int from recurring_runs where recurring_id = r.id) as issued, r.status = 'active' and r.next_date <= ${today()} as is_due,
    (select round(sum(${kind === 'sale' ? sql`(l->>'qty')::numeric * (l->>'price')::numeric` : sql`(l->>'debit')::numeric`}), 2) from jsonb_array_elements(r.lines) l) as amount from recurring r left join partners p on p.id = r.partner_id where r.kind = ${kind}`
  const check = async ({ sql }: Ctx, kind: Kind, b: Row) => {
    if (b.end_date && b.end_date < b.start_date) fail('تاريخ النهاية قبل البداية', 'End date is before start date')
    await assertFreeAccounts(sql, b.lines.map((l: Row) => l.account_id), kind === 'journal')
    if (kind === 'sale') await one(sql, sql`select 1 from partners where id = ${b.partner_id} and is_customer and active`)
    else {
      for (const l of b.lines) if (D(l.debit).isZero() === D(l.credit).isZero()) fail('كل سطر يجب أن يكون مديناً أو دائناً فقط', 'Each line must be either a debit or a credit')
      if (!b.lines.reduce((s: any, l: Row) => s.plus(l.debit).minus(l.credit), D(0)).isZero()) fail('القيد غير متوازن', 'Entry is out of balance')
    }
  }
  for (const [kind, url, mod, prefix, tag, schema] of [['sale', '/subscriptions', 'sales', 'SUB', 'Sales', zSale], ['journal', '/recurring-entries', 'finance', 'REC', 'Finance', zEntry]] as const) {
    const read = `${mod}:read`, write = `${mod}:write`
    route(app, { method: 'GET', url, perm: read, tag, summary: `Repeating documents: ${kind}`, query: zList }, ({ sql, query }) => list(sql, base(sql, kind), query, { search: ['number', 'name', 'partner'], filters: ['status', 'is_due'], order: 'x.id desc' }))
    route(app, { method: 'GET', url: `${url}/summary`, perm: read, tag, summary: 'Active documents and their monthly worth' }, async ({ sql }) => one(sql, sql`select count(*) filter (where status = 'active')::int as active, count(*) filter (where is_due)::int as due, coalesce(round(sum(x.amount * coalesce(c.rate, 1) / every) filter (where status = 'active'), 2), 0) as monthly from (${base(sql, kind)}) x left join currencies c on c.code = x.currency`))
    route(app, { method: 'GET', url: `${url}/:id`, perm: read, tag, summary: 'One repeating document and what it has issued' }, async ({ sql, id }) => ({ ...(await one(sql, sql`select * from (${base(sql, kind)}) x where id = ${id}`)),
      runs: await sql`select r.date, r.invoice_id, r.entry_id, coalesce(i.number, e.number) as number from recurring_runs r left join invoices i on i.id = r.invoice_id left join journal_entries e on e.id = r.entry_id where recurring_id = ${id} order by r.date desc` }))
    route(app, { method: 'POST', url, perm: write, tag, summary: `New repeating document: ${kind}`, body: schema }, async (c) => {
      const { lines, ...b } = c.body as Row
      await check(c, kind, c.body)
      return (await c.sql`insert into recurring ${c.sql({ ...b, number: await nextNumber(c.sql, prefix, b.start_date), kind, next_date: b.start_date, lines: c.sql.json(lines) as any, created_by: c.user.id })} returning *`)[0]
    })
    route(app, { method: 'PUT', url: `${url}/:id`, perm: write, tag, summary: 'Change what will be issued from now on', body: schema }, async (c) => {
      const { lines, ...b } = c.body as Row, old = await one(c.sql, c.sql`select * from recurring where id = ${c.id} and kind = ${kind} for no key update`)
      await check(c, kind, c.body)
      const issued = (await c.sql`select 1 from recurring_runs where recurring_id = ${c.id} limit 1`).length > 0
      if (issued && b.start_date !== old.start_date) fail('لا يتغير تاريخ البداية بعد أول إصدار', 'The start date is fixed after the first issue')
      return one(c.sql, c.sql`update recurring set ${c.sql({ ...b, end_date: b.end_date ?? null, lines: c.sql.json(lines) as any, ...(!issued && { next_date: b.start_date }) })} where id = ${c.id} returning *`)
    })
    route(app, { method: 'POST', url: `${url}/:id/status`, perm: write, tag, summary: 'Pause, resume or end', body: z.object({ status: z.enum(['active', 'paused', 'ended']) }) }, async ({ sql, id, body }) => {
      const r = await one(sql, sql`select * from recurring where id = ${id} and kind = ${kind} for no key update`)
      if (r.status === 'ended') fail('انتهى هذا المستند المتكرر', 'This document has ended')
      return one(sql, sql`update recurring set status = ${body.status} where id = ${id} returning *`)
    })
    // several people may press the button at once: each document is locked, and one date can be issued only once
    route(app, { method: 'POST', url: `${url}/run`, perm: write, tag, summary: 'Issue everything due up to a date', body: z.object({ date: zDate.default(today), id: zId.nullish() }) }, async (c) => {
      const { sql, body } = c, made: Row[] = []
      if (body.date > addDays(today(), 31)) fail('لا يمكن الإصدار لأكثر من شهر مقدماً', 'Cannot issue more than a month ahead')
      for (const r of await sql`select * from recurring where kind = ${kind} and status = 'active' and next_date <= ${body.date} ${body.id ? sql`and id = ${body.id}` : sql``} order by partner_id, id limit 500 for no key update`) {
        const day = Number(r.start_date.slice(8))
        let at = r.next_date as string
        for (let i = 0; at <= body.date && (!r.end_date || at <= r.end_date) && i < 60; i++, at = nextDate(at, r.every, day)) {
          const memo = `${r.name} — ${at}`
          const doc = kind === 'sale' ? await directInvoice(c, 'sale', { partner_id: r.partner_id, date: at, currency: r.currency, notes: `${r.number} ${memo}`, lines: r.lines })
            : (await post(c, { date: at, memo: `${r.number} ${memo}`, kind: 'manual', lines: (r.lines as Row[]).map((l) => ({ account: l.account_id, amount: r2(D(l.debit).minus(l.credit)), partner: l.partner_id, cc: l.cost_center_id, project: l.project_id, memo: l.memo })) }))!
          await sql`insert into recurring_runs ${sql({ recurring_id: r.id, date: at, invoice_id: kind === 'sale' ? doc.id : null, entry_id: kind === 'journal' ? doc.id : null })}`
          made.push({ number: doc.number, id: doc.id, name: r.name, date: at })
        }
        await sql`update recurring set next_date = ${at}, status = ${r.end_date && at > r.end_date ? 'ended' : 'active'} where id = ${r.id}`
      }
      if (!made.length) fail('لا يوجد ما حان موعد إصداره', 'Nothing is due')
      return { issued: made }
    })
  }
}
