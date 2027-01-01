import assert from 'node:assert/strict'
import { test } from 'node:test'
import { drift, quantile, sigma, tail, wilson, type Point } from '../src/stats.ts'

const near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`)
let seed = 7
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const draw = (n: number, p: number) => { let x = 0; for (let i = 0; i < n; i++) if (rnd() < p) x++; return x }
const days = (rates: number[], n: number): Point[] => rates.map((p, i) => ({ day: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), bad: draw(n, p), n }))

test('known values', () => {
  near(tail(3, 10, 0.5), 0.9453125); near(tail(10, 10, 0.5), 1 / 1024); assert.equal(tail(0, 5, 0.1), 1); near(tail(5, 5000, 0.001), 0.559507, 1e-4)
  near(quantile(0.975), 1.959964, 1e-5); near(quantile(0.5), 0); near(sigma(3.4e-6), 6, 1e-2); near(sigma(0.00621), 4, 1e-2); near(sigma(0.0668), 3, 1e-2)
  const [lo, hi] = wilson(0, 30); assert.equal(lo, 0); near(hi, 0.1135, 1e-3)
})
test('a steady process is almost never called worse, and a real change is found', () => {
  let false_ = 0, missed = 0
  for (let i = 0; i < 2000; i++) if (drift(days(Array(40).fill([0.01, 0.05, 0.2][i % 3]!), 60))) false_++
  for (let i = 0; i < 500; i++) { const d = drift(days([...Array(32).fill(0.05), ...Array(8).fill(0.3)], 60)); if (!d || d.now < 0.15) missed++ }
  for (let i = 0; i < 500; i++) if (!drift(days([...Array(39).fill(0.05), 0.4], 60))) missed++
  assert.ok(false_ <= 10, `${false_} false alarms in 2000`); assert.ok(missed <= 2, `${missed} missed in 1000`)
})
test('too little data, or one failure, decides nothing', () => {
  assert.equal(drift(days(Array(8).fill(0.9), 20)), null)
  assert.equal(drift([...Array(30)].map((_, i) => ({ day: `d${i}`, bad: i === 29 ? 1 : 0, n: 5 }))), null)
})
