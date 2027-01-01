/** Statistics that decide whether a change is real or only chance. No dependencies, so they can be tested on their own. */

/** Chance of x or more failures in n, when each fails with probability p. */
export function tail(x: number, n: number, p: number): number {
  if (x <= 0) return 1
  if (x > n || p <= 0) return 0
  if (p >= 1) return 1
  let log = 0, sum = 0
  for (let i = 0; i < x; i++) log += Math.log((n - i) / (i + 1))
  log += x * Math.log(p) + (n - x) * Math.log1p(-p)
  let term = Math.exp(log)
  for (let k = x; k <= n && (term > 1e-18 || k < n * p); k++) { sum += term; term *= ((n - k) / (k + 1)) * (p / (1 - p)) }
  return Math.min(1, sum)
}
/** The range the real rate lies in, with 95% confidence (Wilson). */
export function wilson(x: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 1]
  const p = x / n, d = 1 + (z * z) / n, mid = (p + (z * z) / (2 * n)) / d, half = (z / d) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  return [Math.max(0, mid - half), Math.min(1, mid + half)]
}
/** Inverse of the normal distribution (Acklam), to about nine digits. */
export function quantile(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239], b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572], c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const low = (q: number) => ((((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1))
  if (p < 0.02425) return low(Math.sqrt(-2 * Math.log(p)))
  if (p > 0.97575) return -low(Math.sqrt(-2 * Math.log(1 - p)))
  const q = p - 0.5, r = q * q
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
}
/** Sigma level with the customary shift of 1.5; 3.4 failures in a million is six. */
export const sigma = (rate: number) => Math.max(0, Math.min(6, quantile(1 - Math.min(0.999999, Math.max(rate, 3.4e-6))) + 1.5))

export type Point = { day: string; bad: number; n: number }
export type Drift = { kind: 'jump' | 'shift' | 'trend'; usual: number; now: number; since: string; chance: number }
/**
 * Control chart for a rate: has the process become worse? The limits come from the earlier points.
 * A single bad day must be beyond the 3-sigma limit by the exact binomial, also after allowing for the usual day-to-day spread (Laney).
 */
export function drift(points: Point[]): Drift | null {
  const xs = points.filter((p) => p.n > 0)
  if (xs.length < 12) return null
  const rate = (ps: Point[]) => ps.reduce((s, p) => s + p.bad, 0) / ps.reduce((s, p) => s + p.n, 0), count = (ps: Point[]) => [ps.reduce((s, p) => s + p.bad, 0), ps.reduce((s, p) => s + p.n, 0)] as const
  const last = xs.at(-1)!, base = xs.slice(0, -1), floor = (ps: Point[]) => (count(ps)[0] + 0.5) / (count(ps)[1] + 1), p = floor(base)
  const z = base.map((x) => (x.bad / x.n - p) / Math.sqrt((p * (1 - p)) / x.n)), spread = Math.max(1, z.slice(1).reduce((s, v, i) => s + Math.abs(v - z[i]!), 0) / (z.length - 1) / 1.128)
  const jump = tail(last.bad, last.n, p)
  if (last.bad >= 2 && jump < 0.00135 && (last.bad / last.n - p) / Math.sqrt((p * (1 - p)) / last.n) / spread > 3) return { kind: 'jump', usual: rate(base), now: last.bad / last.n, since: last.day, chance: jump }
  const recent = xs.slice(-8), before = xs.slice(0, -8)
  if (before.length >= 8) {
    const q = floor(before), [bad, n] = count(recent), chance = tail(bad, n, q)
    if (recent.every((x) => x.bad / x.n > q) && bad >= 8 && chance < 0.00135) return { kind: 'shift', usual: rate(before), now: bad / n, since: recent[0]!.day, chance }
  }
  const six = xs.slice(-7), old = xs.slice(0, -7)
  if (old.length >= 5 && six.every((x, i) => !i || x.bad / x.n > six[i - 1]!.bad / six[i - 1]!.n)) {
    const [bad, n] = count(six.slice(-3)), chance = tail(bad, n, floor(old))
    if (bad >= 4 && chance < 0.01) return { kind: 'trend', usual: rate(old), now: last.bad / last.n, since: six[0]!.day, chance }
  }
  return null
}
