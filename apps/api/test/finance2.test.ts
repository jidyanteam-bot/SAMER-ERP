import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { after, before, test } from 'node:test'
import { assertIntegrity, bal, client, db, login, masters, start, user, type Client } from './helpers.ts'

const { addDays, today } = await import('../src/core.ts')
const { qrTlv } = await import('../src/modules/einvoice.ts')
const { eosAward, serviceYears } = await import('../src/modules/eos.ts')
const { readStatement } = await import('../src/modules/treasury.ts')
const { deliverMail } = await import('../src/modules/comms.ts')

const D0 = today(), T = '2026-03-10'
let a: Client, env: Awaited<ReturnType<typeof start>>, m: Awaited<ReturnType<typeof masters>>
before(async () => { env = await start(); a = env.admin; m = await masters(a); await a.put('/settings', { four_eyes: false, po_approval_limit: 0 }) })
after(() => env.stop())
const bill = (partner_id: number, price: number, more = {}) => a.post('/sales/invoices', { partner_id, date: T, lines: [{ description: 'خدمة', account_id: m.acc['4102'], price }], ...more })
const partner = (code: string, more = {}) => a.post('/partners', { code, name: code, is_customer: true, currency: 'SAR', ...more }).then((p: any) => p.id as number)

test('advances: kept on purpose only, used later, voided with everything they settled', async () => {
  const c = await partner('ADV'), pay = (amount: number, more = {}) => ({ direction: 'in', partner_id: c, date: T, bank_account_id: m.acc['1102'], currency: 'SAR', amount, ...more })
  await a.fails(422, 'POST', '/payments', pay(100))
  const p = await a.post('/payments', pay(100, { advance: true }))
  assert.equal(Number(p.unallocated), 100)
  assert.equal(Number((await a.get('/partners?q=ADV')).rows[0].receivable), -100)
  await assertIntegrity(a)
  const i1 = await bill(c, 60), i2 = await bill(c, 70)
  await a.fails(422, 'POST', `/payments/${p.id}/allocate`, { date: T, allocations: [{ invoice_id: i1.id, amount: 60 }, { invoice_id: i2.id, amount: 41 }] })
  await a.post(`/payments/${p.id}/allocate`, { date: T, allocations: [{ invoice_id: i1.id, amount: 30 }] })
  const left = await a.post(`/payments/${p.id}/allocate`, { date: T })
  assert.equal(Number(left.unallocated), 0)
  assert.equal((await a.get(`/sales/invoices/${i1.id}`)).status, 'paid')
  assert.equal(Number((await a.get('/reports/aging?side=sale')).find((r: any) => r.code === 'ADV').total), 30)
  await a.post(`/payments/${p.id}/void`, { date: T })
  assert.equal(Number((await a.get(`/sales/invoices/${i1.id}`)).settled), 0)
  assert.equal(Number((await a.get('/partners?q=ADV')).rows[0].receivable), 130)
  await assertIntegrity(a)
})

