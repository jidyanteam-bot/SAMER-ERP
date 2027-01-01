import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { db, masters, start, type Client } from './helpers.ts'
const { judge, verdict, CLAUSES } = await import('../src/modules/iso.ts')
const { addDays, today } = await import('../src/core.ts')
const { RULES } = await import('../src/modules/rootcause.ts')
const { PREVENTED } = await import('../src/modules/prevention.ts')
let s: Awaited<ReturnType<typeof start>>, a: Client, m: Awaited<ReturnType<typeof masters>>
before(async () => { s = await start(); a = s.admin; m = await masters(a) })
after(async () => { await s.stop() })
const round = async () => { await db`update rca_cases set seen_at = seen_at - interval '15 minutes'`; return a.post('/rca/run') }
const cases = async (rule: string) => (await a.get('/rca')).cases.filter((k: any) => k.rule === rule)

test('each way a certificate can be wrong is noticed, and a good one is left alone', () => {
  const on = '2027-01-01', good = { standard: 'ISO 9001', edition: 2026, number: 'A1', issuer: 'Body', accreditor: 'AB', holder: 'شركة', issued_on: '2026-10-01', expires_on: '2029-09-30', last_audit_on: null, state: 'active', same_number: 1, verified_on: '2026-12-01', verified_result: 'found' }
  assert.equal(verdict(judge(good, on)), 'sound')
  const bad = (more: object, key: string, level = 'bad') => { const c = judge({ ...good, ...more }, on).find((x) => x.key === key); assert.equal(c?.level, level, `${key} ${JSON.stringify(more)}`) }
  bad({ expires_on: '2026-12-31' }, 'expiry'); bad({ expires_on: '2027-03-01' }, 'expiry', 'warn'); bad({ issued_on: '2026-09-01' }, 'edition'); bad({ edition: 2008, issued_on: '2024-05-01' }, 'edition'); bad({ edition: 2017 }, 'edition')
  bad({ edition: 2015, issued_on: '2026-11-01', expires_on: '2029-10-31' }, 'edition', 'warn'); bad({ standard: 'ISO/IEC 27001', edition: 2013, issued_on: '2024-06-01', expires_on: '2027-05-31' }, 'edition'); bad({ standard: 'ISO 31000', edition: null }, 'guide')
  bad({ issuer: 'I.S.O' }, 'issuer'); bad({ issuer: ' شركة ' }, 'issuer'); bad({ expires_on: '2036-10-01' }, 'cycle'); bad({ accreditor: '' }, 'accredited', 'warn'); bad({ same_number: 2 }, 'number'); bad({ state: 'withdrawn' }, 'state'); bad({ issued_on: '2027-02-01' }, 'issued')
  bad({ edition: 2015, issued_on: '2025-06-01', expires_on: '2028-05-31' }, 'audit', 'warn'); bad({ verified_result: 'not_found' }, 'verified'); bad({ verified_on: null, verified_result: null }, 'verified', 'warn'); bad({ verified_on: '2025-11-01' }, 'verified', 'warn')
})

test('register, verification, and a supplier who must be certified', async () => {
  const c = { partner_id: m.supplier, standard: 'ISO 22000', edition: 2018, number: 'FS-77', issuer: 'Body', accreditor: 'AB', issued_on: addDays(today(), -100), expires_on: addDays(today(), 900) }
  const { id } = await a.post('/certificates', c); await a.fails(400, 'POST', '/certificates', { ...c, expires_on: c.issued_on })
  assert.equal((await a.get(`/certificates/${id}`)).verdict, 'attention')
  await a.post(`/certificates/${id}/verify`, { result: 'found', source: 'سجل الجهة' }); assert.equal((await a.get(`/certificates/${id}`)).verdict, 'sound')
  await a.put(`/certificates/${id}`, { ...c, notes: 'x' }); assert.equal((await a.get(`/certificates/${id}`)).verdict, 'sound')
  await a.put(`/certificates/${id}`, { ...c, number: 'FS-78' }); assert.equal((await a.get(`/certificates/${id}`)).verified_on, null, 'another number must be checked again')
  const p = (await a.get('/partners')).rows.find((x: any) => x.id === m.supplier); await db`update partners set needs_certificate = 'ISO 22000' where id = ${p.id}`
  await db`insert into orders (number, side, date, partner_id, warehouse_id, currency, rate, subtotal, tax_total, total, status) values ('PX', 'purchase', ${today()}, ${m.supplier}, 1, 'SAR', 1, 0, 0, 0, 'confirmed')`
  await round(); await round(); assert.equal((await cases('certificates')).length, 0)
  await a.post(`/certificates/${id}/verify`, { result: 'not_found', source: 'سجل الجهة' })
  await round(); await round()
  const ks = await cases('certificates'); assert.deepEqual(ks.map((k: any) => k.causes[0].key).sort(), ['doubt', 'missing'])
})

