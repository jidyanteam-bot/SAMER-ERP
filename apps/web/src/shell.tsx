import { ArrowUp, Check, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, CircleCheck, CircleHelp, CircleX, CornerUpLeft, FileText, Folder, KeyRound, Monitor, Printer, RefreshCw, Save, Search, Server, SquarePlus, Star, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { UserContext, android, api, hush, lang, nameOf, printPage, query, queryClient, say, setLang, t, unsaved, useApi, useCan, useMessage, type Label, type Row, type User } from './lib.tsx'
import { Bell } from './pages/platform.tsx'
import { Worklist } from './pages/reports.tsx'
import { resources } from './resources.tsx'
import { ALL, MENU, TX, allowed, current, hrefOf, parse, type Tx } from './tx.ts'
import { Alert, Form, List, Loading, Table, Title, downloadCsv, wasAnswered, type Col } from './ui.tsx'

const client = (id: number) => String(id).padStart(3, '0')
const store = { get: (k: string) => localStorage.getItem(k), set: (k: string, v: string) => localStorage.setItem(k, v) }
export const logoff = () => void api('/auth/logout', 'POST').catch(() => {}).finally(() => location.assign('/'))
const Logo = ({ size = 22 }: { size?: number }) => <img src="/icon.svg" alt="" width={size} height={size} />

// ───────────── Logon ─────────────
/** First the logon pad with the list of systems, then the logon screen of the chosen one. */
export function Logon() {
  const [on, setOn] = useState(false)
  return on ? <LogonScreen back={() => setOn(false)} /> : <LogonPad open={() => setOn(true)} />
}
function LogonPad({ open }: { open: () => void }) {
  const row = useRef<HTMLButtonElement>(null)
  useEffect(() => row.current?.focus(), [])
  return (
    <main className="sap-desktop">
      <section className="sap-window w-full max-w-3xl" aria-label="SAM ERP Logon">
        <div className="sap-caption"><Logo size={16} /><h1 className="me-auto">SAM ERP Logon</h1><button className="px-2" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</button></div>
        <div className="sap-bar border-b border-line"><button className="btn btn-main" onClick={open}><KeyRound size={15} />{t(['تسجيل الدخول', 'Log on'])}</button>{android && <button className="btn" onClick={() => android!.changeServer()}><Server size={15} />{t(['تغيير الخادم', 'Change server'])}</button>}</div>
        <div className="grid sm:grid-cols-[13rem_1fr] min-h-72 bg-card">
          <ul className="hidden sm:block border-e border-line p-2 space-y-1"><li className="flex items-center gap-1.5"><Star size={15} className="text-warn" />{t(['المفضلة', 'Favorites'])}</li><li className="flex items-center gap-1.5 bg-pick rounded-sm px-1"><Folder size={15} className="text-warn" />{t(['الاتصالات', 'Connections'])}</li></ul>
          <div className="overflow-x-auto"><table className="grid-table"><thead><tr><th>{t(['الاسم', 'Name'])}</th><th>SID</th><th>{t(['الخادم', 'Server'])}</th></tr></thead>
            <tbody><tr className="bg-pick cursor-pointer" onClick={open}><td><button ref={row} className="inline-flex items-center gap-1.5 font-medium"><Monitor size={15} />{t(['نظام SAM ERP', 'SAM ERP system'])}</button></td><td>SAM</td><td><span className="num">{location.host}</span></td></tr></tbody></table></div>
        </div>
        <footer className="sap-status">{t(['اختر النظام ثم اضغط Enter', 'Choose the system and press Enter'])}</footer>
      </section>
    </main>
  )
}
function LogonScreen({ back }: { back: () => void }) {
  const [error, setError] = useState<Error>(), [busy, setBusy] = useState(false)
  return (
    <main className="min-h-dvh flex flex-col">
      <div className="sap-tools"><button type="submit" form="logon" className="tool text-good" title="Enter" aria-label={t(['متابعة', 'Continue'])}><Check /></button><button className="tool text-bad" title={t(['إلغاء', 'Cancel'])} aria-label={t(['إلغاء', 'Cancel'])} onClick={back}><X /></button></div>
      <header className="sap-title"><h1>SAM ERP</h1></header>
      <div className="grow p-4 grid lg:grid-cols-[minmax(0,30rem)_minmax(0,24rem)] gap-6 content-start">
        <form id="logon" className="space-y-2" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setError(undefined)
          const f = new FormData(e.currentTarget), id = Number(f.get('client'))
          try {
            await api('/auth/login', 'POST', { email: f.get('email'), password: f.get('password') })
            if (id !== 1) try { await api('/auth/company', 'POST', { id }) } catch (x) { await api('/auth/logout', 'POST'); throw x }
            store.set('client', client(id)); store.set('lang', String(f.get('lang'))); queryClient.clear(); location.reload()
          } catch (x) { setError(x as Error); setBusy(false) }
        }}>
          <label className="sap-field"><span>{t(['العميل (Client)', 'Client'])}</span><input name="client" inputMode="numeric" pattern="0*[1-9][0-9]*" maxLength={6} required dir="ltr" defaultValue={store.get('client') ?? '001'} className="field !w-20" title={t(['رقم الشركة: 001 للشركة الأولى', 'Company number: 001 is the first one'])} /></label>
          <div className="h-3" />
          <label className="sap-field"><span>{t(['المستخدم (البريد)', 'User (e-mail)'])}</span><input name="email" type="email" dir="ltr" required autoFocus autoComplete="username" className="field" /></label>
          <label className="sap-field"><span>{t(['كلمة المرور', 'Password'])}</span><input name="password" type="password" dir="ltr" required autoComplete="current-password" className="field" /></label>
          <div className="h-3" />
          <label className="sap-field"><span>{t(['لغة الدخول', 'Logon language'])}</span><select name="lang" defaultValue={lang} className="field !w-32"><option value="ar">العربية</option><option value="en">English</option></select></label>
          <div className="pt-3 flex gap-2"><button className="btn btn-main" disabled={busy}><Check size={15} />{t(['دخول', 'Log on'])}</button><button type="button" className="btn" onClick={back}>{t(['إلغاء', 'Cancel'])}</button></div>
        </form>
        <aside className="card self-start"><h2 className="sap-group">{t(['معلومات', 'Information'])}</h2><div className="p-3 space-y-2"><p>{t(['مرحباً بك في SAM ERP، نظام تخطيط موارد مفتوح المصدر.', 'Welcome to SAM ERP, an open-source ERP.'])}</p><p className="text-mute">{t(['بعد الدخول اكتب كود العملية في حقل الأوامر، مثل VA01 لإنشاء أمر بيع.', 'After logon, type a transaction code in the command field, such as VA01 to create a sales order.'])}</p></div></aside>
      </div>
      <footer className="sap-status" role={error && 'alert'}>{error && <><CircleX size={15} className="text-bad shrink-0" />{error.message}</>}</footer>
    </main>
  )
}

