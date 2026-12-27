/**
 * Transaction codes: every operation of the system, with the code that starts it.
 * Codes follow the ones SAP users already know; operations without a counterpart start with Z.
 * This file holds data only, so the tests and the documentation read it without a browser.
 */
type L = [ar: string, en: string]
/** go: open a screen · new/edit/show: a record's form or document · act: choose a document, then start one of its buttons · do: open a screen and start one of its buttons */
export type Mode = 'go' | 'new' | 'edit' | 'show' | 'act' | 'do'
export type Tx = { code: string; path: string; mode: Mode; perm: string; title: L; press?: string; preset?: Record<string, string>; init?: Record<string, unknown> }
type Opt = Pick<Tx, 'press' | 'preset' | 'init'>
const x = (code: string, mode: Mode, path: string, perm: string, ar: string, en: string, opt: Opt = {}): Tx => ({ code, mode, path, perm, title: [ar, en], ...opt })
const act = (code: string, path: string, perm: string, press: string, ar: string, en: string, status?: string): Tx => x(code, 'act', path, perm, ar, en, { press, ...(status && { preset: { status } }) })
/** Create, change, display and list of one kind of master record. */
const master = (path: string, read: string, write: string, ar: string, en: string, codes: [add: string, edit: string, show: string, list: string], many: L): Tx[] => [
  x(codes[0], 'new', path, write, `إنشاء ${ar}`, `Create ${en}`), x(codes[1], 'edit', path, write, `تغيير ${ar}`, `Change ${en}`), x(codes[2], 'show', path, read, `عرض ${ar}`, `Display ${en}`), x(codes[3], 'go', path, read, `قائمة ${many[0]}`, `List of ${many[1]}`)]

const SR = 'sales:read', SW = 'sales:write', SA = 'sales:approve', BR = 'purchase:read', BW = 'purchase:write', BA = 'purchase:approve', IR = 'inventory:read', IW = 'inventory:write', IA = 'inventory:approve'
const FR = 'finance:read', FW = 'finance:write', FA = 'finance:approve', MR = 'manufacturing:read', MW = 'manufacturing:write', HR = 'hr:read', HW = 'hr:write', HA = 'hr:approve', PR = 'projects:read', PW = 'projects:write', PA = 'projects:approve', AR = 'admin:read', AW = 'admin:write'
const SO = 'sales/orders', PO = 'purchases/orders', RQ = 'requisitions', ST = 'transfers'

