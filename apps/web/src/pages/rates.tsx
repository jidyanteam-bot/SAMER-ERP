import { useEffect, useRef, useState } from 'react'
import { ENUM, qty, query, queryClient, t, today, useApi, useCan, useSend, type Label, type Row } from '../lib.tsx'
import { Alert, List, Loading, Stat, Table, Title, type Col, usePress } from '../ui.tsx'
import { Card, NumBox } from './supply.tsx'

const SIDES: Record<string, Label> = { buy: ['سعر الشراء', 'Buying price'], mid: ['المتوسط بين الشراء والبيع', 'Middle of buying and selling'], sell: ['سعر البيع', 'Selling price'] }
const KINDS: [string, Label][] = [['bank', ['نشرات البنوك', 'Bank bulletins']], ['market', ['السوق الموازي (الأسود)', 'Parallel (black) market']], ['central', ['البنك المركزي', 'Central bank']], ['link', ['رابط من اختيارك', 'A link of your choice']]]
const name = (s: Row) => t([s.ar, s.en]), when = (v: string) => new Date(v).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })
const figure = (v: any) => { const n = Number(v); return v === null || v === undefined || !n ? '—' : n >= 0.01 ? qty(n) : `1 / ${qty(1 / n)}` }
const mid = (r?: Row) => (r ? (Number(r.buy) + Number(r.sell)) / 2 : 0)
const middle = (xs: number[]) => { const s = xs.filter(Boolean).sort((a, b) => a - b), i = s.length >> 1; return s.length ? (s.length % 2 ? s[i]! : (s[i - 1]! + s[i]!) / 2) : 0 }

/** Two lines on one scale: the middle bank and the middle of the parallel market. */
function History({ rows }: { rows: Row[] }) {
  const box = useRef<HTMLDivElement>(null), [W, setW] = useState(700), [on, setOn] = useState<number | null>(null)
  useEffect(() => { const o = new ResizeObserver(([e]) => e && setW(Math.max(280, e.contentRect.width))); if (box.current) o.observe(box.current); return () => o.disconnect() }, [])
  const H = 220, L = 58, R = 14, top = 12, B = 26, lines: { k: string; label: Label; color: string }[] = [{ k: 'market', label: ['السوق الموازي', 'Parallel market'], color: 'var(--s2)' }, { k: 'banks', label: ['وسيط البنوك', 'Median of banks'], color: 'var(--s1)' }]
  const values = rows.flatMap((r) => [r.banks, r.market]).filter(Boolean).map(Number), lo = Math.min(...values), hi = Math.max(...values), raw = (hi - lo || hi * 0.1 || 1) / 3, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((x) => x * mag).find((x) => x >= raw)!, a = Math.floor(lo / step) * step, z = Math.max(Math.ceil(hi / step) * step, a + step)
  const t0 = Date.parse(rows[0]!.date), t1 = Date.parse(rows.at(-1)!.date), x = (r: Row) => (t1 === t0 ? (L + W - R) / 2 : L + ((Date.parse(r.date) - t0) / (t1 - t0)) * (W - L - R)), y = (v: any) => top + (1 - (Number(v) - a) / (z - a)) * (H - top - B)
  const near = (px: number) => rows.reduce((best, r, i) => (Math.abs(x(r) - px) < Math.abs(x(rows[best]!) - px) ? i : best), 0), p = on === null ? null : rows[on]
  return (
    <div className="p-3">
      <div className="flex flex-wrap gap-4 mb-1">{lines.map((l) => <span key={l.k} className="inline-flex items-center gap-1.5"><i className="w-4 h-0.5 rounded" style={{ background: l.color }} />{t(l.label)}</span>)}</div>
      <div ref={box} dir="ltr" className="relative" tabIndex={0} role="img" aria-label={t(['حركة السعر يوماً بيوم، والأرقام في القائمة أسفل الصفحة', 'Rate day by day; the figures are in the list below'])} onPointerMove={(e) => setOn(near(e.clientX - e.currentTarget.getBoundingClientRect().left))} onPointerLeave={() => setOn(null)} onBlur={() => setOn(null)}
        onKeyDown={(e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); setOn(Math.min(rows.length - 1, Math.max(0, (on ?? rows.length - 1) + d))) } }}>
        <svg width={W} height={H} className="block">
          {Array.from({ length: Math.round((z - a) / step) + 1 }, (_, i) => a + i * step).map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--grid)" /><text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--mute)">{qty(v)}</text></g>)}
          {[...new Set([0, rows.length - 1])].map((i) => <text key={i} x={x(rows[i]!)} y={H - 8} textAnchor={rows.length === 1 ? 'middle' : i ? 'end' : 'start'} fontSize={11} fill="var(--mute)">{rows[i]!.date}</text>)}
          {p && <line x1={x(p)} x2={x(p)} y1={top} y2={H - B} stroke="var(--edge)" />}
          {lines.map((l) => { const own = rows.filter((r) => r[l.k]); return <g key={l.k}><polyline points={own.map((r) => `${x(r)},${y(r[l.k])}`).join(' ')} fill="none" stroke={l.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {own.filter((r, i) => r === p || i === own.length - 1).map((r) => <circle key={r.date} cx={x(r)} cy={y(r[l.k])} r={4.5} fill={l.color} stroke="var(--card)" strokeWidth={2} />)}</g> })}
        </svg>
        {p && <div className="absolute top-1 card px-3 py-2 pointer-events-none text-xs" dir="auto" style={x(p) > W / 2 ? { right: W - x(p) + 10 } : { left: x(p) + 10 }}><p className="num text-mute">{p.date}</p>{lines.map((l) => p[l.k] && <p key={l.k}><b className="num">{qty(p[l.k])}</b> <span className="text-mute">{t(l.label)}</span></p>)}</div>}
      </div>
    </div>
  )
}