// ───────────── Frame: menus, toolbar, command field, status bar ─────────────
const dialog = () => [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)
const seen = <T extends HTMLElement>(css: string) => [...document.querySelectorAll<T>(css)].find((e) => e.offsetParent)
function save() {
  const root = dialog() ?? document.querySelector('main')!, forms = [...root.querySelectorAll<HTMLFormElement>('form[data-save]')].filter((f) => f.offsetParent)
  const form = forms.find((f) => f.contains(document.activeElement)) ?? forms[0]
  if (form) form.requestSubmit(); else say('W', t(['لا توجد بيانات للحفظ في هذه الشاشة', 'There is nothing to save on this screen']))
}
const keep = () => !unsaved.form || confirm(t(['لم تُحفظ البيانات المدخلة وستُفقد. هل تريد المتابعة؟', 'Data not saved will be lost. Continue?']))

type Entry = [label: Label, run: () => void, key?: string] | null
function Menus({ menus }: { menus: [Label, Entry[]][] }) {
  const [open, setOpen] = useState(-1), box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open < 0) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(-1) }, esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(-1) }
    addEventListener('pointerdown', away); addEventListener('keydown', esc)
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', esc) }
  }, [open])
  return <div ref={box} className="flex flex-wrap">{menus.map(([label, items], i) => (
    <div key={label[1]} className="relative"><button className={`px-2.5 py-1 hover:bg-pick ${open === i ? 'bg-pick' : ''}`} aria-haspopup="menu" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)} onMouseEnter={() => open >= 0 && setOpen(i)}>{t(label)}</button>
      {open === i && <ul role="menu" className="absolute start-0 top-full z-50 min-w-60 max-h-[70dvh] overflow-y-auto bg-card border border-line shadow-lg py-1">{items.map((x, j) => x ? <li key={j} role="none"><button role="menuitem" className="w-full flex justify-between gap-6 px-3 py-1.5 text-start hover:bg-pick" onClick={() => { setOpen(-1); x[1]() }}><span>{t(x[0])}</span>{x[2] && <kbd className="text-mute" dir="ltr">{x[2]}</kbd>}</button></li> : <li key={j} role="separator" className="border-t border-line my-1" />)}</ul>}</div>
  ))}</div>
}

