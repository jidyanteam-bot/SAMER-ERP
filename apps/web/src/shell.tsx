import { ArrowLeft, FlaskConical, Building2, ChartPie, Check, ChevronRight, CircleCheck, CircleHelp, CircleX, Factory, FileText, Folder, Gauge, House, KeyRound, Landmark, Languages, LayoutGrid, ListTree, LogOut, Monitor, Package, Printer, QrCode, RefreshCw, Save, Search, Server, Settings, ShoppingCart, SquareKanban, SquarePlus, Star, TriangleAlert, Users, Warehouse, Headset, Wallet, Wrench, X, type LucideIcon } from 'lucide-react'
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { ApiError, UserContext, android, api, hush, lang, nameOf, printPage, query, queryClient, say, saveFile, setLang, t, unsaved, useApi, useCan, useMessage, type Label, type Row, type User } from './lib.tsx'
import { LinkEntry, Live } from './pages/devices.tsx'
import { Bell } from './pages/platform.tsx'
import { Qr } from './pages/pos.tsx'
import { pending } from './pages/reports.tsx'
import { resources } from './resources.tsx'
import { ALL, MENU, TX, allowed, current, hrefOf, parse, type Tx } from './tx.ts'
import { Action, Alert, Form, List, Table, Title, downloadCsv, wasAnswered, type Col, type Field } from './ui.tsx'

const client = (id: number) => String(id).padStart(3, '0')
const store = { get: (k: string) => localStorage.getItem(k), set: (k: string, v: string) => localStorage.setItem(k, v) }
export const logoff = () => { sessionStorage.setItem('off', '1'); void api('/auth/logout', 'POST').catch(() => {}).finally(() => location.assign('/')) }
/** The SAMER ERP mark, alone or with its name. `light` is the version for navy surfaces. */
function Logo({ size = 22, name, light }: { size?: number; name?: boolean; light?: boolean }) {
  const [leaf, stroke, dot, erp] = light ? ['#fff', '#0c1d3a', '#d98200', '#a9c1e8'] : ['var(--navy)', 'var(--card)', 'var(--amber)', 'var(--steel)'], word = light ? '#fff' : 'var(--navy)'
  return (
    <svg viewBox={name ? '0 0 900 140' : '0 0 140 140'} height={size} role={name ? 'img' : undefined} aria-label={name ? 'SAMER ERP' : undefined} aria-hidden={name ? undefined : true} className="shrink-0" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d="M52 0H122a18 18 0 0 1 18 18V88a52 52 0 0 1-52 52H18a18 18 0 0 1-18-18V52a52 52 0 0 1 52-52Z" fill={leaf} />
      <g transform="translate(-9.2 -9.2) scale(1.32)"><path d="M66 34H50a13 13 0 0 0 0 26H70a13 13 0 0 1 0 26H54" stroke={stroke} strokeWidth={14} /><circle cx={88} cy={34} r={7.5} fill={dot} /><circle cx={32} cy={86} r={7.5} fill={dot} /></g>
      {name && <><g transform="translate(176 20)" stroke={word} strokeWidth={18}><path d="M64 9H29.5a20.5 20.5 0 0 0 0 41H47.5a20.5 20.5 0 0 1 0 41H11" /><path transform="translate(92 0)" d="M9 91L45 9L81 91M22 64H68" /><path transform="translate(197 0)" d="M9 91V9L48 60L87 9V91" /><path transform="translate(322 0)" d="M55 9H9V91H55M9 50H49" /><path transform="translate(404 0)" d="M9 91V9H38a20.5 20.5 0 0 1 0 41H9M36 50L62 91" /></g>
        <g transform="translate(688 20)" stroke={erp} strokeWidth={9}><path d="M50 4.5H5V95.5H50M5 50H44" /><path transform="translate(72 0)" d="M5 95.5V4.5H34a22.75 22.75 0 0 1 0 45.5H5M32 50L56 95.5" /><path transform="translate(148 0)" d="M5 95.5V4.5H34a22.75 22.75 0 0 1 0 45.5H5" /></g></>}
    </svg>
  )
}
/** The S of the mark as a large quiet drawing on navy panels. */
const Path = () => <svg viewBox="22 20 76 80" aria-hidden className="brand-path" fill="none" strokeLinecap="round" strokeLinejoin="round"><path d="M66 34H50a13 13 0 0 0 0 26H70a13 13 0 0 1 0 26H54" stroke="#fff" strokeOpacity={0.09} strokeWidth={14} /><circle cx={88} cy={34} r={6} fill="#f5a524" /><circle cx={32} cy={86} r={6} fill="#f5a524" /></svg>

