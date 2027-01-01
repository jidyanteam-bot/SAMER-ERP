/**
 * One stream for all windows of this browser. A browser opens only six connections to a server,
 * so a stream for each window would leave none for the data once six windows are open.
 */
type Port = { postMessage(m: unknown): void; onmessage: ((e: { data: any }) => void) | null }
const ports = new Set<Port>(), tell = (event: string, data: unknown) => ports.forEach((p) => p.postMessage({ event, data }))
let es: EventSource | null = null, who = ''
function open() {
  es?.close(); const s = (es = new EventSource('/api/live'))
  for (const n of ['hello', 'changed', 'links', 'unlinked', 'signedout']) s.addEventListener(n, (e) => { if (s !== es) return; tell(n, JSON.parse((e as MessageEvent).data)); if (n === 'unlinked' || n === 'signedout') { s.close(); es = null } })
  s.onerror = () => { if (s === es && s.readyState === EventSource.CLOSED) { es = null; tell('refused', {}) } }
}
;(self as any).onconnect = (e: { ports: Port[] }) => {
  const p = e.ports[0]!
  p.onmessage = ({ data }) => { if (data.bye) { ports.delete(p); if (!ports.size) { es?.close(); es = null } return } const fresh = !ports.has(p); ports.add(p); if (!es || data.who !== who) { who = data.who; open() } else if (fresh) p.postMessage({ event: 'hello', data: {} }) }
}
export {}