export function Frame({ user, children }: { user: User; children: ReactNode }) {
  const go = useNavigate(), loc = useLocation(), can = useCan(), tx = current(loc.pathname, loc.search), msg = useMessage(), [cmd, setCmd] = useState(''), field = useRef<HTMLInputElement>(null), main = useRef<HTMLElement>(null), [favs, toggle] = useFavorites(user)
  const open = (to: string) => { if (keep()) go(to) }, home = () => open('/')
  const back = () => { const d = dialog(); if (d) d.dispatchEvent(new Event('cancel', { cancelable: true })); else if (keep()) { if (history.state?.idx > 0) go(-1); else go('/') } }
  const page = (which: string) => seen<HTMLButtonElement>(`main .flex > [data-page=${which === 'first' ? 'prev' : which === 'last' ? 'next' : which}]`)?.parentElement?.querySelector<HTMLButtonElement>(`[data-page=${which}]`)?.click()
  const find = () => seen<HTMLInputElement>('main input[type=search]')?.focus()
  const execute = () => { const f = seen<HTMLFormElement>('main form[data-run]'); if (f) f.requestSubmit(); else void queryClient.invalidateQueries() }
  const company = (id: number) => { if (keep()) void api('/auth/company', 'POST', { id }).then(() => { store.set('client', client(id)); location.assign('/') }, (e) => say('E', e.message)) }
  const run = (raw: string) => {
    const c = parse(raw)
    if (c.kind === 'unknown') return say('E', t([`العملية ${c.code} غير موجودة`, `Transaction ${c.code} does not exist`]))
    if (c.kind === 'run' && !allowed(c.tx, can)) return say('E', t([`لا تملك صلاحية العملية ${c.tx.code}`, `You are not authorized to use transaction ${c.tx.code}`]))
    if (c.kind === 'none') return
    setCmd(''); field.current?.blur()
    if (c.kind === 'home') home()
    else if (c.kind === 'logoff') logoff()
    else if (c.kind === 'close') { close(); say('W', t(['أغلق النافذة من المتصفح', 'Close the window from the browser'])) }
    else if (c.kind === 'window') window.open('/')
    else if (c.kind === 'run') { const to = hrefOf(c.tx, c.record); if (c.window) window.open(to); else open(to) }
  }

  useEffect(() => { hush(); main.current?.scrollTo(0, 0) }, [loc.key])
  // the code asked for a step that the document does not offer: say so instead of doing nothing
  useEffect(() => {
    if (!tx?.press || loc.pathname === '/tx') return
    let quiet = 0
    const h = setInterval(() => {
      if (wasAnswered(loc.key)) return clearInterval(h)
      quiet = queryClient.isFetching() ? 0 : quiet + 1
      if (quiet > 3) { clearInterval(h); say('E', t([`${tx.code}: غير متاحة لحالة المستند الحالية`, `${tx.code}: not possible in the current status`])) }
    }, 250)
    return () => clearInterval(h)
  }, [loc.key])
  const keys = useRef<(e: KeyboardEvent) => void>(null!)
  keys.current = (e) => {
    const does = e.key === 'F3' ? (e.shiftKey ? home : back) : e.key === 'F12' && !e.ctrlKey && !e.shiftKey ? back : e.key === 'F8' ? execute : e.key === 'F1' ? () => open('/codes') : e.ctrlKey && e.code === 'KeyS' ? save : e.ctrlKey && e.key === '/' ? () => field.current?.focus() : null
    if (does) { e.preventDefault(); does() }
  }
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [])

  const Tool = ({ icon: Icon, label, hint, run, tone = '' }: { icon: LucideIcon; label: Label; hint?: string; run: () => void; tone?: string }) => <button type="button" className={`tool ${tone}`} aria-label={t(label)} title={`${t(label)}${hint ? ` (${hint})` : ''}`} onClick={run}><Icon /></button>
  const sep = <span className="w-px self-stretch my-1 mx-0.5 bg-line shrink-0" />
  return (
    <div className="sap-frame">
      <header className="no-print">
        <div className="flex items-start sap-menus"><Menus menus={[
          [['القائمة', 'Menu'], [[['القائمة الرئيسية', 'Easy access'], home, '/n'], [['لوحة المتابعة', 'Dashboard'], () => open('/dashboard'), 'ZDASH'], [['دليل الأكواد', 'Transaction codes'], () => open('/codes'), 'SE93'], null, [['تسجيل الخروج', 'Log off'], logoff, '/nex']]],
          [['تحرير', 'Edit'], [[['حفظ', 'Save'], save, 'Ctrl+S'], [['تنفيذ / تحديث', 'Execute / refresh'], execute, 'F8'], [['بحث', 'Find'], find], [['إلغاء', 'Cancel'], back, 'F12']]],
          [['المفضلة', 'Favorites'], [...(tx ? [[favs.includes(tx.code) ? ['إزالة هذه العملية', 'Remove this transaction'] : ['إضافة هذه العملية', 'Add this transaction'], () => toggle(tx.code), tx.code] as Entry, null] : []), ...favs.map((c): Entry => [TX[c]!.title, () => run(c), c])]],
          [['انتقال', 'Goto'], [[['رجوع', 'Back'], back, 'F3'], [['خروج', 'Exit'], home, 'Shift+F3'], [['حقل الأوامر', 'Command field'], () => field.current?.focus(), 'Ctrl+/']]],
          [['النظام', 'System'], [[['نافذة جديدة', 'New session'], () => window.open('/'), '/o'], [['بياناتي وكلمة المرور', 'Own data'], () => open('/profile'), 'SU3'], [['طباعة', 'Print'], printPage, 'Ctrl+P'], [lang === 'ar' ? ['English', 'English'] : ['العربية', 'العربية'], () => keep() && setLang(lang === 'ar' ? 'en' : 'ar')], ...(user.companies.length > 1 ? [null, ...user.companies.map((c): Entry => [[`${c.id === user.company_id ? '✓ ' : ''}${c.name}`, `${c.id === user.company_id ? '✓ ' : ''}${c.name}`], () => company(c.id), client(c.id)])] : []), null, [['تسجيل الخروج', 'Log off'], logoff, '/nex']]],
          [['تعليمات', 'Help'], [[['الأكواد والاختصارات', 'Codes and shortcuts'], () => open('/codes'), 'F1']]],
        ]} /><span className="ms-auto self-center"><Bell /></span></div>
        <div className="sap-tools" role="toolbar" aria-label={t(['شريط الأدوات', 'Standard toolbar'])}>
          <form className="flex items-center shrink-0" onSubmit={(e) => { e.preventDefault(); if (cmd.trim()) run(cmd); else { const f = seen<HTMLFormElement>('main form[data-run]'); f?.requestSubmit() } }}>
            <button className="tool text-good" aria-label={t(['متابعة', 'Enter'])} title="Enter"><Check /></button>
            <input ref={field} className="field sap-command" dir="ltr" list="codes" aria-label={t(['حقل الأوامر', 'Command field'])} title={t(['اكتب كود العملية (Ctrl+/)', 'Type a transaction code (Ctrl+/)'])} placeholder={loc.pathname === '/' ? 'VA01' : ''} autoComplete="off" autoCapitalize="characters" spellCheck={false} value={cmd} onChange={(e) => setCmd(e.target.value)} />
            <datalist id="codes">{ALL.filter((x) => allowed(x, can)).map((x) => <option key={x.code} value={x.code}>{t(x.title)}</option>)}</datalist>
          </form>
          {sep}<Tool icon={Save} label={['حفظ', 'Save']} hint="Ctrl+S" run={save} />
          {sep}<Tool icon={CornerUpLeft} label={['رجوع', 'Back']} hint="F3" run={back} tone="text-good" /><Tool icon={ArrowUp} label={['خروج', 'Exit']} hint="Shift+F3" run={home} tone="text-warn" /><Tool icon={CircleX} label={['إلغاء', 'Cancel']} hint="F12" run={back} tone="text-bad" />
          {sep}<Tool icon={Printer} label={['طباعة', 'Print']} hint="Ctrl+P" run={printPage} /><Tool icon={Search} label={['بحث', 'Find']} run={find} /><Tool icon={RefreshCw} label={['تنفيذ / تحديث', 'Execute / refresh']} hint="F8" run={execute} />
          {sep}<Tool icon={ChevronFirst} label={['أول صفحة', 'First page']} run={() => page('first')} tone="rtl:-scale-x-100" /><Tool icon={ChevronLeft} label={['الصفحة السابقة', 'Previous page']} run={() => page('prev')} tone="rtl:-scale-x-100" /><Tool icon={ChevronRight} label={['الصفحة التالية', 'Next page']} run={() => page('next')} tone="rtl:-scale-x-100" /><Tool icon={ChevronLast} label={['آخر صفحة', 'Last page']} run={() => page('last')} tone="rtl:-scale-x-100" />
          {sep}{!android && <Tool icon={SquarePlus} label={['نافذة جديدة', 'New session']} hint="/o" run={() => window.open('/')} />}<Tool icon={CircleHelp} label={['تعليمات', 'Help']} hint="F1" run={() => open('/codes')} />
        </div>
      </header>
      <main ref={main}>{children}</main>
      <footer className="sap-status no-print">
        <span role={msg?.type === 'E' ? 'alert' : 'status'} className="flex items-center gap-1.5 min-w-0 me-auto">{msg && <>{msg.type === 'S' ? <CircleCheck size={15} className="text-good shrink-0" /> : msg.type === 'W' ? <TriangleAlert size={15} className="text-warn shrink-0" /> : <CircleX size={15} className="text-bad shrink-0" />}<span className="truncate" title={msg.text}>{msg.text}</span></>}</span>
        <span className="cell hidden lg:block">{user.name}</span><span className="cell hidden sm:block num">SAM (1) {client(user.company_id)}</span><span className="cell hidden lg:block num">{location.hostname}</span><span className="cell num font-semibold" data-code>{tx?.code ?? '—'}</span>
      </footer>
    </div>
  )
}