export const MENU: [L, [L, Tx[]][]][] = [
  [['المبيعات والتوزيع (SD)', 'Sales and distribution (SD)'], [
    [['أوامر البيع', 'Sales orders'], [
      x('VA01', 'new', SO, SW, 'إنشاء أمر بيع', 'Create sales order'), x('VA02', 'act', SO, SW, 'تغيير أمر بيع', 'Change sales order', { press: 'Edit', preset: { status: 'draft' } }), x('VA03', 'show', SO, SR, 'عرض أمر بيع', 'Display sales order'), x('VA05', 'go', SO, SR, 'قائمة أوامر البيع', 'List of sales orders'),
      act('ZVA1', SO, SW, 'Confirm', 'تأكيد أمر بيع', 'Confirm sales order', 'draft'), act('VKM3', SO, SA, 'Approve', 'اعتماد أمر بيع (حد الائتمان)', 'Release sales order (credit)', 'pending'), act('CO06', SO, IW, 'Allocate stock', 'تخصيص المخزون لأمر بيع', 'Allocate stock to a sales order', 'confirmed'), act('ZVA2', SO, IW, 'Release stock', 'تحرير مخزون أمر بيع', 'Release stock of a sales order', 'confirmed'), act('ZVA9', SO, SW, 'Cancel', 'إلغاء أمر بيع', 'Cancel sales order'),
      x('WE19', 'do', SO, SW, 'استيراد أوامر عميل EDI', 'Import customer orders (EDI)', { press: 'Import EDI' })]],
    [['التسليم والشحن', 'Delivery and shipping'], [
      act('VL01N', SO, IW, 'Deliver', 'إنشاء تسليم لأمر بيع', 'Create delivery for a sales order', 'confirmed'), x('VL03N', 'show', 'shipments', IR, 'عرض تسليم أو استلام', 'Display delivery or receipt'), x('VL06O', 'go', 'shipments', IR, 'قائمة التسليم والشحن', 'List of deliveries'), x('VT01N', 'act', 'shipments', IW, 'تسليم شحنة لناقل', 'Hand a delivery to a carrier', { press: 'Hand to carrier', preset: { kind: 'delivery' } }),
      ...master('carriers', IR, IW, 'شركة شحن', 'carrier', ['ZCAR1', 'ZCAR2', 'ZCAR3', 'ZCAR'], ['شركات الشحن', 'carriers'])]],
    [['الفوترة', 'Billing'], [
      act('VF01', SO, SW, 'Invoice', 'إصدار فاتورة لأمر بيع', 'Bill a sales order'), x('FB70', 'new', 'sales/invoices', SW, 'إدخال فاتورة عميل مباشرة', 'Enter a direct customer invoice'), x('VF03', 'show', 'sales/invoices', SR, 'عرض فاتورة عميل', 'Display customer invoice'), x('VF05', 'go', 'sales/invoices', SR, 'قائمة فواتير العملاء', 'List of customer invoices'),
      act('ZRE1', 'sales/invoices', `${SW}&${IW}`, 'Return', 'مرتجع مبيعات وإشعار دائن', 'Sales return and credit note'), act('VF31', 'sales/invoices', SW, 'E-mail', 'إرسال فاتورة بالبريد', 'Send invoice by e-mail'), x('EDOC_COCKPIT', 'go', 'einvoices', FR, 'الفواتير الإلكترونية', 'E-invoices')]],
    [['العملاء والأسعار', 'Customers and prices'], [
      ...master('customers', 'partners:read', 'partners:write', 'عميل', 'customer', ['XD01', 'XD02', 'XD03', 'VCUST'], ['العملاء', 'customers']), ...master('price-lists', SR, SA, 'قائمة أسعار', 'price list', ['VK11', 'VK12', 'VK13', 'V/LD'], ['قوائم الأسعار', 'price lists'])]],
    [['نقطة البيع', 'Point of sale'], [
      x('ZPOS', 'go', 'pos', SW, 'شاشة البيع', 'Till'), x('ZPOS5', 'go', 'pos/sessions', SR, 'قائمة ورديات الكاشير', 'List of cashier sessions'), x('ZPOS6', 'show', 'pos/sessions', SR, 'عرض وردية كاشير', 'Display cashier session'), x('ZPOS7', 'do', 'pos', SW, 'مرتجع نقطة البيع', 'Till refund', { press: 'Refund' }), x('ZPOS8', 'do', 'pos', SW, 'إيداع أو سحب نقدي', 'Cash in or out', { press: 'Cash in / out' }), x('ZPOS9', 'do', 'pos', SW, 'إغلاق الوردية', 'Close the session', { press: 'Close session' }),
      ...master('pos/registers', SR, SA, 'نقطة بيع', 'register', ['ZPOS1', 'ZPOS2', 'ZPOS3', 'ZPOS4'], ['نقاط البيع', 'registers'])]],
    [['علاقات العملاء (CRM)', 'CRM'], [
      ...master('opportunities', 'crm:read', 'crm:write', 'فرصة بيعية', 'opportunity', ['VC01N', 'VC02N', 'VC03N', 'VC05'], ['الفرص البيعية', 'opportunities']), act('ZVC1', 'opportunities', 'crm:write', 'Convert to order', 'تحويل فرصة إلى أمر بيع', 'Convert opportunity to order')]],
  ]],
  [['إدارة المواد والمشتريات (MM)', 'Materials management (MM)'], [
    [['طلبات الشراء (PR)', 'Purchase requisitions (PR)'], [
      x('ME51N', 'new', RQ, `${BW}|${IW}`, 'إنشاء طلب شراء', 'Create requisition'), act('ME52N', RQ, `${BW}|${IW}`, 'Edit', 'تغيير طلب شراء', 'Change requisition', 'draft'), x('ME53N', 'show', RQ, BR, 'عرض طلب شراء', 'Display requisition'), x('ME5A', 'go', RQ, BR, 'قائمة طلبات الشراء', 'List of requisitions'),
      act('ZME5', RQ, `${BW}|${IW}`, 'Submit', 'إرسال طلب شراء للاعتماد', 'Submit requisition', 'draft'), act('ME54N', RQ, BA, 'Approve', 'اعتماد طلب شراء', 'Release requisition', 'pending'), act('ZME6', RQ, BA, 'Reject', 'رفض طلب شراء', 'Reject requisition', 'pending'), act('ME57', RQ, BW, 'Convert to purchase orders', 'تحويل طلب إلى أوامر شراء', 'Convert requisition to orders', 'approved'), act('ZME7', RQ, BW, 'Request quotations', 'طلب عروض أسعار من طلب شراء', 'Request quotations for a requisition', 'approved'), act('ZME8', RQ, BW, 'Cancel', 'إلغاء طلب شراء', 'Cancel requisition')]],
    [['عروض الأسعار والعقود', 'Quotations and contracts'], [
      x('ME41', 'new', 'rfqs', BW, 'إنشاء طلب عروض أسعار (RFQ)', 'Create RFQ'), x('ME43', 'show', 'rfqs', BR, 'عرض طلب عروض أسعار', 'Display RFQ'), x('ME4L', 'go', 'rfqs', BR, 'قائمة طلبات عروض الأسعار', 'List of RFQs'), x('ME49', 'show', 'rfqs', BR, 'مقارنة العروض وإدخالها وترسيتها', 'Enter, compare and award quotations', { preset: { status: 'open' } }), act('ZME4', 'rfqs', BW, 'Cancel', 'إلغاء طلب عروض أسعار', 'Cancel RFQ', 'open'),
      ...master('contracts', BR, BW, 'عقد مورد', 'supplier contract', ['ME31K', 'ME32K', 'ME33K', 'ME3L'], ['عقود الموردين', 'supplier contracts']), act('ME35K', 'contracts', BA, 'Approve', 'اعتماد عقد مورد', 'Release contract', 'draft'), act('ZME3', 'contracts', BW, 'Close', 'إنهاء عقد مورد', 'Close contract', 'active')]],
    [['أوامر الشراء (PO)', 'Purchase orders (PO)'], [
      x('ME21N', 'new', PO, BW, 'إنشاء أمر شراء', 'Create purchase order'), act('ME22N', PO, BW, 'Edit', 'تغيير أمر شراء', 'Change purchase order', 'draft'), x('ME23N', 'show', PO, BR, 'عرض أمر شراء', 'Display purchase order'), x('ME2N', 'go', PO, BR, 'قائمة أوامر الشراء', 'List of purchase orders'), act('ZME1', PO, BW, 'Confirm', 'تأكيد أمر شراء', 'Confirm purchase order', 'draft'), act('ME29N', PO, BA, 'Approve', 'اعتماد أمر شراء', 'Release purchase order', 'pending'), act('ZME9', PO, BW, 'Cancel', 'إلغاء أمر شراء', 'Cancel purchase order')]],
    [['الاستلام وفواتير الموردين', 'Receipts and supplier invoices'], [
      act('MIGO', PO, IW, 'Receive', 'استلام بضاعة لأمر شراء (GRN)', 'Goods receipt for purchase order (GRN)', 'confirmed'), act('MIRO', PO, BW, 'Invoice', 'إدخال فاتورة مورد لأمر شراء', 'Enter supplier invoice for an order'), x('FB60', 'new', 'purchases/invoices', BW, 'إدخال فاتورة مصروف', 'Enter expense bill'), x('MIR4', 'show', 'purchases/invoices', BR, 'عرض فاتورة مورد', 'Display supplier invoice'), x('MIR6', 'go', 'purchases/invoices', BR, 'قائمة فواتير الموردين', 'List of supplier invoices'), act('MBRL', 'purchases/invoices', `${BW}&${IW}`, 'Return', 'إرجاع بضاعة للمورد (RTV)', 'Return to vendor (RTV)'),
      x('ZLC', 'go', 'landed-costs', IR, 'تكاليف الاستيراد والشحن', 'Landed costs'), x('ZLC1', 'do', 'landed-costs', FW, 'توزيع تكلفة استيراد جديدة', 'Distribute a new landed cost', { press: 'New landed cost' })]],
    [['الموردون', 'Suppliers'], [...master('suppliers', 'partners:read', 'partners:write', 'مورد', 'supplier', ['XK01', 'XK02', 'XK03', 'MKVZ'], ['الموردين', 'suppliers']), x('ME65', 'go', 'analysis/suppliers', BR, 'تقييم الموردين', 'Supplier scorecard')]],
    [['بيانات الأصناف', 'Material master'], [
      ...master('products', IR, IW, 'صنف', 'material', ['MM01', 'MM02', 'MM03', 'MM60'], ['الأصناف والخدمات', 'materials and services']), ...master('barcodes', IR, IW, 'باركود عبوة', 'pack barcode', ['ZBC1', 'ZBC2', 'ZBC3', 'ZBC'], ['باركودات العبوات', 'pack barcodes']), ...master('site-products', IR, IW, 'حدود صنف في موقع', 'item limits at a site', ['ZSP1', 'ZSP2', 'ZSP3', 'ZSP'], ['حدود الأصناف في المواقع', 'item limits at sites'])]],
    [['المخزون وحركاته', 'Stock and movements'], [
      x('MB52', 'go', 'stock', IR, 'أرصدة المخزون', 'Stock balances'), x('MB51', 'go', 'moves', IR, 'حركة المخزون', 'Stock ledger'), x('MB1A', 'new', 'stock-docs', IW, 'تسوية مخزون', 'Stock adjustment', { init: { kind: 'adjustment' } }), x('MB1B', 'new', 'stock-docs', IW, 'نقل مباشر بين موقعين', 'Direct transfer posting', { init: { kind: 'transfer' } }), x('MB1C', 'new', 'stock-docs', IW, 'رصيد افتتاحي', 'Opening stock', { init: { kind: 'opening' } }), x('MI10', 'new', 'stock-docs', IW, 'جرد فعلي وترحيل الفروق', 'Physical count and differences', { init: { kind: 'count' } }),
      x('ZDMG', 'new', 'stock-docs', IW, 'تسجيل بضاعة تالفة', 'Report damaged goods', { init: { kind: 'damage' } }), x('MBST', 'new', 'stock-docs', IA, 'إعادة معزول للبيع', 'Restore blocked goods', { init: { kind: 'restore' } }), x('ZSCR', 'new', 'stock-docs', IA, 'إتلاف بضاعة', 'Scrap goods', { init: { kind: 'scrap' } }), x('MB5S', 'go', 'stock-docs', IR, 'قائمة التسويات والجرد والتالف', 'List of adjustments, counts and damage'), x('MC40', 'go', 'analysis/abc', IR, 'تصنيف ABC / XYZ', 'ABC / XYZ analysis')]],
    [['التشغيلات والصلاحية', 'Batches and expiry'], [x('MSC3N', 'show', 'lots', IR, 'عرض تشغيلة وتتبعها', 'Display and trace a batch'), x('BMBC', 'go', 'lots', IR, 'قائمة التشغيلات والصلاحية', 'List of batches and expiry'), x('MB5M', 'do', 'lots', IW, 'عزل المنتهي', 'Set expired goods aside', { press: 'Set expired aside' })]],
    [['الجودة (QM)', 'Quality (QM)'], [x('QA32', 'go', 'quality/inspections', IR, 'قائمة فحوصات الجودة', 'List of inspections'), x('QA11', 'show', 'quality/inspections', IR, 'تسجيل قرار الفحص', 'Record inspection decision', { preset: { status: 'open' } }), x('QA03', 'show', 'quality/inspections', IR, 'عرض فحص جودة', 'Display inspection'), ...master('quality/plans', IR, IA, 'خطة فحص', 'inspection plan', ['QP01', 'QP02', 'QP03', 'QP05'], ['خطط الفحص', 'inspection plans'])]],
    [['الأطقم (KD)', 'Kits (KD)'], [x('ZKD1', 'new', 'kd', IW, 'تجميع أو تفكيك طقم', 'Assemble or disassemble a kit'), x('ZKD', 'go', 'kd', IR, 'قائمة عمليات الأطقم', 'List of kit operations')]],
  ]],
  [['المستودعات وسلسلة الإمداد (LE)', 'Warehousing and supply chain (LE)'], [
    [['التخطيط والتوزيع', 'Planning and distribution'], [x('MD40', 'go', 'planning', IR, 'تخطيط التجديد', 'Replenishment planning'), x('MD41', 'do', 'planning', IW, 'إنشاء المستندات المقترحة', 'Create proposed documents', { press: 'Create proposed documents' }), x('WA01', 'go', 'distribution', IR, 'توزيع على الفروع', 'Store distribution')]],
    [['أوامر النقل (STO)', 'Stock transfers (STO)'], [
      x('ME27', 'new', ST, IW, 'إنشاء أمر نقل', 'Create stock transfer'), act('ZST2', ST, IW, 'Edit', 'تغيير أمر نقل', 'Change stock transfer', 'draft'), x('ZST3', 'show', ST, IR, 'عرض أمر نقل', 'Display stock transfer'), x('ME2W', 'go', ST, IR, 'قائمة أوامر النقل', 'List of stock transfers'), act('ZST1', ST, IW, 'Confirm', 'تأكيد أمر نقل', 'Confirm stock transfer', 'draft'), act('ZST4', ST, IW, 'Allocate stock', 'تخصيص المخزون لأمر نقل', 'Allocate stock to a transfer'), act('VL10B', ST, IW, 'Ship', 'شحن أمر نقل', 'Ship stock transfer'), act('MB0A', ST, IW, 'Receive', 'استلام أمر نقل', 'Receive stock transfer'), act('ZST9', ST, IW, 'Cancel', 'إلغاء أمر نقل', 'Cancel stock transfer')]],
    [['التخصيص وموجات الصرف', 'Allocation and waves'], [
      x('ARUN', 'go', 'allocation', IR, 'تخصيص المخزون', 'Stock allocation'), x('ZAR1', 'do', 'allocation', IW, 'تخصيص بالأولوية', 'Allocate by priority', { press: 'Allocate by priority' }), x('ZAR2', 'do', 'allocation', IW, 'تخصيص بالتناسب', 'Allocate fair shares', { press: 'Fair share' }), x('VL35', 'do', 'allocation', IW, 'إطلاق موجة صرف', 'Release a wave', { press: 'Release a wave' }), x('LT12', 'show', 'waves', IR, 'التقاط موجة صرف', 'Pick a wave', { preset: { status: 'open' } }), act('ZWV2', 'waves', IW, 'Assign pickers', 'إسناد موجة للملتقطين', 'Assign pickers to a wave', 'open'), act('VL06G', 'waves', IW, 'Post shipments', 'ترحيل موجة صرف', 'Post goods issue of a wave', 'open'), x('VL37', 'go', 'waves', IR, 'قائمة موجات الصرف', 'List of waves'), act('ZWV9', 'waves', IW, 'Cancel wave', 'إلغاء موجة صرف', 'Cancel a wave', 'open')]],
    [['الرفوف والباركود', 'Bins and barcodes'], [x('LT06', 'go', 'putaway', IR, 'الترفيف', 'Put-away'), x('LX02', 'go', 'bin-stock', IR, 'محتويات الرفوف', 'Bin contents'), ...master('bins', IR, IW, 'رف', 'bin', ['LS01N', 'LS02N', 'LS03N', 'LX03'], ['الرفوف', 'bins']), x('LS10', 'do', 'bins', IW, 'إنشاء ممر كامل', 'Create a whole aisle', { press: 'Create an aisle' }), x('LM01', 'go', 'scan', IR, 'إدخال بالباركود', 'Barcode entry')]],
    [['المستودعات والفروع', 'Depots, warehouses and stores'], master('warehouses', IR, IW, 'مستودع أو فرع', 'site', ['ZWH1', 'ZWH2', 'ZWH3', 'OX10'], ['المستودعات والفروع', 'sites'])],
  ]],
  [['تخطيط الإنتاج (PP)', 'Production planning (PP)'], [
    [['أوامر الإنتاج', 'Production orders'], [x('CO01', 'new', 'production', MW, 'إنشاء أمر إنتاج', 'Create production order'), x('CO03', 'show', 'production', MR, 'عرض أمر إنتاج', 'Display production order'), x('COOIS', 'go', 'production', MR, 'قائمة أوامر الإنتاج', 'List of production orders'), act('CO27', 'production', MW, 'Issue materials', 'صرف مواد لأمر إنتاج', 'Issue materials to production', 'draft'), act('CO15', 'production', MW, 'Complete', 'إتمام أمر إنتاج', 'Confirm production order', 'issued'), act('ZCO9', 'production', MW, 'Cancel', 'إلغاء أمر إنتاج', 'Cancel production order', 'draft')]],
    [['تخطيط الاحتياجات', 'Requirements planning'], [x('MD05', 'go', 'mrp', MR, 'قائمة تخطيط الاحتياجات (MRP)', 'MRP list'), x('MD01', 'do', 'mrp', `${MW}&${BW}`, 'إنشاء الأوامر المقترحة', 'Create proposed orders', { press: 'Create proposed orders' })]],
    [['البيانات الأساسية', 'Master data'], [x('CS01', 'new', 'boms', MW, 'إنشاء قائمة مواد', 'Create bill of materials'), x('CS03', 'go', 'boms', MR, 'قوائم المواد', 'Bills of materials'), ...master('work-centers', MR, MW, 'مركز عمل', 'work center', ['CR01', 'CR02', 'CR03', 'CR05'], ['مراكز العمل', 'work centers'])]],
  ]],
  [['المحاسبة المالية (FI)', 'Financial accounting (FI)'], [
    [['الأستاذ العام', 'General ledger'], [
      x('FB50', 'new', 'journal', FW, 'إدخال قيد يومية', 'Enter journal entry'), x('FB03', 'show', 'journal', FR, 'عرض قيد', 'Display journal entry'), x('FB03L', 'go', 'journal', FR, 'قائمة قيود اليومية', 'List of journal entries'), act('FB08', 'journal', FA, 'Reverse', 'عكس قيد', 'Reverse journal entry'), ...master('accounts', FR, FW, 'حساب', 'G/L account', ['FS01', 'FS02', 'FS03', 'F.10'], ['الحسابات (دليل الحسابات)', 'accounts (chart)'])]],
    [['المقبوضات والمدفوعات', 'Receipts and payments'], [
      x('F-28', 'do', 'payments', FW, 'سند قبض من عميل', 'Incoming payment', { press: 'New voucher', init: { direction: 'in' } }), x('F-53', 'do', 'payments', FW, 'سند صرف لمورد', 'Outgoing payment', { press: 'New voucher', init: { direction: 'out' } }), x('FBZP', 'go', 'payments', FR, 'قائمة السندات', 'List of vouchers'), act('F-32', 'payments', FW, 'Use on invoices', 'استخدام دفعة مقدمة في الفواتير', 'Clear an advance against invoices', 'posted'), act('FBRA', 'payments', FA, 'Void', 'إلغاء سند', 'Void a voucher', 'posted')]],
    [['البنك والعملات', 'Bank and currencies'], [x('FEBAN', 'go', 'bank', FR, 'التسوية البنكية', 'Bank reconciliation'), x('FF_5', 'do', 'bank', FW, 'استيراد كشف بنك', 'Import bank statement', { press: 'Import statement' }), x('FF7A', 'go', 'reports/cash-flow', FR, 'التدفقات النقدية', 'Cash flow'), x('FAGL_FC_VAL', 'go', 'fx', FR, 'إعادة تقييم العملات', 'Foreign currency valuation'), ...master('currencies', FR, FW, 'عملة وسعر صرف', 'currency and rate', ['ZOB1', 'ZOB2', 'ZOB3', 'OB08'], ['العملات وأسعار الصرف', 'currencies and rates'])]],
    [['التقارير', 'Reports'], [x('F.08', 'go', 'reports/trial-balance', FR, 'ميزان المراجعة', 'Trial balance'), x('ZPL', 'go', 'reports/income-statement', FR, 'قائمة الدخل', 'Income statement'), x('F.01', 'go', 'reports/balance-sheet', FR, 'المركز المالي', 'Balance sheet'), x('FBL3N', 'go', 'reports/statement', FR, 'كشف حساب', 'Account statement'), x('FBL5N', 'go', 'reports/aging', FR, 'أعمار الذمم', 'Ageing of receivables and payables'), x('ZVAT', 'go', 'reports/vat', FR, 'الإقرار الضريبي', 'VAT return'), x('CX20', 'go', 'reports/consolidated', FR, 'القوائم الموحدة للمجموعة', 'Consolidated statements')]],
    [['الإقفال والضرائب', 'Closing and tax'], [x('OB52', 'go', 'periods', FR, 'فتح وإقفال الفترات المالية', 'Open and close periods'), x('F.16', 'do', 'periods', FA, 'إقفال السنة المالية', 'Close the fiscal year', { press: 'Close year' }), x('F.03', 'go', 'integrity', FR, 'مطابقة الإدارات', 'Reconciliation'), ...master('taxes', FR, FW, 'ضريبة', 'tax', ['ZTX1', 'ZTX2', 'ZTX3', 'FTXP'], ['الضرائب', 'taxes'])]],
    [['الأصول الثابتة (AA)', 'Fixed assets (AA)'], [x('ABZON', 'new', 'assets', `assets:write&${BW}`, 'شراء أصل ثابت', 'Acquire a fixed asset'), x('AR01', 'go', 'assets', 'assets:read', 'قائمة الأصول الثابتة', 'List of fixed assets'), x('AFAB', 'do', 'assets', 'assets:approve', 'تشغيل الإهلاك', 'Run depreciation', { press: 'Run depreciation' }), act('ABAVN', 'assets', 'assets:approve', 'Dispose', 'استبعاد أصل', 'Dispose of an asset', 'active')]],
  ]],
  [['محاسبة التكاليف (CO)', 'Controlling (CO)'], [
    [['مراكز التكلفة والموازنات', 'Cost centers and budgets'], [...master('cost-centers', FR, FW, 'مركز تكلفة', 'cost center', ['KS01', 'KS02', 'KS03', 'KS13'], ['مراكز التكلفة', 'cost centers']), x('KSB1', 'go', 'reports/cost-centers', FR, 'ربحية مراكز التكلفة', 'Cost center results'), ...master('budgets', FR, FW, 'بند موازنة', 'budget item', ['KP06', 'ZKP2', 'KP07', 'ZKP'], ['الموازنات', 'budgets']), x('KP65', 'go', 'reports/budget', FR, 'الموازنة مقابل الفعلي', 'Budget against actual')]],
  ]],
  [['الموارد البشرية (HR)', 'Human resources (HR)'], [
    [['الموظفون والأقسام', 'Employees and departments'], [...master('employees', HR, HW, 'موظف', 'employee', ['PA40', 'PA30', 'PA20', 'PA00'], ['الموظفين', 'employees']), ...master('departments', HR, HW, 'قسم', 'department', ['PPOC', 'PPOM', 'PPOS', 'PPOME'], ['الأقسام', 'departments'])]],
    [['الحضور والإجازات', 'Time and leave'], [...master('attendance', HR, HW, 'سجل حضور', 'attendance record', ['PA61', 'PA62', 'PA51', 'PT64'], ['الحضور والعمل الإضافي', 'attendance and overtime']), x('ZLV1', 'new', 'leaves', HW, 'طلب إجازة', 'Request leave'), x('PTARQ', 'go', 'leaves', HR, 'قائمة الإجازات', 'List of leave'), act('ZLV2', 'leaves', HA, 'Approve', 'اعتماد إجازة', 'Approve leave', 'pending'), act('ZLV3', 'leaves', HA, 'Reject', 'رفض إجازة', 'Reject leave', 'pending')]],
    [['الرواتب ونهاية الخدمة', 'Payroll and end of service'], [x('PC00', 'new', 'payroll', HW, 'احتساب رواتب شهر', 'Calculate payroll'), x('ZPY3', 'show', 'payroll', HR, 'عرض مسيّر رواتب', 'Display payroll run'), x('PA03', 'go', 'payroll', HR, 'قائمة مسيّرات الرواتب', 'List of payroll runs'), act('ZPY1', 'payroll', HW, 'Recalculate', 'إعادة احتساب مسيّر', 'Recalculate payroll', 'draft'), act('PCP0', 'payroll', HA, 'Approve and post', 'اعتماد وترحيل مسيّر', 'Post payroll', 'draft'), act('ZPY2', 'payroll', FW, 'Pay salaries', 'صرف الرواتب', 'Pay salaries', 'posted'), x('ZEOS', 'go', 'eos', HR, 'مكافأة نهاية الخدمة وتصفيتها', 'End-of-service benefits and settlement'), x('ZEOS1', 'do', 'eos', HA, 'احتساب مخصص نهاية الخدمة', 'Provide for end of service', { press: 'Provide for the month' })]],
  ]],
  [['إدارة المشاريع (PS)', 'Project system (PS)'], [
    [['المشاريع والمهام', 'Projects and tasks'], [...master('projects', PR, PW, 'مشروع', 'project', ['CJ01', 'CJ02', 'CJ03', 'CJ20N'], ['المشاريع', 'projects']), ...master('tasks', PR, PW, 'مهمة', 'task', ['CN21', 'CN22', 'CN23', 'CN41'], ['المهام', 'tasks']), act('DP91', 'projects', SW, 'Bill hours', 'فوترة ساعات مشروع', 'Bill project hours')]],
    [['الساعات', 'Timesheets'], [x('CAT2', 'new', 'timesheets', PW, 'تسجيل ساعات', 'Log hours'), x('CADO', 'go', 'timesheets', PR, 'قائمة الساعات', 'List of timesheets'), act('CAPS', 'timesheets', PA, 'Approve', 'اعتماد ساعات', 'Approve hours')]],
  ]],
  [['الأدوات والإدارة (BC)', 'Tools and administration (BC)'], [
    [['المستخدمون', 'Users'], [x('SU01', 'go', 'users', AR, 'المستخدمون والصلاحيات', 'Users and roles'), x('ZSU1', 'do', 'users', AW, 'إنشاء مستخدم', 'Create user', { press: 'New user' }), x('PFCG', 'do', 'users', AW, 'إنشاء دور وصلاحياته', 'Create role', { press: 'New role' }), x('SU3', 'go', 'profile', '', 'بياناتي وكلمة المرور', 'Own data and password')]],
    [['النظام', 'System'], [x('SPRO', 'go', 'settings', AR, 'الإعدادات', 'Settings'), x('OX02', 'go', 'companies', AR, 'الشركات', 'Companies'), x('ZOX1', 'do', 'companies', AW, 'إنشاء شركة', 'Create company', { press: 'New company' }), x('SOST', 'go', 'emails', AR, 'البريد الصادر', 'Outgoing mail'), x('SM20', 'go', 'audit', AR, 'سجل التدقيق', 'Audit trail'), x('ZDASH', 'go', 'dashboard', '', 'لوحة المتابعة', 'Dashboard'), x('SE93', 'go', 'codes', '', 'دليل أكواد العمليات', 'Transaction codes'), x('S000', 'go', '', '', 'القائمة الرئيسية', 'Easy access')]],
  ]],
]

