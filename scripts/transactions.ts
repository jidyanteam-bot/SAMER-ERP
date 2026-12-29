/** Prints docs/TRANSACTIONS.md from the code table: node scripts/transactions.ts > docs/TRANSACTIONS.md */
import { ALL, MENU } from '../apps/web/src/tx.ts'

export const page = () => `<div dir="rtl">

# أكواد العمليات

${ALL.length} كوداً، منها ما يماثل أكواد SAP المعروفة، وما يبدأ بـ Z خاص بـ SAMER ERP. هذا الملف مولّد من \`apps/web/src/tx.ts\`.

اكتب الكود في حقل الأوامر أعلى الشاشة: \`VA01\`، أو \`VA03 SO-2026-00001\` لفتح مستند مباشرة، أو \`/oVA01\` لنافذة جديدة، و\`/n\` للقائمة الرئيسية، و\`/nex\` للخروج.

${MENU.map(([m, folders]) => `## ${m[0]}\n\n${folders.map(([f, list]) => `### ${f[0]}\n\n| الكود | العملية | Transaction |\n|---|---|---|\n${list.map((x) => `| \`${x.code}\` | ${x.title[0]} | ${x.title[1]} |`).join('\n')}`).join('\n\n')}`).join('\n\n')}

</div>
`
if (import.meta.main ?? process.argv[1]?.endsWith('transactions.ts')) process.stdout.write(page())
