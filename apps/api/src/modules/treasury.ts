import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, fail, list, nextNumber, one, r2, route, setting, sum, today, zDate, zId, zList, zRate, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertBank, assertFreeAccounts, post } from '../ledger.ts'

// ───────────── Bank statements ─────────────
/** Reads delimited text with quoted fields; the delimiter is whichever of , ; tab the header uses most. */
export function readCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, ''), head = t.split(/\r?\n/).find((l) => l.trim()) ?? '', sep = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0]!
  const rows: string[][] = [[]]
  let cell = '', quoted = false
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!
    if (quoted) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++ } else quoted = false } else cell += c }
    else if (c === '"' && !cell.trim()) { quoted = true; cell = '' }
    else if (c === sep) { rows.at(-1)!.push(cell.trim()); cell = '' }
    else if (c === '\n') { rows.at(-1)!.push(cell.trim()); cell = ''; rows.push([]) }
    else if (c !== '\r') cell += c
  }
  rows.at(-1)!.push(cell.trim())
  return rows.filter((r) => r.some(Boolean))
}
const western = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/٫/g, '.').replace(/٬/g, ',')
function readAmount(raw: string): string | null {
  let s = western(raw).replace(/[\s\u200e\u200f]|SAR|SDG|USD|\$|ر\.?س\.?|ج\.?س\.?/gi, '')
  if (!s || s === '-') return null
  const neg = /^\(.*\)$/.test(s) || /^-|-$|DR$/i.test(s)
  s = s.replace(/[()+-]|DR$|CR$/gi, '')
  // 1.234,56 and 1,234.56 both mean the same; the last separator is the decimal point when one or two digits follow it
  const dec = /[.,](\d{1,2})$/.exec(s)
  const plain = dec ? s.slice(0, dec.index).replace(/[.,]/g, '') + '.' + dec[1] : s.replace(/[.,]/g, '')
  return /^\d*(\.\d+)?$/.test(plain) && plain !== '' ? (neg ? '-' : '') + D(plain).toFixed(2) : null
}
function readDate(raw: string): string | null {
  const m = /^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})/.exec(western(raw).trim())
  if (!m) return null
  const [, a, b, c] = m as unknown as [string, string, string, string], iso = a.length === 4 ? [a, b, c] : [c.length === 2 ? `20${c}` : c, b, a] // day first, as banks here write it
  const d = `${iso[0]}-${iso[1]!.padStart(2, '0')}-${iso[2]!.padStart(2, '0')}`
  return zDate.safeParse(d).success ? d : null
}
const COLS: Record<string, RegExp> = {
  date: /^(date|value date|transaction date|posting date|التاريخ|تاريخ.*)$/i, amount: /^(amount|transaction amount|المبلغ|مبلغ.*)$/i, debit: /^(debits?|withdrawals?|paid out|مدين|سحب|المسحوبات)$/i, credit: /^(credits?|deposits?|paid in|دائن|إيداع|ايداع|الإيداعات)$/i,
  reference: /^(ref(erence)?( ?(no|number)\.?)?|transaction id|المرجع|رقم المرجع|رقم العملية)$/i, description: /^(description|details|narration|narrative|particulars|memo|البيان|الوصف|التفاصيل|تفاصيل.*)$/i,
}
export function readStatement(text: string) {
  const rows = readCsv(text)
  const at = rows.findIndex((r) => r.some((c) => COLS.date!.test(c)) && r.some((c) => COLS.amount!.test(c) || COLS.debit!.test(c) || COLS.credit!.test(c)))
  if (at < 0) fail('لم أجد صف العناوين. المطلوب عمود للتاريخ وعمود للمبلغ (أو مدين ودائن)', 'No header row found. A date column and an amount column (or debit and credit) are needed')
  const col = (k: string) => rows[at]!.findIndex((c) => COLS[k]!.test(c)), c = Object.fromEntries(Object.keys(COLS).map((k) => [k, col(k)])) as Record<string, number>
  const out: { date: string; amount: string; description: string; reference: string }[] = [], skipped: number[] = []
  for (const [i, r] of rows.entries()) {
    if (i <= at) continue
    const get = (k: string) => (c[k]! >= 0 ? r[c[k]!] ?? '' : ''), date = readDate(get('date'))
    // a bank's "debit" is money leaving the account
    const amount = c.amount! >= 0 ? readAmount(get('amount')) : D(readAmount(get('credit')) ?? 0).abs().minus(D(readAmount(get('debit')) ?? 0).abs()).toFixed(2)
    if (!date || !amount || D(amount).isZero()) { skipped.push(i + 1); continue }
    out.push({ date, amount, description: get('description').slice(0, 500), reference: get('reference').slice(0, 200) })
  }
  return { rows: out, skipped }
}

