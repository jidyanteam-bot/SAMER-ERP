import '@fontsource/ibm-plex-sans-arabic/400.css'
import '@fontsource/ibm-plex-sans-arabic/500.css'
import '@fontsource/ibm-plex-sans-arabic/600.css'
import './style.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { Boxes, Building2, Factory, Handshake, Languages, LayoutDashboard, LogOut, Menu, Store, Settings as Cog, ShoppingBag, ShoppingCart, Truck, Users as People, Wallet, Wrench, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, NavLink, Route, Routes, useLocation } from 'react-router'
import { ApiError, UserContext, android, api, lang, nameOf, queryClient, setLang, t, useApi, useCan, type Label, type User } from './lib.tsx'
import { Invoice, Journal, Mrp, Order, Payments, Payroll, Production, Settings, Users } from './pages/documents.tsx'
import { Dashboard, Integrity, Periods, REPORTS, ReportPage } from './pages/reports.tsx'
import { Allocation, Analysis, Distribution, Lot, Planning, Requisition, Scan, Transfer, Wave } from './pages/supply.tsx'
import { Bell, Companies, Emails } from './pages/platform.tsx'
import { PosSession, Till } from './pages/pos.tsx'
import { LandedCosts, Rfq } from './pages/sourcing.tsx'
import { Bank, Eos, Fx } from './pages/treasury.tsx'
import { BinStock, Inspection, Putaway, Shipment } from './pages/warehouse.tsx'
import { resources } from './resources.tsx'
import { Alert, Loading, ResourcePage } from './ui.tsx'

document.documentElement.lang = lang
document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'

type Item = [path: string, perm: string, label?: Label]
const NAV: [Label, LucideIcon, Item[]][] = [
  [['المبيعات', 'Sales'], ShoppingBag, [['sales/orders', 'sales:read'], ['sales/invoices', 'sales:read'], ['customers', 'partners:read'], ['price-lists', 'sales:read']]],
  [['نقطة البيع', 'Point of sale'], Store, [['pos', 'sales:write', ['شاشة البيع', 'Till']], ['pos/sessions', 'sales:read'], ['pos/registers', 'sales:read']]],
  [['علاقات العملاء', 'CRM'], Handshake, [['opportunities', 'crm:read']]],
  [['المشتريات', 'Purchasing'], ShoppingCart, [['requisitions', 'purchase:read'], ['rfqs', 'purchase:read'], ['contracts', 'purchase:read'], ['purchases/orders', 'purchase:read'], ['purchases/invoices', 'purchase:read'], ['suppliers', 'partners:read'], ['landed-costs', 'inventory:read', ['تكاليف الاستيراد والشحن', 'Landed costs']], ['analysis/suppliers', 'purchase:read', ['تقييم الموردين', 'Supplier scorecard']]]],
  [['المخزون', 'Inventory'], Boxes, [['products', 'inventory:read'], ['stock', 'inventory:read'], ['moves', 'inventory:read'], ['stock-docs', 'inventory:read'], ['lots', 'inventory:read'], ['quality/inspections', 'inventory:read'], ['quality/plans', 'inventory:read'], ['kd', 'inventory:read'], ['barcodes', 'inventory:read'], ['site-products', 'inventory:read'], ['analysis/abc', 'inventory:read', ['تصنيف ABC / XYZ', 'ABC / XYZ analysis']]]],
  [['سلسلة الإمداد', 'Supply chain'], Truck, [['planning', 'inventory:read', ['تخطيط التجديد', 'Replenishment planning']], ['transfers', 'inventory:read'], ['allocation', 'inventory:read', ['تخصيص المخزون', 'Stock allocation']], ['waves', 'inventory:read'], ['distribution', 'inventory:read', ['توزيع على الفروع', 'Store distribution']], ['putaway', 'inventory:read', ['الترفيف', 'Put-away']], ['bins', 'inventory:read'], ['bin-stock', 'inventory:read', ['محتويات الرفوف', 'Bin contents']], ['shipments', 'inventory:read'], ['carriers', 'inventory:read'], ['scan', 'inventory:read', ['إدخال بالباركود', 'Barcode entry']], ['warehouses', 'inventory:read']]],
  [['التصنيع', 'Manufacturing'], Factory, [['production', 'manufacturing:read'], ['mrp', 'manufacturing:read', ['تخطيط الاحتياجات', 'Planning (MRP)']], ['boms', 'manufacturing:read'], ['work-centers', 'manufacturing:read']]],
  [['المالية', 'Finance'], Wallet, [['journal', 'finance:read'], ['payments', 'finance:read', ['المقبوضات والمدفوعات', 'Receipts and payments']], ['bank', 'finance:read', ['التسوية البنكية', 'Bank reconciliation']], ['fx', 'finance:read', ['تقييم العملات', 'Currency revaluation']], ['einvoices', 'finance:read'], ['accounts', 'finance:read'], ['cost-centers', 'finance:read'], ['budgets', 'finance:read'], ['periods', 'finance:read', ['الفترات المالية', 'Fiscal periods']], ['integrity', 'finance:read', ['مطابقة الإدارات', 'Reconciliation']], ...Object.entries(REPORTS).map(([k, r]): Item => [`reports/${k}`, 'finance:read', r.title]), ['currencies', 'finance:read'], ['taxes', 'finance:read']]],
  [['الأصول الثابتة', 'Fixed assets'], Building2, [['assets', 'assets:read']]],
  [['الموارد البشرية', 'HR'], People, [['employees', 'hr:read'], ['attendance', 'hr:read'], ['leaves', 'hr:read'], ['payroll', 'hr:read'], ['eos', 'hr:read', ['نهاية الخدمة', 'End of service']], ['departments', 'hr:read']]],
  [['المشاريع', 'Projects'], Wrench, [['projects', 'projects:read'], ['tasks', 'projects:read'], ['timesheets', 'projects:read']]],
  [['الإدارة', 'Administration'], Cog, [['users', 'admin:read', ['المستخدمون والصلاحيات', 'Users and roles']], ['settings', 'admin:read', ['الإعدادات', 'Settings']], ['companies', 'admin:read', ['الشركات', 'Companies']], ['emails', 'admin:read', ['البريد الصادر', 'Outgoing mail']], ['audit', 'admin:read']]],
]