export const ALL: Tx[] = MENU.flatMap(([, folders]) => folders.flatMap(([, list]) => list))
export const TX: Record<string, Tx> = Object.fromEntries(ALL.map((t) => [t.code, t]))
/** 'a|b' needs either permission, 'a&b' needs both. */
export const allowed = (tx: Tx, can: (p: string) => boolean) => !tx.perm || tx.perm.split('&').every((all) => all.split('|').some(can))
export const codeOf = (path: string, mode: Mode) => ALL.find((t) => t.path === path && t.mode === mode)?.code
/** Records are chosen on an initial screen first; everything else opens directly. */
export const hrefOf = (t: Tx, record = '') => ['edit', 'show', 'act'].includes(t.mode) ? `/tx?t=${encodeURIComponent(t.code)}${record ? `&n=${encodeURIComponent(record)}` : ''}` : `/${t.path}${t.mode === 'go' ? '' : `?t=${encodeURIComponent(t.code)}`}`
/** The code of the screen on display: named in the address, or known from its path. */
export function current(pathname: string, search: string): Tx | undefined {
  const named = TX[new URLSearchParams(search).get('t') ?? '']
  if (named) return named
  const path = pathname.replace(/^\/|\/$/g, ''), list = ALL.find((t) => t.path === path && t.mode === 'go')
  return list ?? TX[codeOf(path.replace(/\/[^/]*$/, ''), 'show') ?? '']
}
export type Command = { kind: 'home' | 'logoff' | 'close' | 'none' } | { kind: 'run'; tx: Tx; record: string; window: boolean } | { kind: 'window' } | { kind: 'unknown'; code: string }
/** Reads the command field: VA01, /nVA01, /oVA01 (new window), /n (home), /nex (log off), /i (close window); a number after the code opens that record. */
export function parse(raw: string): Command {
  const s = raw.trim(), m = /^\/([no])\s*(.*)$/i.exec(s), low = s.toLowerCase()
  if (!s) return { kind: 'none' }
  if (low === '/nex' || low === '/nend') return { kind: 'logoff' }
  if (low === '/n') return { kind: 'home' }
  if (low === '/i') return { kind: 'close' }
  if (low === '/o') return { kind: 'window' }
  const [code = '', ...rest] = (m ? m[2]! : s).split(/\s+/), tx = TX[code.toUpperCase()]
  return tx ? { kind: 'run', tx, record: rest.join(' '), window: m?.[1]?.toLowerCase() === 'o' } : { kind: 'unknown', code: code.toUpperCase() }
}