// ───────────── Easy access ─────────────
function useFavorites(user: User): [string[], (code: string) => void] {
  const key = `fav-${user.id}`, read = () => { try { return (JSON.parse(store.get(key) ?? '[]') as string[]).filter((c) => TX[c]) } catch { return [] } }
  const [list, set] = useState<string[]>(read)
  useEffect(() => { const f = () => set(read()); addEventListener('favorites', f); return () => removeEventListener('favorites', f) }, [key])
  return [list, (code) => { const now = read(); store.set(key, JSON.stringify(now.includes(code) ? now.filter((c) => c !== code) : [...now, code])); dispatchEvent(new Event('favorites')) }]
}
export function EasyAccess() {
  const user = useContext(UserContext), can = useCan(), [favs, toggle] = useFavorites(user), [q, setQ] = useState(''), { data: d } = useApi('/dashboard'), words = q.trim().toLowerCase()
  const hit = (x: Tx) => allowed(x, can) && (!words || `${x.code} ${x.title[0]} ${x.title[1]}`.toLowerCase().includes(words))
  const leaf = (x: Tx) => <li key={x.code} className="group flex items-center"><Link to={hrefOf(x)} className="flex items-center gap-1.5 px-1 py-0.5 hover:bg-pick grow min-w-0"><FileText size={14} className="text-brand shrink-0" /><span><b className="num font-semibold">{x.code}</b> - {t(x.title)}</span></Link>
    <button className={`p-1 ${favs.includes(x.code) ? 'text-warn' : 'text-mute opacity-40 hover:opacity-100 focus-visible:opacity-100'}`} aria-pressed={favs.includes(x.code)} aria-label={`${t(['مفضلة', 'Favorite'])} ${x.code}`} onClick={() => toggle(x.code)}><Star size={14} fill={favs.includes(x.code) ? 'currentColor' : 'none'} /></button></li>
  const node = (label: string, body: ReactNode, open: boolean, icon?: ReactNode) => <li key={label}><details key={String(open)} open={open}><summary className="flex items-center gap-1.5 px-1 py-0.5 cursor-pointer hover:bg-pick"><ChevronRight size={14} className="caret shrink-0" />{icon ?? <Folder size={15} className="text-warn shrink-0" fill="currentColor" fillOpacity={0.35} />}{label}</summary><ul className="ps-5">{body}</ul></details></li>
  const menu = MENU.map(([m, folders]) => [m, folders.map(([f, list]) => [f, list.filter(hit)] as const).filter(([, l]) => l.length)] as const).filter(([, f]) => f.length)
  return (
    <>
      <Title actions={<label className="relative"><Search size={14} className="absolute start-2 top-1/2 -translate-y-1/2 text-mute" /><input type="search" className="field ps-7 !w-64 max-w-full" placeholder={t(['بحث باسم العملية أو الكود', 'Find by name or code'])} aria-label={t(['بحث في القائمة', 'Search the menu'])} value={q} onChange={(e) => setQ(e.target.value)} /></label>}>SAM ERP Easy Access</Title>
      <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] gap-3 items-start">
        <nav aria-label={t(['القائمة الرئيسية', 'Main menu'])} className="card p-2"><ul>
          {node(t(['المفضلة', 'Favorites']), favs.length ? favs.map((c) => leaf(TX[c]!)) : <li className="text-mute px-1">{t(['اضغط النجمة بجانب أي عملية لإضافتها هنا', 'Press the star beside a transaction to keep it here'])}</li>, true, <Star size={15} className="text-warn shrink-0" fill="currentColor" />)}
          {node(t(['قائمة SAM ERP', 'SAM ERP menu']), menu.map(([m, folders]) => node(t(m), folders.map(([f, list]) => node(t(f), list.map(leaf), !!words)), !!words)), true)}
          {words && !menu.length && <li className="text-mute p-2">{t(['لا توجد عملية بهذا الاسم', 'No such transaction'])}</li>}
        </ul></nav>
        <aside className="space-y-3"><div className="sap-hero"><Logo size={44} /><div><div className="text-lg font-semibold">{user.companies.find((c) => c.id === user.company_id)?.name}</div><div>{user.name} · {nameOf(user, 'role')}</div></div></div>{d ? <Worklist d={d} /> : <Loading />}</aside>
      </div>
    </>
  )
}