function Login() {
  const [error, setError] = useState<unknown>(), [busy, setBusy] = useState(false)
  return (
    <main className="min-h-dvh grid place-items-center p-4">
      <form className="card p-6 w-full max-w-sm space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(undefined)
        const f = new FormData(e.currentTarget)
        try { await api('/auth/login', 'POST', { email: f.get('email'), password: f.get('password') }); queryClient.clear(); await queryClient.invalidateQueries(); location.reload() } catch (x) { setError(x) } finally { setBusy(false) }
      }}>
        <div className="flex items-center gap-3"><img src="/icon.svg" alt="" className="size-10" /><h1 className="text-xl font-semibold">{t(['SS ERP', 'SS ERP'])}</h1></div>
        <label className="block"><span className="text-mute">{t(['البريد الإلكتروني', 'E-mail'])}</span><input name="email" type="email" dir="ltr" required autoFocus autoComplete="username" className="field mt-1" /></label>
        <label className="block"><span className="text-mute">{t(['كلمة المرور', 'Password'])}</span><input name="password" type="password" dir="ltr" required autoComplete="current-password" className="field mt-1" /></label>
        <Alert error={error} />
        <button className="btn btn-main w-full justify-center" disabled={busy}>{t(['دخول', 'Sign in'])}</button>
        <button type="button" className="text-brand" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</button>
        {android && <button type="button" className="text-brand ms-6" onClick={() => android!.changeServer()}>{t(['تغيير الخادم', 'Change server'])}</button>}
      </form>
    </main>
  )
}

