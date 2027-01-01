import { useState } from 'react'
import { Link } from 'react-router'
import { lang, money, qty, t, useCan, type Label, type Row } from '../lib.tsx'
import { Action, Modal, Table } from '../ui.tsx'

export const stamp = (v: string) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(v))

/** Share of a whole, with its number. For a limit it warns from 90 % on. */
export const Meter = ({ pct, limit }: { pct: number; limit?: boolean }) => <span className="flex items-center gap-2 min-w-32"><span className="h-2 grow rounded-full bg-hover overflow-hidden"><span className={`block h-full rounded-full ${limit && pct > 100 ? 'bg-bad' : limit && pct >= 90 ? 'bg-warn' : 'bg-s1'}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></span><span className="num text-xs w-12 text-end">{Math.round(pct)}%</span></span>

/** Issues what is due of subscriptions or recurring entries, and shows what came out. */
export function Issue({ path, need, id, label = ['إصدار المستحق', 'Issue what is due'] }: { path: string; need: string; id?: number; label?: Label }) {
  const [made, setMade] = useState<Row[]>(), can = useCan()
  if (!can(need)) return null
  return (
    <>
      <Action main={!id} label={label} path={`${path}/run`} fields={[{ key: 'date', label: ['كل ما استحق حتى', 'Everything due by'], type: 'date', required: true }]} transform={(b) => ({ ...b, id: id ?? null })} onDone={(r) => setMade(r.issued)} />
      {made && <Modal title={t(['صدرت المستندات', 'Documents issued'])} onClose={() => setMade(undefined)}><Table rows={made} cols={[{ key: 'number', label: ['المستند', 'Document'] }, { key: 'date', label: ['التاريخ', 'Date'] }, { key: 'name', label: ['عن', 'For'] }]} /></Modal>}
    </>
  )
}
export function RepeatActions({ r, path, need, to }: { r: Row; path: string; need: string; to: string }) {
  const can = useCan()
  return (
    <>
      {r.issued > 0 && <Link className="btn" to={to}>{t(['ما صدر', 'Issued'])}</Link>}
      {can(need) && r.is_due && <Issue path={path} need={need} id={r.id} label={['إصدار هذا', 'Issue this one']} />}
      {can(need) && r.status === 'active' && <Action label={['إيقاف مؤقت', 'Pause']} path={`${path}/${r.id}/status`} body={{ status: 'paused' }} />}
      {can(need) && r.status === 'paused' && <Action label={['استئناف', 'Resume']} path={`${path}/${r.id}/status`} body={{ status: 'active' }} />}
      {can(need) && r.status !== 'ended' && <Action bad label={['إنهاء', 'End']} path={`${path}/${r.id}/status`} body={{ status: 'ended' }} confirm={['لن يصدر عنه شيء بعد الآن، ولا يمكن إعادة تشغيله. ما صدر يبقى كما هو.', 'Nothing more is issued and it cannot be started again. What was issued stays.']} />}
    </>
  )
}
/** One measure over a list, positive or negative, on one axis. Details of a bar appear on hover, touch or focus; the caller shows the same numbers in a table. */
export function Bars({ title, data, plain }: { plain?: boolean; title: string; data: { label: string; value: number; note?: string }[] }) {
  const [hi, setHi] = useState<number | null>(null), top = Math.max(0, ...data.map((d) => d.value)), low = Math.min(0, ...data.map((d) => d.value))
  const step = [1, 2, 2.5, 5, 10].map((k) => k * 10 ** Math.floor(Math.log10(Math.max(1, top - low) / 4))).find((s) => s * 4 >= top - low) ?? 1
  const max = Math.ceil(top / step) * step, min = Math.floor(low / step) * step, span = max - min || 1, y = (v: number) => ((v - min) / span) * 100
  const ticks = Array.from({ length: Math.round(span / step) + 1 }, (_, i) => min + i * step), compact = new Intl.NumberFormat('en-US', { notation: 'compact' }), every = Math.ceil(data.length / 9)
  return (
    <figure className="p-4">
      <figcaption className="font-semibold mb-4">{title}</figcaption>
      <div dir="ltr" className="flex h-56 mb-8">
        <div className="relative w-14 shrink-0 text-xs text-mute">{ticks.map((v) => <span key={v} className="absolute end-2 translate-y-1/2 num" style={{ bottom: `${y(v)}%` }}>{compact.format(v)}</span>)}</div>
        <div className="relative grow flex">
          {ticks.map((v) => <div key={v} className={`absolute inset-x-0 border-t ${v === 0 ? 'border-edge' : 'border-grid'}`} style={{ bottom: `${y(v)}%` }} />)}
          {data.map((d, i) => (
            <div key={i} tabIndex={0} aria-label={`${d.label}: ${plain ? qty(d.value) : money(d.value)}`} onMouseEnter={() => setHi(i)} onMouseLeave={() => setHi(null)} onFocus={() => setHi(i)} onBlur={() => setHi(null)} className="relative grow basis-0 min-w-0">
              <div className={`absolute left-1/2 -translate-x-1/2 w-3/5 max-w-9 bg-s1 ${d.value < 0 ? 'rounded-b' : 'rounded-t'} ${hi === i ? 'opacity-80' : ''}`} style={{ bottom: `${y(Math.min(0, d.value))}%`, height: `${(Math.abs(d.value) / span) * 100}%` }} />
              {i % every === 0 && <span className="absolute top-full left-1/2 -translate-x-1/2 mt-1.5 text-xs text-mute whitespace-nowrap max-w-24 truncate">{d.label}</span>}
              {hi === i && <div role="tooltip" dir="auto" className={`absolute z-10 top-1 ${i < data.length / 2 ? 'left-1/2' : 'right-1/2'} card px-3 py-2 shadow-lg w-max max-w-64 pointer-events-none`}><b className="block">{d.label}</b><span className="num">{plain ? qty(d.value) : money(d.value)}</span>{d.note && <div className="text-mute">{d.note}</div>}</div>}
            </div>
          ))}
        </div>
      </div>
    </figure>
  )
}
