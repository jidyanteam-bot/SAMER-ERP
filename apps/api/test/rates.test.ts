process.env.BASE_CURRENCY = 'SDG'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { after, before, test } from 'node:test'
import { db, start, user, type Client } from './helpers.ts'

const { central, collect, custom, posts, ratesOf, read, tables, web: network } = await import('../src/fxsource.ts')
const { refreshDue } = await import('../src/modules/rates.ts')
const { addDays, today } = await import('../src/core.ts')

// Pages in the forms the sources use, with invented figures.
const grid = (rows: string[][]) => `<table><thead><tr>${rows[0]!.map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
const post = (date: string, html: string) => ({ date: `${date}T10:00:00`, link: `https://news.example/${date}`, title: { rendered: 'x' }, content: { rendered: html } })
const D0 = today(), D1 = addDays(D0, -1)
const news = (usd: number, eur = 5400) => [post(D0, `<h2>أسعار الدولار والريال السعودي في السوق الموازي</h2>${grid([['العملة', 'سعر الشراء بالجنيه', 'سعر البيع بالجنيه'], ['الدولار الأمريكي', '9,900', '10,100'], ['الريال السعودي', '2,640.5', '2,660.5']])}
  <p>البنوك</p>${grid([['البنك', 'شراء التحويل', 'بيع التحويل'], ['بنك فيصل الإسلامي', '8,000', '8,100'], ['بنك غير معروف', '1', '2']])}`),
post(D1, `<h2>سعر العملات أمام الجنيه السوداني من بنك الخرطوم</h2>${grid([['العملة', 'شراء التحويل', 'شراء النقد', 'سعر البيع'], ['الدولار الأمريكي', String(usd - 20), '1', String(usd + 20)], ['اليورو', String(eur), '1', String(eur)]])}
  <h2>سعر العملات في بنك العمال الوطني</h2>${grid([['سعر البيع', 'سعر الشراء', 'العملة'], ['4,600', '4,500.0000', 'الدولار الأمريكي'], ['4,000', '900', 'اليورو']])}
  <p>أسعار منشورة لم يجر تحديثها</p>${grid([['البنك', 'التحويل (شراء / بيع)'], ['بنك البركة', '500 / 510']])}`)]
const CBOS = `<label>E.g., 31-12-2026</label><span>07/03/2022</span>${grid([['العملة', 'The Currency', 'Buying', 'Selling', 'Middle'], ['الدولار', 'USD', '445.3988', '448.7393', '447.0690'], ['', 'Canadian Dollar', '350', '353', '351'], ['', 'CL.Dollar (Egypt)', '36', '37', '36.5']])}<span>06/03/2022</span>${grid([['Currency', 'Buying', 'Selling'], ['USD', '1', '1']])}`

let web: Record<string, () => { status?: number; location?: string; text?: string }> = {}, asked: string[] = []
network.get = async (u) => { asked.push(u.href); if (!web[u.hostname]) throw new Error('no network'); const r = web[u.hostname]!(); return { status: r.status ?? 200, location: r.location, body: Readable.from([Buffer.from(r.text ?? '')]) } }
const site = (bank: number, eur?: number) => { web = { 'www.sudanakhbar.com': () => ({ text: JSON.stringify(news(bank, eur)) }), 'cbos.gov.sd': () => ({ text: CBOS }) } }

let s: Awaited<ReturnType<typeof start>>, a: Client
before(async () => { s = await start(); a = s.admin })
after(async () => { await s.stop() })
const rates = async () => Object.fromEntries((await a.get('/currencies')).rows.map((c: any) => [c.code, Number(c.rate)]))