test('foreign advance and revaluation: unrealised at period end, reversed next day, realised when used', async () => {
  await a.post('/currencies', { code: 'USD', name: 'دولار', rate: 3.75 })
  const s = (await a.post('/partners', { code: 'US', name: 'US', is_supplier: true, is_customer: true, currency: 'USD' })).id
  const inv = await bill(s, 100) // carried at 375
  const adv = await a.post('/payments', { direction: 'out', partner_id: s, date: T, bank_account_id: m.acc['1102'], currency: 'USD', rate: 3.7, amount: 50, advance: true })
  assert.equal(adv.advance_side, 'purchase')
  const end = '2026-03-31', u0 = await bal('5502')
  const rows = await a.get(`/fx/exposure?date=${end}`)
  assert.deepEqual(rows.map((r: any) => [r.side, Number(r.fc), Number(r.carried)]), [['sale', 100, 375], ['purchase', -50, -185]])
  await a.post('/fx/revaluations', { date: end, rates: { USD: 3.8 } })
  const at = async (d: string) => Number((await db`select coalesce(sum(l.credit - l.debit), 0) as v from journal_lines l join journal_entries e on e.id = l.entry_id join accounts x on x.id = l.account_id where x.code = '5502' and e.date <= ${d}`)[0]!.v)
  assert.deepEqual([await at(end), await at('2026-04-01'), (await bal('5502')) - u0], [10, 0, 0]) // +5 on what we are owed, +5 on the advance
  await a.fails(422, 'POST', '/fx/revaluations', { date: end, rates: { USD: 3.8 } })
  await a.post('/fx/revaluations', { date: end, rates: { USD: 3.7 } })
  assert.equal(await at(end), -5)
  const b = await a.post('/purchases/invoices', { partner_id: s, date: T, external_ref: 'X1', rate: 3.8, lines: [{ description: 'خدمة', account_id: m.acc['5304'], price: 50 }] })
  const fx = await bal('5501')
  await a.post(`/payments/${adv.id}/allocate`, { date: T, allocations: [{ invoice_id: b.id, amount: 50 }] })
  assert.equal(((await bal('5501')) - fx).toFixed(2), '-5.00') // owed 190, already paid 185
  assert.equal(inv.currency, 'USD')
  await assertIntegrity(a)
})

test('bank statement: read, matched, charges booked, nothing twice', async () => {
  const c = await partner('BNK')
  for (const [amount, reference] of [[115, 'TRX-7781'], [50, null], [50, null]] as const) { await bill(c, amount); await a.post('/payments', { direction: 'in', partner_id: c, date: T, bank_account_id: m.acc['1102'], currency: 'SAR', amount, reference }) }
  const csv = '\uFEFFكشف حساب;;;\nالتاريخ;البيان;مدين;دائن\n12/03/2026;"حوالة TRX-7781; واردة";;115,00\n12/03/2026;إيداع;;50.00\n12/03/2026;إيداع;;50.00\n31/03/2026;رسوم;"1.234,50";\nالإجمالي;;;'
  assert.deepEqual(readStatement(csv).rows.map((r) => [r.date, r.amount]), [['2026-03-12', '115.00'], ['2026-03-12', '50.00'], ['2026-03-12', '50.00'], ['2026-03-31', '-1234.50']])
  assert.deepEqual(readStatement('Date,Description,Amount\n2026-03-01,x,"(1,000.25)"\n٢٠٢٦-٠٣-٠٢,y,٥٠٫٥').rows.map((r) => r.amount), ['-1000.25', '50.50'])
  assert.throws(() => readStatement('a,b\n1,2'))
  const r = await a.post('/bank/import', { account_id: m.acc['1102'], content: csv })
  assert.deepEqual([r.added, r.duplicates, r.matched], [4, 0, 1]) // the two deposits of 50 look the same, so a person decides
  assert.equal((await a.post('/bank/import', { account_id: m.acc['1102'], content: csv })).added, 0)
  const lines = (await a.get('/bank/lines?status=open')).rows, books = (await a.get(`/bank/ledger?account_id=${m.acc['1102']}`)).filter((l: any) => Number(l.amount) === 50)
  const dep = lines.filter((l: any) => Number(l.amount) === 50), fee = lines.find((l: any) => Number(l.amount) < 0)
  await a.fails(422, 'POST', `/bank/lines/${dep[0].id}/match`, { journal_line_ids: books.map((b: any) => b.id) })
  await a.post(`/bank/lines/${dep[0].id}/match`, { journal_line_ids: [books[0].id] })
  await a.fails(422, 'POST', `/bank/lines/${dep[1].id}/match`, { journal_line_ids: [books[0].id] })
  await a.post(`/bank/lines/${dep[1].id}/match`, { journal_line_ids: [books[1].id] })
  await a.post(`/bank/lines/${fee.id}/post`, { account_id: m.acc['5306'], memo: 'رسوم' })
  assert.equal(await bal('5306'), 1234.5)
  const s = await a.get(`/bank/summary?account_id=${m.acc['1102']}&date=2026-12-31`)
  assert.deepEqual([Number(s.not_in_books), Number(s.statement)], [0, 115 + 100 - 1234.5])
  const pid = (await db`select e.source_id from bank_matches x join journal_lines l on l.id = x.journal_line_id join journal_entries e on e.id = l.entry_id where e.source_type = 'payment' limit 1`)[0]!.source_id
  assert.match(await a.fails(422, 'POST', `/payments/${pid}/void`, { date: T }), /matched to a bank/)
})

