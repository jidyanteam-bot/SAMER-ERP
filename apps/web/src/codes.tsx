import { Camera, ScanBarcode, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'
import { api, qty, query, t, useApi, type Label, type Row } from './lib.tsx'
import { Alert, Modal } from './ui.tsx'

/** The barcode reader is a megabyte, so it is fetched the first time someone uses the camera. */
let reader: Promise<(img: Blob | ImageData, many?: boolean) => Promise<string[]>> | undefined
const load = () => (reader ??= import('zxing-wasm/reader').then(({ prepareZXingModule, readBarcodes }) => {
  prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) } }) // our own server, not a CDN
  return async (img: Blob | ImageData, many = false) => (await readBarcodes(img, { textMode: 'Plain', maxNumberOfSymbols: many ? 10 : 1 })).filter((x) => x.isValid && x.text).map((x) => x.text)
}).catch((e) => { reader = undefined; throw e }))

/** Every code in a picture. */
export const readCodes = async (img: Blob) => (await load())(img, true)

/** Reads barcodes with the phone camera: live over https, from a photo where the browser forbids live video (plain http). */
export function CameraButton({ onCode }: { onCode: (code: string) => void }) {
  const [open, setOpen] = useState(false), [live, setLive] = useState(false), [codes, setCodes] = useState<string[]>([]), [err, setErr] = useState<unknown>(), [busy, setBusy] = useState(false)
  const video = useRef<HTMLVideoElement>(null), file = useRef<HTMLInputElement>(null), send = useRef(onCode)
  send.current = onCode
  const allowed = !!navigator.mediaDevices?.getUserMedia
  useEffect(() => {
    if (!open || !allowed) return
    let stream: MediaStream | undefined, stop = false, last = '', seen = 0
    const run = async () => {
      const read = await load()
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } })
      if (stop) return stream.getTracks().forEach((x) => x.stop())
      const v = video.current!, canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true })!
      v.srcObject = stream; await v.play(); setLive(true)
      while (!stop) {
        if (v.videoWidth) {
          canvas.width = v.videoWidth; canvas.height = v.videoHeight; ctx.drawImage(v, 0, 0)
          const [code] = await read(ctx.getImageData(0, 0, canvas.width, canvas.height)), now = Date.now()
          // the same label counts again only after it has been out of view for a moment
          if (code && !stop) { if (code !== last || now - seen > 1500) { navigator.vibrate?.(60); setCodes((s) => [code, ...s].slice(0, 5)); send.current(code) } last = code; seen = now }
        }
        await new Promise((r) => setTimeout(r, 120))
      }
    }
    run().catch((e) => { if (!stop) setErr(e.name === 'NotAllowedError' ? new Error(t(['لم يُسمح باستخدام الكاميرا؛ التقط صورة بدلاً من ذلك', 'Camera access was refused; take a photo instead'])) : new Error(t(['تعذر تشغيل الكاميرا؛ التقط صورة بدلاً من ذلك', 'The camera could not start; take a photo instead']))) })
    return () => { stop = true; setLive(false); stream?.getTracks().forEach((x) => x.stop()) }
  }, [open, allowed])
  const photo = async (f?: File) => {
    if (!f) return
    setBusy(true); setErr(undefined)
    try {
      const found = [...new Set(await (await load())(f, true))]
      if (!found.length) throw new Error(t(['لم يظهر باركود في الصورة. قرّب الكاميرا وثبّتها.', 'No barcode found in the photo. Move closer and hold still.']))
      for (const c of found) onCode(c)
      setCodes((s) => [...found, ...s].slice(0, 5))
    } catch (e) { setErr(e) } finally { setBusy(false); if (file.current) file.current.value = '' }
  }
  return (
    <>
      <button type="button" className="btn px-2.5" aria-label={t(['مسح بالكاميرا', 'Scan with camera'])} title={t(['مسح بالكاميرا', 'Scan with camera'])} onClick={() => { setErr(undefined); setCodes([]); setOpen(true) }}><Camera size={18} /></button>
      {open && <Modal title={t(['مسح بالكاميرا', 'Scan with camera'])} onClose={() => setOpen(false)}>
        {allowed && !err && <div className="relative bg-black rounded-md overflow-hidden mb-3"><video ref={video} muted playsInline className="w-full max-h-[50dvh]" />{!live && <p className="absolute inset-0 grid place-items-center text-white">{t(['جارٍ تشغيل الكاميرا…', 'Starting the camera…'])}</p>}</div>}
        <Alert error={err} />
        <input ref={file} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void photo(e.target.files?.[0])} />
        <button type="button" className={`btn mt-3 ${allowed && !err ? '' : 'btn-main'}`} disabled={busy} onClick={() => file.current?.click()}><Camera size={16} />{busy ? t(['جارٍ القراءة…', 'Reading…']) : t(['التقاط صورة للباركود', 'Take a photo of the barcode'])}</button>
        {codes.length > 0 && <ul role="status" className="mt-3 space-y-1">{codes.map((c, i) => <li key={i} className={i ? 'text-mute' : 'text-good font-medium'}><span className="num break-all">{c.replaceAll('\x1d', ' ')}</span></li>)}</ul>}
      </Modal>}
    </>
  )
}