test('bulletins are read whatever the order of their columns, and doubtful figures are left out', () => {
  const r = posts(news(5000) as any, 'akhbar'), at = (src: string, cur: string) => { const x = r.find((v) => v.source === src && v.currency === cur); return x && [x.buy, x.sell, x.date] }
  assert.deepEqual(at('market_akhbar', 'USD'), [9900, 10100, D0]); assert.deepEqual(at('market_akhbar', 'SAR'), [2640.5, 2660.5, D0])
  assert.deepEqual(at('bank_faisal', 'USD'), [8000, 8100, D0]); assert.deepEqual(at('bank_khartoum', 'USD'), [4980, 5020, D1], 'the transfer price comes before the cash one')
  assert.deepEqual(at('bank_workers', 'USD'), [4500, 4600, D1], 'selling column first'); assert.equal(at('bank_workers', 'EUR'), undefined, 'a sell price four times the buy price is a misprint')
  assert.equal(at('bank_baraka', 'USD'), undefined, 'bulletins the page itself calls out of date')
  const c = central(CBOS, 'u'); assert.deepEqual(c.map((x) => [x.currency, x.buy, x.date]), [['USD', 445.3988, '2022-03-07'], ['CAD', 350, '2022-03-07']])
  assert.deepEqual(ratesOf([['العملة', 'سعر الصرف'], ['الدولار', '5000 تقريباً']]), []); assert.deepEqual(tables('<p>none</p>'), [])
  assert.equal(custom('{"rates":{"SDG":4321.5,"EUR":1}}', '"SDG":', 'u', D0)[0]!.buy, 4321.5); assert.equal(custom('<p>سعر&nbsp;الدولار: <b>4,321</b>, ج</p>', 'سعر الدولار', 'u', D0)[0]!.buy, 4321); assert.deepEqual(custom('x', 'y', 'u', D0), [])
})

test('only public https addresses are read', async () => {
  for (const u of ['http://93.184.216.34/', 'https://127.0.0.1/', 'https://localhost/', 'https://10.1.2.3/', 'https://192.168.1.1/', 'https://169.254.169.254/latest', 'https://[::1]/', 'https://[::ffff:10.0.0.1]/', 'https://[fd00::1]/', 'https://8.8.8.8:8443/']) await assert.rejects(read(u), /private|https/, u)
  web = { '93.184.216.34': () => ({ status: 302, location: 'https://127.0.0.1/' }) }
  await assert.rejects(read('https://93.184.216.34/'), /private/, 'a redirect is checked as well')
  web = { '93.184.216.34': () => ({ text: 'x'.repeat(4_100_000) }) }; await assert.rejects(read('https://93.184.216.34/'), /too large/)
  web = {}; const r = await collect(null, D0); assert.equal(r.readings.length, 0); assert.equal(Object.keys(r.errors).length, 3, 'every failure is told, none is thrown')
})

test('rates entered by hand are used at once; an earlier day is kept as history', async () => {
  assert.equal((await a.get('/rates')).config.source, 'manual')
  await a.post('/rates', { lines: [{ currency: 'USD', rate: 4500 }, { currency: 'EUR', rate: '5000.5' }] })
  assert.deepEqual(await rates(), { SDG: 1, USD: 4500, EUR: 5000.5 })
  await a.post('/rates', { date: D1, lines: [{ currency: 'USD', rate: 4000 }] }); assert.equal((await rates()).USD, 4500)
  await a.post('/rates', { lines: [{ currency: 'USD', rate: 4600 }] }); assert.equal((await rates()).USD, 4600)
  assert.equal((await a.get('/rates/list?source=manual')).total, 3)
  await a.fails(422, 'POST', '/rates', { date: addDays(D0, 2), lines: [{ currency: 'USD', rate: 1 }] }); await a.fails(422, 'POST', '/rates', { lines: [{ currency: 'SDG', rate: 1 }] })
  asked = []; await refreshDue(); assert.equal(asked.length, 0, 'by hand means nothing is asked of the network')
  const log = (await a.get('/rates/changes?currency=USD')).rows; assert.deepEqual([Number(log[0].old_rate), Number(log[0].new_rate), log[0].source, log[0].creator !== null], [4500, 4600, 'manual', true])
})