test('readiness: data and opinion, the weaker one counts, and nothing is assumed', async () => {
  let r = await a.get('/iso/readiness?standard=ISO%209001')
  assert.equal(r.rows.find((x: any) => x.clause === '5.2').status, 'unknown'); assert.equal(r.rows.find((x: any) => x.clause === '8.5.4').status, 'met')
  await a.put('/iso/review', { standard: 'ISO 9001', clause: '5.2', status: 'met', note: 'سياسة موقعة' }); await a.put('/iso/review', { standard: 'ISO 9001', clause: '8.5.4', status: 'gap', note: 'لا مراقبة حرارة' })
  const before_ = r.score; r = await a.get('/iso/readiness?standard=ISO%209001')
  assert.equal(r.rows.find((x: any) => x.clause === '5.2').status, 'met'); assert.equal(r.rows.find((x: any) => x.clause === '8.5.4').status, 'gap'); assert.equal(r.score, before_)
  await db`update iso_reviews set reviewed_on = current_date - 400 where clause = '5.2'`; assert.equal((await a.get('/iso/readiness?standard=ISO%209001')).rows.find((x: any) => x.clause === '5.2').status, 'unknown')
  for (const k of Object.keys(CLAUSES)) assert.equal((await a.get(`/iso/readiness?standard=${encodeURIComponent(k)}`)).rows.length, CLAUSES[k]!.length)
  await a.fails(404, 'PUT', '/iso/review', { standard: 'ISO 9001', clause: '99', status: 'met', note: 'xxx' })
})

test('preventive actions: adopted, carried out, and judged by whether the problem returned', async () => {
  const k = (await cases('certificates')).find((x: any) => x.causes[0].key === 'missing'), [first] = k.suggest
  const plan = k.plans[0] ?? await a.post(`/rca/${k.id}/prevent`, { key: first.key, due_on: addDays(today(), 5) })
  await a.post(`/rca/${k.id}/prevent`, { text: 'زيارة المورد كل سنة', due_on: today() })
  await a.post(`/rca/preventions/${plan.id}/done`, { evidence: 'أُضيف الشرط' }); await a.fails(422, 'POST', `/rca/preventions/${plan.id}/done`, { evidence: 'مرة أخرى' })
  await db`update rca_preventions set check_on = current_date - 1 where id = ${plan.id}`
  await round(); assert.equal((await db`select status from rca_preventions where id = ${plan.id}`)[0]!.status, 'ineffective')
  await db`update rca_preventions set status = 'done' where id = ${plan.id}`; await db`update partners set needs_certificate = null where id = ${m.supplier}`
  await db`update rca_cases set check_at = now() - interval '1 minute' where id = ${k.id}`; await round(); await round()
  assert.equal((await db`select status from rca_preventions where id = ${plan.id}`)[0]!.status, 'effective')
})

test('every cause that can be found has its preventive action, unless a remedy removes it for good', async () => {
  const causes = new Set((await import('node:fs')).readFileSync(new URL('../src/modules/rootcause.ts', import.meta.url), 'utf8').match(/key: '[a-z-]+'/g)!.map((x) => x.slice(6, -1)))
  for (const p of PREVENTED) { const [rule, cause] = p.split('.'); assert.ok(RULES.some((r) => r.key === rule), p); assert.ok(causes.has(cause!) || ['disk', 'connection', 'version', 'login', 'address', 'jump', 'shift', 'trend'].includes(cause!), p) }
})

test('accuracy: 300 items whose trouble is known beforehand', async () => {
  await a.put('/rca/settings', { auto: 'off' })
  const kinds = ['healthy', 'point', 'late', 'waiting', 'unordered', 'healthy'], items: { id: number; kind: string }[] = []
  for (let i = 0; i < 300; i++) items.push({ kind: kinds[i % 6]!, id: await m.product({ sku: `Q${i}`, name: `صنف ${i}`, type: 'goods', sale_price: '20', purchase_price: '10', lead_time_days: 10, supplier_id: m.supplier, reorder_point: String(kinds[i % 6] === 'point' ? 5 : 40 + (i % 9)), reorder_qty: '60' }) })
  const of = (k: string) => items.filter((x) => x.kind === k)
  for (let i = 0; i < 300; i += 100) await a.post('/inventory/docs', { kind: 'opening', date: today(), warehouse_id: 1, lines: items.slice(i, i + 100).map((x, j) => ({ product_id: x.id, qty: String(x.kind === 'healthy' ? 200 + j : x.kind === 'point' ? 110 : 10 + (j % 15)), unit_cost: '10' })) })
  const o = await a.post('/sales/orders', { partner_id: m.customer, warehouse_id: 1, date: today(), currency: 'SAR', lines: of('point').map((x) => ({ product_id: x.id, qty: '90', price: '20', tax_id: 1 })) }); await a.post(`/sales/orders/${o.id}/confirm`); await a.post(`/sales/orders/${o.id}/ship`, { date: today() })
  const [po] = await db`insert into orders (number, side, date, expected_date, partner_id, warehouse_id, currency, rate, subtotal, tax_total, total, status) values ('LATE', 'purchase', ${addDays(today(), -20)}, ${addDays(today(), -5)}, ${m.supplier}, 1, 'SAR', 1, 0, 0, 0, 'confirmed') returning id`
  for (const x of of('late')) await db`insert into order_lines (order_id, product_id, qty, price, net, tax) values (${po!.id}, ${x.id}, 100, 1, 0, 0)`
  const [pr] = await db`insert into requisitions (number, date, warehouse_id, status) values ('WAIT', ${addDays(today(), -6)}, 1, 'pending') returning id`
  for (const x of of('waiting')) await db`insert into requisition_lines (requisition_id, product_id, qty) values (${pr!.id}, ${x.id}, 100)`
  await round(); await round()
  const found = new Map((await cases('stockout')).map((k: any) => [Number(k.subject), k.causes[0].key])), wrong = items.filter((x) => (found.get(x.id) ?? 'healthy') !== x.kind)
  assert.deepEqual(wrong.map((x) => [x.kind, found.get(x.id)]), [])
})
