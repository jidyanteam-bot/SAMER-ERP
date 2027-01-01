import { Copy, FileDown, Globe, ImageDown, Laptop, Link2, Monitor, Smartphone, Unlink, Upload, Wifi } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { readCodes } from '../codes.tsx'
import { android, api, queryClient, say, saveFile, t, tab, unsaved, useApi, useSend, type Label, type Row } from '../lib.tsx'
import { Action, Alert, Loading, Modal, Table, Title } from '../ui.tsx'
import { Qr } from './pos.tsx'
import { Card } from './supply.tsx'

// ───────────── Changes made elsewhere ─────────────
const over = { set: null as ((m: Label) => void) | null }
/** Waits until the other system answers at this address, then starts afresh: after linking, unlinking, or opening the network. */
async function restart(ready: () => Promise<boolean>) { for (;;) { await new Promise((r) => setTimeout(r, 1000)); if (await ready().catch(() => false)) return location.assign('/') } }
/** A linked computer answers this by itself; any other system shows its start page. */
const relayed = async () => { const r = await fetch('/_link/state'); if (!r.ok) throw new Error(); return String(r.headers.get('content-type')).includes('json') }
function unlinked() {
  if (android?.unlinked) return android.unlinked()
  over.set?.(['انتهى ربط هذا الجهاز. لحظات ويفتح من جديد…', 'The link of this device has ended. It opens again in a moment…'])
  void fetch('/api/link/me').catch(() => {}) // lets a linked computer notice at once
  void restart(async () => !(await relayed()))
}
/** Keeps every screen current: what is saved on another device is read again here at once, but never under someone who is typing. */
export function Live({ who }: { who: string }) {
  const [away, setAway] = useState<Label | null>(null); over.set = setAway
  useEffect(() => {
    let late = false, told = false, seen = false, soon: ReturnType<typeof setTimeout> | undefined, again: ReturnType<typeof setTimeout> | undefined, join = () => {}, leave = () => {}
    const refresh = () => {
      if (document.hidden) { late = true; return }
      if (unsaved.form) { late = true; if (!told) say('W', t(['تغيّرت بيانات على جهاز آخر، وستظهر هنا بعد حفظ ما تكتبه.', 'Data changed on another device. It shows here once you have saved what you are typing.'])); told = true; return }
      late = told = false; void queryClient.invalidateQueries()
    }
    const heard = (event: string, data: any) => {
      if (event === 'hello') { if (seen) refresh(); seen = true } // back after a break: something may have been missed
      else if (event === 'changed') { if ((data.tabs as string[]).every((x) => x === tab)) return; clearTimeout(soon); soon = setTimeout(refresh, 100) }
      else if (event === 'links') void queryClient.invalidateQueries({ queryKey: ['/link/devices'] })
      else if (event === 'unlinked') unlinked()
      else { void queryClient.invalidateQueries({ queryKey: ['/auth/me'] }); if (event === 'refused') { clearTimeout(again); again = setTimeout(join, 5000) } }
    }
    if (typeof SharedWorker === 'function') {
      const { port } = new SharedWorker(new URL('../live.worker.ts', import.meta.url), { type: 'module', name: 'live' })
      port.onmessage = ({ data }) => heard(data.event, data.data)
      join = () => port.postMessage({ who }); leave = () => port.postMessage({ bye: true })
    } else { // phones: one window, and its stream rests while the window is out of sight
      let es: EventSource | null = null
      join = () => {
        if (es || document.hidden) return
        const s = (es = new EventSource('/api/live')); for (const n of ['hello', 'changed', 'links', 'unlinked', 'signedout']) s.addEventListener(n, (e) => { if (n === 'unlinked' || n === 'signedout') leave(); heard(n, JSON.parse((e as MessageEvent).data)) })
        s.onerror = () => { if (s === es && s.readyState === EventSource.CLOSED) { es = null; heard('refused', {}) } }
      }
      leave = () => { es?.close(); es = null }
    }
    const phone = typeof SharedWorker !== 'function', eye = () => { if (phone) { if (document.hidden) leave(); else join() } if (!document.hidden && late) refresh() }, wait = setInterval(() => { if (late && !unsaved.form) refresh() }, 700)
    join(); document.addEventListener('visibilitychange', eye); addEventListener('pagehide', leave); addEventListener('pageshow', join)
    return () => { leave(); clearInterval(wait); clearTimeout(soon); clearTimeout(again); document.removeEventListener('visibilitychange', eye); removeEventListener('pagehide', leave); removeEventListener('pageshow', join) }
  }, [who])
  return away && <Curtain text={away} />
}
const Curtain = ({ text }: { text: Label }) => <div role="status" className="fixed inset-0 z-50 grid place-items-center bg-surface p-6 text-center text-lg font-medium"><p>{t(text)}</p></div>