// ───────────── Sample company ─────────────
type Demo = { mode: 'none' } | { mode: 'offer'; exists: boolean } | { mode: 'demo'; home: string | null; password: string; users: { email: string; name: string; role: string; role_en: string }[] }
const useDemo = () => useApi('/demo', { staleTime: Infinity, retry: false }).data as Demo | undefined
const openDemo = async (fresh = false) => location.assign(`${(await api<{ url: string }>('/demo', 'POST', { fresh })).url}/?demo&lang=${lang}`)
/** Opens the sample company beside the real one; it is made on the first use, so its dates are always recent. */
function Offer({ exists }: { exists: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>()
  const go = async (fresh: boolean) => {
    if (fresh && !confirm(t(['سيُمسح ما غيّرته في الشركة التجريبية وتبدأ من جديد بتواريخ اليوم. بياناتك الحقيقية لا تتأثر.', 'What you changed in the sample company is erased and it starts again with today’s dates. Your real data is not affected.']))) return
    setBusy(true); setError(undefined)
    try { await openDemo(fresh) } catch (e) { setError(e); setBusy(false) }
  }
  return (
    <div className="border-t border-line pt-4 space-y-2">
      <button type="button" className="btn field-lg w-full justify-center" disabled={busy} onClick={() => void go(false)}><FlaskConical size={18} />{t(['تجربة ببيانات جاهزة', 'Try with sample data'])}</button>
      <p className="text-mute text-xs text-center" role="status">{busy ? t(['يجري تجهيز الشركة التجريبية… قد يستغرق ذلك دقيقة في المرة الأولى.', 'Preparing the sample company… The first time can take a minute.']) : <>{t(['شركة أثاث بستة أشهر من النشاط، منفصلة تماماً عن بياناتك.', 'A furniture company with six months of activity, fully separate from your data.'])}{exists && <> <button type="button" className="underline" onClick={() => void go(true)}>{t(['ابدأ التجربة من جديد', 'Start the sample again'])}</button></>}</>}</p>
      <Alert error={error} />
    </div>
  )
}
/** Who to be in the sample company: every role sees its own system. */
function DemoLogon({ demo }: { demo: Extract<Demo, { mode: 'demo' }> }) {
  const [error, setError] = useState<unknown>(), [busy, setBusy] = useState(() => new URLSearchParams(location.search).has('demo'))
  const enter = async (email: string) => { setBusy(true); try { await api('/auth/login', 'POST', { email, password: demo.password }); store.set('client', '001'); queryClient.clear(); location.replace('/') } catch (e) { setError(e); setBusy(false) } }
  const once = useRef(false)
  useEffect(() => { if (busy && !once.current) { once.current = true; void enter(demo.users[0]!.email) } }, [])
  return (
    <div className="p-6 sm:p-10 space-y-4 self-center">
      <div className="flex items-center justify-between gap-3"><h1 className="text-2xl font-semibold">{t(['الشركة التجريبية', 'Sample company'])}</h1><button type="button" className="btn btn-quiet" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}><Languages size={16} />{lang === 'ar' ? 'English' : 'العربية'}</button></div>
      <p className="text-mute">{t(['ادخل بأي وظيفة لترى ما يراه صاحبها. لا تحتاج إلى كلمة مرور.', 'Enter as any role to see what that person sees. No password is needed.'])}</p>
      <div className="grid gap-2">{demo.users.map((u, i) => <button key={u.email} type="button" disabled={busy} className={`btn justify-between ${i ? '' : 'btn-main'}`} onClick={() => void enter(u.email)}><b>{t([u.role, u.role_en])}</b><span className="opacity-75">{u.name}</span></button>)}</div>
      <Alert error={error} />
      {demo.home && <a className="btn btn-quiet w-full justify-center" href={demo.home}>{t(['العودة إلى نظامك الحقيقي', 'Back to your real system'])}</a>}
    </div>
  )
}

// ───────────── Logon ─────────────
/** The system on one side, who you are on the other. */
export function Logon() {
  const [error, setError] = useState<Error>(), [busy, setBusy] = useState(false), [second, setSecond] = useState(false), demo = useDemo()
  return (
    <main className="sap-desktop">
      <section className="logon">
        <aside className="logon-brand">
          <Path /><Logo size={44} name light />
          <div className="space-y-3"><p className="text-2xl font-semibold leading-snug text-balance">{t(['كل إدارات شركتك في نظام واحد', 'Every department of your company in one system'])}</p>
            <p className="opacity-85">{t(['اكتب كود العملية مثل VA01، أو ابحث باسمها.', 'Type a transaction code such as VA01, or search by name.'])}</p></div>
          <div className="logon-system"><Monitor size={20} className="shrink-0" /><div className="min-w-0"><b>{t(['نظام SAMER ERP', 'SAMER ERP system'])}</b><div className="num truncate opacity-85">SAMER · {location.host}</div></div>{android && <button type="button" className="ms-auto rounded-full p-2 hover:bg-white/15" aria-label={t(['الاتصال والنسخ الاحتياطي', 'Connection and backup'])} title={t(['الاتصال والنسخ الاحتياطي', 'Connection and backup'])} onClick={() => android!.changeServer()}><Server size={18} /></button>}</div>
        </aside>
        {demo?.mode === 'demo' ? <DemoLogon demo={demo} /> : <LinkEntry><form id="logon" className="p-6 sm:p-10 space-y-4 self-center" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setError(undefined)
          const f = new FormData(e.currentTarget), id = Number(f.get('client'))
          try {
            await api('/auth/login', 'POST', { username: f.get('username'), password: f.get('password'), ...(second && { code: f.get('code') }) })
            if (id !== 1) try { await api('/auth/company', 'POST', { id }) } catch (x) { await api('/auth/logout', 'POST'); throw x }
            store.set('client', client(id)); queryClient.clear(); location.reload()
          } catch (x) { if ((x as ApiError).status === 428) setSecond(true); if ((x as ApiError).status !== 428 || second) setError(x as Error); setBusy(false) }
        }}>
          <div className="flex items-center justify-between gap-3"><h1 className="text-2xl font-semibold">{t(['تسجيل الدخول', 'Log on'])}</h1><button type="button" className="btn btn-quiet" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}><Languages size={16} />{lang === 'ar' ? 'English' : 'العربية'}</button></div>
          <label className="block"><span className="text-mute">{t(['اسم المستخدم', 'User name'])}</span><input name="username" type="text" dir="ltr" required autoFocus autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={200} className="field field-lg mt-1" /></label>
          <label className="block"><span className="text-mute">{t(['كلمة المرور', 'Password'])}</span><input name="password" type="password" dir="ltr" required autoComplete="current-password" className="field field-lg mt-1" /></label>
          {second && <label className="block"><span className="text-mute">{t(['رمز التحقق من تطبيق المصادقة، أو رمز احتياطي', 'Code from your authenticator app, or a recovery code'])}</span><input name="code" required autoFocus autoComplete="one-time-code" dir="ltr" maxLength={20} className="field field-lg num mt-1" /></label>}
          <label className="block"><span className="text-mute">{t(['رقم الشركة', 'Client'])}</span><input name="client" inputMode="numeric" pattern="0*[1-9][0-9]*" maxLength={6} required dir="ltr" defaultValue={store.get('client') ?? '001'} className="field field-lg mt-1" title={t(['001 للشركة الأولى', '001 is the first company'])} /></label>
          <Alert error={error} />
          <button className="btn btn-main field-lg w-full justify-center" disabled={busy}>{t(['دخول', 'Log on'])}</button>
          {demo?.mode === 'offer' && <Offer exists={demo.exists} />}
        </form></LinkEntry>}
      </section>
    </main>
  )
}