/** Works with any USB/Bluetooth scanner that types the code and presses Enter, with the camera, and by hand. */
export function ScanBox({ onScan, note }: { onScan: (r: Row) => string | void; note?: Label }) {
  const [msg, setMsg] = useState<{ text: string; bad?: boolean }>(), ref = useRef<HTMLInputElement>(null)
  const read = async (code: string) => {
    if (!code.trim()) return
    if (ref.current) ref.current.value = '' // ready for the next scan at once
    try { const r = await api(`/scan${query({ code })}`), bad = onScan(r); setMsg(bad ? { text: bad, bad: true } : { text: `${r.sku} · ${r.name} × ${qty(r.qty)}${r.lot ? ` · ${r.lot}` : ''}` }) } catch (e) { setMsg({ text: (e as Error).message, bad: true }) }
  }
  return (
    <div className="mb-3">
      <div className="flex gap-2 max-w-md"><label className="relative block grow"><ScanBarcode size={18} className="absolute start-2.5 top-2 text-mute" />
        <input ref={ref} className="field ps-9" autoComplete="off" aria-label={t(['مسح الباركود', 'Scan barcode'])} placeholder={t(note ?? ['امسح الباركود أو اكتبه', 'Scan or type a barcode'])} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void read(e.currentTarget.value) } }} /></label><CameraButton onCode={(c) => void read(c)} /></div>
      {msg && <p role="status" className={`mt-1 ${msg.bad ? 'text-bad' : 'text-good'}`}>{msg.text}</p>}
    </div>
  )
}

export type Code = { code: string; qty: number }
export const countCodes = (v?: Code[]) => +(v ?? []).reduce((s, x) => s + x.qty, 0).toFixed(4)
/** What the server expects, or nothing when the list was left empty and it should choose by expiry. */
export const sendCodes = (v?: Code[]) => (v?.length ? v.map((x) => ({ code: x.code, qty: String(x.qty) })) : undefined)
/**
 * Serial numbers (one unit each) or batches with a quantity. `from` offers what is in stock at a site;
 * `fresh` means goods coming in, so numbers are new and a running series can be generated.
 */