test('end of service: Saudi formula, provision by month, settlement clears it, last salary prorated', async () => {
  assert.deepEqual([serviceYears('2020-01-01', '2024-12-31'), serviceYears('2020-02-29', '2021-02-28'), serviceYears('2026-01-01', '2025-12-31')], [5, 1, 0])
  const w = (y: number, r: any) => eosAward(6000, y, r).toNumber()
  assert.deepEqual([w(5, 'termination'), w(8, 'termination'), w(1.9, 'resignation'), w(5, 'resignation'), w(6, 'resignation'), w(10, 'resignation'), w(20, 'cause')], [15000, 33000, 0, 5000, 14000, 45000, 0])
  const d = await a.post('/departments', { name: 'قسم' })
  const e = await a.post('/employees', { code: 'E1', name: 'موظف', department_id: d.id, job_title: 'فني', hire_date: '2020-01-01', basic: 5000, housing: 1000, insured: false })
  await a.post('/eos/provision', { year: 2025, month: 12 }) // 6 years: 15000 + 6000
  assert.equal(await bal('2150'), -21000)
  await a.fails(422, 'POST', '/eos/provision', { year: 2025, month: 12 })
  await a.fails(422, 'POST', '/eos/provision', { year: 2025, month: 11 })
  const s = { employee_id: e.id, date: '2026-01-15', reason: 'resignation', leave_days: 10, deductions: 500, bank_account_id: m.acc['1102'] }
  const p = await a.post('/eos/preview', s)
  const done = await a.post('/eos/settlements', s)
  assert.equal(done.net, p.net)
  assert.deepEqual([Number(done.leave_pay), await bal('2150')], [2000, 0])
  await a.fails(422, 'POST', '/eos/settlements', s)
  const run = await a.post('/payroll', { year: 2026, month: 1 })
  assert.equal(Number(run.gross), 3000) // 15 of 30 days
  await a.fails(422, 'POST', '/payroll', { year: 2026, month: 2 })
  await assertIntegrity(a)
})

