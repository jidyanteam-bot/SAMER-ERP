import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { T, assertIntegrity, db, masters, start, type Client } from './helpers.ts'

let env: Awaited<ReturnType<typeof start>>, a: Client, m: Awaited<ReturnType<typeof masters>>
before(async () => { env = await start(); a = env.admin; m = await masters(a) })
after(() => env.stop())

test('hundreds of random concurrent operations never break reconciliation', async () => {
  await a.put('/settings', { four_eyes: false, po_approval_limit: 0 })
  await a.post('/currencies', { code: 'KWD', name: 'دينار', rate: 12.234567 })
  let seed = 42
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
  const w2 = (await a.post('/warehouses', { code: 'W2', name: 'x' })).id
  const ps = await Promise.all([1, 2, 3].map((i) => m.product({ sku: `R${i}`, name: 'x', type: 'goods', sale_price: 10 + i, purchase_price: 7.7777 })))
  const pick = () => { const x = ps[rnd(3)], y = ps[rnd(3)]; return (x === y ? [x] : [x, y]).map((product_id) => ({ product_id, qty: (1 + rnd(700)) / 100, price: (1 + rnd(99999)) / 1000, discount: rnd(30) })) }
  let done = 0
  const tried = async (method: string, url: string, body?: any) => { const r = await a.call(method, url, body); assert.ok(r.status < 500, JSON.stringify(r.body)); if (r.status === 200) done++; return r.status === 200 ? r.body : null }
  const cycle = async (side: 'sales' | 'purchases') => {
    const wh = rnd(2) ? 1 : w2, currency = rnd(2) ? 'SAR' : 'KWD'
    const o = await tried('POST', `/${side}/orders`, { partner_id: side === 'sales' ? m.customer : m.supplier, warehouse_id: wh, date: T, currency, lines: pick() })
    if (!o) return
    await tried('POST', `/${side}/orders/${o.id}/confirm`)
    const l = (await a.get(`/${side}/orders/${o.id}`)).lines[0]
    if (rnd(2)) await tried('POST', `/${side}/orders/${o.id}/ship`, { date: T, lines: [{ order_line_id: l.id, qty: (Number(l.qty) / 3).toFixed(4) }] })
    await tried('POST', `/${side}/orders/${o.id}/invoice`, { date: T, external_ref: `A${o.id}` })
    // the same delivery fired twice at once must only happen once
    await Promise.all([1, 2].map(() => tried('POST', `/${side}/orders/${o.id}/ship`, { date: T })))
    const inv = await tried('POST', `/${side}/orders/${o.id}/invoice`, { date: T, external_ref: `B${o.id}` })
    if (!inv) return
    const p = { direction: side === 'sales' ? 'in' : 'out', partner_id: inv.partner_id, date: T, bank_account_id: m.acc['1102'], currency, rate: 12 + rnd(100) / 100 }
    const half = (Number(inv.total) / 2).toFixed(2)
    const pay = await tried('POST', '/payments', { ...p, amount: half, allocations: [{ invoice_id: inv.id, amount: half }] })
    const il = (await a.get(`/${side}/invoices/${inv.id}`)).lines[0]
    await tried('POST', `/${side}/invoices/${inv.id}/return`, { date: T, lines: [{ invoice_line_id: il.id, qty: (Number(il.qty) / 1.7).toFixed(4) }] })
    if (pay && rnd(3) === 0) await tried('POST', `/payments/${pay.id}/void`, { date: T })
    if (rnd(2)) await tried('POST', '/inventory/docs', { kind: 'transfer', date: T, warehouse_id: wh, to_warehouse_id: wh === 1 ? w2 : 1, lines: [{ product_id: l.product_id, qty: 0.37 }] })
  }
  for (let i = 0; i < 8; i++) await cycle('purchases')
  await Promise.all(Array.from({ length: 8 }, async (_, k) => { for (let i = 0; i < 6; i++) await cycle((i + k) % 2 ? 'sales' : 'purchases') }))
  assert.ok(done > 300, `only ${done} operations succeeded`)
  await assertIntegrity(a)
  const [dl] = await db`select deadlocks::int as n from pg_stat_database where datname = current_database()`
  assert.equal(dl!.n, 0, 'lock ordering must not produce deadlocks')
  const [gap] = await db`select count(*)::int as n, max(right(number, 5)::int) as m from journal_entries where number like 'JE-2026-%'`
  assert.equal(gap!.n, gap!.m, 'journal numbering has no gaps')
})