// ───────────── Frame: shell bar with command field, module rail, status bar ─────────────
const dialog = () => [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)
const seen = <T extends HTMLElement>(css: string) => [...document.querySelectorAll<T>(css)].find((e) => e.offsetParent)
function save() {
  const root = dialog() ?? document.querySelector('main')!, forms = [...root.querySelectorAll<HTMLFormElement>('form[data-save]')].filter((f) => f.offsetParent)
  const form = forms.find((f) => f.contains(document.activeElement)) ?? forms[0]
  if (form) form.requestSubmit(); else say('W', t(['لا توجد بيانات للحفظ في هذه الشاشة', 'There is nothing to save on this screen']))
}
const keep = () => !unsaved.form || confirm(t(['لم تُحفظ البيانات المدخلة وستُفقد. هل تريد المتابعة؟', 'Data not saved will be lost. Continue?']))

type Entry = [label: Label, run: () => void, key?: string, icon?: LucideIcon] | null
/** Closes a popup when the user clicks elsewhere or presses Escape. */
function usePopup() {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }, esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('pointerdown', away); addEventListener('keydown', esc)
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', esc) }
  }, [open])
  return { open, setOpen, box }
}
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w.replace(/^ال(?=..)/, '')[0]).join(' ')
function UserMenu({ user, items }: { user: User; items: Entry[] }) {
  const { open, setOpen, box } = usePopup()
  return (
    <div ref={box} className="relative shrink-0"><button className="avatar" aria-haspopup="menu" aria-expanded={open} aria-label={t(['قائمة المستخدم', 'User menu'])} title={user.name} onClick={() => setOpen(!open)}>{initials(user.name)}</button>
      {open && <div className="popup end-0 w-72"><div className="flex items-center gap-3 px-4 py-3 border-b border-line"><span className="avatar" aria-hidden>{initials(user.name)}</span><div className="min-w-0"><b className="block truncate">{user.name}</b><div className="text-mute truncate">{nameOf(user, 'role')}</div></div></div>
        <ul role="menu" className="py-1">{items.map((x, j) => { if (!x) return <li key={j} role="separator" className="border-t border-line my-1" />; const Icon = x[3]; return <li key={j} role="none"><button role="menuitem" className="w-full flex items-center gap-3 px-4 py-2 text-start hover:bg-hover" onClick={() => { setOpen(false); x[1]() }}>{Icon ? <Icon size={17} className="text-mute shrink-0" /> : <span className="w-[17px]" />}<span className="grow">{t(x[0])}</span>{x[2] && <kbd className="text-mute num">{x[2]}</kbd>}</button></li> })}</ul></div>}</div>
  )
}