test('till: one request makes order, delivery, invoice and receipt; repeats, refunds, blind count', async () => {
  await a.put('/settings', { company: { name: 'متجر', tax_number: '300000000000003', address: '', phone: '', street: 'شارع', building: '1', district: 'حي', city: 'الرياض', postal: '11111' }, einvoicing: true })
  const p = await m.product({ sku: 'T1', name: 'عصير', type: 'goods', sale_price: 99, purchase_price: 4, barcode: '6281007023498' }), sn = await m.product({ sku: 'T2', name: 'سماعة', type: 'goods', sale_price: 100, purchase_price: 40, track_serials: true })
  await a.post('/inventory/docs', { kind: 'opening', date: D0, warehouse_id: 1, lines: [{ product_id: p, qty: 50, unit_cost: 4 }, { product_id: sn, qty: 1, unit_cost: 40, lot: 'H1' }] })
  const list = await a.post('/price-lists', { name: 'تجزئة', currency: 'SAR', includes_tax: true, lines: [{ product_id: p, price: 10 }] })
  const walk = await partner('WALK')
  const reg = await a.post('/pos/registers', { code: 'R1', name: 'كاشير 1', warehouse_id: 1, customer_id: walk, cash_account_id: m.acc['1101'], card_account_id: m.acc['1102'], price_list_id: list.id })
  const cash = await user(env.app, a, 'cashier', 'Sales representative'), other = await user(env.app, a, 'cashier2', 'Sales representative')
  const s = await cash.post('/pos/sessions', { register_id: reg.id, opening_cash: 200 })
  await other.fails(422, 'POST', '/pos/sessions', { register_id: reg.id })
  assert.equal(Number((await cash.get(`/pos/items?register_id=${reg.id}`)).find((x: any) => x.id === p).shelf), 10)
  const cash0 = await bal('1101'), sale = { session_id: s.id, key: 'device-1-0001', lines: [{ product_id: p, qty: 3 }], card: 10, tendered: 50 }
  await other.fails(403, 'POST', '/pos/sales', sale)
  await cash.fails(422, 'POST', '/pos/sales', { ...sale, key: 'device-1-0002', tendered: 19 })
  await cash.fails(403, 'POST', '/pos/sales', { ...sale, key: 'device-1-0003', lines: [{ product_id: p, qty: 1, price: 1 }] })
  const all = await Promise.all([1, 2, 3].map(() => cash.call('POST', '/pos/sales', sale))) // an impatient cashier
  const r = all.find((x) => x.status === 200)!.body
  assert.deepEqual([r.total, r.tax_total, r.change], ['30.00', '3.91', '30.00'])
  assert.equal((await cash.post('/pos/sales', sale)).number, r.number)
  assert.equal(((await bal('1101')) - cash0).toFixed(2), '20.00')
  assert.equal((await db`select count(*)::int as n from pos_sales`)[0]!.n, 1)
  const phone = await cash.post('/pos/sales', { session_id: s.id, lines: [{ product_id: sn, qty: 1, lots: [{ code: 'H1' }] }], card: 115 })
  assert.equal(phone.total, '115.00')
  await cash.fails(422, 'POST', '/pos/sales', { session_id: s.id, lines: [{ product_id: sn, qty: 1, lots: [{ code: 'H1' }] }], card: 115 })
  const back = await cash.post('/pos/refunds', { session_id: s.id, invoice_id: r.id, lines: [{ invoice_line_id: r.lines[0].id, qty: 1 }] })
  assert.deepEqual([back.total, back.original], ['10.00', r.number])
  await cash.post(`/pos/sessions/${s.id}/cash`, { amount: -50, account_id: m.acc['5304'], memo: 'ضيافة' })
  assert.equal((await cash.get(`/pos/sessions/${s.id}`)).expected_now, null)
  const expected = Number((await a.get(`/pos/sessions/${s.id}`)).expected_now)
  const closed = await cash.post(`/pos/sessions/${s.id}/close`, { counted_cash: expected - 3 })
  assert.equal(closed.difference, '-3.00')
  assert.equal(await bal('5305'), 3)
  await cash.fails(422, 'POST', '/pos/sales', { ...sale, key: 'device-1-0009' })
  await assertIntegrity(a)
})

