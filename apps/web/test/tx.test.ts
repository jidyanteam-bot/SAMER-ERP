import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { page } from '../../../scripts/transactions.ts'
import { ROLES } from '../../api/src/bootstrap.ts'
import { ALL, TX, allowed, codeOf, current, hrefOf, parse } from '../src/tx.ts'

const src = new URL('../src/', import.meta.url), read = (f: string) => readFileSync(new URL(f, src), 'utf8')
const screens = readdirSync(new URL('pages/', src)).map((f) => read(`pages/${f}`)).join('\n') + read('resources.tsx') + read('forms.tsx') + read('output.tsx')

test('every code is unique and written the way the command field reads it', () => {
  assert.equal(Object.keys(TX).length, ALL.length)
  for (const x of ALL) assert.match(x.code, /^[A-Z][A-Z0-9_./-]*$/)
})
test('every screen can be reached by a code', () => {
  const resources = [...read('resources.tsx').split('export const resources')[1]!.matchAll(/^  '?([a-z/-]+)'?: (?:\{ title|orders|invoices)/gm)].map((m) => m[1]!)
  const routes = [...read('main.tsx').matchAll(/path="\/([a-z/-]+)(\/:id)?"/g)].map((m) => [m[1]!, !!m[2]] as const)
  assert.ok(resources.length > 30 && routes.length > 30)
  for (const p of resources) assert.ok(codeOf(p, 'go'), p)
  for (const [p, one] of routes) if (p !== 'tx') assert.ok(codeOf(p, one ? 'show' : 'go'), p)
})
test('every code that starts a button names a button that exists', () => {
  for (const x of ALL) if (x.press) assert.ok(screens.includes(`'${x.press}'`), `${x.code}: ${x.press}`)
})
test('commands', () => {
  assert.deepEqual(parse(' va01 '), { kind: 'run', tx: TX.VA01, record: '', window: false })
  assert.deepEqual(parse('/nVA03 SO-2026-1'), { kind: 'run', tx: TX.VA03, record: 'SO-2026-1', window: false })
  assert.deepEqual(parse('/oMIGO'), { kind: 'run', tx: TX.MIGO, record: '', window: true })
  assert.deepEqual(['/n', '/NEX', '/i', '/o', ''].map((s) => parse(s).kind), ['home', 'logoff', 'close', 'window', 'none'])
  assert.deepEqual(parse('/nVA99'), { kind: 'unknown', code: 'VA99' })
})
test('the address tells which transaction is on screen', () => {
  for (const x of ALL) { const u = new URL(hrefOf(x), 'http://x'); assert.equal(current(u.pathname, u.search)?.code, x.code) }
  assert.equal(current('/sales/orders/5', '')?.code, 'VA03')
})
test('permissions: either one, or both', () => {
  const only = (...have: string[]) => (p: string) => have.includes(p)
  assert.ok(allowed(TX.ME51N!, only('inventory:write')))
  assert.ok(!allowed(TX.MD01!, only('manufacturing:write')))
  assert.ok(allowed(TX.MD01!, only('manufacturing:write', 'purchase:write')))
})
test('no role is offered a code whose screen it may not read', () => {
  for (const [, role, has] of ROLES) {
    const can = (p: string) => has.includes('*') || has.includes(p)
    for (const x of ALL) {
      const views = ALL.filter((v) => v.path === x.path && ['show', 'go'].includes(v.mode))
      if (views.length && allowed(x, can)) assert.ok(views.some((v) => allowed(v, can)), `${role}: ${x.code}`)
    }
  }
})
test('the printed directory is up to date', () => assert.equal(readFileSync(new URL('../../../docs/TRANSACTIONS.md', import.meta.url), 'utf8'), page()))
