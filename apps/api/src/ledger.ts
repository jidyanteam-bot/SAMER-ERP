import { D, fail, nextNumber, r2, sum, type Ctx, type Num } from './core.ts'
import type { Row, Tx } from './db.ts'

/**
 * The integration backbone. Departments never touch journal tables; they describe the business
 * event with account *keys* (resolved through account_map) and signed amounts, and `post`
 * writes one balanced entry in the caller's transaction.
 */
export type Line = {
  account: string | number // account_map key or explicit account id
  amount: Num // + debit, − credit
  partner?: number | null
  cc?: number | null
  project?: number | null
  memo?: string | null
}
type Entry = { date: string; memo: string; kind?: 'manual' | 'auto' | 'reversal' | 'closing'; source?: [string, number]; reverses?: number; lines: Line[] }

export async function accountId(sql: Tx, key: string | number): Promise<number> {
  if (typeof key === 'number') return key
  const [r] = await sql`select account_id from account_map where key = ${key}`
  return r?.account_id ?? fail(`لم يُحدد حساب للربط: ${key}`, `No account mapped for: ${key}`)
}

export async function post(ctx: Ctx, e: Entry): Promise<Row | null> {
  const { sql, user } = ctx
  const merged = new Map<string, Row>()
  for (const l of e.lines) {
    const account_id = await accountId(sql, l.account)
    const row = { account_id, partner_id: l.partner ?? null, cost_center_id: l.cc ?? null, project_id: l.project ?? null, memo: l.memo ?? null }
    const key = JSON.stringify([row, e.kind === 'manual' || e.kind === 'reversal' ? D(l.amount).s : 0])
    const prev = merged.get(key)
    merged.set(key, { ...row, amount: r2(l.amount).plus(prev?.amount ?? 0) })
  }
  const lines = [...merged.values()].filter((l) => !l.amount.isZero())
  if (!lines.length) return null // e.g. zero-value stock: no financial effect
  const diff = sum(lines.map((l) => l.amount))
  if (!diff.isZero()) fail(`القيد غير متوازن بفارق ${diff}`, `Entry is out of balance by ${diff}`)

  const number = await nextNumber(sql, 'JE', e.date)
  const [entry] = await sql`insert into journal_entries ${sql({
    number, date: e.date, memo: e.memo, kind: e.kind ?? 'auto',
    source_type: e.source?.[0] ?? null, source_id: e.source?.[1] ?? null, reverses_id: e.reverses ?? null, created_by: user.id,
  })} returning *`
  await sql`insert into journal_lines ${sql(lines.map(({ amount, ...l }) => ({
    ...l, entry_id: entry!.id, debit: amount.gt(0) ? amount.toFixed(2) : '0', credit: amount.lt(0) ? amount.neg().toFixed(2) : '0',
  })))}`
  return entry!
}

export async function reverse(ctx: Ctx, entryId: number, date: string, memo: string) {
  const lines = await ctx.sql`select * from journal_lines where entry_id = ${entryId} order by id`
  const [e] = await ctx.sql`select * from journal_entries where id = ${entryId}`
  return post(ctx, {
    date, memo, kind: 'reversal', reverses: entryId, ...(e!.source_type && { source: [e!.source_type, e!.source_id] as [string, number] }),
    lines: lines.map((l) => ({ account: l.account_id, amount: D(l.credit).minus(l.debit), partner: l.partner_id, cc: l.cost_center_id, project: l.project_id, memo: l.memo })),
  })
}

/** Manual entry points may not reach sub-ledger accounts, otherwise sub-ledgers and GL would drift apart. */
export async function assertFreeAccounts(sql: Tx, ids: number[], allowBank = true) {
  const bad = await sql`select code, name, name_en from accounts where id = any(${ids}) and (is_control or is_group or not active ${allowBank ? sql`` : sql`or is_bank`})`
  if (bad.length) fail(`لا يمكن استخدام الحساب مباشرة: ${bad.map((b) => `${b.code} ${b.name}`).join('، ')}`, `Account cannot be used directly: ${bad.map((b) => `${b.code} ${b.name_en}`).join(', ')}`)
}
export async function assertBank(sql: Tx, id: number) {
  const [a] = await sql`select 1 from accounts where id = ${id} and is_bank and active`
  if (!a) fail('اختر حساب بنك أو صندوق', 'Choose a bank or cash account')
}

export const inventoryAccount = (type: string) => `inventory_${type}` // goods | raw | finished
