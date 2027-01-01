import '@fontsource/ibm-plex-sans-arabic/400.css'
import '@fontsource/ibm-plex-sans-arabic/500.css'
import '@fontsource/ibm-plex-sans-arabic/600.css'
import './style.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes, useParams } from 'react-router'
import { ApiError, UserContext, lang, queryClient, t, useApi, useCan, type User } from './lib.tsx'
import { Invoice, Journal, Mrp, Order, Payments, Payroll, Production, Settings, Users } from './pages/documents.tsx'
import { Dashboard, Integrity, Periods, REPORTS, ReportPage } from './pages/reports.tsx'
import { Allocation, Analysis, Distribution, Lot, Planning, Requisition, Scan, Transfer, Wave } from './pages/supply.tsx'
import { Companies, Currency, Emails } from './pages/platform.tsx'
import { PosSession, Till } from './pages/pos.tsx'
import { LandedCosts, Rfq } from './pages/sourcing.tsx'
import { Bank, Eos, Fx } from './pages/treasury.tsx'
import { Rates } from './pages/rates.tsx'
import { Certificate, Readiness } from './pages/iso.tsx'
import { Performance as PerformanceReport, Processes } from './pages/performance.tsx'
import { RootCause } from './pages/rca.tsx'
import { BinStock, Inspection, Putaway, Shipment } from './pages/warehouse.tsx'
import { Advisor, CashForecast } from './pages/insights.tsx'
import { Import } from './pages/import.tsx'
import { Me, Zakat } from './pages/personal.tsx'
import { ReportBuilder } from './pages/report-builder.tsx'
import { Claim, Ticket, WorkOrder } from './pages/service.tsx'
import { resources } from './resources.tsx'
import { MaterialDoc, Migo } from './pages/migo.tsx'
import { Labels, OutputLog, Outputs, PrintSettings } from './pages/outputs.tsx'
import { Picking, Reservation } from './pages/reservations.tsx'
import { BillFiles } from './pages/shipfile.tsx'
import { Cockpit, Crates, DayTotal, EndOfDay, LoadPlan, Performance, Requests, ShipReport, ShippingBill, Transport, VanWarehouse } from './pages/shipping.tsx'
import { Computers, Devices, LinkPage } from './pages/devices.tsx'
import { Delivery } from './pages/delivery.tsx'
import { Codes, EasyAccess, Frame, Initial, Logon, Profile } from './shell.tsx'
import { Alert, Loading, ResourcePage } from './ui.tsx'

document.documentElement.lang = lang
document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'