// ───────────── Initial screen: which record? ─────────────
const vouchers: { url: string; cols: Col[]; to?: undefined; title: Label; filters: { key: string; label: Label; options: string[] }[] } = { url: '/payments', title: ['السندات', 'Vouchers'], filters: [{ key: 'status', label: ['الحالة', 'Status'], options: ['posted', 'void'] }], cols: [{ key: 'number', label: ['الرقم', 'Number'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'direction', label: ['النوع', 'Type'], type: 'enum' }, { key: 'partner', label: ['الطرف', 'Partner'] }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }] }
export function Initial() {
  const go = useNavigate(), loc = useLocation(), can = useCan(), p = new URLSearchParams(loc.search), tx = TX[p.get('t') ?? ''], asked = p.get('n') ?? '', [n, setN] = useState(asked), [busy, setBusy] = useState(false), box = useRef<HTMLInputElement>(null)
  const r = tx && (tx.path === 'payments' ? vouchers : resources[tx.path])
  const open = (row: Row, replace = false) => {
    const code = `t=${encodeURIComponent(tx!.code)}`
    if (r!.to) go(`${r!.to(row)}?${code}`, { replace })
    else if (tx!.mode === 'act') go(`/${tx!.path}?${code}&q=${encodeURIComponent(row.number ?? row.code ?? row.name ?? '')}`, { replace, state: { id: row.id } })
    else go(`/${tx!.path}?${code}`, { replace, state: { row } })
  }
  const pick = async (text: string, replace = false) => {
    const want = text.trim().toLowerCase()
    if (!want) return box.current?.focus()
    setBusy(true)
    try {
      const [path, preset] = r!.url.split('?'), { rows } = await api(path + query({ ...Object.fromEntries(new URLSearchParams(preset)), q: text.trim(), limit: 100 })) as { rows: Row[] }
      const row = rows.find((x) => ['number', 'code', 'sku', 'name', 'title'].some((k) => String(x[k] ?? '').toLowerCase() === want)) ?? (rows.length === 1 ? rows[0] : undefined)
      if (row) open(row, replace); else say('E', rows.length ? t([`«${text}» يطابق أكثر من سجل؛ اختر من القائمة`, `“${text}” matches several records; choose from the list`]) : t([`${text} غير موجود`, `${text} does not exist`]))
    } catch (e) { say('E', (e as Error).message) } finally { setBusy(false) }
  }
  useEffect(() => { setN(asked); box.current?.focus(); if (asked && r) void pick(asked, true) }, [loc.key])
  if (!tx || !r) return <Alert error={new Error(t(['العملية غير موجودة', 'Transaction does not exist']))} />
  if (!allowed(tx, can)) return <Alert error={new Error(t(['لا تملك صلاحية هذه العملية', 'You are not authorized for this transaction']))} />
  return (
    <>
      <Title>{t(tx.title)}: {t(['الشاشة الأولى', 'Initial screen'])}</Title>
      <form data-run className="flex flex-wrap items-end gap-2 mb-3" onSubmit={(e) => { e.preventDefault(); void pick(n) }}>
        <label className="sap-field grow max-w-md"><span>{t(r.cols[0]!.label)}</span><input ref={box} className="field" dir="auto" value={n} onChange={(e) => setN(e.target.value)} aria-label={t(['رقم السجل', 'Record'])} /></label>
        <button className="btn btn-main" disabled={busy}><Check size={15} />{t(['متابعة', 'Continue'])}</button>
      </form>
      <h2 className="sap-group">{t(['قيم ممكنة', 'Possible entries'])}: {t(r.title)}</h2>
      <List key={tx.code} url={r.url} name={tx.path.replaceAll('/', '-')} cols={r.cols} filters={r.filters?.filter((f) => !tx.preset?.[f.key] || f.options.includes(tx.preset[f.key]!))} preset={tx.preset} onRow={(row) => open(row)} />
    </>
  )
}

