/**
 * Where exchange rates come from. Every figure is in Sudanese pounds for one unit of the currency.
 * The central bank publishes a page; the commercial banks publish pictures or sites that open only inside Sudan,
 * so their daily bulletins, and the parallel market, are read from news sites that print them as tables.
 */
import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { isIP } from 'node:net'

export type Reading = { source: string; currency: string; date: string; buy: number; sell: number; url: string }
export type Source = { code: string; kind: 'bank' | 'market' | 'central' | 'link'; ar: string; en: string; via?: string }
const bank = (code: string, ar: string, en: string): Source => ({ code: `bank_${code}`, kind: 'bank', ar, en, via: 'sudanakhbar.com' })
export const SOURCES: Source[] = [
  { code: 'market_akhbar', kind: 'market', ar: 'السوق الموازي: أخبار السودان', en: 'Parallel market: Sudan Akhbar', via: 'sudanakhbar.com' },
  { code: 'market_mashhad', kind: 'market', ar: 'السوق الموازي: المشهد السوداني', en: 'Parallel market: Al Mashhad Al Sudani', via: 'almashhadalsudani.com' },
  bank('khartoum', 'بنك الخرطوم', 'Bank of Khartoum'), bank('faisal', 'بنك فيصل الإسلامي', 'Faisal Islamic Bank'), bank('omdurman', 'بنك أم درمان الوطني', 'Omdurman National Bank'),
  bank('ucb', 'بنك المال المتحد', 'United Capital Bank'), bank('french', 'البنك السوداني الفرنسي', 'Sudanese French Bank'), bank('ahli', 'البنك الأهلي السوداني', 'National Bank of Sudan'),
  bank('nile', 'بنك النيل', 'Nile Bank'), bank('salam', 'مصرف السلام', 'Al Salam Bank'), bank('baraka', 'بنك البركة', 'Al Baraka Bank'), bank('jazira', 'بنك الجزيرة السوداني الأردني', 'Al Jazeera Sudanese Jordanian Bank'),
  bank('workers', 'بنك العمال الوطني', 'Workers National Bank'), bank('saudi', 'البنك السعودي السوداني', 'Saudi Sudanese Bank'),
  { code: 'central', kind: 'central', ar: 'بنك السودان المركزي', en: 'Central Bank of Sudan', via: 'cbos.gov.sd' },
  { code: 'link', kind: 'link', ar: 'رابط من اختيارك', en: 'A link of your choice' },
]
const BANKS: [RegExp, string][] = [[/بنك الخرطوم/, 'khartoum'], [/بنك فيصل/, 'faisal'], [/بنك ام ?درمان/, 'omdurman'], [/المال المتحد/, 'ucb'], [/السودان[ي]? الفرنسي/, 'french'], [/الاهلي السوداني/, 'ahli'], [/بنك النيل(?! ?(الازرق|ين))/, 'nile'],
  [/(مصرف|بنك) السلام/, 'salam'], [/بنك البركه/, 'baraka'], [/بنك الجزيره/, 'jazira'], [/بنك العمال/, 'workers'], [/السوداني السعودي|السعودي السوداني/, 'saudi']]
const CURRENCIES: [RegExp, string][] = [[/كندي|canadian|\bCAD\b/i, 'CAD'], [/استرالي|australian|حسابي|CL\.|\bAUD\b/i, ''], [/دولار( امريكي)?( |$)|\bUSD\b|US dollar/i, 'USD'], [/يورو|\beuros?\b|\bEUR\b/i, 'EUR'], [/استرليني|sterling|\bGBP\b/i, 'GBP'],
  [/ريال سعودي|الريال السعودي|saudi|\bSAR\b/i, 'SAR'], [/درهم.*امارات|U\.A\.E|emirat|\bAED\b/i, 'AED'], [/ريال.*قطري|qatar|\bQAR\b/i, 'QAR'], [/دينار.*كويتي|kuwait|\bKWD\b/i, 'KWD'], [/دينار.*بحريني|bahrain|\bBHD\b/i, 'BHD'],
  [/ريال.*عماني|omani|\bOMR\b/i, 'OMR'], [/دينار.*اردني|jordan|\bJOD\b/i, 'JOD'], [/جنيه.*مصري|egyptian|\bEGP\b/i, 'EGP'], [/ليره.*تركيه|turkish|\bTRY\b/i, 'TRY'], [/ين .*ياباني|japan|\bJPY\b/i, 'JPY'], [/يوان|chinese|yuan|\bCNY\b/i, 'CNY'], [/فرنك.*سويسري|swiss|\bCHF\b/i, 'CHF']]