/** Rates typed by a person: pounds for one unit, for the day chosen. */
function ByHand({ d, now }: { d: Row; now: (code: string) => number }) {
  const [day, setDay] = useState(today()), [v, setV] = useState<Record<string, string>>({}), [more, setMore] = useState(''), codes = [...new Set(['USD', ...d.currencies.map((c: Row) => c.code), ...(more ? [more] : [])])].filter((c) => c !== 'SDG')
  const others = [...new Set(d.sources.flatMap((s: Row) => Object.keys(s.rates)).concat(['EUR', 'SAR', 'AED', 'EGP', 'GBP', 'QAR', 'KWD', 'CNY', 'TRY']))].filter((c: any) => !codes.includes(c)).sort() as string[]
  const send = useSend((r) => { setV({}); setMore(''); void queryClient.invalidateQueries(); return r }), lines = Object.entries(v).filter(([, x]) => Number(x) > 0).map(([currency, rate]) => ({ currency, rate }))
  return (
    <form data-save className="p-4 border-t border-line" onSubmit={(e) => { e.preventDefault(); send.mutate({ path: '/rates', body: { date: day, lines } }) }}>
      <p className="text-mute mb-3">{t(['اكتب كم جنيهاً تساوي الوحدة الواحدة من كل عملة. سعر اليوم يُستعمل فوراً في المستندات الجديدة، وسعر يوم سابق يُحفظ في السجل فقط إذا وُجد أحدث منه.', 'Write how many pounds one unit of each currency is worth. A rate for today is used in new documents at once; one for an earlier day is only kept as history when a later one exists.'])}</p>
      <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
        <label className="block"><span className="text-mute">{t(['التاريخ', 'Date'])}</span><input className="field mt-1" type="date" max={today()} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>
        {codes.map((c) => <label key={c} className="block"><span className="text-mute">{ENUM[c] ? t(ENUM[c]!) : c}</span><span className="block mt-1"><NumBox wide label={`${t(['سعر', 'Rate'])} ${c}`} value={v[c] ?? ''} onChange={(x) => setV({ ...v, [c]: x })} /></span><span className="text-xs text-mute">{t(['الآن', 'Now'])}: <span className="num">{figure(now(c))}</span></span></label>)}
        <label className="block"><span className="text-mute">{t(['عملة أخرى', 'Another currency'])}</span><select className="field mt-1" value={more} onChange={(e) => setMore(e.target.value)}><option value="" />{others.map((c) => <option key={c}>{c}</option>)}</select></label>
      </div>
      <div className="mt-4 flex flex-col items-start gap-2"><Alert error={send.error} /><button className="btn btn-main" disabled={!lines.length || send.isPending}>{t(['حفظ الأسعار', 'Save rates'])}</button>{send.isSuccess && !lines.length && <p role="status" className="text-good">{t(['تم الحفظ', 'Saved'])}</p>}</div>
    </form>
  )
}