// ───────────── The devices ─────────────
const KIND: Record<string, [Label, typeof Monitor]> = { phone: [['هاتف', 'Phone'], Smartphone], computer: [['كمبيوتر', 'Computer'], Monitor], browser: [['متصفح', 'Browser'], Globe] }
const when = (v: string) => { const d = new Date(v), two = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}` }
const useDevices = () => useApi<Row>('/link/devices')
const Who = ({ d, value, set }: { d: Row; value: number; set: (n: number) => void }) => d.users.length < 2 ? null : (
  <label className="block"><span className="text-mute">{t(['يدخل الجهاز بحساب', 'The device signs in as'])}</span><select className="field mt-1" value={value} onChange={(e) => set(+e.target.value)}>{d.users.map((u: Row) => <option key={u.id} value={u.id}>{u.name}{u.username ? ` (${u.username})` : ''}</option>)}</select></label>
)
/** Why this system cannot be linked to at the moment, and what to do about it. */
function Closed({ d }: { d: Row }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>()
  if (d.state === 'phone') return <p className="p-4">{t(['النظام يعمل الآن داخل هذا الجهاز وحده. لربطه بالكمبيوتر افتح شاشة الاتصال وامسح الرمز الظاهر على الكمبيوتر.', 'The system now runs inside this device alone. To link it to a computer, open the connection screen and scan the code on the computer.'])}</p>
  if (d.state === 'demo') return <p className="p-4">{t(['هذه الشركة التجريبية تعمل على هذا الجهاز وحده. اربط الأجهزة من نظامك الفعلي.', 'This sample company works on this device alone. Link devices from your real system.'])}</p>
  if (d.state !== 'closed') return null
  const go = async () => {
    setBusy(true); setError(undefined)
    try { await api('/link/open-network', 'POST', {}); await new Promise((r) => setTimeout(r, 2500)); for (let i = 0; i < 90; i++) { const x = await api('/link/devices').catch(() => null); if (x?.state === 'open') { await queryClient.invalidateQueries(); return } await new Promise((r) => setTimeout(r, 1000)) } setError(new Error(t(['لم يُسمح بالاتصال من الشبكة. حاول مرة أخرى ووافق على سؤال النظام.', 'Connections from the network were not allowed. Try again and agree to the question of the system.']))) } catch (e) { setError(e) }
    setBusy(false)
  }
  return <div className="p-4 space-y-3"><p>{t(['هذا الكمبيوتر لا يقبل الآن اتصالاً من الأجهزة الأخرى. اسمح به مرة واحدة ليظهر الرمز.', 'This computer does not accept connections from other devices yet. Allow it once and the code appears.'])}</p>
    {d.can_open && d.admin ? <button type="button" className="btn btn-main" disabled={busy} onClick={() => void go()}><Wifi size={18} />{busy ? t(['وافق على سؤال Windows، ثم انتظر لحظات…', 'Agree to the question Windows asks, then wait a moment…']) : t(['السماح بالاتصال من الشبكة', 'Allow connections from the network'])}</button> : <p className="text-mute">{t(['يسمح به المدير على الكمبيوتر نفسه من هذه الشاشة.', 'An administrator allows it from this screen, at the computer itself.'])}</p>}<Alert error={error} /></div>
}

/** ZLINK: the code that phones scan, and every device that is linked. */
export function Devices() {
  const { data: d, error } = useDevices()
  if (!d) return error ? <Alert error={error} /> : <Loading />
  const open = d.rows.filter((r: Row) => !r.ended_at), past = d.rows.filter((r: Row) => r.ended_at)
  const name = { key: 'name', label: ['الجهاز', 'Device'] as Label, render: (r: Row) => { const [k, Icon] = KIND[r.kind]!; return <span className="inline-flex items-center gap-2"><Icon size={18} className="text-mute shrink-0" /><span><b className="font-medium">{r.name}</b><span className="block text-mute text-xs">{t(k)}</span></span></span> } }, user = { key: 'user_name', label: ['الحساب', 'Account'] as Label }
  return (
    <>
      <Title sub={t(['كل الأجهزة المرتبطة تعمل على بيانات هذا النظام نفسها، وما يُحفظ في أحدها يظهر في البقية مباشرة.', 'All linked devices work on the data of this system. What is saved on one shows on the others at once.'])} actions={<Link className="btn" to="/devices/computers"><Laptop size={16} />{t(['ربط كمبيوتر', 'Link a computer'])}</Link>}>{t(['ربط الأجهزة', 'Linked devices'])}</Title>
      <ThisDevice />
      <Card title={['ربط هاتف', 'Link a phone']}>{d.state === 'open' ? <PhoneCode d={d} /> : <Closed d={d} />}</Card>
      <Card title={['الأجهزة المرتبطة', 'Devices linked now']}>
        <Table rows={open} cols={[name, user, { key: 'last_seen', label: ['الحالة', 'Status'], render: (r) => (r.online ? <span className="inline-flex items-center gap-1.5 text-good font-medium"><span aria-hidden className="size-2 rounded-full bg-current" />{t(['متصل الآن', 'Online now'])}</span> : <span className="text-mute">{t(['آخر ظهور', 'Last seen'])} <span className="num">{when(r.last_seen)}</span></span>) }, { key: 'created_at', label: ['تاريخ الربط', 'Linked on'], render: (r) => <span className="num">{when(r.created_at)}</span> }]}
          actions={(r) => <Action bad label={['إنهاء الربط', 'Unlink']} path={`/link/devices/${r.id}/unlink`} confirm={[`إنهاء ربط «${r.name}»؟ يخرج الجهاز من النظام حالاً، ويلزمه رمز جديد ليعود.`, `Unlink “${r.name}”? The device leaves the system at once and needs a new code to return.`]} />} />
        <p className="px-4 pb-4 text-mute">{t(['يبقى الربط حتى ينهيه أحد الطرفين: من هذه القائمة، أو من الجهاز المرتبط. لا ينهيه إغلاق البرنامج ولا تغيير كلمة المرور.', 'A link stays until one of the two sides ends it: here in this list, or on the linked device. Closing the program or changing the password does not end it.'])}</p>
      </Card>
      {past.length > 0 && <Card title={['روابط انتهت في آخر 30 يوماً', 'Links that ended in the last 30 days']}><Table rows={past} cols={[name, user, { key: 'ended_at', label: ['انتهى في', 'Ended on'], render: (r) => <span className="num">{when(r.ended_at)}</span> }, { key: 'ended_by', label: ['أنهاه', 'Ended by'], render: (r) => t(r.ended_by === 'device' ? ['الجهاز المرتبط', 'The linked device'] : ['هذا النظام', 'This system']) }]} /></Card>}
      {d.admin && d.state !== 'phone' && d.state !== 'demo' && <Card title={['الاتصال من خارج الشبكة', 'Use outside the network']}><div className="p-4 space-y-3"><p className="text-mute">{t(['تعمل الأجهزة على الشبكة المحلية نفسها. إن جهّزت شركتك عنواناً يصل إلى هذا الكمبيوتر من الخارج (شبكة خاصة أو عنوان آمن)، فاكتبه ليدخل في الرموز الجديدة.', 'Devices work on the same local network. If your company has set up an address that reaches this computer from outside (a private network or a secure address), enter it and new codes will carry it.'])}</p>
        <div className="flex flex-wrap items-center gap-3">{d.extra && <span className="num font-medium" dir="ltr">{d.extra}</span>}<Action label={['تعديل العنوان', 'Change address']} path="/link/settings" method="PUT" initial={{ address: d.extra }} fields={[{ key: 'address', label: ['العنوان الخارجي', 'Outside address'], full: true, placeholder: ['https://erp.company.com', 'https://erp.company.com'], hint: ['اتركه فارغاً لإلغائه.', 'Leave empty to remove it.'] }]} transform={(b) => ({ address: b.address ?? '' })} /></div></div></Card>}
    </>
  )
}
function PhoneCode({ d }: { d: Row }) {
  const [who, setWho] = useState<number>(d.home_id), [code, setCode] = useState<{ link: string; expires_at: string }>(), [error, setError] = useState<unknown>(), [round, setRound] = useState(0), count = useRef<number | undefined>(undefined), live = d.rows.filter((r: Row) => !r.ended_at).length
  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout>
    const draw = async () => {
      if (document.hidden) { timer = setTimeout(draw, 2000); return }
      try { const c = await api('/link/invite', 'POST', { user_id: who, origin: location.origin }); if (stop) return; setCode(c); setError(undefined); timer = setTimeout(draw, 4 * 60_000) } catch (e) { if (!stop) { setError(e); setCode(undefined) } }
    }
    void draw(); return () => { stop = true; clearTimeout(timer) }
  }, [who, round])
  useEffect(() => { // a code works for one phone: as soon as one has used it, the next is drawn
    if (count.current !== undefined && live > count.current) { say('S', t([`تم ربط ${d.rows[0].name}`, `${d.rows[0].name} is linked`])); setRound((n) => n + 1) }
    count.current = live
  }, [live])
  return (
    <div className="p-4 flex flex-wrap gap-6 items-start">
      <div className="bg-white rounded-xl p-2 border border-line" style={{ minWidth: 276, minHeight: 276 }}>{code ? <Qr text={code.link} size={260} /> : error ? null : <Loading />}</div>
      <div className="grow basis-72 space-y-3 max-w-xl"><Alert error={error} />
        <ol className="list-decimal ps-5 space-y-1.5"><li>{t(['صِل الهاتف بشبكة الواي فاي نفسها.', 'Connect the phone to the same Wi-Fi network.'])}</li><li>{t(['افتح تطبيق SAMER ERP على الهاتف واختر «مسح رمز الكمبيوتر».', 'Open the SAMER ERP app on the phone and choose “Scan the code of a computer”.'])}</li><li>{t(['وجّه الكاميرا إلى الرمز ثم وافق على الربط.', 'Point the camera at the code, then agree to the link.'])}</li></ol>
        <p className="text-mute">{t(['على آيفون أو أي هاتف بلا التطبيق: امسح الرمز بكاميرا الهاتف ليعمل النظام في المتصفح. كل رمز يربط هاتفاً واحداً ثم يظهر رمز جديد، ويمكن ربط أي عدد من الهواتف.', 'On an iPhone, or any phone without the app: scan with the camera and the system runs in the browser. Each code links one phone and then a new one appears; any number of phones can be linked.'])}</p>
        <Who d={d} value={who} set={setWho} />
        {d.phone_app && <details><summary className="cursor-pointer text-brand font-medium">{t(['التطبيق ليس على الهاتف؟', 'The app is not on the phone?'])}</summary><div className="flex items-center gap-4 mt-2"><Qr text={`${code ? new URL(code.link).origin : location.origin}/phone`} size={140} /><p className="text-mute">{t(['امسح هذا الرمز بكاميرا هاتف أندرويد لتنزيل التطبيق من هذا الكمبيوتر.', 'Scan this code with the camera of an Android phone to get the app from this computer.'])}</p></div></details>}
      </div>
    </div>
  )
}
/** Shown on a device that is itself linked to the main computer. */
function ThisDevice() {
  const { data: me } = useApi<Row>('/link/me'), send = useSend(unlinked)
  if (!me?.linked) return null
  return <Card title={['هذا الجهاز', 'This device']}><div className="p-4 flex flex-wrap items-center gap-3"><Link2 className="text-good" /><p className="grow basis-60">{t([`مرتبط بنظام «${me.company}» باسم «${me.name}». البيانات محفوظة على الكمبيوتر الرئيسي.`, `Linked to the system of “${me.company}” as “${me.name}”. The data is kept on the main computer.`])}</p>
    <button type="button" className="btn text-bad" disabled={send.isPending} onClick={() => { if (confirm(t(['إنهاء ربط هذا الجهاز؟ يلزمه رمز جديد ليعود.', 'End the link of this device? It needs a new code to return.']))) send.mutate({ path: '/link/leave', body: {} }) }}><Unlink size={16} />{t(['إنهاء الربط', 'Unlink'])}</button></div></Card>
}

/** ZLINK_PC: computers, by a link or by a picture or file of the code. */
export function Computers() {
  const { data: d, error } = useDevices(), { data: me } = useApi<Row>('/link/me')
  if (!d || !me) return error ? <Alert error={error} /> : <Loading />
  return (
    <>
      <Title sub={t(['كمبيوتر واحد يحفظ البيانات (الرئيسي)، وبقية الحواسيب تعمل عليها مباشرة.', 'One computer keeps the data (the main one), and the others work on it directly.'])} actions={<Link className="btn" to="/devices"><Smartphone size={16} />{t(['الأجهزة المرتبطة', 'Linked devices'])}</Link>}>{t(['ربط الحواسيب', 'Link computers'])}</Title>
      <ThisDevice />
      <div className="grid lg:grid-cols-2 gap-x-4 items-start">
        <Card title={['على الكمبيوتر الرئيسي: أنشئ رابطاً', 'On the main computer: make a link']}>{d.state === 'open' ? <Invite d={d} /> : <Closed d={d} />}</Card>
        <Card title={['على الكمبيوتر الآخر: أدخل الرابط', 'On the other computer: enter the link']}><div className="p-4">{me.can_link ? <Adopt /> : <p className="text-mute">{t(['افتح برنامج SAMER ERP على الكمبيوتر الآخر، ومن شاشة الدخول اختر «ربط هذا الكمبيوتر بآخر»، ثم الصق الرابط أو ارفع صورة الرمز أو ملفه. ومن غير البرنامج افتح الرابط في المتصفح.', 'Open SAMER ERP on the other computer, choose “Link this computer to another” on the sign-in screen, and paste the link or upload the picture or file. Without the program, open the link in a browser.'])}</p>}</div></Card>
      </div>
    </>
  )
}
const TIMES: [number, Label][] = [[10, ['10 دقائق', '10 minutes']], [1440, ['يوم واحد', 'One day']], [10080, ['7 أيام', '7 days']]]
function Invite({ d }: { d: Row }) {
  const [who, setWho] = useState<number>(d.home_id), [minutes, setMinutes] = useState(10), [uses, setUses] = useState(1), [code, setCode] = useState<{ link: string; expires_at: string }>(), [error, setError] = useState<unknown>(), box = useRef<HTMLDivElement>(null)
  const make = async () => { setError(undefined); try { setCode(await api('/link/invite', 'POST', { user_id: who, minutes, uses, origin: location.origin })) } catch (e) { setError(e) } }
  const picture = () => {
    const svg = new XMLSerializer().serializeToString(box.current!.querySelector('svg[role=img]')!), img = new Image()
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 720; const x = c.getContext('2d')!; x.imageSmoothingEnabled = false; x.drawImage(img, 0, 0, 720, 720); c.toBlob((b) => b && void saveFile('SAMER-ERP-link.png', b, 'image/png')) }
    img.src = `data:image/svg+xml,${encodeURIComponent(svg.includes('xmlns=') ? svg : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'))}`
  }
  const copy = async () => { try { await navigator.clipboard.writeText(code!.link) } catch { box.current!.querySelector('textarea')!.select(); document.execCommand('copy') } say('S', t(['نُسخ الرابط', 'Link copied'])) }
  return (
    <div className="p-4 space-y-3" ref={box}>
      <Who d={d} value={who} set={(n) => { setWho(n); setCode(undefined) }} />
      <div className="grid grid-cols-2 gap-3"><label className="block"><span className="text-mute">{t(['صلاحية الرابط', 'The link works for'])}</span><select className="field mt-1" value={minutes} onChange={(e) => { setMinutes(+e.target.value); setCode(undefined) }}>{TIMES.map(([n, l]) => <option key={n} value={n}>{t(l)}</option>)}</select></label>
        <label className="block"><span className="text-mute">{t(['عدد الأجهزة', 'Number of devices'])}</span><input className="field mt-1" type="number" min={1} max={50} value={uses} onChange={(e) => { setUses(Math.min(50, Math.max(1, Math.round(+e.target.value) || 1))); setCode(undefined) }} /></label></div>
      <button type="button" className="btn btn-main" onClick={() => void make()}><Link2 size={16} />{t(['إنشاء الرابط', 'Make the link'])}</button><Alert error={error} />
      {code && <div className="space-y-3 border-t border-line pt-3"><div className="flex flex-wrap gap-4"><div className="bg-white rounded-xl p-2 border border-line"><Qr text={code.link} size={200} /></div><div className="grow basis-52 space-y-2"><textarea readOnly rows={4} dir="ltr" className="field num text-xs w-full" aria-label={t(['رابط الربط', 'Link'])} value={code.link} onFocus={(e) => e.target.select()} /><div className="flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={() => void copy()}><Copy size={16} />{t(['نسخ الرابط', 'Copy link'])}</button><button type="button" className="btn" onClick={picture}><ImageDown size={16} />{t(['حفظ الرمز صورة', 'Save code as a picture'])}</button><button type="button" className="btn" onClick={() => void saveFile('SAMER-ERP-link.txt', code.link)}><FileDown size={16} />{t(['حفظ ملف الربط', 'Save link file'])}</button></div></div></div>
        <p className="text-warn">{t(['من يملك هذا الرابط يدخل بالحساب المختار حتى تنتهي صلاحيته. أرسله إلى الجهاز المقصود فقط.', 'Whoever has this link signs in with the chosen account until it expires. Send it only to the device it is for.'])} {t(['ينتهي في', 'It ends on'])} <span className="num">{when(code.expires_at)}</span></p></div>}
    </div>
  )
}
/** On the computer that joins: paste the link, or upload the code as a picture or file. */
export function Adopt() {
  const [link, setLink] = useState(''), [error, setError] = useState<unknown>(), [busy, setBusy] = useState(false), [away, setAway] = useState(false), file = useRef<HTMLInputElement>(null)
  const known = (text: string) => /https?:\/\/[^\s/#]+\/link#\S+/.exec(text)?.[0], good = known(link), to = good ? { at: new URL(good).host, name: new URLSearchParams(new URL(good).hash.slice(1)).get('n') } : null
  const read = async (f?: File) => {
    if (!f) return; setError(undefined)
    try {
      const texts = f.type.startsWith('image/') || f.size > 8192 ? await readCodes(f) : [await f.text()], found = texts.map(known).find(Boolean)
      if (!found) throw new Error(t(['لا يوجد رمز ربط في هذا الملف', 'There is no link code in this file'])); setLink(found)
    } catch (e) { setError(e) } finally { if (file.current) file.current.value = '' }
  }
  const go = async () => { setBusy(true); setError(undefined); try { await api('/link/adopt', 'POST', { link: good }); setAway(true); sessionStorage.removeItem('off'); void restart(relayed) } catch (e) { setError(e); setBusy(false) } }
  if (away) return <Curtain text={['تم الربط. يجري فتح نظام الكمبيوتر الرئيسي…', 'Linked. Opening the system of the main computer…']} />
  return (
    <div className="space-y-3" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void read(e.dataTransfer.files[0]) }} onPaste={(e) => { const f = e.clipboardData.files[0]; if (f) { e.preventDefault(); void read(f) } }}>
      <label className="block"><span className="text-mute">{t(['رابط الربط', 'Link'])}</span><textarea rows={3} dir="ltr" className="field num text-xs w-full mt-1" placeholder={t(['http://192.168.1.10:3939/link#…', 'http://192.168.1.10:3939/link#…'])} value={link} onChange={(e) => setLink(e.target.value)} /></label>
      <input ref={file} type="file" accept="image/*,.txt,text/plain" className="hidden" onChange={(e) => void read(e.target.files?.[0])} />
      <button type="button" className="btn" onClick={() => file.current?.click()}><Upload size={16} />{t(['رفع صورة الرمز أو ملفه', 'Upload a picture or file of the code'])}</button>
      <Alert error={error} />
      {to && <p>{t(['سيعمل هذا الكمبيوتر على نظام', 'This computer will work on the system of'])} <b>{to.name || to.at}</b> <span className="num text-mute">({to.at})</span>{t(['. بياناته الحالية تبقى محفوظة فيه كما هي دون دمج، وتعود حين ينتهي الربط. والأجهزة المرتبطة به تتوقف ما دام مرتبطاً.', '. Its own data stays on it unchanged and is not merged; it returns when the link ends. Devices linked to this computer stop working while it is linked.'])}</p>}
      <button type="button" className="btn btn-main" disabled={!good || busy} onClick={() => void go()}><Link2 size={16} />{busy ? t(['يجري الربط…', 'Linking…']) : t(['ربط هذا الكمبيوتر', 'Link this computer'])}</button>
    </div>
  )
}