/** One spelling for the letters Arabic writes in several ways, and Latin digits. */
const plain = (s: string) => s.replace(/[\u064b-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/٫/g, '.').replace(/٬/g, ',').replace(/\s+/g, ' ').trim()
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' }
const words = (html: string) => plain(html.replace(/<[^>]{0,2000}>/g, ' ').replace(/&#(\d{1,6});/g, (_, n) => (n <= 0x10ffff ? String.fromCodePoint(Number(n)) : ' ')).replace(/&([a-z]{2,5});/gi, (_, n) => NAMED[n] ?? ' '))
const figure = (s: string) => (/^\d[\d,]{0,15}(\.\d{1,12})?$/.test(s) ? Number(s.replaceAll(',', '')) : NaN)

type Grid = { before: string; rows: string[][] }
/** The tables of a page, each with the text that stands between it and the table before. */
export function tables(html: string): Grid[] {
  const parts = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').split(/<table\b/i), out: Grid[] = []
  let before = parts[0]!
  for (const p of parts.slice(1, 200)) {
    const end = p.search(/<\/table>/i), body = end < 0 ? p : p.slice(0, end)
    const rows = body.split(/<tr\b/i).slice(1, 300).map((r) => r.split(/<t[dh]\b/i).slice(1, 20).map((c) => words(`<td${c}`)))
    out.push({ before: words(before.slice(-4000)), rows })
    before = end < 0 ? '' : p.slice(end)
  }
  return out
}
export const currencyOf = (s: string) => CURRENCIES.find(([re]) => re.test(plain(s)))?.[1] || null
const sane = (buy: number, sell: number) => buy > 0 && sell > 0 && sell >= buy * 0.98 && sell <= buy * 1.5

/** A table with a currency column and prices to buy and to sell, in whatever order the columns come. */
export function ratesOf(rows: string[][]): { currency: string; buy: number; sell: number }[] {
  const h = rows[0]?.map(plain) ?? [], name = h.findIndex((c) => /عمله|عملات|currency/i.test(c))
  if (name < 0) return []
  const at = (re: RegExp) => h.findIndex((c, i) => i !== name && re.test(c))
  const sell = at(/بيع|sell/i), bought = at(/شراء|buy|purchase/i), buy = bought >= 0 ? bought : h.length === 3 && sell >= 0 ? 3 - name - sell : -1
  if (sell < 0 || buy < 0 || h.some((c) => /مصري لكل|التغير/.test(c))) return []
  const out = new Map<string, { currency: string; buy: number; sell: number }>()
  for (const r of rows.slice(1)) {
    const code = r.map(currencyOf).find(Boolean), b = figure(r[buy] ?? ''), s = figure(r[sell] ?? '')
    if (code && !out.has(code) && sane(b, s)) out.set(code, { currency: code, buy: b, sell: s })
  }
  return [...out.values()]
}
const day = (s: string) => { const all = [...s.matchAll(/\b(\d{2})[/-](\d{2})[/-](20\d{2})\b/g)], m = all.at(-1); return m && Number(m[2]) <= 12 && Number(m[1]) <= 31 ? `${m[3]}-${m[2]}-${m[1]}` : null }

export function central(html: string, url: string): Reading[] {
  for (const g of tables(html)) {
    const date = day(g.before), found = ratesOf(g.rows)
    if (date && found.length) return found.map((r) => ({ source: 'central', date, url, ...r })) // the newest day comes first
  }
  return []
}
type Post = { date: string; link: string; title: { rendered: string }; content: { rendered: string } }
/** The posts of a news site, newest first: the first figure found for a source, a currency and a day stands. */
export function posts(list: Post[], site: 'akhbar' | 'mashhad'): Reading[] {
  const out = new Map<string, Reading>(), add = (source: string, p: Post, r: { currency: string; buy: number; sell: number }) => {
    const date = p.date.slice(0, 10), k = `${source} ${r.currency} ${date}`
    if (/^\d{4}-\d\d-\d\d$/.test(date) && !out.has(k)) out.set(k, { source, date, url: String(p.link).slice(0, 500), ...r })
  }
  for (const p of list) for (const g of tables(p.content.rendered)) {
    const near = g.before.slice(-400), stale = /لم يجر تحديثها/.test(near.slice(-120))
    if (stale) continue
    const head = (g.rows[0] ?? []).map(plain)
    // one line for each bank, dollars only
    if (/^(ال)?بنك$/.test(head[0] ?? '')) {
      for (const r of site === 'akhbar' ? g.rows.slice(1) : []) {
        const who = BANKS.find(([re]) => re.test(r[0] ?? ''))?.[1], [b, s] = r.length >= 3 ? (r[1]!.includes('/') ? r[1]!.split('/').map((x) => figure(x.trim())) : /شراء/.test(head[1] ?? '') && /بيع/.test(head[2] ?? '') ? [figure(r[1]!), figure(r[2]!)] : []) : []
        if (who && b && s && sane(b, s)) add(`bank_${who}`, p, { currency: 'USD', buy: b, sell: s })
      }
      continue
    }
    const found = ratesOf(g.rows); if (!found.length) continue
    // whichever is named last before the table is whose table it is
    const last = (re: RegExp) => { let at = -1; for (const m of near.matchAll(new RegExp(re.source, 'g'))) at = m.index; return at }
    const who = BANKS.map(([re, code]) => ({ code, at: last(re) })).sort((a, b) => b.at - a.at)[0]!, market = last(/موازيه?|السوداء|الاسود/)
    if (market >= 0 && market > who.at) found.forEach((r) => add(`market_${site}`, p, r))
    else if (who.at >= 0 && site === 'akhbar') found.forEach((r) => add(`bank_${who.code}`, p, r))
  }
  return [...out.values()]
}
/** A page or service of the company's own choice: a table of rates, or the price of the dollar after a given piece of text. */
export function custom(text: string, marker: string, url: string, date: string): Reading[] {
  if (!marker) for (const g of tables(text)) { const found = ratesOf(g.rows); if (found.length) return found.map((r) => ({ source: 'link', date, url, ...r })) }
  if (!marker) return []
  for (const [body, mark] of [[text, marker], [words(text), plain(marker)]] as const) {
    const i = body.indexOf(mark), m = i < 0 ? null : /^[^\d]{0,40}?(\d[\d,]{0,15}(?:\.\d{1,12})?)/.exec(body.slice(i + mark.length, i + mark.length + 80)), v = m ? figure(m[1]!.replace(/,$/, '')) : NaN
    if (v > 0) return [{ source: 'link', date, url, currency: 'USD', buy: v, sell: v }]
  }
  return []
}

// ───────────── Reading the network ─────────────
const LIMIT = 4_000_000
const inside = (ip: string): boolean => {
  if (ip.includes(':')) { const v = ip.toLowerCase(), four = /(\d+\.\d+\.\d+\.\d+)$/.exec(v); return four ? inside(four[1]!) : !/^[23]/.test(v) } // only global unicast is outside
  const [a, b] = ip.split('.').map(Number) as [number, number]
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19))
}
type Answer = { status: number; location?: string; body: AsyncIterable<Uint8Array> & { destroy(): unknown } }
/** One request, to the very address that was checked: a name that changes its address in between gains nothing. Tests put their own in its place. */
export const web = {
  get: (url: URL, address: string, signal: AbortSignal) => new Promise<Answer>((done, no) => {
    const family = isIP(address)
    get(url, { signal, headers: { 'user-agent': 'Mozilla/5.0 (compatible; SAMER-ERP exchange rates)', accept: 'text/html,application/json,*/*;q=0.5' }, lookup: (_h, o, cb: any) => (o.all ? cb(null, [{ address, family }]) : cb(null, address, family)) },
      (r) => done({ status: r.statusCode ?? 0, location: r.headers.location, body: r })).on('error', no)
  }),
}
/** Text from the internet: HTTPS only, never an address inside the company's own network, bounded in time and in size. */
export async function read(url: string): Promise<string> {
  const signal = AbortSignal.timeout(25_000)
  for (let hop = 0, at = new URL(url); hop < 5; hop++) {
    if (at.protocol !== 'https:' || at.username || (at.port && at.port !== '443')) throw new Error('only https addresses are read')
    const host = at.hostname.replace(/^\[|\]$/g, '')
    const found = isIP(host) ? [host] : (await lookup(host, { all: true })).sort((a, b) => a.family - b.family).map((x) => x.address)
    if (!found.length || found.some(inside)) throw new Error('address inside a private network')
    const r = await web.get(at, found[0]!, signal)
    if (r.status >= 300 && r.status < 400 && r.location) { r.body.destroy(); at = new URL(r.location, at); continue }
    if (r.status !== 200) { r.body.destroy(); throw new Error(`HTTP ${r.status}`) }
    const parts: Uint8Array[] = []; let size = 0
    for await (const p of r.body) { size += p.length; if (size > LIMIT) throw new Error('page too large'); parts.push(p) }
    return Buffer.concat(parts).toString('utf8')
  }
  throw new Error('too many redirects')
}
const CENTRAL = 'https://cbos.gov.sd/en/exchange-rates', news = (host: string, category: number) => `https://${host}/wp-json/wp/v2/posts?categories=${category}&per_page=10&_fields=date,link,title,content`
const readers: [string, () => Promise<Reading[]>][] = [
  ['sudanakhbar.com', async () => posts(JSON.parse(await read(news('www.sudanakhbar.com', 462))), 'akhbar')],
  ['almashhadalsudani.com', async () => posts(JSON.parse(await read(news('almashhadalsudani.com', 9))), 'mashhad')],
  ['cbos.gov.sd', async () => central(await read(CENTRAL), CENTRAL)],
]
/** Asks every source at once; one that fails or has changed its form says so and does not hold back the others. */
export async function collect(link: { url: string; marker: string } | null, date: string) {
  const errors: Record<string, string> = {}, all = link?.url ? [...readers, ['link', async () => custom(await read(link.url), link.marker, link.url, date)] as (typeof readers)[number]] : readers
  const readings = (await Promise.all(all.map(async ([name, run]) => {
    try { const r = await run(); if (!r.length) errors[name] = 'no rates found on the page'; return r } catch (e: any) { errors[name] = String(e?.cause?.code ?? e?.message ?? e).slice(0, 200); return [] }
  }))).flat()
  return { readings, errors }
}