test('a chosen bank is followed on its own; a jump waits for a person; earlier documents keep their rate', async () => {
  const c = (await a.post('/partners', { code: 'P', name: 'عميل', is_customer: true, currency: 'USD' })).id, acc = Object.fromEntries((await a.get('/lookups')).accounts.map((x: any) => [x.code, x.id]))
  const inv = await a.post('/sales/invoices', { partner_id: c, date: D0, lines: [{ description: 'x', account_id: acc['4102'], qty: 1, price: 100, tax_id: 2 }] })
  site(5000)
  const got = await a.post('/rates/refresh'); assert.deepEqual(got.changed, [], 'by hand: figures are shown, not used'); assert.ok(got.errors['almashhadalsudani.com'])
  assert.equal(await a.fails(429, 'POST', '/rates/refresh'), 'The rates were refreshed a moment ago')
  assert.match(await a.fails(422, 'PUT', '/rates/settings', { source: 'central' }), /2022-03-07/)
  await a.put('/rates/settings', { source: 'bank_khartoum' }); assert.deepEqual(await rates(), { SDG: 1, USD: 5000, EUR: 5400 })
  const due = async () => { await db`update fx_state set checked_at = now() - interval '7 hours'`; await refreshDue() }
  site(5200); await refreshDue(); assert.equal((await rates()).USD, 5000, 'not yet time'); await due(); assert.equal((await rates()).USD, 5200)
  const other = await user(s.app, a, 'money', 'Accountant')
  site(9000, 5500); await due(); assert.deepEqual(await rates(), { SDG: 1, USD: 5200, EUR: 5500 })
  let v = await a.get('/rates'); assert.deepEqual(v.state.held.map((h: any) => [h.code, Number(h.rate), h.reason]), [['USD', 9000, 'jump']])
  const told = async () => (await db`select count(*)::int as n from notifications where link = '/rates'`)[0]!.n, n = await told(); assert.ok(n > 0); await due(); assert.equal(await told(), n, 'told once')
  await other.post('/rates/apply', { currencies: ['USD'] }); assert.equal((await rates()).USD, 9000); v = await a.get('/rates'); assert.deepEqual(v.state.held, [])
  await a.fails(422, 'POST', '/rates/apply', { currencies: ['KWD'] }); await a.post('/rates/apply', { source: 'market_akhbar', currencies: ['SAR'] }); assert.equal((await rates()).SAR, 2650.5)
  web = {}; await due(); assert.equal((await rates()).USD, 9000, 'no answer: the last rate stays'); v = await a.get('/rates'); assert.ok(v.state.errors['sudanakhbar.com'])
  await db`update fx_rates set on_date = on_date - 30 where source = 'bank_khartoum'`; await db`update currencies set rate = 8900 where code = 'USD'`; await due(); assert.equal((await rates()).USD, 8900, 'an old bulletin is never followed')
  assert.equal(Number((await a.get(`/sales/invoices/${inv.id}`)).base_total), 460_000)
  const h = await a.get('/rates/history'); assert.equal(Number(h.at(-1).market), 10000)
  const seller = await user(s.app, a, 'seller', 'Sales representative'); await seller.fails(403, 'GET', '/rates'); await seller.fails(403, 'POST', '/rates/refresh')
})

test('a link of your choice, and books kept in dollars', async () => {
  await a.fails(422, 'PUT', '/rates/settings', { source: 'link' }); await a.fails(400, 'PUT', '/rates/settings', { source: 'link', link: { url: 'http://x.example' } })
  await a.put('/rates/settings', { source: 'link', link: { url: 'https://93.184.216.34/r.json', marker: '"SDG":' } })
  web = { '93.184.216.34': () => ({ text: '{"rates":{"SDG":9100}}' }) }; await refreshDue(); assert.equal((await rates()).USD, 9100)
  const co = await a.post('/companies', { name: 'بالدولار', base_currency: 'USD' })
  const { useSchema } = await import('../src/db.ts'); const [{ schema }] = await db`select schema from public.companies where id = ${co.id}` as any
  await db.begin(async (q: any) => { await useSchema(q, schema); await q`insert into settings values ('fx_rates', ${q.json({ source: 'market_akhbar', side: 'sell' })})` })
  site(5000); await refreshDue()
  const [r] = await db.begin(async (q: any) => { await useSchema(q, schema); return q`select code, rate, (select base from (select value #>> '{}' as base from settings where key = 'base_currency') b) as base from currencies where code = 'SDG'` }) as any
  assert.equal(r.base, 'USD'); assert.equal(Number(r.rate), 0.000099009901, 'one pound in dollars, at the selling price')
})