const score = (x: Tx, words: string) => { const c = x.code.toLowerCase(), n = `${x.title[0]} ${x.title[1]}`.toLowerCase(); return c === words ? 0 : c.startsWith(words) ? 1 : n.includes(words) ? 2 : words.split(/\s+/).every((w) => `${c} ${n}`.includes(w)) ? 3 : 9 }
/** One field for both ways of working: a transaction code, or words to find one. */
function CommandField({ field, run }: { field: RefObject<HTMLInputElement | null>; run: (raw: string) => boolean }) {
  const can = useCan(), [cmd, setCmd] = useState(''), [on, setOn] = useState(false), [hi, setHi] = useState(0), words = cmd.trim().replace(/^\/[no]/i, '').toLowerCase()
  const known = parse(cmd).kind !== 'unknown', hits = words ? ALL.filter((x) => allowed(x, can)).map((x) => [score(x, words), x] as const).filter(([n]) => n < 9).sort((a, b) => a[0] - b[0]).slice(0, 8).map(([, x]) => x) : []
  const start = (raw: string) => { if (run(raw)) { setCmd(''); setOn(false); field.current?.blur() } }
  const show = on && !!words && !/\s/.test(cmd.trim().replace(/^\S+$/, '')) || (on && !!words && !known)
  return (
    <form className="command" role="search" onSubmit={(e) => { e.preventDefault(); if (!cmd.trim()) return void seen<HTMLFormElement>('main form[data-run]')?.requestSubmit(); start(known || !hits.length ? cmd : hits[Math.min(hi, hits.length - 1)]!.code) }}>
      <Search size={17} className="text-mute shrink-0" />
      <input ref={field} className="sap-command" dir={cmd ? 'auto' : undefined} role="combobox" aria-expanded={show && hits.length > 0} aria-controls="found" aria-label={t(['حقل الأوامر', 'Command field'])} placeholder={t(['كود العملية أو اسمها، مثل VA01', 'Code or name, such as VA01'])} autoComplete="off" spellCheck={false} value={cmd}
        onFocus={() => setOn(true)} onBlur={() => setOn(false)} onChange={(e) => { setCmd(e.target.value); setHi(0); setOn(true) }}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setHi(Math.min(hi + 1, hits.length - 1)) } else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(hi - 1, 0)) } else if (e.key === 'Escape') { setCmd(''); field.current?.blur() } }} />
      <kbd className="hidden xl:block text-xs border border-current rounded px-1.5 num">Ctrl /</kbd>
      {show && hits.length > 0 && <ul id="found" role="listbox" className="popup inset-x-0 py-1">{hits.map((x, i) => <li key={x.code} role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); start(x.code) }} className={`flex items-center gap-3 px-4 py-2 cursor-pointer ${i === hi ? 'bg-hover' : ''}`}><span className="grow truncate">{t(x.title)}</span><span className="code">{x.code}</span></li>)}</ul>}
    </form>
  )
}

const ICONS: Record<string, LucideIcon> = { SD: ShoppingCart, MM: Package, LE: Warehouse, PP: Factory, FI: Landmark, CO: ChartPie, HR: Users, PM: Wrench, CS: Headset, PS: SquareKanban, ME: Wallet, BC: Settings }
/** The departments of the menu with their short key, such as SD. */
const MODULES = MENU.map(([label, folders]) => { const key = /\((\w+)\)/.exec(label[1])![1]!; return { key, label, folders, name: label.map((l) => l.replace(/\s*\(\w+\)/, '')) as unknown as Label, icon: ICONS[key]! } })
const useModules = () => { const can = useCan(); return MODULES.map((m) => ({ ...m, folders: m.folders.map(([f, list]) => [f, list.filter((x) => allowed(x, can))] as const).filter(([, l]) => l.length) })).filter((m) => m.folders.length) }

