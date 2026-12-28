/** Amounts in words, as vouchers and invoices carry them. */
const ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر']
const TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'], HUNDREDS = ['', 'مئة', 'مئتان', 'ثلاثمئة', 'أربعمئة', 'خمسمئة', 'ستمئة', 'سبعمئة', 'ثمانمئة', 'تسعمئة']
const SCALE: [one: string, two: string, few: string, many: string][] = [['', '', '', ''], ['ألف', 'ألفان', 'آلاف', 'ألفاً'], ['مليون', 'مليونان', 'ملايين', 'مليوناً'], ['مليار', 'ملياران', 'مليارات', 'ملياراً'], ['تريليون', 'تريليونان', 'تريليونات', 'تريليوناً']]
const upTo99 = (n: number) => (n < 20 ? ONES[n]! : [ONES[n % 10], TENS[Math.floor(n / 10)]].filter(Boolean).join(' و'))
const upTo999 = (n: number) => [HUNDREDS[Math.floor(n / 100)], upTo99(n % 100)].filter(Boolean).join(' و')
const group = (n: number, s: number): string => {
  if (!s) return upTo999(n)
  const [one, two, few, many] = SCALE[s]!, rest = n % 100, h = Math.floor(n / 100)
  if (n === 1) return one
  if (n === 2) return two
  if (h && rest < 3) return [`${h === 2 ? 'مئتا' : HUNDREDS[h]} ${one}`, rest === 1 ? one : rest === 2 ? two : ''].filter(Boolean).join(' و')
  return `${upTo999(n)} ${rest <= 10 ? few : many}`
}
const groups = (n: number) => { const g: number[] = []; for (; n > 0; n = Math.floor(n / 1000)) g.push(n % 1000); return g }
export const arabic = (n: number) => groups(n).map((g, i) => (g ? group(g, i) : '')).reverse().filter(Boolean).join(' و') || 'صفر'
const EN = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'], EN10 = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const small = (n: number) => (n < 20 ? EN[n]! : [EN10[Math.floor(n / 10)], EN[n % 10]].filter(Boolean).join('-'))
const part = (n: number) => [n >= 100 && `${EN[Math.floor(n / 100)]} hundred`, small(n % 100)].filter(Boolean).join(' and ')
export const english = (n: number) => groups(n).map((g, i) => (g ? `${part(g)}${['', ' thousand', ' million', ' billion', ' trillion'][i]}` : '')).reverse().filter(Boolean).join(' ') || 'zero'

const CURRENCY: Record<string, [string, string]> = { SAR: ['ريال سعودي', 'Saudi riyals'], AED: ['درهم إماراتي', 'UAE dirhams'], EGP: ['جنيه مصري', 'Egyptian pounds'], KWD: ['دينار كويتي', 'Kuwaiti dinars'], QAR: ['ريال قطري', 'Qatari riyals'], BHD: ['دينار بحريني', 'Bahraini dinars'], OMR: ['ريال عماني', 'Omani rials'], JOD: ['دينار أردني', 'Jordanian dinars'], SDG: ['جنيه سوداني', 'Sudanese pounds'], YER: ['ريال يمني', 'Yemeni rials'], IQD: ['دينار عراقي', 'Iraqi dinars'], MAD: ['درهم مغربي', 'Moroccan dirhams'], USD: ['دولار أمريكي', 'US dollars'], EUR: ['يورو', 'euros'], GBP: ['جنيه إسترليني', 'pounds sterling'] }
export function inWords(amount: unknown, currency: string, lang: 'ar' | 'en'): string {
  const [whole = '0', cents = ''] = Math.abs(Number(amount)).toFixed(2).split('.'), n = Number(whole), name = CURRENCY[currency]?.[lang === 'ar' ? 0 : 1] ?? currency
  if (!Number.isSafeInteger(n) || n >= 1e15) return ''
  // before the counted noun the last word loses its ending: ألفا ريال، أحد عشر ألف ريال
  if (lang === 'ar') return `فقط ${n === 1 ? `${name} واحد` : `${arabic(n).replace(/(ألف|مليون|مليار|تريليون)(ان|اً)$/, (_, w, e) => (e === 'ان' ? `${w}ا` : w))} ${name}`}${cents !== '00' ? ` و${cents}/100` : ''} لا غير`
  const s = english(n)
  return `${s[0]!.toUpperCase()}${s.slice(1)} ${n === 1 ? name.replace(/s( |$)/, '$1') : name}${cents !== '00' ? ` and ${cents}/100` : ''} only`
}
