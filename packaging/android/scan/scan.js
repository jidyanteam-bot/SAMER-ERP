// Reads the QR code of a computer, with the camera or from a picture, and hands the text to the app.
const ar = new URLSearchParams(location.search).get('ar') === '1', tr = (a, e) => (ar ? a : e), $ = (id) => document.getElementById(id)
document.documentElement.dir = ar ? 'rtl' : 'ltr'; document.documentElement.lang = ar ? 'ar' : 'en'
$('h').textContent = tr('امسح رمز الربط', 'Scan the link code'); $('p').textContent = tr('يظهر على الكمبيوتر في: ربط الأجهزة (ZLINK)', 'On the computer, under: Linked devices (ZLINK)')
$('img').textContent = tr('اختيار صورة أو ملف للرمز', 'Choose a picture or file of the code'); $('paste').textContent = tr('لصق رابط الربط', 'Paste a link'); $('back').textContent = tr('رجوع', 'Back')
ZXingWASM.prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? 'reader.wasm' : prefix + path) } })
const read = async (img) => (await ZXingWASM.readBarcodes(img, { formats: ['QRCode'], textMode: 'Plain', maxNumberOfSymbols: 4 })).filter((x) => x.isValid).map((x) => x.text)
let done = false
/** True when the app knew the code; it then closes this screen. */
const use = (texts) => { for (const x of texts) if (!done && SamerScan.code(x)) { done = true; navigator.vibrate?.(60); return true } return false }
const say = (m) => { $('say').textContent = m }
$('img').onclick = () => $('f').click(); $('back').onclick = () => SamerScan.back(); $('paste').onclick = () => SamerScan.paste()
$('f').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return
  say(tr('جارٍ القراءة…', 'Reading…'))
  try { const text = f.size < 8192 && !f.type.startsWith('image/') ? [await f.text()] : await read(f); if (!use(text)) say(tr('لا يوجد رمز ربط في هذا الملف', 'There is no link code in this file')) } catch { say(tr('تعذرت قراءة الملف', 'The file could not be read')) }
}
;(async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } }), v = $('v'), c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true })
    v.srcObject = s; await v.play(); let other = 0
    while (!done) {
      if (v.videoWidth) { c.width = v.videoWidth; c.height = v.videoHeight; x.drawImage(v, 0, 0); const t = await read(x.getImageData(0, 0, c.width, c.height)); if (t.length && !use(t)) { say(tr('هذا رمز آخر، وليس رمز ربط من SAMER ERP', 'This is another code, not a SAMER ERP link code')); other = Date.now() } else if (other && Date.now() - other > 2500) { say(''); other = 0 } }
      await new Promise((r) => setTimeout(r, 120))
    }
    s.getTracks().forEach((t) => t.stop())
  } catch { say(tr('الكاميرا غير متاحة. اختر صورة للرمز أو الصق الرابط.', 'The camera is not available. Choose a picture of the code or paste the link.')) }
})()