test('e-invoices: QR content, and a chain nobody can cut', async () => {
  // example published in the ZATCA QR guideline
  assert.equal(qrTlv(['Bobs Records', '310122393500003', '2022-04-25T15:30:00Z', '1000.00', '150.00']), 'AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==')
  const c = await partner('B2B', { tax_number: '311111111111113' })
  const invs = await Promise.all([1, 2, 3, 4].map((i) => bill(c, i * 10, { notes: '<&>', lines: [{ description: 'بند <1>', account_id: m.acc['4102'], price: i * 10, tax_id: 1 }] })))
  const rows = (await a.get('/einvoices')).rows
  assert.ok(rows.length >= 6 && rows.every((r: any) => r.linked))
  assert.equal(new Set(rows.map((r: any) => r.icv)).size, rows.length)
  const { content } = await a.get(`/einvoices/${invs[0].id}/xml`), e = rows.find((r: any) => r.id === invs[0].id)
  assert.match(content, /name="0100000">388/)
  assert.match(content, /بند &lt;1&gt;/)
  const bare = content.replace(/^<\?xml.*\n/, '').replace(/<cac:AdditionalDocumentReference><cbc:ID>QR<.*?<\/cac:AdditionalDocumentReference>/, '')
  assert.equal(createHash('sha256').update(bare).digest('base64'), e.hash)
  await assert.rejects(db`update einvoices set hash = 'x' where invoice_id = ${invs[0].id}`)
  await a.fails(422, 'PUT', '/settings', { company: { name: 'متجر', tax_number: '123', address: '', phone: '' } })
  await assertIntegrity(a)
})

test('attachments follow the permissions of their document; mail goes out through the outbox', async () => {
  const c = await partner('FILE', { email: 'c@example.com' }), inv = await bill(c, 10)
  const sid = await login(env.app, 'admin@example.com', 'admin-password'), up = (cookie: string, q: string, payload = Buffer.from([0, 255, 60])) => env.app.inject({ method: 'POST', url: `/api/attachments?${q}`, cookies: { sid: cookie }, headers: { 'content-type': 'text/html' }, payload })
  const r = await up(sid, `doc_type=sale_invoice&doc_id=${inv.id}&name=${encodeURIComponent('عقد.html')}`)
  assert.equal(r.statusCode, 200, r.body)
  const f = await env.app.inject({ url: `/api/attachments/${r.json().id}/file`, cookies: { sid } })
  assert.deepEqual([f.headers['content-type'], [...f.rawPayload]], ['application/octet-stream', [0, 255, 60]])
  assert.match(String(f.headers['content-disposition']), /^attachment/)
  assert.equal((await up(sid, `doc_type=purchase_invoice&doc_id=${inv.id}&name=x`)).statusCode, 404)
  assert.equal((await up(sid, `doc_type=constructor&doc_id=1&name=x`)).statusCode, 404)
  assert.equal((await up(sid, `doc_type=sale_invoice&doc_id=${inv.id}&name=x`, Buffer.alloc(10 * 1024 * 1024 + 1))).statusCode, 413)
  await user(env.app, a, 'hrman', 'HR officer')
  const hr = await login(env.app, 'hrman@example.com', 'password-123')
  assert.equal((await env.app.inject({ url: `/api/attachments/${r.json().id}/file`, cookies: { sid: hr } })).statusCode, 403)

  // a mail server just real enough to accept a message
  const got: string[] = []
  const srv = createServer((s) => {
    let data = false, buf = ''
    s.write('220 test\r\n')
    s.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\r\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 2); if (data) { if (l === '.') { data = false; s.write('250 ok\r\n') } else got.push(l) } else if (l === 'DATA') { data = true; s.write('354 go\r\n') } else { if (l.startsWith('RCPT')) got.push(l); s.write('250 ok\r\n'); if (l === 'QUIT') s.end() } } })
  })
  await new Promise<void>((r2) => srv.listen(0, '127.0.0.1', r2))
  await a.fails(422, 'POST', `/sales/invoices/${inv.id}/email`, {})
  await a.put('/settings', { smtp: { host: '127.0.0.1', port: (srv.address() as any).port, secure: false, user: '', from: 'erp@example.com' }, smtp_password: 'top-secret' })
  assert.doesNotMatch(JSON.stringify(await a.get('/settings')) + JSON.stringify(await db`select * from audit_log`), /top-secret/)
  await a.post(`/sales/invoices/${inv.id}/email`, {})
  assert.deepEqual([await deliverMail(), await deliverMail()], [1, 0])
  assert.ok(got.some((l) => /RCPT TO:<c@example.com>/.test(l)) && got.some((l) => l.includes(`${inv.number}.xml`)))
  assert.equal((await a.get('/emails')).rows[0].status, 'sent')
  srv.close()
  await a.post(`/sales/invoices/${inv.id}/email`, {}); await deliverMail()
  const failed = (await a.get('/emails')).rows[0]
  assert.deepEqual([failed.status, failed.attempts, Boolean(failed.error)], ['queued', 1, true])
})