export function Codes({ serial, value = [], onChange, product, from, fresh, need, name }: { serial: boolean; value?: Code[]; onChange: (v: Code[]) => void; product?: number; from?: number; fresh?: boolean; need?: number; name: string }) {
  const [text, setText] = useState(''), [amount, setAmount] = useState('1'), have = countCodes(value)
  const { data } = useApi(product && from && !fresh ? `/inventory/lots${query({ product_id: product, warehouse_id: from, limit: 200 })}` : null)
  const left = need === undefined ? 1 : Math.max(0, +(need - have).toFixed(4))
  const add = (raw: string) => {
    const list = raw.split(/[\s,،;]+/).filter(Boolean), out = [...value]
    for (const code of list) {
      const i = out.findIndex((x) => x.code === code)
      if (serial) { if (i < 0) out.push({ code, qty: 1 }) } else if (i < 0) out.push({ code, qty: Number(amount) || 1 }); else out[i] = { code, qty: +(out[i]!.qty + (Number(amount) || 1)).toFixed(4) }
    }
    onChange(out); setText('')
  }
  const scan = async (code: string) => { // a GS1 label carries more than the serial, so let the server read it
    try { const r = await api(`/scan${query({ code })}`); add(r.lot ?? code) } catch { add(code) }
  }
  const series = () => {
    const m = /^(.*?)(\d+)$/.exec(text.trim())
    if (!m) return
    onChange([...value, ...Array.from({ length: Math.min(1000, Math.ceil(left)) }, (_, i) => ({ code: m[1] + (BigInt(m[2]!) + BigInt(i)).toString().padStart(m[2]!.length, '0'), qty: 1 })).filter((x) => !value.some((v) => v.code === x.code))])
    setText('')
  }
  const offers = (data?.rows ?? []).filter((x: Row) => !serial || !value.some((v) => v.code === x.code)) as Row[], label = `${t(serial ? ['الأرقام التسلسلية', 'Serial numbers'] : ['التشغيلات', 'Batches'])} ${name}`
  return (
    <div className="space-y-1.5 min-w-56">
      <div className="flex flex-wrap gap-1.5">
        <input className="field w-40" dir="ltr" autoComplete="off" aria-label={label} placeholder={t(serial ? ['رقم تسلسلي', 'Serial number'] : ['تشغيلة', 'Batch'])} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (text.trim()) add(text) } }} />
        {!serial && <input className="field num w-20 text-end" type="number" step="any" min={0} aria-label={`${t(['الكمية', 'Quantity'])} ${label}`} value={amount} onChange={(e) => setAmount(e.target.value)} />}
        <button type="button" className="btn" disabled={!text.trim()} onClick={() => add(text)}>{t(['إضافة', 'Add'])}</button>
        {serial && fresh && left > 1 && /\d$/.test(text.trim()) && <button type="button" className="btn" onClick={series}>{t([`تسلسل ${Math.ceil(left)}`, `Series of ${Math.ceil(left)}`])}</button>}
        <CameraButton onCode={(c) => void scan(c)} />
      </div>
      {offers.length > 0 && left > 0 && <select className="field w-auto max-w-72" aria-label={`${t(['المتاح', 'In stock'])} ${label}`} value="" onChange={(e) => { const o = offers.find((x) => String(x.id) === e.target.value); if (o) onChange(serial ? [...value, { code: o.code, qty: 1 }] : [...value.filter((v) => v.code !== o.code), { code: o.code, qty: Math.min(Number(o.qty), left + (value.find((v) => v.code === o.code)?.qty ?? 0)) }]) }}>
        <option value="">{t(['اختر من المتاح', 'Choose from stock'])} ({offers.length})</option>{offers.map((o) => <option key={o.id} value={o.id}>{o.code}{serial ? '' : ` — ${qty(o.qty)}${o.expiry_date ? ` — ${o.expiry_date}` : ''}`}</option>)}</select>}
      {value.length > 0 && <ul className="flex flex-wrap gap-1 max-h-32 overflow-y-auto">{value.map((v) => <li key={v.code} className="inline-flex items-center gap-1 rounded border border-line ps-2"><span className="num">{v.code}{serial ? '' : ` × ${v.qty}`}</span><button type="button" className="p-1 text-mute hover:text-bad" aria-label={`${t(['حذف', 'Remove'])} ${v.code}`} onClick={() => onChange(value.filter((x) => x.code !== v.code))}><X size={14} /></button></li>)}</ul>}
      {need !== undefined && value.length > 0 && have !== need && <p className="text-warn text-xs">{t(['المحدد', 'Entered'])} <span className="num">{have} / {need}</span></p>}
    </div>
  )
}