/** The print command opens the output window of the document or list on screen; a screen without one is printed as it is. */
const printNow = () => { const b = document.querySelector<HTMLButtonElement>('main [data-output]'); if (b) b.click(); else printPage() }
export function Frame({ user, children }: { user: User; children: ReactNode }) {
  const go = useNavigate(), loc = useLocation(), can = useCan(), tx = current(loc.pathname, loc.search), msg = useMessage(), modules = useModules(), field = useRef<HTMLInputElement>(null), main = useRef<HTMLElement>(null), [favs, toggle] = useFavorites(user)
  const open = (to: string) => { if (keep()) go(to) }, home = () => open('/')
  const back = () => { const d = dialog(); if (d) d.dispatchEvent(new Event('cancel', { cancelable: true })); else if (keep()) { if (history.state?.idx > 0) go(-1); else go('/') } }
  const find = () => seen<HTMLInputElement>('main input[type=search]')?.focus()
  const execute = () => { const f = seen<HTMLFormElement>('main form[data-run]'); if (f) f.requestSubmit(); else void queryClient.invalidateQueries() }
  const company = (id: number) => { if (keep()) void api('/auth/company', 'POST', { id }).then(() => { store.set('client', client(id)); location.assign('/') }, (e) => say('E', e.message)) }
  /** Carries out what was typed; false when it was refused and should stay in the field. */
  const run = (raw: string): boolean => {
    const c = parse(raw), no = (text: string) => { say('E', text); return false }
    if (c.kind === 'unknown') return no(t([`العملية ${c.code} غير موجودة`, `Transaction ${c.code} does not exist`]))
    if (c.kind === 'run' && !allowed(c.tx, can)) return no(t([`لا تملك صلاحية العملية ${c.tx.code}`, `You are not authorized to use transaction ${c.tx.code}`]))
    if (c.kind === 'home') home()
    else if (c.kind === 'logoff') logoff()
    else if (c.kind === 'close') { close(); say('W', t(['أغلق النافذة من المتصفح', 'Close the window from the browser'])) }
    else if (c.kind === 'window') window.open('/')
    else if (c.kind === 'run') { const to = hrefOf(c.tx, c.record); if (c.window) window.open(to); else open(to) }
    return true
  }

  useEffect(() => { hush(); main.current?.scrollTo(0, 0); if (tx) remember(user, tx.code) }, [loc.key])
  useEffect(() => { if (msg?.type !== 'S') return; const h = setTimeout(hush, 5000); return () => clearTimeout(h) }, [msg])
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
    const does = e.key === 'F3' ? (e.shiftKey ? home : back) : e.key === 'F12' && !e.ctrlKey && !e.shiftKey ? back : e.key === 'F8' ? execute : e.key === 'F1' ? () => open('/codes') : e.ctrlKey && e.code === 'KeyP' && !e.shiftKey ? printNow : e.ctrlKey && e.code === 'KeyS' ? save : e.ctrlKey && (e.key === '/' || e.code === 'KeyK') ? () => field.current?.focus() : null
    if (does) { e.preventDefault(); does() }
  }
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [])

  const Tool = ({ icon: Icon, label, hint, run, tone = '' }: { icon: LucideIcon; label: Label; hint?: string; run: () => void; tone?: string }) => <button type="button" className={`tool ${tone}`} aria-label={t(label)} title={`${t(label)}${hint ? ` (${hint})` : ''}`} onClick={run}><Icon /></button>
  const module = loc.pathname === '/' ? new URLSearchParams(loc.search).get('m') : MODULES.find((m) => tx && m.folders.some(([, l]) => l.includes(tx)))?.key
  const demo = useDemo()
  const starred = !!tx && favs.includes(tx.code)
  return (
    <div className="sap-frame">
      <Live who={`${user.id}-${user.company_id}`} />
      {demo?.mode === 'demo' && <div className="no-print flex flex-wrap items-center justify-center gap-x-4 px-4 py-1 text-sm font-medium" style={{ background: '#f5a524', color: '#12284c' }}><span>{t(['شركة تجريبية: بيانات غير حقيقية، منفصلة عن بياناتك', 'Sample company: data that is not real, separate from yours'])}</span><button type="button" className="underline" onClick={logoff}>{t(['تبديل الوظيفة', 'Change role'])}</button>{android ? <button type="button" className="underline" onClick={() => android!.changeServer()}>{t(['الخروج من التجربة', 'Leave the sample'])}</button> : demo.home && <a className="underline" href={demo.home}>{t(['العودة إلى نظامك', 'Back to your system'])}</a>}</div>}
      <header className="shell no-print">
        <Link to="/" className="flex items-center gap-2 shrink-0 rounded-lg" aria-label={t(['الرئيسية', 'Home'])} onClick={(e) => { e.preventDefault(); home() }}><span className="lg:hidden"><Logo size={32} light /></span><span className="hidden lg:block"><Logo size={26} name light /></span></Link>
        <Tool icon={ArrowLeft} label={['رجوع', 'Back']} hint="F3" run={back} tone={`rtl:-scale-x-100 ${loc.pathname === '/' ? 'max-sm:hidden' : ''}`} />
        <CommandField field={field} run={run} />
        <div className="flex items-center gap-0.5 ms-auto" role="toolbar" aria-label={t(['شريط الأدوات', 'Toolbar'])}>
          <Tool icon={Save} label={['حفظ', 'Save']} hint="Ctrl+S" run={save} tone="max-md:hidden" /><Tool icon={RefreshCw} label={['تنفيذ / تحديث', 'Execute / refresh']} hint="F8" run={execute} tone="max-md:hidden" /><Tool icon={Printer} label={['طباعة', 'Print']} hint="Ctrl+P" run={printNow} tone="max-md:hidden" />
          <Tool icon={CircleHelp} label={['الأكواد والاختصارات', 'Codes and shortcuts']} hint="F1" run={() => open('/codes')} tone="max-md:hidden" /><Tool icon={QrCode} label={['ربط الأجهزة', 'Linked devices']} run={() => open('/devices')} tone="max-sm:hidden" /><Bell />
        </div>
        <UserMenu user={user} items={[
          [['لوحة المتابعة', 'Dashboard'], () => open('/dashboard'), 'ZDASH', Gauge], [['دليل الأكواد', 'Transaction codes'], () => open('/codes'), 'F1', CircleHelp], [['بياناتي وكلمة المرور', 'Own data'], () => open('/profile'), 'SU3', KeyRound], [['ربط الأجهزة', 'Linked devices'], () => open('/devices'), 'ZLINK', QrCode], ...(android ? [[['الاتصال والنسخ الاحتياطي', 'Connection and backup'], () => android!.changeServer(), '', Server] as Entry] : []), ...(demo?.mode === 'offer' ? [[['تجربة ببيانات جاهزة', 'Try with sample data'], () => { if (!keep()) return; say('W', t(['يجري تجهيز الشركة التجريبية…', 'Preparing the sample company…'])); void openDemo().catch((e) => say('E', e.message)) }, undefined, FlaskConical] as Entry] : []), null,
          [['بحث في الشاشة', 'Find on screen'], find, undefined, Search], [['طباعة', 'Print'], printNow, 'Ctrl+P', Printer], ...(android ? [] : [[['نافذة جديدة', 'New session'], () => window.open('/'), '/o', SquarePlus] as Entry]), [lang === 'ar' ? ['English', 'English'] : ['العربية', 'العربية'], () => keep() && setLang(lang === 'ar' ? 'en' : 'ar'), undefined, Languages],
          ...(user.companies.length > 1 ? [null, ...user.companies.map((c): Entry => [[c.name, c.name], () => company(c.id), client(c.id), c.id === user.company_id ? Check : Building2])] : []), null, [['تسجيل الخروج', 'Log off'], logoff, '/nex', LogOut]]} />
      </header>
      <div className="flex grow min-h-0">
        <nav className="rail no-print" aria-label={t(['الإدارات', 'Departments'])}>
          <Link to="/" aria-current={loc.pathname === '/' && !module ? 'page' : undefined} onClick={(e) => { e.preventDefault(); home() }}><House /><span>{t(['الرئيسية', 'Home'])}</span></Link>
          {modules.map((m) => <Link key={m.key} to={`/?m=${m.key}`} title={t(m.name)} aria-current={module === m.key ? 'page' : undefined} onClick={(e) => { e.preventDefault(); open(`/?m=${m.key}`) }}><m.icon /><span>{t(SHORT[m.key]!)}</span></Link>)}
        </nav>
        <main ref={main}>{children}</main>
      </div>
      <footer className="sap-status no-print">
        {msg && <div role={msg.type === 'E' ? 'alert' : 'status'} className={`toast toast-${msg.type}`}>{msg.type === 'S' ? <CircleCheck size={18} className="shrink-0" /> : msg.type === 'W' ? <TriangleAlert size={18} className="shrink-0" /> : <CircleX size={18} className="shrink-0" />}<span>{msg.text}</span><button className="shrink-0 opacity-70 hover:opacity-100" aria-label={t(['إغلاق', 'Close'])} onClick={hush}><X size={16} /></button></div>}
        <span className="truncate me-auto">{user.companies.find((c) => c.id === user.company_id)?.name}</span><span className="hidden sm:block num">SAMER · {client(user.company_id)}</span>
        {tx && <button className={starred ? 'text-warn' : 'hover:text-ink'} aria-pressed={starred} aria-label={t(['إضافة إلى المفضلة', 'Add to favorites'])} title={t(starred ? ['إزالة من المفضلة', 'Remove from favorites'] : ['إضافة إلى المفضلة', 'Add to favorites'])} onClick={() => toggle(tx.code)}><Star size={15} fill={starred ? 'currentColor' : 'none'} /></button>}
        <span className="num font-semibold text-ink" data-code>{tx?.code ?? '—'}</span>
      </footer>
    </div>
  )
}
const SHORT: Record<string, Label> = { SD: ['المبيعات', 'Sales'], MM: ['المشتريات', 'Purchasing'], LE: ['المستودعات', 'Warehouse'], PP: ['الإنتاج', 'Production'], FI: ['المالية', 'Finance'], CO: ['التكاليف', 'Controlling'], HR: ['الموظفون', 'People'], PM: ['الصيانة', 'Maintenance'], CS: ['خدمة العملاء', 'Service'], PS: ['المشاريع', 'Projects'], ME: ['الشخصي', 'Personal'], BC: ['الإدارة', 'Admin'] }