// ───────────── Before signing in ─────────────
const enter = async () => { await api('/link/enter', 'POST', {}); sessionStorage.removeItem('off'); queryClient.clear(); location.assign('/') }
/** On the sign-in screen: a linked device goes in by itself; a computer that is not linked can be. Logging off is respected until the next start. */
export function LinkEntry({ children }: { children: ReactNode }) {
  const { data: me, error: gone } = useApi<Row>('/link/me', { retry: false, staleTime: Infinity }), [error, setError] = useState<unknown>(), [open, setOpen] = useState(false), auto = !!me?.linked && !!me.user && !sessionStorage.getItem('off') && !error
  useEffect(() => { if (auto) enter().catch(setError) }, [auto])
  useEffect(() => { if (me?.ended && android?.unlinked) android.unlinked() }, [me?.ended])
  if ((!me && !gone) || auto) return <div className="p-10 grid place-items-center"><Loading /></div>
  return (
    <div className="self-center">
      {me?.linked && <div className="px-6 sm:px-10 pt-6 space-y-2"><p className="text-mute">{t([`هذا الجهاز مرتبط بنظام «${me.company}».`, `This device is linked to the system of “${me.company}”.`])}</p>
        {me.user ? <button type="button" className="btn btn-main field-lg w-full justify-center" onClick={() => void enter().catch(setError)}><Link2 size={18} />{t([`الدخول باسم ${me.user}`, `Continue as ${me.user}`])}</button> : <Alert error={new Error(t(['حساب هذا الجهاز موقوف. راجع المدير.', 'The account of this device is switched off. Ask the administrator.']))} />}
        <button type="button" className="btn btn-quiet w-full justify-center" onClick={() => { if (confirm(t(['إنهاء ربط هذا الجهاز؟ يلزمه رمز جديد ليعود.', 'End the link of this device? It needs a new code to return.']))) void api('/link/leave', 'POST', {}).then(unlinked, setError) }}><Unlink size={16} />{t(['إنهاء الربط', 'Unlink'])}</button><Alert error={error} /></div>}
      {children}
      {me?.can_link && me.host && <div className="px-6 sm:px-10 pb-6"><button type="button" className="btn btn-quiet w-full justify-center" onClick={() => setOpen(true)}><Laptop size={16} />{t(['ربط هذا الكمبيوتر بآخر', 'Link this computer to another'])}</button></div>}
      {open && <Modal title={t(['ربط هذا الكمبيوتر بآخر', 'Link this computer to another'])} onClose={() => setOpen(false)}><Adopt /></Modal>}
    </div>
  )
}
/** What the camera of a phone opens: link this browser, or hand over to the app. */
export function LinkPage() {
  const q = new URLSearchParams(location.hash.slice(1)), ua = navigator.userAgent, droid = /Android/.test(ua), [name, setName] = useState(/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : droid ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : t(['متصفح', 'Browser'])), [error, setError] = useState<unknown>(), [busy, setBusy] = useState(false), token = q.get('t')
  const link = async () => { setBusy(true); setError(undefined); try { await api('/link/join', 'POST', { token, name: name.trim() || 'Browser', kind: 'browser' }); await enter() } catch (e) { setError(e); setBusy(false) } }
  return (
    <main className="sap-desktop"><section className="card p-6 max-w-md w-full space-y-4 m-4">
      <h1 className="text-xl font-semibold">{t([`الربط بنظام «${q.get('n') || 'SAMER ERP'}»`, `Link to the system of “${q.get('n') || 'SAMER ERP'}”`])}</h1>
      {!token ? <Alert error={new Error(t(['هذا الرابط ناقص. امسح الرمز من جديد.', 'This link is incomplete. Scan the code again.']))} /> : <>
        {droid && <div className="space-y-2"><a className="btn btn-main field-lg w-full justify-center" href={`samererp://link?u=${encodeURIComponent(location.href)}`}><Smartphone size={18} />{t(['فتح في تطبيق SAMER ERP', 'Open in the SAMER ERP app'])}</a><a className="btn w-full justify-center" href="/phone">{t(['تنزيل التطبيق', 'Get the app'])}</a></div>}
        <label className="block"><span className="text-mute">{t(['اسم هذا الجهاز', 'Name of this device'])}</span><input className="field field-lg mt-1" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button type="button" className={`btn field-lg w-full justify-center ${droid ? '' : 'btn-main'}`} disabled={busy} onClick={() => void link()}><Globe size={18} />{t(['ربط هذا المتصفح', 'Link this browser'])}</button>
        <p className="text-mute">{t(['يبقى الجهاز مرتبطاً حتى تنهي الربط منه أو من الكمبيوتر الرئيسي. لا تربط جهازاً يستخدمه غيرك.', 'The device stays linked until you end it here or on the main computer. Do not link a device that others use.'])}</p></>}
      <Alert error={error} />
    </section></main>
  )
}