const ledgerLines = (sql: Tx, account: number) => sql`select l.id, e.date, e.number, e.memo, l.memo as line_memo, p.reference, p.number as payment, x.name as partner, l.debit - l.credit as amount from journal_lines l join journal_entries e on e.id = l.entry_id left join payments p on e.source_type = 'payment' and p.id = e.source_id left join partners x on x.id = p.partner_id
  where l.account_id = ${account} and not exists (select 1 from bank_matches m where m.journal_line_id = l.id)`

/** Pairs statement lines with entries of the same amount within a week. Ambiguous ones are left to a person. */
async function autoMatch({ sql, user }: Ctx, account: number) {
  const bank = await sql`select b.* from bank_lines b where account_id = ${account} and not exists (select 1 from bank_matches where bank_line_id = b.id) order by date, id for no key update`
  const books: Row[] = [...await ledgerLines(sql, account)]
  let matched = 0
  const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5
  const take = async (b: Row, l: Row) => { await sql`insert into bank_matches (journal_line_id, bank_line_id, matched_by) values (${l.id}, ${b.id}, ${user.id})`; books.splice(books.indexOf(l), 1); b.done = true; matched++ }
  for (const strict of [true, false]) for (const b of bank) {
    if (b.done) continue
    const same = books.filter((l) => D(l.amount).eq(b.amount) && near(l.date, b.date) <= 7), text = `${b.description} ${b.reference}`.toLowerCase()
    const named = same.filter((l) => [l.payment, l.reference, l.number].some((k) => k && String(k).length >= 4 && text.includes(String(k).toLowerCase())))
    if (strict) { if (named.length === 1) await take(b, named[0]!) }
    else if (same.length === 1 && bank.filter((x) => !x.done && D(x.amount).eq(b.amount) && near(x.date, b.date) <= 7).length === 1) await take(b, same[0]!)
  }
  return matched
}

// ───────────── Revaluation of foreign balances ─────────────
/** What partners owe and are owed in foreign money on a date, and what it is worth at that day's rates. */
async function exposure(sql: Tx, date: string, given: Record<string, string>) {
  const base = await setting(sql, 'base_currency')
  const rates = Object.fromEntries((await sql`select code, rate from currencies`).map((r) => [r.code, given[r.code] ?? r.rate])) as Record<string, string>
  const rows = await sql`select side, currency, sum(fc) as fc, sum(carried) as carried from (
    select i.side, i.currency, s.sign * (i.total - coalesce(p.amount, 0) - coalesce(c.amount, 0)) as fc, s.sign * (i.base_total - coalesce(p.base, 0) - coalesce(c.base, 0)) as carried from invoices i cross join lateral (select case i.kind when 'credit' then -1 else 1 end as sign) s
      left join lateral (select sum(a.amount) as amount, sum(a.base_amount) as base from payment_allocations a join payments y on y.id = a.payment_id where a.invoice_id = i.id and y.status = 'posted' and a.date <= ${date}) p on true
      left join lateral (select sum(t.amount) as amount, sum(case when t.invoice_id = i.id then t.invoice_base else t.credit_base end) as base from settlements t join invoices n on n.id = t.credit_id where i.id in (t.invoice_id, t.credit_id) and n.date <= ${date}) c on true
      where i.date <= ${date} and i.currency <> ${base}
    union all
    select y.advance_side, y.currency, s.sign * y.unallocated, s.sign * y.unallocated_base from payments y cross join lateral (select case when (y.direction = 'in') = (y.advance_side = 'sale') then -1 else 1 end as sign) s where y.status = 'posted' and y.unallocated > 0 and y.date <= ${date} and y.currency <> ${base}) x
    group by 1, 2 having sum(fc) <> 0 or sum(carried) <> 0 order by 1 desc, 2`
  return rows.map((r) => { const rate = rates[r.currency]!, value = r2(D(r.fc).times(rate)); return { ...r, rate, value: value.toFixed(2), gain: (r.side === 'sale' ? value.minus(r.carried) : D(r.carried).minus(value)).toFixed(2) } as Row })
}
const zRates = z.record(z.string().regex(/^[A-Z]{3}$/), zRate).default({})

