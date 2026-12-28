import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { AppError, fail, need, one, route, today, zDate, zId, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { clean, resources } from './master.ts'
import { stockDoc, zDoc } from './inventory.ts'

type Kind = 'partners' | 'products' | 'employees' | 'stock'
const PERM: Record<Kind, string> = { partners: 'partners:write', products: 'inventory:write', employees: 'hr:write', stock: 'inventory:write' }
/** What spreadsheets write for a kind of product, in either language. */
const TYPES: Record<string, string> = { بضاعة: 'goods', خام: 'raw', 'مادة خام': 'raw', 'منتج مصنع': 'finished', 'منتج مصنّع': 'finished', خدمة: 'service', 'raw material': 'raw', 'finished good': 'finished' }
const YES = /^(1|true|yes|y|نعم|صح|✓|x)$/i

class Undo extends Error {}

/** Brings in lists kept in a spreadsheet. Every row is tried for real and checked by the same rules as the screens; if any fails, or it is only a trial, nothing is kept. */
export function importRoutes(app: FastifyInstance) {
  route(app, { method: 'POST', url: '/import/:kind', perm: null, tag: 'Import', summary: 'Import customers, suppliers, products, employees or opening stock',
    body: z.object({ rows: z.array(z.record(z.string(), z.string().max(2000))).min(1).max(2000), trial: z.boolean().default(true), update: z.boolean().default(false), warehouse_id: zId.nullish(), date: zDate.default(today) }) }, async (c) => {
    const kind = c.params.kind as Kind, { sql, body: b } = c
    need(c.user, Object.hasOwn(PERM, kind) ? PERM[kind] : fail('نوع غير معروف', 'Unknown kind', 404))
    const errors: { row: number; ar: string; en: string }[] = []
    let added = 0, changed = 0
    const each = async (job: (r: Row, sql: Tx) => Promise<unknown>) => {
      for (const [i, raw] of b.rows.entries()) {
        const r = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ''))
        try { await (sql as any).savepoint((s: Tx) => job(r, s)) } catch (e: any) {
          errors.push({ row: i + 1, ...explain(e) })
          if (errors.length >= 100) break
        }
      }
    }
    try {
      await (sql as any).savepoint(async (outer: Tx) => {
        const ctx = { ...c, sql: outer } as Ctx
        if (kind === 'stock') await stock(ctx, b, errors, (n) => { added = n })
        else {
          const res = resources.find((x) => x.table === kind)!
          const currency = (await outer`select value from settings where key = 'base_currency'`)[0]!.value, taxes = await outer`select id, rate from taxes where active`, departments = new Map((await outer`select id, name from departments`).map((d) => [d.name, d.id]))
          await each(async (r, s) => {
            const [old] = await s`select * from ${s(kind)} where ${s(kind === 'products' ? 'sku' : 'code')} = ${r[kind === 'products' ? 'sku' : 'code'] ?? ''}`
            if (old && !b.update) fail('الرمز موجود مسبقاً', 'This code already exists')
            const row: Row = { ...(old && Object.fromEntries(Object.entries(old).filter(([k]) => k in res.schema.shape))), ...r }
            for (const k of ['is_customer', 'is_supplier', 'track_lots', 'track_serials', 'insured', 'active']) if (typeof row[k] === 'string') row[k] = YES.test(row[k])
            if (kind === 'partners') row.currency = (row.currency ?? currency).toUpperCase()
            if (kind === 'products') {
              const t = String(row.type ?? 'goods').toLowerCase()
              row.type = TYPES[t] ?? t
              if (r.tax !== undefined) row.tax_id = taxes.find((x) => Number(x.rate) === Number(r.tax!.replace('%', '')))?.id ?? fail(`لا توجد ضريبة بنسبة ${r.tax}`, `No tax with the rate ${r.tax}`)
            }
            if (kind === 'employees' && r.department) {
              if (!departments.has(r.department)) departments.set(r.department, (await s`insert into departments (name) values (${r.department}) returning id`)[0]!.id)
              row.department_id = departments.get(r.department)
            }
            const { tax, department, ...given } = row, body = res.schema.parse(given) as Row, cc = { ...ctx, sql: s } as Ctx
            if (old) await res.before?.(cc, old, true)
            await res.before?.(cc, body)
            if (old) { await s`update ${s(kind)} set ${s(clean(body))} where id = ${old.id}`; changed++ } else { await s`insert into ${s(kind)} ${s(clean(body))}`; added++ }
          })
        }
        if (errors.length || b.trial) throw new Undo()
      })
    } catch (e) { if (!(e instanceof Undo)) throw e }
    return { rows: b.rows.length, added, changed, errors, saved: !errors.length && !b.trial }
  })
}

async function stock(c: Ctx, b: Row, errors: Row[], done: (n: number) => void) {
  const warehouse_id = b.warehouse_id ?? fail('اختر المستودع', 'Choose the warehouse'), lines: Row[] = []
  await one(c.sql, c.sql`select 1 from warehouses where id = ${warehouse_id} and kind in ('depot', 'warehouse', 'store')`)
  const products = new Map((await c.sql`select id, sku, barcode, type from products where active`).flatMap((p) => [[p.sku, p], ...(p.barcode ? [[p.barcode, p]] : [])] as [string, Row][]))
  for (const [i, r] of (b.rows as Row[]).entries()) {
    const p = products.get((r.sku ?? '').trim())
    if (!p) { errors.push({ row: i + 1, ar: `لا يوجد صنف بالرمز ${r.sku ?? ''}`, en: `No product with the code ${r.sku ?? ''}` }); continue }
    const l = zDoc.shape.lines.element.safeParse({ product_id: p.id, qty: r.qty ?? '', unit_cost: r.unit_cost || null, lot: r.lot || null, expiry_date: r.expiry_date || null })
    if (l.success) lines.push(l.data); else errors.push({ row: i + 1, ...explain(l.error) })
  }
  // 500 lines to a document, as on the screen
  for (let i = 0; i < lines.length && !errors.length; i += 500)
    try { await (c.sql as any).savepoint((s: Tx) => stockDoc({ ...c, sql: s }, zDoc.parse({ kind: 'opening', date: b.date, warehouse_id, reason: 'استيراد من ملف', lines: lines.slice(i, i + 500) }))) } catch (e) { errors.push({ row: 0, ...explain(e) }) }
  done(lines.length)
}

function explain(e: any): { ar: string; en: string } {
  if (e instanceof AppError) return { ar: e.ar, en: e.message }
  if (e?.name === 'ZodError' || e?.issues) { const d = e.issues.slice(0, 4).map((x: Row) => `${x.path.join('.')}: ${x.message}`).join('; '); return { ar: `بيانات ناقصة أو غير صالحة — ${d}`, en: `Missing or invalid data — ${d}` } }
  if (e?.code === '23505') return { ar: 'قيمة مكررة (رمز أو باركود)', en: 'Duplicate value (code or barcode)' }
  if (String(e?.code ?? '').startsWith('23') || e?.code === 'P0001') return { ar: `قيمة مخالفة للقواعد (${e.constraint_name ?? e.message})`, en: `Rule violated (${e.constraint_name ?? e.message})` }
  throw e
}