/** TBD4: where the exchange rates come from, and what they are. */
export function Rates() {
  const { data: d, error } = useApi<Row>('/rates', { refetchInterval: 60_000 }), can = useCan(), w = can('finance:write'), [cur, setCur] = useState('USD'), { data: past } = useApi<Row[]>(`/rates/history${query({ currency: cur })}`)
  const [draft, setDraft] = useState<Row | null>(null), all = () => void queryClient.invalidateQueries(), fetch = useSend(all), use = useSend(all), save = useSend((r) => { setDraft(null); all(); return r })
  usePress('Refresh now', () => fetch.mutate({ path: '/rates/refresh' }))
  if (!d) return error ? <Alert error={error} /> : <Loading />
  for (const s of d.sources) ENUM[s.code] = [s.ar, s.en]
  const sources: Row[] = d.sources.filter((s: Row) => s.kind !== 'manual'), c: Row = draft ?? d.config, auto = c.source !== 'manual', dirty = !!draft, set = (p: Row) => { save.reset(); setDraft({ ...c, ...p }) }
  const inBase = (code: string) => (code === d.base ? 1 : Number(d.currencies.find((x: Row) => x.code === code)?.rate ?? 0)), now = (code: string) => (inBase('SDG') ? inBase(code) / inBase('SDG') : 0)
  const stale = (r?: Row) => !!r && r.date < d.oldest, chosen = sources.find((s) => s.code === c.source), live = (kind: string) => middle(sources.filter((s) => s.kind === kind && !stale(s.rates[cur])).map((s) => mid(s.rates[cur]))), market = live('market'), banks = live('bank')
  const listed = [...new Set(['USD', ...d.currencies.map((x: Row) => x.code), ...sources.flatMap((s) => Object.keys(s.rates))])].filter((x) => x !== 'SDG'), kept = d.currencies.some((x: Row) => x.code === cur) || cur === d.base
  const lacking = d.config.source === 'manual' ? [] : d.currencies.map((x: Row) => x.code).filter((x: string) => x !== d.base && x !== 'SDG' && !d.sources.find((s: Row) => s.code === d.config.source)?.rates[x])
  const errors = Object.entries(d.state.errors as Record<string, string>), first = sources.every((s) => !Object.keys(s.rates).length)
  const send = async () => { const ready = c.source === 'manual' || (Object.keys(chosen?.rates ?? {}).length && JSON.stringify(c.link) === JSON.stringify(d.config.link)); save.mutate({ path: '/rates/settings', method: 'PUT', body: { ...c, link: c.link?.url ? c.link : null } }, { onSuccess: () => { if (!ready) fetch.mutate({ path: '/rates/refresh' }) } } as any) }
  const priceCols: Col[] = [{ key: 'buy', label: ['شراء', 'Buying'], type: 'qty', render: (r) => <span className="num">{figure(r.buy)}</span> }, { key: 'sell', label: ['بيع', 'Selling'], type: 'qty', render: (r) => <span className="num">{figure(r.sell)}</span> }]
  return (
    <>
      <Title sub={t(['بالجنيه السوداني لكل وحدة. تغيير السعر يسري على المستندات الجديدة، والسابقة تحتفظ بسعرها.', 'In Sudanese pounds for one unit. A new rate applies to new documents; earlier ones keep theirs.'])} actions={w && <button className="btn" disabled={fetch.isPending} onClick={() => fetch.mutate({ path: '/rates/refresh' })}>{fetch.isPending ? t(['يقرأ المصادر…', 'Reading the sources…']) : t(['تحديث الآن', 'Refresh now'])}</button>}>{t(['أسعار الصرف', 'Exchange rates'])}</Title>
      <Alert error={error ?? fetch.error ?? use.error} />
      {d.state.held.length > 0 && <section className="card p-4 mb-3 border-warn" role="status"><p className="font-semibold text-warn mb-1">{t(['أسعار تنتظر قرارك', 'Rates waiting for your decision'])}</p>
        {d.state.held.map((h: Row) => <div key={h.code} className="flex flex-wrap items-center gap-3 py-1"><b>{h.code}</b><span>{t(['من', 'from'])} <span className="num">{figure(h.old)}</span> {t(['إلى', 'to'])} <span className="num">{figure(h.rate)}</span></span><span className="text-mute">{h.reason === 'jump' ? t(['تغير أكبر من الحد الذي وضعته', 'A bigger change than the limit you set']) : t([`نشرة قديمة بتاريخ ${h.date}`, `An old bulletin, dated ${h.date}`])}</span>
          {w && h.reason === 'jump' && <button className="btn" disabled={use.isPending} onClick={() => use.mutate({ path: '/rates/apply', body: { currencies: [h.code] } })}>{t(['اعتماد السعر الجديد', 'Approve the new rate'])}</button>}</div>)}</section>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
        <Stat label={[`السعر المستعمل: ${cur}`, `Rate in use: ${cur}`]} value={figure(now(cur))} /><Stat label={['وسيط البنوك', 'Median of banks']} value={figure(banks)} /><Stat label={['السوق الموازي', 'Parallel market']} value={figure(market)} />
        <Stat label={['الفرق بين الموازي والبنوك', 'Parallel market above banks']} value={market && banks ? `${qty(Math.round((market / banks - 1) * 1000) / 10)}%` : '—'} />
      </div>
      <section className="card">
        <fieldset disabled={!w} className="min-w-0">
          <div className="grid sm:grid-cols-2 gap-3 p-4">{([['manual', ['يدوي', 'By hand'], ['تكتب الأسعار بنفسك، ولا يتصل النظام بأي موقع من تلقاء نفسه.', 'You type the rates, and the system contacts no site on its own.']], ['auto', ['تلقائي', 'Automatic'], ['يقرأ النظام المصدر الذي تختاره من الإنترنت ويحدّث الأسعار في موعدها.', 'The system reads the source you choose from the internet and updates the rates on time.']]] as [string, Label, Label][]).map(([k, title, text]) => (
            <label key={k} className={`flex gap-3 p-3 rounded-lg border cursor-pointer ${(k === 'auto') === auto ? 'border-brand bg-pick' : 'border-line'}`}><input type="radio" name="mode" className="mt-1" checked={(k === 'auto') === auto} onChange={() => set({ source: k === 'manual' ? 'manual' : sources.find((s) => s.kind === 'market' && s.rates.USD)?.code ?? sources[0]!.code })} /><span><b className="block">{t(title)}</b><span className="text-mute">{t(text)}</span></span></label>))}</div>
          {auto && <div className="px-4 pb-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <label className="block sm:col-span-2 lg:col-span-1"><span className="text-mute">{t(['المصدر', 'Source'])}</span><select className="field mt-1" value={c.source} onChange={(e) => set({ source: e.target.value })}>{KINDS.map(([k, l]) => <optgroup key={k} label={t(l)}>{sources.filter((s) => s.kind === k).map((s) => <option key={s.code} value={s.code}>{name(s)}{s.rates.USD ? ` · ${figure(mid(s.rates.USD))} · ${s.rates.USD.date}` : ''}</option>)}</optgroup>)}</select></label>
            <label className="block"><span className="text-mute">{t(['السعر الذي يُؤخذ', 'Which price'])}</span><select className="field mt-1" value={c.side} onChange={(e) => set({ side: e.target.value })}>{Object.entries(SIDES).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
            <label className="block"><span className="text-mute">{t(['التحديث كل', 'Update every'])}</span><select className="field mt-1" value={c.every} onChange={(e) => set({ every: Number(e.target.value) })}>{[1, 3, 6, 12, 24].map((h) => <option key={h} value={h}>{t(h === 1 ? ['ساعة', 'hour'] : h === 24 ? ['يوم', 'day'] : h > 10 ? [`${h} ساعة`, `${h} hours`] : [`${h} ساعات`, `${h} hours`])}</option>)}</select></label>
            <label className="block"><span className="text-mute">{t(['لا يُطبَّق وحده تغير أكبر من (%)', 'Ask me about a change above (%)'])}</span><input className="field mt-1 num" type="number" min={1} max={500} value={c.max_change} onChange={(e) => set({ max_change: e.target.value })} /></label>
            <label className="block"><span className="text-mute">{t(['لا تُستعمل نشرة أقدم من (أيام)', 'Never use a bulletin older than (days)'])}</span><input className="field mt-1 num" type="number" min={1} max={60} value={c.max_age} onChange={(e) => set({ max_age: e.target.value })} /></label>
            {c.source === 'link' && <><label className="block sm:col-span-2"><span className="text-mute">{t(['عنوان الصفحة', 'Address of the page'])}</span><input className="field mt-1" dir="ltr" type="url" placeholder={`https:${"//"}`} value={c.link?.url ?? ''} onChange={(e) => set({ link: { marker: '', ...c.link, url: e.target.value } })} /></label>
              <label className="block"><span className="text-mute">{t(['النص الذي يسبق سعر الدولار', 'The text just before the dollar rate'])}</span><input className="field mt-1" dir="auto" value={c.link?.marker ?? ''} onChange={(e) => set({ link: { url: '', ...c.link, marker: e.target.value } })} /></label>
              <p className="text-mute text-xs sm:col-span-2 lg:col-span-3">{t(['اترك النص فارغاً إذا كانت الصفحة تعرض جدولاً فيه العملة وسعر الشراء وسعر البيع.', 'Leave the text empty when the page shows a table with the currency and its buying and selling prices.'])}</p></>}
            {chosen && stale(chosen.rates.USD) && <p className="text-warn sm:col-span-2 lg:col-span-3">{t([`آخر نشرة منشورة من هذا المصدر بتاريخ ${chosen.rates.USD.date}، فلا يمكن اتباعه الآن.`, `The last bulletin this source published is dated ${chosen.rates.USD.date}, so it cannot be followed now.`])}</p>}
          </div>}
          {dirty && <div className="px-4 pb-4 flex flex-wrap items-center gap-3"><button className="btn btn-main" disabled={save.isPending} onClick={() => void send()}>{t(['حفظ طريقة التحديث', 'Save the method'])}</button><button className="btn" onClick={() => setDraft(null)}>{t(['تراجع', 'Undo'])}</button></div>}
          <div className="px-4 empty:hidden [&>p]:mb-4"><Alert error={save.error} /></div>
          {!auto && !dirty && w && <ByHand d={d} now={now} />}
        </fieldset>
        <div className="px-4 py-3 border-t border-line text-mute space-y-1">
          <p>{d.state.checked_at ? <>{t(['آخر قراءة للمصادر', 'Sources last read'])}: <span className="num" dir="ltr">{when(d.state.checked_at)}</span></> : t(['لم تُقرأ المصادر بعد. اضغط «تحديث الآن» لعرض أسعار البنوك والسوق.', 'The sources have not been read yet. Press “Refresh now” to see the banks and the market.'])}</p>
          {errors.map(([k, v]) => <p key={k} className="text-warn">{t(['تعذرت القراءة من', 'Could not read'])} <bdi>{k === 'link' ? t(['رابطك', 'your link']) : k}</bdi>: <bdi>{v}</bdi>. {t(['بقيت الأسعار السابقة كما هي.', 'The earlier rates stand.'])}</p>)}
          {lacking.length > 0 && <p className="text-warn">{t(['لا سعر لدى المصدر المختار لهذه العملات، فتبقى على سعرها الحالي', 'The chosen source has no rate for these currencies; they keep their present one'])}: {lacking.join(', ')}</p>}
        </div>
      </section>
      <Card title={['مقارنة المصادر', 'Sources side by side']} side={<select className="field w-auto" aria-label={t(['العملة', 'Currency'])} value={cur} onChange={(e) => setCur(e.target.value)}>{listed.map((x) => <option key={x} value={x}>{ENUM[x] ? t(ENUM[x]!) : x}</option>)}</select>}>
        {first ? <p className="p-4 text-mute">{t(['لا توجد أسعار بعد.', 'No rates yet.'])}</p> : <>
          {past && past.length > 0 && <History rows={past} />}
          <Table rows={sources.filter((s) => s.rates[cur]).map((s) => ({ ...s, id: s.code, ...s.rates[cur], gap: market ? (mid(s.rates[cur]) / market - 1) * 100 : null })).sort((x, y) => Number(stale(x)) - Number(stale(y)) || mid(y) - mid(x))}
            cols={[{ key: 'code', label: ['المصدر', 'Source'], render: (r) => <>{name(r)}{r.code === d.config.source && <span className="text-good"> · {t(['المتبع', 'Followed'])}</span>}</> }, { key: 'date', label: ['تاريخ النشرة', 'Bulletin date'], render: (r) => <span className={`num ${stale(r) ? 'text-bad' : ''}`}>{r.date}{stale(r) ? ` · ${t(['قديمة', 'old'])}` : ''}</span> }, ...priceCols, { key: 'gap', label: ['الفرق عن الموازي', 'Against the parallel market'], render: (r) => <span className="num" dir="ltr">{r.gap === null || stale(r) ? '—' : `${r.gap > 0 ? '+' : ''}${r.gap.toFixed(1)}%`}</span> },
              { key: 'via', label: ['قُرئ من', 'Read from'], render: (r) => <a className="underline" dir="ltr" href={r.url} target="_blank" rel="noreferrer">{r.via ?? t(['الرابط', 'link'])}</a> }]}
            actions={(r) => w && !kept && !stale(r) && <button className="btn" disabled={use.isPending} onClick={() => use.mutate({ path: '/rates/apply', body: { source: r.code, currencies: [cur] } })}>{t(['إضافة العملة بهذا السعر', 'Add the currency at this rate'])}</button>} /></>}
        <p className="px-4 py-3 text-mute border-t border-line">{t(['أسعار البنوك منقولة عن موقع إخباري ينشر نشراتها، لا عن البنوك مباشرة. وأسعار السوق الموازي تقديرات صحفية استرشادية. راجع السعر قبل العمليات الكبيرة.', 'Bank rates are taken from a news site that prints their bulletins, not from the banks themselves. Parallel-market rates are press estimates, for guidance. Check the rate before large transactions.'])}</p>
      </Card>
      <Card title={['سجل السعر المستعمل', 'Changes of the rate in use']}><div className="[&>section]:border-0"><List url="/rates/changes" name="rate-changes" title={['سجل السعر المستعمل', 'Changes of the rate in use']} cols={[{ key: 'at', label: ['الوقت', 'Time'], render: (r) => <span className="num" dir="ltr">{when(r.at)}</span>, text: (r) => when(r.at) }, { key: 'currency', label: ['العملة', 'Currency'] }, { key: 'old_rate', label: ['السعر السابق', 'Earlier rate'], type: 'qty', render: (r) => <span className="num">{figure(r.old_rate)}</span>, text: (r) => figure(r.old_rate) }, { key: 'new_rate', label: ['السعر الجديد', 'New rate'], type: 'qty', render: (r) => <span className="num">{figure(r.new_rate)}</span>, text: (r) => figure(r.new_rate) }, { key: 'pct', label: ['التغير %', 'Change %'], type: 'qty' }, { key: 'source', label: ['المصدر', 'Source'], type: 'enum' }, { key: 'creator', label: ['بواسطة', 'By'], render: (r) => r.creator ?? t(['تلقائي', 'Automatic']), text: (r) => r.creator ?? t(['تلقائي', 'Automatic']) }]} /></div></Card>
      <Card title={['كل الأسعار المسجلة', 'Every rate on record']}><div className="[&>section]:border-0"><List url="/rates/list" name="exchange-rates" title={['أسعار الصرف', 'Exchange rates']} filters={[{ key: 'currency', label: ['العملة', 'Currency'], options: listed }, { key: 'source', label: ['المصدر', 'Source'], options: d.sources.map((s: Row) => s.code) }]} cols={[{ key: 'date', label: ['التاريخ', 'Date'] }, { key: 'source', label: ['المصدر', 'Source'], type: 'enum' }, { key: 'currency', label: ['العملة', 'Currency'] }, { key: 'buy', label: ['شراء', 'Buying'], type: 'qty' }, { key: 'sell', label: ['بيع', 'Selling'], type: 'qty' }, { key: 'creator', label: ['بواسطة', 'By'], render: (r) => r.creator ?? t(['تلقائي', 'Automatic']), text: (r) => r.creator ?? t(['تلقائي', 'Automatic']) }]} /></div></Card>
    </>
  )
}