export function treasuryRoutes(app: FastifyInstance) {
  const tag = 'Treasury', read = 'finance:read', write = 'finance:write'
  route(app, { method: 'GET', url: '/bank/lines', perm: read, tag, summary: 'Statement lines', query: zList }, ({ sql, query }) =>
    list(sql, sql`select b.*, a.name as account, a.name_en as account_en, case when x.n > 0 then 'matched' else 'open' end as status, x.entries from bank_lines b join accounts a on a.id = b.account_id cross join lateral (select count(*) as n, string_agg(e.number, ', ') as entries from bank_matches m join journal_lines l on l.id = m.journal_line_id join journal_entries e on e.id = l.entry_id where m.bank_line_id = b.id) x`, query, { search: ['description', 'reference', 'entries'], filters: ['account_id', 'status'], order: 'x.date desc, x.id desc' }))
  route(app, { method: 'GET', url: '/bank/ledger', perm: read, tag, summary: 'Entries on the account not yet seen on a statement', query: z.object({ account_id: zId }) }, ({ sql, query }) => sql`select * from (${ledgerLines(sql, query.account_id)}) x order by date desc, id desc limit 500`)
  route(app, { method: 'GET', url: '/bank/summary', perm: read, tag, summary: 'Reconciliation: book balance to statement balance', query: z.object({ account_id: zId, date: zDate.default(today) }) }, async ({ sql, query: q }) => {
    const [r] = await sql`select coalesce((select sum(l.debit - l.credit) from journal_lines l join journal_entries e on e.id = l.entry_id where l.account_id = ${q.account_id} and e.date <= ${q.date}), 0) as books,
      coalesce((select sum(l.debit - l.credit) from journal_lines l join journal_entries e on e.id = l.entry_id left join bank_matches m on m.journal_line_id = l.id left join bank_lines b on b.id = m.bank_line_id where l.account_id = ${q.account_id} and e.date <= ${q.date} and (b.id is null or b.date > ${q.date})), 0) as not_on_statement,
      coalesce((select sum(amount) from bank_lines b where account_id = ${q.account_id} and date <= ${q.date} and not exists (select 1 from bank_matches m join journal_lines l on l.id = m.journal_line_id join journal_entries e on e.id = l.entry_id where m.bank_line_id = b.id and e.date <= ${q.date})), 0) as not_in_books`
    return { ...r, statement: D(r!.books).minus(r!.not_on_statement).plus(r!.not_in_books).toFixed(2) }
  })
  route(app, { method: 'POST', url: '/bank/import', perm: write, tag, summary: 'Import a CSV statement; lines already imported are skipped', body: z.object({ account_id: zId, content: z.string().min(5).max(900000) }) }, async (c) => {
    const { sql, body: b, user } = c
    await assertBank(sql, b.account_id)
    await sql`select 1 from accounts where id = ${b.account_id} for no key update`
    const { rows, skipped } = readStatement(b.content), seen = new Map<string, number>()
    let added = 0
    for (const r of rows) {
      const k = JSON.stringify(r), seq = (seen.get(k) ?? 0) + 1
      seen.set(k, seq)
      added += (await sql`insert into bank_lines ${sql({ ...r, seq, account_id: b.account_id, created_by: user.id })} on conflict do nothing returning id`).length
    }
    return { added, duplicates: rows.length - added, skipped, matched: await autoMatch(c, b.account_id) }
  })
  route(app, { method: 'POST', url: '/bank/auto', perm: write, tag, summary: 'Match again', body: z.object({ account_id: zId }) }, async (c) => ({ matched: await autoMatch(c, c.body.account_id) }))
  route(app, { method: 'POST', url: '/bank/lines/:id/match', perm: write, tag, summary: 'Match a statement line with one or more entries', body: z.object({ journal_line_ids: z.array(zId).min(1).max(200) }) }, async ({ sql, id, body, user }) => {
    const b = await one(sql, sql`select * from bank_lines where id = ${id} for no key update`), ids = [...new Set(body.journal_line_ids)]
    if ((await sql`select 1 from bank_matches where bank_line_id = ${id}`).length) fail('السطر مطابق مسبقاً', 'This line is already matched')
    const lines = await sql`select * from (${ledgerLines(sql, b.account_id)}) x where id = any(${ids})`
    if (lines.length !== ids.length) fail('أحد القيود مطابق مسبقاً أو على حساب آخر', 'One of the entries is already matched or belongs to another account')
    const t = sum(lines.map((l) => l.amount))
    if (!t.eq(b.amount)) fail(`مجموع القيود ${t} لا يساوي ${D(b.amount)}`, `Entries add up to ${t}, the statement says ${D(b.amount)}`)
    for (const l of ids) await sql`insert into bank_matches (journal_line_id, bank_line_id, matched_by) values (${l}, ${id}, ${user.id})`
  })
  route(app, { method: 'POST', url: '/bank/lines/:id/unmatch', perm: write, tag, summary: 'Undo a match' }, async ({ sql, id }) => { await sql`delete from bank_matches where bank_line_id = ${id}` })
  route(app, { method: 'POST', url: '/bank/lines/:id/post', perm: write, tag, summary: 'Book a line the ledger does not know, such as bank charges', body: z.object({ account_id: zId, memo: z.string().trim().min(1).max(300), cost_center_id: zId.nullish() }) }, async (c) => {
    const { sql, id, body, user } = c, b = await one(sql, sql`select * from bank_lines where id = ${id} for no key update`)
    if ((await sql`select 1 from bank_matches where bank_line_id = ${id}`).length) fail('السطر مطابق مسبقاً', 'This line is already matched')
    if (body.account_id === b.account_id) fail('اختر حساباً آخر', 'Choose another account')
    await assertFreeAccounts(sql, [body.account_id])
    const e = await post(c, { date: b.date, memo: body.memo, source: ['bank', id], lines: [{ account: b.account_id, amount: b.amount }, { account: body.account_id, amount: D(b.amount).neg(), cc: body.cost_center_id }] })
    await sql`insert into bank_matches (journal_line_id, bank_line_id, matched_by) select id, ${id}, ${user.id} from journal_lines where entry_id = ${e!.id} and account_id = ${b.account_id}`
    return e
  })

  route(app, { method: 'GET', url: '/fx/exposure', perm: read, tag, summary: 'Open foreign balances and their unrealised gain or loss', query: z.object({ date: zDate.default(today) }) }, ({ sql, query }) => exposure(sql, query.date, {}))
  route(app, { method: 'GET', url: '/fx/revaluations', perm: read, tag, summary: 'Revaluation runs', query: zList }, ({ sql, query }) => list(sql, sql`select r.*, u.name as creator from fx_revaluations r left join users u on u.id = r.created_by`, query, { search: ['number'] }))
  route(app, { method: 'POST', url: '/fx/revaluations', perm: 'finance:approve', tag, summary: 'Post unrealised differences at period end and reverse them the next day', body: z.object({ date: zDate, rates: zRates }) }, async (c) => {
    const { sql, body: b, user } = c
    if (b.date > today()) fail('التاريخ في المستقبل', 'The date is in the future')
    await sql`select pg_advisory_xact_lock(4714)`
    const rows = await exposure(sql, b.date, b.rates)
    if (!rows.length) fail('لا توجد أرصدة بعملات أجنبية في هذا التاريخ', 'No open foreign balances on this date')
    const gain = sum(rows.map((r) => r.gain))
    // running it again with corrected rates posts only the difference
    const [before] = await sql`select coalesce(sum(amount), 0) as v from fx_revaluations where date = ${b.date}`
    const delta = gain.minus(before!.v)
    if (delta.isZero()) fail('سبق تقييم هذا التاريخ بالنتيجة نفسها', 'This date is already revalued with the same result')
    const [r] = await sql`insert into fx_revaluations ${sql({ number: await nextNumber(sql, 'FXR', b.date), date: b.date, amount: delta.toFixed(2), rates: sql.json(Object.fromEntries(rows.map((x) => [x.currency, x.rate]))) as any, created_by: user.id })} returning *`
    for (const [date, s, memo] of [[b.date, 1, 'تقييم أرصدة العملات'], [addDays(b.date, 1), -1, 'عكس تقييم أرصدة العملات']] as const)
      await post(c, { date, memo: `${memo} ${r!.number}`, source: ['fx_revaluation', r!.id], lines: [{ account: 'fx_revaluation', amount: delta.times(s) }, { account: 'fx_unrealised', amount: delta.times(-s) }] })
    return { ...r, rows }
  })
}