// ───────────── Directory of codes, own data ─────────────
const KEYS: [string, Label][] = [
  ['VA01', ['يفتح العملية', 'Opens the transaction']], ['VA03 SO-2026-00001', ['يفتح المستند مباشرة', 'Opens the document at once']], ['/oVA01', ['يفتحها في نافذة جديدة', 'Opens it in a new window']], ['/n', ['يعود إلى القائمة الرئيسية', 'Returns to easy access']], ['/nex', ['يسجل الخروج', 'Logs off']],
  ['Ctrl + /', ['حقل الأوامر', 'Command field']], ['Ctrl + S', ['حفظ', 'Save']], ['F3', ['رجوع', 'Back']], ['Shift + F3', ['خروج إلى القائمة', 'Exit to the menu']], ['F4', ['القيم الممكنة لحقل الاختيار', 'Possible entries of a field']], ['F8', ['تنفيذ أو تحديث', 'Execute or refresh']], ['F12', ['إلغاء (بعض المتصفحات تحجزه)', 'Cancel (some browsers reserve it)']],
]
export function Codes() {
  const can = useCan(), [q, setQ] = useState(''), words = q.trim().toLowerCase()
  const rows = MENU.flatMap(([m, folders]) => folders.flatMap(([f, list]) => list.map((x) => ({ code: x.code, title: t(x.title), module: t(m), folder: t(f), tx: x, ok: allowed(x, can) })))).filter((x) => !words || `${x.code} ${x.title} ${x.module} ${x.folder}`.toLowerCase().includes(words))
  const cols: Col[] = [{ key: 'code', label: ['الكود', 'Code'], render: (r) => r.ok ? <Link className="num text-brand underline font-semibold" to={hrefOf(r.tx)}>{r.code}</Link> : <span className="num">{r.code}</span> }, { key: 'title', label: ['العملية', 'Transaction'] }, { key: 'module', label: ['الوحدة', 'Module'] }, { key: 'folder', label: ['المجموعة', 'Group'] }, { key: 'ok', label: ['مصرح لك', 'Authorized'], type: 'bool' }]
  return (
    <>
      <Title actions={<><input type="search" className="field !w-64" aria-label={t(['بحث', 'Search'])} placeholder={t(['بحث', 'Search'])} value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn" onClick={() => downloadCsv('transaction-codes', cols, rows)}>CSV</button></>}>{t(['دليل أكواد العمليات', 'Transaction codes'])}</Title>
      <section className="card mb-3"><h2 className="sap-group">{t(['حقل الأوامر واختصارات لوحة المفاتيح', 'Command field and keyboard'])}</h2><dl className="grid sm:grid-cols-2 gap-x-6 gap-y-1 p-3">{KEYS.map(([k, l]) => <div key={k} className="flex gap-3"><dt className="w-44 shrink-0"><kbd className="num font-semibold">{k}</kbd></dt><dd>{t(l)}</dd></div>)}</dl></section>
      <section className="card"><Table rows={rows} cols={cols} /></section>
    </>
  )
}
export function Profile() {
  const me = useContext(UserContext)
  return (
    <>
      <Title>{t(['بياناتي وكلمة المرور', 'Own data and password'])}</Title>
      <section className="card p-4 max-w-2xl mb-3"><dl className="space-y-1"><div className="sap-field"><dt>{t(['الاسم', 'Name'])}</dt><dd>{me.name}</dd></div><div className="sap-field"><dt>{t(['البريد', 'E-mail'])}</dt><dd className="num">{me.email}</dd></div><div className="sap-field"><dt>{t(['الدور', 'Role'])}</dt><dd>{nameOf(me, 'role')}</dd></div></dl></section>
      <section className="card max-w-2xl"><h2 className="sap-group">{t(['تغيير كلمة المرور', 'Change password'])}</h2><div className="p-4"><Form action="/auth/password" submit={['تغيير كلمة المرور', 'Change password']} fields={[{ key: 'current', label: ['الحالية', 'Current'], type: 'password', required: true, full: true }, { key: 'next', label: ['الجديدة', 'New'], type: 'password', required: true, full: true, hint: ['10 أحرف فأكثر. ستسجل الدخول من جديد على كل أجهزتك.', '10 characters or more. You will log on again on all devices.'] }]} onDone={() => location.assign('/')} /></div></section>
    </>
  )
}