// ───────────── Home ─────────────
const recentKey = (user: User) => `recent-${user.id}`
const codesIn = (key: string) => { try { return (JSON.parse(store.get(key) ?? '[]') as string[]).filter((c) => TX[c]) } catch { return [] } }
const remember = (user: User, code: string) => { if (!['', 'codes'].includes(TX[code]!.path)) store.set(recentKey(user), JSON.stringify([code, ...codesIn(recentKey(user)).filter((c) => c !== code)].slice(0, 8))) }
function useFavorites(user: User): [string[], (code: string) => void] {
  const key = `fav-${user.id}`, [list, set] = useState<string[]>(() => codesIn(key))
  useEffect(() => { const f = () => set(codesIn(key)); addEventListener('favorites', f); return () => removeEventListener('favorites', f) }, [key])
  return [list, (code) => { const now = codesIn(key); store.set(key, JSON.stringify(now.includes(code) ? now.filter((c) => c !== code) : [...now, code])); dispatchEvent(new Event('favorites')) }]
}
const START = ['VA01', 'VL02N', 'VF01', 'ME21N', 'MIGO', 'MB52', 'F-28', 'FB50', 'CO01', 'MD40', 'ZPOS', 'ZDASH', 'PA40', 'CJ01', 'IW51', 'ZME']
const iconOf = (x: Tx) => MODULES.find((m) => m.folders.some(([, l]) => l.includes(x)))?.icon ?? FileText
export function EasyAccess() {
  const user = useContext(UserContext), can = useCan(), go = useNavigate(), modules = useModules(), [favs, toggle] = useFavorites(user), [tree, setTree] = useState(store.get('menu') === 'tree'), { data: d } = useApi('/dashboard')
  const chosen = modules.find((m) => m.key === new URLSearchParams(useLocation().search).get('m')), mine = (codes: string[]) => codes.map((c) => TX[c]!).filter((x) => allowed(x, can))
  const recent = mine(codesIn(recentKey(user))).filter((x) => !favs.includes(x.code)).slice(0, 6), stars = mine(favs), first = mine(START).slice(0, 6), hour = new Date().getHours()
  const star = (x: Tx) => <button className={`p-1.5 rounded-full shrink-0 ${favs.includes(x.code) ? 'text-warn' : 'text-mute opacity-50 hover:opacity-100 focus-visible:opacity-100'}`} aria-pressed={favs.includes(x.code)} aria-label={`${t(['مفضلة', 'Favorite'])} ${x.code}`} onClick={() => toggle(x.code)}><Star size={15} fill={favs.includes(x.code) ? 'currentColor' : 'none'} /></button>
  const leaf = (x: Tx) => <li key={x.code} className="flex items-center"><Link to={hrefOf(x)} className="flex items-center gap-3 ps-2 pe-1 py-1.5 rounded-lg hover:bg-hover grow min-w-0"><span className="grow">{t(x.title)}</span><span className="code">{x.code}</span></Link>{star(x)}</li>
  const node = (label: string, body: ReactNode, icon: ReactNode) => <li key={label}><details key={chosen?.key} open={!!chosen && label === t(chosen.label)}><summary className="flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-hover"><ChevronRight size={15} className="caret shrink-0 text-mute" />{icon}{label}</summary><ul className="ps-6">{body}</ul></details></li>
  const tiles = (title: Label, list: Tx[]) => list.length > 0 && <section className="mt-6"><h2 className="section">{t(title)}</h2><div className="tiles">{list.map((x) => { const Icon = iconOf(x); return <div key={x.code} className="tile group"><Link to={hrefOf(x)} className="tile-body"><span className="tile-icon"><Icon size={20} /></span><b className="font-medium leading-snug">{t(x.title)}</b><span className="code self-start mt-auto">{x.code}</span></Link><span className="absolute top-2 end-2">{star(x)}</span></div> })}</div></section>
  const waiting = d ? pending(d) : []
  return (
    <div className="max-w-[90rem] mx-auto" id="home">
      <section className="sap-hero">
        <Path />
        <div className="min-w-0"><h1 className="text-2xl font-semibold">{t(hour < 12 ? ['صباح الخير', 'Good morning'] : hour < 17 ? ['طاب يومك', 'Good afternoon'] : ['مساء الخير', 'Good evening'])}{t([t(['، ', ', ']), ', '])}{user.name}</h1><div className="opacity-85">{new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-nu-latn-ca-gregory' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date())} · {nameOf(user, 'role')}</div></div>
        <button className="hero-button" aria-pressed={tree} onClick={() => { store.set('menu', tree ? 'tiles' : 'tree'); setTree(!tree) }}>{tree ? <LayoutGrid size={17} /> : <ListTree size={17} />}{t(tree ? ['عرض البطاقات', 'Tiles'] : ['عرض الشجرة', 'Tree'])}</button>
      </section>
      <div className="pills lg:hidden" role="group" aria-label={t(['الإدارات', 'Departments'])}>{[undefined, ...modules].map((m) => <button key={m?.key ?? ''} className="pill" aria-pressed={m === chosen} onClick={() => go(m ? `/?m=${m.key}` : '/', { replace: true })}>{m ? <m.icon size={16} /> : <House size={16} />}{t(m ? SHORT[m.key]! : ['الرئيسية', 'Home'])}</button>)}</div>
      {tree ? <nav aria-label={t(['القائمة الرئيسية', 'Main menu'])} className="card p-3 mt-4 max-w-4xl"><ul>
        {!chosen && node(t(['المفضلة', 'Favorites']), stars.length ? stars.map(leaf) : <li className="text-mute px-2 py-1">{t(['اضغط النجمة بجانب أي عملية لإضافتها هنا', 'Press the star beside a transaction to keep it here'])}</li>, <Star size={17} className="text-warn shrink-0" fill="currentColor" />)}
        {(chosen ? [chosen] : modules).map((m) => node(t(m.label), m.folders.map(([f, list]) => node(t(f), list.map(leaf), <Folder size={16} className="text-mute shrink-0" />)), <m.icon size={17} className="text-brand shrink-0" />))}</ul></nav>
        : chosen ? <div className="mt-5"><h2 className="section">{t(chosen.name)}</h2><div className="md:columns-2 xl:columns-3 gap-4">{chosen.folders.map(([f, list]) => <section key={f[1]} className="card p-3 break-inside-avoid mb-4"><h3 className="font-semibold px-2 pb-1">{t(f)}</h3><ul>{list.map(leaf)}</ul></section>)}</div></div>
        : <>
          {waiting.length > 0 && <section className="mt-6"><h2 className="section">{t(['ينتظر الإجراء', 'Needs action'])}</h2><div className="tiles">{waiting.map(([n, l, to]) => <Link key={l[1]} to={to} className="tile tile-body"><span className="text-3xl font-semibold num">{n}</span><span className="text-mute leading-snug mt-auto">{t(l)}</span></Link>)}</div></section>}
          {tiles(['المفضلة', 'Favorites'], stars)}{tiles(['المستخدمة مؤخراً', 'Recently used'], recent)}{!stars.length && tiles(['ابدأ من هنا', 'Start here'], first.filter((x) => !recent.includes(x)))}
        </>}
    </div>
  )
}

// ───────────── Initial screen: which record? ─────────────
const vouchers: { url: string; cols: Col[]; to?: undefined; title: Label; filters: { key: string; label: Label; options: string[] }[] } = { url: '/payments', title: ['السندات', 'Vouchers'], filters: [{ key: 'status', label: ['الحالة', 'Status'], options: ['posted', 'void'] }], cols: [{ key: 'number', label: ['الرقم', 'Number'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'direction', label: ['النوع', 'Type'], type: 'enum' }, { key: 'partner', label: ['الطرف', 'Partner'] }, { key: 'amount', label: ['المبلغ', 'Amount'], type: 'money' }, { key: 'status', label: ['الحالة', 'Status'], type: 'status' }] }
export function Initial() {
  const go = useNavigate(), loc = useLocation(), can = useCan(), p = new URLSearchParams(loc.search), tx = TX[p.get('t') ?? ''], asked = p.get('n') ?? '', [n, setN] = useState(asked), [busy, setBusy] = useState(false), box = useRef<HTMLInputElement>(null)
  const r = tx && (tx.path === 'payments' ? vouchers : resources[tx.path])
  const open = (row: Row, replace = false) => {
    const code = `t=${encodeURIComponent(tx!.code)}`
    if (r!.to && !(tx!.mode === 'edit' && 'form' in r! && r!.form)) go(`${r!.to(row)}?${code}`, { replace })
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
      <form data-run className="card p-4 flex flex-wrap items-end gap-3 mb-5" onSubmit={(e) => { e.preventDefault(); void pick(n) }}>
        <label className="sap-field grow max-w-md"><span>{t(r.cols[0]!.label)}</span><input ref={box} className="field" dir="auto" value={n} onChange={(e) => setN(e.target.value)} aria-label={t(['رقم السجل', 'Record'])} /></label>
        <button className="btn btn-main" disabled={busy}><Check size={15} />{t(['متابعة', 'Continue'])}</button>
      </form>
      <h2 className="section">{t(['قيم ممكنة', 'Possible entries'])}: {t(r.title)}</h2>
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
      <section className="card p-4 max-w-2xl mb-3"><dl className="space-y-1"><div className="sap-field"><dt>{t(['الاسم', 'Name'])}</dt><dd>{me.name}</dd></div><div className="sap-field"><dt>{t(['اسم المستخدم', 'User name'])}</dt><dd className="num">{me.username}</dd></div><div className="sap-field"><dt>{t(['البريد', 'E-mail'])}</dt><dd className="num">{me.email}</dd></div><div className="sap-field"><dt>{t(['الدور', 'Role'])}</dt><dd>{nameOf(me, 'role')}</dd></div></dl></section>
      <section className="card max-w-2xl"><h2 className="sap-group">{t(['تغيير كلمة المرور', 'Change password'])}</h2><div className="p-4"><Form action="/auth/password" submit={['تغيير كلمة المرور', 'Change password']} fields={[{ key: 'current', label: ['الحالية', 'Current'], type: 'password', required: true, full: true }, { key: 'next', label: ['الجديدة', 'New'], type: 'password', required: true, full: true, hint: ['10 أحرف فأكثر. ستسجل الدخول من جديد على كل أجهزتك.', '10 characters or more. You will log on again on all devices.'] }]} onDone={() => location.assign('/')} /></div></section>
      <TwoStep />
    </>
  )
}

/** Two-step sign-in with any authenticator app. */
function TwoStep() {
  const { data: d } = useApi('/auth/totp'), [setup, setSetup] = useState<Row>(), [codes, setCodes] = useState<string[]>()
  if (!d) return null
  const proof: Field[] = [{ key: 'password', label: ['كلمة المرور الحالية', 'Current password'], type: 'password', required: true, full: true }]
  return (
    <section className="card max-w-2xl mt-3"><h2 className="sap-group">{t(['التحقق بخطوتين', 'Two-step sign-in'])}</h2><div className="p-4 space-y-3">
      {codes ? <><p className="font-medium text-good">{t(['فُعّل التحقق بخطوتين.', 'Two-step sign-in is on.'])}</p><p>{t(['احفظ هذه الرموز الاحتياطية في مكان آمن. كل رمز يصلح مرة واحدة إن فقدت جوالك، ولن تظهر ثانية.', 'Keep these recovery codes somewhere safe. Each works once if you lose your phone, and they are not shown again.'])}</p><ul dir="ltr" className="grid grid-cols-2 gap-1 max-w-xs num">{codes.map((c) => <li key={c}>{c}</li>)}</ul><button className="btn" onClick={() => void saveFile('SAMER-ERP-recovery-codes.txt', codes.join('\r\n'))}>{t(['حفظ في ملف', 'Save to a file'])}</button></>
        : setup ? <><p>{t(['امسح الرمز بتطبيق مصادقة مثل Google Authenticator أو Microsoft Authenticator، ثم اكتب الرمز الذي يظهر فيه.', 'Scan this with an authenticator app such as Google Authenticator or Microsoft Authenticator, then enter the code it shows.'])}</p><Qr text={setup.uri} size={176} /><p className="text-mute">{t(['أو أدخل المفتاح يدوياً:', 'Or enter the key by hand:'])} <span dir="ltr" className="num break-all">{setup.secret.match(/.{1,4}/g).join(' ')}</span></p><Form action="/auth/totp/enable" submit={['تفعيل', 'Turn on']} fields={[{ key: 'code', label: ['الرمز', 'Code'], required: true, full: true }]} onDone={(r) => { setCodes(r.codes); setSetup(undefined) }} /></>
        : d.enabled ? <><p>{t([`مفعّل. بقي لك ${d.codes} رموز احتياطية.`, `On. You have ${d.codes} recovery codes left.`])}</p><Action bad label={['إيقاف التحقق بخطوتين', 'Turn off two-step sign-in']} path="/auth/totp/disable" fields={proof} /></>
        : <><p>{t(['رمز من جوالك مع كلمة المرور عند كل دخول، فلا تكفي كلمة المرور وحدها لفتح حسابك.', 'A code from your phone with every sign-in, so a password alone cannot open your account.'])}</p><Action label={['تفعيل التحقق بخطوتين', 'Turn on two-step sign-in']} path="/auth/totp/setup" fields={proof} onDone={setSetup} /></>}
    </div></section>
  )
}