test('companies: separate books, one sign-in, group report without internal trade', async () => {
  await a.put('/settings', { einvoicing: false })
  const co = await a.post('/companies', { name: 'الفرع التجاري', base_currency: 'USD' })
  const clerk = await user(env.app, a, 'clerk', 'Accountant')
  await clerk.fails(403, 'POST', '/auth/company', { id: co.id })
  await clerk.fails(403, 'POST', '/companies', { name: 'x', base_currency: 'SAR' })
  const b = client(env.app, await login(env.app, 'admin@example.com', 'admin-password'))
  await b.post('/auth/company', { id: co.id })
  assert.deepEqual([(await b.get('/auth/me')).company_id, (await b.get('/partners')).total, (await b.get('/journal')).total], [co.id, 0, 0])
  await b.fails(403, 'POST', '/companies', { name: 'x', base_currency: 'SAR' })
  assert.match(await b.fails(422, 'POST', '/users', { name: 'غريب', email: 'nobody@example.com', role_id: 3 }), /main company first/)
  await b.post('/users', { name: 'clerk', email: 'clerk@example.com', role_id: 8 }) // HR there, accountant here
  await clerk.post('/auth/company', { id: co.id })
  await clerk.fails(403, 'GET', '/journal')
  await clerk.post('/auth/company', { id: 1 })
  assert.ok((await clerk.get('/journal')).total > 0)

  await b.put('/settings', { four_eyes: false, po_approval_limit: 0 })
  const acc = Object.fromEntries((await b.get('/lookups')).accounts.map((x: any) => [x.code, x.id]))
  await a.fails(422, 'POST', '/partners', { code: 'BAD', name: 'x', is_customer: true, currency: 'SAR', intercompany_id: 1 })
  const buyer = await partner('ICO', { intercompany_id: co.id }), seller = (await b.post('/partners', { code: 'HQ', name: 'الرئيسية', is_supplier: true, currency: 'USD', intercompany_id: 1 })).id
  const before = await a.get('/reports/consolidated?from=2026-01-01&to=2026-12-31')
  await bill(buyer, 375)
  await b.post('/purchases/invoices', { partner_id: seller, date: T, external_ref: 'I1', lines: [{ description: 'خدمات إدارية', account_id: acc['5304'], price: 100 }] })
  const g = await a.get('/reports/consolidated?from=2026-01-01&to=2026-12-31'), row = (code: string) => g.balance.find((r: any) => r.code === code)
  assert.deepEqual([g.net, g.unmatched_balance, g.unmatched_income], [before.net, '0.00', '0.00'])
  assert.deepEqual([row('2110').by[co.id], row('2110').elimination], ['-375.00', '375.00'])
  assert.equal(g.balance.reduce((s: number, r: any) => s + Number(r.total), 0).toFixed(2), '0.00')
  assert.deepEqual((await clerk.get('/reports/consolidated?from=2026-01-01&to=2026-12-31')).skipped, ['الفرع التجاري'])
  await assertIntegrity(a); await assertIntegrity(b)
  // requests of both companies share the same connections and must never mix
  const mix = await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 ? a : b).get('/partners?limit=500')))
  assert.ok(mix.every((r, i) => r.rows.some((p: any) => p.code === 'HQ') === !(i % 2)))
  const n = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).post('/cost-centers', { code: `MIX${i}`, name: 'x' })))
  assert.equal(n.length, 20)
  assert.equal((await b.get('/cost-centers?q=MIX')).total, 10)
})