function useWide() {
  const q = '(min-width: 64rem)', [wide, set] = useState(() => matchMedia(q).matches)
  useEffect(() => { const m = matchMedia(q), f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  return wide
}
function Shell({ user }: { user: User }) {
  const can = useCan(), [open, setOpen] = useState(false), loc = useLocation(), wide = useWide()
  useEffect(() => { setOpen(false); scrollTo(0, 0) }, [loc.pathname])
  const link = ({ isActive }: { isActive: boolean }) => `block rounded-md px-3 py-1.5 ${isActive ? 'bg-white/15 text-white font-medium' : 'hover:bg-white/8'}`
  return (
    <div className="min-h-dvh lg:flex print:block">
      <header className="no-print lg:hidden sticky top-0 z-30 flex items-center gap-3 bg-side text-white px-4 h-13"><button aria-label={t(['القائمة', 'Menu'])} aria-expanded={open} onClick={() => setOpen(!open)}><Menu /></button><span className="font-semibold me-auto">{t(['SS ERP', 'SS ERP'])}</span>{!wide && <Bell />}</header>
      <nav aria-label={t(['القائمة الرئيسية', 'Main menu'])} className={`no-print ${open ? 'flex' : 'hidden'} lg:flex flex-col fixed lg:sticky top-13 lg:top-0 z-30 w-full lg:w-60 shrink-0 h-[calc(100dvh-3.25rem)] lg:h-dvh overflow-y-auto bg-side text-side-ink p-3`}>
        <div className="hidden lg:flex items-center gap-2.5 px-2 pt-1 pb-4 text-white"><img src="/icon.svg" alt="" className="size-8" /><span className="text-base font-semibold me-auto">{t(['SS ERP', 'SS ERP'])}</span>{wide && <Bell />}</div>
        {user.companies.length > 1 && <select className="field mb-2 shrink-0" aria-label={t(['الشركة', 'Company'])} value={user.company_id} onChange={(e) => void api('/auth/company', 'POST', { id: Number(e.target.value) }).then(() => location.assign('/'))}>{user.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
        <NavLink to="/" end className={link}><span className="flex items-center gap-2"><LayoutDashboard size={17} />{t(['لوحة المتابعة', 'Dashboard'])}</span></NavLink>
        {NAV.map(([label, Icon, items]) => {
          const seen = items.filter(([, p]) => can(p))
          const here = seen.some(([p]) => loc.pathname === `/${p}` || loc.pathname.startsWith(`/${p}/`))
          return seen.length > 0 && <details key={`${label[1]}${here}`} open={here}><summary className="flex items-center gap-2 px-3 py-2 rounded-md cursor-pointer hover:bg-white/8 list-none"><Icon size={17} />{t(label)}</summary><div className="ps-6 pb-1 space-y-0.5">{seen.map(([p, , l]) => <NavLink key={p} to={`/${p}`} end={p === 'pos'} className={link}>{t(l ?? resources[p]!.title)}</NavLink>)}</div></details>
        })}
        <div className="mt-auto pt-4 px-3 space-y-2"><div><div className="text-white">{user.name}</div><div className="text-xs">{nameOf(user, 'role')}</div></div>
          <div className="flex gap-4"><button className="inline-flex items-center gap-1.5 hover:text-white" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}><Languages size={16} />{lang === 'ar' ? 'English' : 'العربية'}</button><button className="inline-flex items-center gap-1.5 hover:text-white" onClick={() => void api('/auth/logout', 'POST').finally(() => location.assign('/'))}><LogOut size={16} />{t(['خروج', 'Sign out'])}</button></div></div>
      </nav>
      <main className="grow min-w-0 p-4 lg:p-6 max-w-[1500px]">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          {Object.entries(resources).map(([k, r]) => <Route key={k} path={`/${k}`} element={<ResourcePage key={k} r={r} can={can} />} />)}
          {Object.keys(REPORTS).map((k) => <Route key={k} path={`/reports/${k}`} element={<ReportPage key={k} id={k} />} />)}
          <Route path="/sales/orders/:id" element={<Order side="sale" />} /><Route path="/purchases/orders/:id" element={<Order side="purchase" />} />
          <Route path="/sales/invoices/:id" element={<Invoice side="sale" />} /><Route path="/purchases/invoices/:id" element={<Invoice side="purchase" />} />
          <Route path="/journal/:id" element={<Journal />} /><Route path="/payroll/:id" element={<Payroll />} /><Route path="/production/:id" element={<Production />} />
          <Route path="/requisitions/:id" element={<Requisition />} /><Route path="/transfers/:id" element={<Transfer />} /><Route path="/waves/:id" element={<Wave />} /><Route path="/lots/:id" element={<Lot />} />
          <Route path="/planning" element={<Planning />} /><Route path="/allocation" element={<Allocation />} /><Route path="/distribution" element={<Distribution />} /><Route path="/scan" element={<Scan />} /><Route path="/analysis/suppliers" element={<Analysis id="suppliers" />} /><Route path="/analysis/abc" element={<Analysis id="abc" />} />
          <Route path="/rfqs/:id" element={<Rfq />} /><Route path="/landed-costs" element={<LandedCosts />} /><Route path="/putaway" element={<Putaway />} /><Route path="/bin-stock" element={<BinStock />} /><Route path="/shipments/:id" element={<Shipment />} /><Route path="/quality/inspections/:id" element={<Inspection />} />
          <Route path="/pos" element={<Till />} /><Route path="/pos/sessions/:id" element={<PosSession />} /><Route path="/bank" element={<Bank />} /><Route path="/fx" element={<Fx />} /><Route path="/eos" element={<Eos />} /><Route path="/companies" element={<Companies />} /><Route path="/emails" element={<Emails />} />
          <Route path="/payments" element={<Payments />} /><Route path="/mrp" element={<Mrp />} /><Route path="/integrity" element={<Integrity />} /><Route path="/periods" element={<Periods />} /><Route path="/users" element={<Users />} /><Route path="/settings" element={<Settings />} />
          <Route path="*" element={<p>{t(['الصفحة غير موجودة', 'Page not found'])}</p>} />
        </Routes>
      </main>
    </div>
  )
}

function App() {
  const { data, error } = useApi<User>('/auth/me')
  if (error && (error as ApiError).status === 401) return <Login />
  if (error) return <div className="p-6"><Alert error={error} /></div>
  return data ? <UserContext value={data}><Shell user={data} /></UserContext> : <Loading />
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><BrowserRouter><App /></BrowserRouter></QueryClientProvider>)
