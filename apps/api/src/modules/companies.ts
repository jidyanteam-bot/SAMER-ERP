import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, can, fail, route, setting, sum, zDate } from '../core.ts'
import { useSchema, type Row } from '../db.ts'
import { bootstrap } from '../bootstrap.ts'
import { createCompanySchema } from '../migrate.ts'

const home = (c: { user: { company: { id: number } } }) => { if (c.user.company.id !== 1) fail('يُدار هذا من الشركة الرئيسية', 'This is managed in the main company', 403) }

const f2 = (v: ReturnType<typeof D>) => (v.isZero() ? '0.00' : v.toFixed(2)) // never "-0.00"

export function companyRoutes(app: FastifyInstance) {
  const tag = 'Companies'
  route(app, { method: 'GET', url: '/companies', perm: 'admin:read', tag, summary: 'Companies of the group' }, async ({ sql }) => {
    const out: Row[] = []
    for (const c of await sql`select id, schema, created_at from public.companies order by id`) {
      const s = Object.fromEntries((await sql`select key, value from ${sql(`${c.schema}.settings`)} where key in ('company', 'base_currency')`).map((r) => [r.key, r.value]))
      out.push({ id: c.id, name: s.company?.name, tax_number: s.company?.tax_number, currency: s.base_currency, created_at: c.created_at, users: (await sql`select count(*)::int as n from ${sql(`${c.schema}.users`)} where active`)[0]!.n })
    }
    return out
  })
  route(app, { method: 'POST', url: '/companies', perm: 'admin:write', tag, summary: 'Create a company with its own books', body: z.object({ name: z.string().trim().min(1).max(200), base_currency: z.string().regex(/^[A-Z]{3}$/) }) }, async (c) => {
    home(c)
    if (!can(c.user, '*')) fail('إنشاء الشركات لمدير النظام فقط', 'Only a full administrator can create companies', 403)
    const { sql, body: b, user } = c
    await sql`select pg_advisory_xact_lock(4710)`
    const [row] = await sql`insert into public.companies (schema, name) values (gen_random_uuid()::text, ${b.name}) returning id`
    const schema = `co_${row!.id}`
    await sql`update public.companies set schema = ${schema} where id = ${row!.id}`
    await createCompanySchema(sql, schema)
    // its first administrator is whoever creates it, signing in as before
    await bootstrap(sql, { email: user.email, name: user.name, password_hash: '-', currency: b.base_currency, company: b.name })
    await useSchema(sql, 'public')
    return { id: row!.id, name: b.name }
  })

  route(app, { method: 'GET', url: '/reports/consolidated', perm: 'finance:read', tag: 'Reports', summary: 'Group income statement and balance sheet with intercompany elimination', query: z.object({ from: zDate, to: zDate }) }, async (c) => {
    home(c)
    const { sql, query: q, user } = c
    const base = await setting(sql, 'base_currency') as string
    const rates = new Map((await sql`select code, rate from currencies`).map((r) => [r.code as string, r.rate as string]))
    const companies: Row[] = [], skipped: string[] = []
    const income = new Map<string, Row>(), balance = new Map<string, Row>()
    const put = (into: Map<string, Row>, a: Row, company: number | null, v: ReturnType<typeof D>) => {
      const k = `${a.code}|${a.type}`, row = into.get(k) ?? { code: a.code, name: a.name, name_en: a.name_en, type: a.type, by: {} as Record<string, string>, elimination: D(0), total: D(0) }
      if (company === null) row.elimination = row.elimination.plus(v); else row.by[company] = D(row.by[company]).plus(v).toFixed(2)
      row.total = row.total.plus(v)
      into.set(k, row)
    }
    let pnlGap = D(0), balanceGap = D(0)
    for (const co of await sql`select id, schema from public.companies order by id`) {
      // figures of a company are shown only to someone who may see them there
      const t = (name: string) => sql(`${co.schema}.${name}`)
      const [m] = await sql`select r.permissions from ${t('users')} u join ${t('roles')} r on r.id = u.role_id where lower(u.email) = lower(${user.email}) and u.active`
      const s = Object.fromEntries((await sql`select key, value from ${t('settings')} where key in ('company', 'base_currency')`).map((r) => [r.key, r.value]))
      if (!m?.permissions.some((p: string) => p === '*' || p === 'finance:read')) { skipped.push(s.company.name); continue }
      const rate = s.base_currency === base ? '1' : rates.get(s.base_currency) ?? fail(`أضف سعر ${s.base_currency} في العملات أولاً`, `Add an exchange rate for ${s.base_currency} first`)
      companies.push({ id: co.id, name: s.company.name, currency: s.base_currency, rate })
      const conv = (v: any) => D(v).times(rate).toDecimalPlaces(2)
      const acc = new Map((await sql`select id, code, name, name_en, type from ${t('accounts')}`).map((a) => [a.id as number, a as Row]))
      const map = new Map((await sql`select key, account_id from ${t('account_map')}`).map((r) => [r.key as string, r.account_id as number]))
      // rounding of converted lines goes to unclosed earnings, so every company still balances
      let residue = D(0)
      for (const r of await sql`select l.account_id, sum(l.debit - l.credit) as v from ${t('journal_lines')} l join ${t('journal_entries')} e on e.id = l.entry_id where e.date <= ${q.to} group by 1 having sum(l.debit - l.credit) <> 0`) {
        const a = acc.get(r.account_id)!
        if (a.type === 'income' || a.type === 'expense') continue
        put(balance, a, co.id, conv(r.v)); residue = residue.plus(conv(r.v))
      }
      if (!residue.isZero()) put(balance, { code: '', name: 'أرباح غير مقفلة', name_en: 'Unclosed earnings', type: 'equity' }, co.id, residue.neg())
      for (const r of await sql`select l.account_id, sum(l.debit - l.credit) as v from ${t('journal_lines')} l join ${t('journal_entries')} e on e.id = l.entry_id join ${t('accounts')} a on a.id = l.account_id where a.type in ('income','expense') and e.kind <> 'closing' and e.date between ${q.from} and ${q.to} group by 1 having sum(l.debit - l.credit) <> 0`) put(income, acc.get(r.account_id)!, co.id, conv(r.v))

      // ── what companies of the group owe each other ──
      for (const r of await sql`select l.account_id, sum(l.debit - l.credit) as v from ${t('journal_lines')} l join ${t('journal_entries')} e on e.id = l.entry_id join ${t('partners')} p on p.id = l.partner_id
        where p.intercompany_id is not null and l.account_id = any(${[map.get('receivable')!, map.get('payable')!]}) and e.date <= ${q.to} group by 1`) { put(balance, acc.get(r.account_id)!, null, conv(r.v).neg()); balanceGap = balanceGap.plus(conv(r.v)) }
      // ── and what they sold each other: goods against cost of sales, services against the buyer's expense ──
      for (const r of await sql`select i.side, i.kind, coalesce(d.type, '') as product_type, l.account_id, sum(round(l.net * i.rate, 2)) as v from ${t('invoice_lines')} l join ${t('invoices')} i on i.id = l.invoice_id join ${t('partners')} p on p.id = i.partner_id left join ${t('products')} d on d.id = l.product_id
        where p.intercompany_id is not null and i.date between ${q.from} and ${q.to} group by 1, 2, 3, 4`) {
        const goods = r.product_type && r.product_type !== 'service', v = conv(r.v).times(r.kind === 'credit' ? -1 : 1), sale = r.side === 'sale'
        if (goods && !sale) continue // the buyer's side is in stock or already in cost of sales
        const key = r.account_id ?? map.get(sale ? (r.kind === 'credit' ? 'sales_returns' : goods ? 'revenue_goods' : 'revenue_services') : 'service_expense')!
        const a = acc.get(key)!
        if (a.type !== 'income' && a.type !== 'expense') continue
        put(income, a, null, sale ? v : v.neg())
        if (goods) put(income, acc.get(map.get('cogs')!)!, null, v.neg()); else pnlGap = pnlGap.plus(sale ? v : v.neg())
      }
    }
    const rows = (m: Map<string, Row>) => [...m.values()].sort((a, b) => (a.code || '3~').localeCompare(b.code || '3~')).map((r) => ({ ...r, elimination: f2(r.elimination), total: f2(r.total) }))
    const net = sum([...income.values()].map((r) => r.total)).neg()
    return { companies, skipped, currency: base, income: rows(income), balance: rows(balance), net: f2(net), unmatched_balance: f2(balanceGap), unmatched_income: f2(pnlGap.neg()) }
  })
}