const Dept = () => <PerformanceReport dept={useParams().dept!} />
function Shell({ user }: { user: User }) {
  const can = useCan()
  return (
    <Frame user={user}>
        <Routes>
          <Route path="/" element={<EasyAccess />} /><Route path="/dashboard" element={<Dashboard />} /><Route path="/tx" element={<Initial />} /><Route path="/codes" element={<Codes />} /><Route path="/devices" element={<Devices />} /><Route path="/devices/computers" element={<Computers />} /><Route path="/profile" element={<Profile />} />
          {Object.entries(resources).map(([k, r]) => <Route key={k} path={`/${k}`} element={<ResourcePage key={k} k={k} r={r} can={can} />} />)}
          {Object.keys(REPORTS).map((k) => <Route key={k} path={`/reports/${k}`} element={<ReportPage key={k} id={k} />} />)}
          <Route path="/sales/orders/:id" element={<Order side="sale" />} /><Route path="/purchases/orders/:id" element={<Order side="purchase" />} />
          <Route path="/sales/invoices/:id" element={<Invoice side="sale" />} /><Route path="/purchases/invoices/:id" element={<Invoice side="purchase" />} />
          <Route path="/journal/:id" element={<Journal />} /><Route path="/payroll/:id" element={<Payroll />} /><Route path="/production/:id" element={<Production />} />
          <Route path="/requisitions/:id" element={<Requisition />} /><Route path="/transfers/:id" element={<Transfer />} /><Route path="/waves/:id" element={<Wave />} /><Route path="/lots/:id" element={<Lot />} />
          <Route path="/planning" element={<Planning />} /><Route path="/allocation" element={<Allocation />} /><Route path="/distribution" element={<Distribution />} /><Route path="/scan" element={<Scan />} /><Route path="/analysis/suppliers" element={<Analysis id="suppliers" />} /><Route path="/analysis/abc" element={<Analysis id="abc" />} />
          <Route path="/rfqs/:id" element={<Rfq />} /><Route path="/landed-costs" element={<LandedCosts />} /><Route path="/putaway" element={<Putaway />} /><Route path="/bin-stock" element={<BinStock />} /><Route path="/deliveries/:id" element={<Delivery />} /><Route path="/shipments/:id" element={<Shipment />} /><Route path="/quality/inspections/:id" element={<Inspection />} />
          <Route path="/pos" element={<Till />} /><Route path="/pos/sessions/:id" element={<PosSession />} /><Route path="/bank" element={<Bank />} /><Route path="/fx" element={<Fx />} /><Route path="/rates" element={<Rates />} /><Route path="/eos" element={<Eos />} /><Route path="/companies" element={<Companies />} /><Route path="/emails" element={<Emails />} />
          <Route path="/payments" element={<Payments />} /><Route path="/mrp" element={<Mrp />} /><Route path="/integrity" element={<Integrity />} /><Route path="/periods" element={<Periods />} /><Route path="/users" element={<Users />} /><Route path="/settings" element={<Settings />} />
          <Route path="/me" element={<Me />} /><Route path="/me/zakat" element={<Zakat />} /><Route path="/import" element={<Import />} /><Route path="/certificates/:id" element={<Certificate />} /><Route path="/iso" element={<Readiness />} /><Route path="/performance" element={<PerformanceReport dept="company" />} /><Route path="/performance/:dept" element={<Dept />} /><Route path="/process-analysis" element={<Processes />} /><Route path="/rca" element={<RootCause />} /><Route path="/advisor" element={<Advisor />} /><Route path="/cash-forecast" element={<CashForecast />} /><Route path="/report-builder" element={<ReportBuilder />} />
          <Route path="/work-orders/:id" element={<WorkOrder />} /><Route path="/tickets/:id" element={<Ticket />} /><Route path="/claims/:id" element={<Claim />} />
          <Route path="/migo" element={<Migo />} /><Route path="/material-docs/:source/:id" element={<MaterialDoc />} /><Route path="/reservations/:id" element={<Reservation />} /><Route path="/picking" element={<Picking />} />
          <Route path="/shipping/:id" element={<ShippingBill />} /><Route path="/shipping/return" element={<EndOfDay />} /><Route path="/shipping/cockpit" element={<Cockpit />} /><Route path="/shipping/transport" element={<Transport />} /><Route path="/shipping/warehouse" element={<VanWarehouse />} /><Route path="/shipping/requests" element={<Requests />} /><Route path="/shipping/import" element={<BillFiles />} /><Route path="/shipping/report" element={<ShipReport />} /><Route path="/shipping/day" element={<DayTotal />} /><Route path="/shipping/plan" element={<LoadPlan />} /><Route path="/shipping/crates" element={<Crates />} /><Route path="/shipping/performance" element={<Performance />} />
          <Route path="/currency" element={<Currency />} /><Route path="/outputs" element={<Outputs />} /><Route path="/output-log" element={<OutputLog />} /><Route path="/print-settings" element={<PrintSettings />} /><Route path="/labels" element={<Labels />} />
          <Route path="*" element={<p>{t(['الصفحة غير موجودة', 'Page not found'])}</p>} />
        </Routes>
    </Frame>
  )
}

function App() {
  const { data, error } = useApi<User>('/auth/me')
  if (error && (error as ApiError).status === 401) return <Logon />
  if (error) return <div className="p-6"><Alert error={error} /></div>
  return data ? <UserContext value={data}><Shell user={data} /></UserContext> : <Loading />
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={queryClient}><BrowserRouter>{location.pathname === '/link' ? <LinkPage /> : <App />}</BrowserRouter></QueryClientProvider>)
