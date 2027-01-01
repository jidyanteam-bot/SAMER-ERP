<div dir="rtl">

# أكواد العمليات

505 كوداً، منها ما يماثل أكواد SAP المعروفة، وما يبدأ بـ Z خاص بـ SAMER ERP. هذا الملف مولّد من `apps/web/src/tx.ts`.

اكتب الكود في حقل الأوامر أعلى الشاشة: `VA01`، أو `VA03 SO-2026-00001` لفتح مستند مباشرة، أو `/oVA01` لنافذة جديدة، و`/n` للقائمة الرئيسية، و`/nex` للخروج.

## المبيعات والتوزيع (SD)

### أوامر البيع

| الكود | العملية | Transaction |
|---|---|---|
| `VA01` | إنشاء أمر بيع | Create sales order |
| `VA02` | تغيير أمر بيع | Change sales order |
| `VA03` | عرض أمر بيع | Display sales order |
| `VA05` | قائمة أوامر البيع | List of sales orders |
| `ZVA1` | تأكيد أمر بيع | Confirm sales order |
| `VKM3` | اعتماد أمر بيع (حد الائتمان) | Release sales order (credit) |
| `CO06` | تخصيص المخزون لأمر بيع | Allocate stock to a sales order |
| `ZVA2` | تحرير مخزون أمر بيع | Release stock of a sales order |
| `ZVA9` | إلغاء أمر بيع | Cancel sales order |
| `WE19` | استيراد أوامر عميل EDI | Import customer orders (EDI) |

### التسليم والشحن

| الكود | العملية | Transaction |
|---|---|---|
| `VL01N` | إنشاء تسليم لأمر بيع | Create delivery for a sales order |
| `VL02N` | تسليم صادر: تغيير وترحيل صرف البضاعة | Outbound delivery: change, post goods issue |
| `VL03N` | عرض تسليم | Display delivery |
| `VL06O` | قائمة تسليمات المبيعات | List of outbound deliveries |
| `ZVL2` | ترحيل صرف البضاعة | Post goods issue |
| `VL09` | عكس صرف البضاعة | Reverse goods issue |
| `ZVL3` | إلغاء تسليم | Cancel delivery |
| `ZVL1` | تسليم وترحيل فوري بخطوة واحدة | Deliver and post in one step |
| `ZSH3` | عرض سند تسليم أو استلام | Display goods issue or receipt |
| `VL06` | قائمة سندات التسليم والاستلام | List of goods issues and receipts |
| `VT01N` | تسليم شحنة لناقل | Hand a delivery to a carrier |
| `VT02N` | تغيير بيانات طرد لدى الناقل | Change a carrier parcel |
| `ZCAR1` | إنشاء شركة شحن | Create carrier |
| `ZCAR2` | تغيير شركة شحن | Change carrier |
| `ZCAR3` | عرض شركة شحن | Display carrier |
| `ZCAR` | قائمة شركات الشحن | List of carriers |

### الشحن اليومي والشحن للولايات

| الكود | العملية | Transaction |
|---|---|---|
| `ZVANSALES` | لوحة قيادة مبيعات الشاحنات | Van sales cockpit |
| `ZTSW` | النقل والشحن | Transportation and shipping |
| `VT01D` | إنشاء فاتورة شحن يومي | Create daily shipping bill |
| `VT02D` | تغيير فاتورة شحن يومي | Change daily shipping bill |
| `VT03D` | عرض فاتورة شحن يومي | Display daily shipping bill |
| `VT11` | قائمة الشحنات اليومية | List of daily shipments |
| `VT01S` | إنشاء فاتورة شحن لولاية | Create shipping bill to a state |
| `VT02S` | تغيير فاتورة شحن لولاية | Change shipping bill to a state |
| `VT03S` | عرض فاتورة شحن لولاية | Display shipping bill to a state |
| `VT12` | قائمة شحنات الولايات | List of shipments to the states |
| `VT03N` | عرض أي فاتورة شحن | Display any shipping bill |
| `VT70` | قائمة كل فواتير الشحن | List of all shipping bills |
| `ZLRQ` | ورقة طلبات التحميل لكل الخطوط | Load request sheet for all routes |
| `ZVSUPL` | استيراد فواتير الشحن من إكسل | Import shipping bills from Excel |
| `ZVSTMPL` | تنزيل قالب إكسل لفواتير الشحن | Download the Excel template of shipping bills |
| `ZLOUT` | تحميل الشاحنة | Load out |
| `ZVSRETURN` | مرتجع وتالف مبيعات الشاحنات آخر اليوم | Van sales return: return and damage at the end of the day |
| `ZLIN` | استلام عائد شاحنة واحدة | Load in for one bill |
| `ZLRET` | تسجيل مرتجع | Record returned goods |
| `ZLDMG` | تسجيل تالف | Record damaged goods |
| `ZLPER` | تسجيل منتهي الصلاحية | Record perished goods |
| `ZLREV` | عكس حركة تحميل أو مرتجع أو تالف | Reverse a load, return or damage document |
| `ZSETL` | تسوية وإغلاق فاتورة شحن | Settle and close a shipping bill |
| `ZLCAN` | إلغاء فاتورة شحن | Cancel a shipping bill |
| `ZVSPRINT` | طباعة فواتير شحن الشاحنات | Van sales dispatch print |
| `ZVSFINAL` | طباعة فواتير الشحن النهائية بعد المرتجع والتالف | Print final shipping bills after return and damage |
| `ZVT1` | إنشاء خط شحن | Create shipping route |
| `ZVT2` | تغيير خط شحن | Change shipping route |
| `ZVT3` | عرض خط شحن | Display shipping route |
| `ZVT4` | قائمة خطوط الشحن والشاحنات | List of shipping routes and trucks |
| `ZCRTB` | استلام صناديق عائدة من خط | Take back crates from a route |

### تقارير الشحن

| الكود | العملية | Transaction |
|---|---|---|
| `ZVANSALES_WH` | تقرير المستودع لمبيعات الشاحنات | Van sales warehouse report |
| `ZLRR` | تقرير التحميل والمرتجع والتالف | Load-out, return and damage report |
| `ZLDT` | إجمالي اليوم: الأصناف حسب الخطوط | Daily total: items by routes |
| `ZLPL` | خطة التحميل: طبليات وصناديق وحبات | Loading plan: pallets, crates and pieces |
| `ZCRT` | رصيد الصناديق لدى الخطوط | Crates held by routes |
| `ZLPF` | أداء الخطوط | Route performance |

### الفوترة

| الكود | العملية | Transaction |
|---|---|---|
| `VF01` | إصدار فاتورة لأمر بيع | Bill a sales order |
| `FB70` | إدخال فاتورة عميل مباشرة | Enter a direct customer invoice |
| `VF03` | عرض فاتورة عميل | Display customer invoice |
| `VF02` | تغيير فاتورة عميل (الاستحقاق والمرجع) | Change customer invoice (due date, reference) |
| `VF05` | قائمة فواتير العملاء | List of customer invoices |
| `ZRE1` | مرتجع مبيعات وإشعار دائن | Sales return and credit note |
| `ZVF9` | إرسال فاتورة بالبريد | Send invoice by e-mail |
| `EDOC_COCKPIT` | الفواتير الإلكترونية | E-invoices |

### الاشتراكات

| الكود | العملية | Transaction |
|---|---|---|
| `VA41` | إنشاء اشتراك عميل | Create customer subscription |
| `VA42` | تغيير اشتراك عميل | Change customer subscription |
| `VA43` | عرض اشتراك عميل | Display customer subscription |
| `VA45` | قائمة الاشتراكات والفواتير المتكررة | List of subscriptions |
| `V.07` | إصدار فواتير الاشتراكات المستحقة | Issue due subscription invoices |

### العملاء والأسعار

| الكود | العملية | Transaction |
|---|---|---|
| `XD01` | إنشاء عميل | Create customer |
| `XD02` | تغيير عميل | Change customer |
| `XD03` | عرض عميل | Display customer |
| `VCUST` | قائمة العملاء | List of customers |
| `VK11` | إنشاء قائمة أسعار | Create price list |
| `VK12` | تغيير قائمة أسعار | Change price list |
| `VK13` | عرض قائمة أسعار | Display price list |
| `V/LD` | قائمة قوائم الأسعار | List of price lists |

### نقطة البيع

| الكود | العملية | Transaction |
|---|---|---|
| `ZPOS` | شاشة البيع | Till |
| `ZPOS5` | قائمة ورديات الكاشير | List of cashier sessions |
| `ZPOS6` | عرض وردية كاشير | Display cashier session |
| `ZPOS7` | مرتجع نقطة البيع | Till refund |
| `ZPOS8` | إيداع أو سحب نقدي | Cash in or out |
| `ZPOS9` | إغلاق الوردية | Close the session |
| `ZPOS1` | إنشاء نقطة بيع | Create register |
| `ZPOS2` | تغيير نقطة بيع | Change register |
| `ZPOS3` | عرض نقطة بيع | Display register |
| `ZPOS4` | قائمة نقاط البيع | List of registers |

### علاقات العملاء (CRM)

| الكود | العملية | Transaction |
|---|---|---|
| `VC01N` | إنشاء فرصة بيعية | Create opportunity |
| `VC02N` | تغيير فرصة بيعية | Change opportunity |
| `VC03N` | عرض فرصة بيعية | Display opportunity |
| `VC05` | قائمة الفرص البيعية | List of opportunities |
| `ZVC1` | تحويل فرصة إلى أمر بيع | Convert opportunity to order |

## المشتريات والأصناف (MM)

### طلبات الشراء (PR)

| الكود | العملية | Transaction |
|---|---|---|
| `ME51N` | إنشاء طلب شراء | Create requisition |
| `ME52N` | تغيير طلب شراء | Change requisition |
| `ME53N` | عرض طلب شراء | Display requisition |
| `ME5A` | قائمة طلبات الشراء | List of requisitions |
| `ZME5` | إرسال طلب شراء للاعتماد | Submit requisition |
| `ME54N` | اعتماد طلب شراء | Release requisition |
| `ZME6` | رفض طلب شراء | Reject requisition |
| `ME57` | تحويل طلب إلى أوامر شراء | Convert requisition to orders |
| `ZME7` | طلب عروض أسعار من طلب شراء | Request quotations for a requisition |
| `ZME8` | إلغاء طلب شراء | Cancel requisition |

### عروض الأسعار والعقود

| الكود | العملية | Transaction |
|---|---|---|
| `ME41` | إنشاء طلب عروض أسعار | Create RFQ |
| `ME42` | تغيير طلب عروض أسعار | Change RFQ |
| `ME43` | عرض طلب عروض أسعار | Display RFQ |
| `ME4L` | قائمة طلبات عروض الأسعار | List of RFQs |
| `ME49` | مقارنة العروض وإدخالها وترسيتها | Enter, compare and award quotations |
| `ZME4` | إلغاء طلب عروض أسعار | Cancel RFQ |
| `ME31K` | إنشاء عقد مورد | Create supplier contract |
| `ME32K` | تغيير عقد مورد | Change supplier contract |
| `ME33K` | عرض عقد مورد | Display supplier contract |
| `ME3L` | قائمة عقود الموردين | List of supplier contracts |
| `ME35K` | اعتماد عقد مورد | Release contract |
| `ZME3` | إنهاء عقد مورد | Close contract |

### أوامر الشراء (PO)

| الكود | العملية | Transaction |
|---|---|---|
| `ME21N` | إنشاء أمر شراء | Create purchase order |
| `ME22N` | تغيير أمر شراء | Change purchase order |
| `ME23N` | عرض أمر شراء | Display purchase order |
| `ME2N` | قائمة أوامر الشراء | List of purchase orders |
| `ZME1` | تأكيد أمر شراء | Confirm purchase order |
| `ME29N` | اعتماد أمر شراء | Release purchase order |
| `ZME9` | إلغاء أمر شراء | Cancel purchase order |

### الاستلام وفواتير الموردين

| الكود | العملية | Transaction |
|---|---|---|
| `MB01` | استلام بضاعة لأمر شراء (GRN) | Goods receipt for purchase order (GRN) |
| `ZGR1` | استلام سريع من شاشة أمر الشراء | Quick receipt on the purchase order |
| `MB02` | تغيير سند استلام | Change goods receipt |
| `MIRO` | إدخال فاتورة مورد لأمر شراء | Enter supplier invoice for an order |
| `FB60` | إدخال فاتورة مصروف | Enter expense bill |
| `FB09` | تغيير فاتورة مورد (الاستحقاق والرقم) | Change supplier invoice (due date, number) |
| `MIR4` | عرض فاتورة مورد | Display supplier invoice |
| `MIR6` | قائمة فواتير الموردين | List of supplier invoices |
| `MBRL` | إرجاع بضاعة للمورد (RTV) | Return to vendor (RTV) |
| `ZLC` | تكاليف الاستيراد والشحن | Landed costs |
| `ZLC1` | توزيع تكلفة استيراد جديدة | Distribute a new landed cost |

### الموردون

| الكود | العملية | Transaction |
|---|---|---|
| `XK01` | إنشاء مورد | Create supplier |
| `XK02` | تغيير مورد | Change supplier |
| `XK03` | عرض مورد | Display supplier |
| `MKVZ` | قائمة الموردين | List of suppliers |
| `ME65` | تقييم الموردين | Supplier scorecard |

### بيانات الأصناف

| الكود | العملية | Transaction |
|---|---|---|
| `MM01` | إنشاء صنف | Create material |
| `MM02` | تغيير صنف | Change material |
| `MM03` | عرض صنف | Display material |
| `MM60` | قائمة الأصناف والخدمات | List of materials and services |
| `ZBC1` | إنشاء باركود عبوة | Create pack barcode |
| `ZBC2` | تغيير باركود عبوة | Change pack barcode |
| `ZBC3` | عرض باركود عبوة | Display pack barcode |
| `ZBC` | قائمة باركودات العبوات | List of pack barcodes |
| `ZSP1` | إنشاء حدود صنف في موقع | Create item limits at a site |
| `ZSP2` | تغيير حدود صنف في موقع | Change item limits at a site |
| `ZSP3` | عرض حدود صنف في موقع | Display item limits at a site |
| `ZSP` | قائمة حدود الأصناف في المواقع | List of item limits at sites |

## المخزون والمستودعات (LE)

### حركة البضاعة (MIGO)

| الكود | العملية | Transaction |
|---|---|---|
| `MIGO` | حركة البضاعة: استلام وصرف ونقل وإرجاع | Goods movement: receive, issue, transfer, return |
| `MIGO_GR` | استلام بضاعة | Goods receipt |
| `MIGO_GI` | صرف بضاعة | Goods issue |
| `MIGO_TR` | نقل مخزون | Transfer posting |
| `MBRE` | إرجاع بضاعة | Return goods |
| `MB1A` | صرف داخلي بلا حجز | Goods issue without reservation |
| `MB1B` | نقل مباشر بين موقعين | Direct transfer posting |
| `MB1C` | استلام آخر بلا مرجع | Other goods receipt |
| `MB31` | استلام منتج من أمر إنتاج | Goods receipt for production order |
| `MBGP` | صرف مواد أمر إنتاج | Issue materials to production order |
| `MBSU` | استلام أمر نقل | Receive a stock transfer |
| `MBNK` | إرجاع صرف داخلي | Return of an internal issue |
| `MBSP` | عزل بضاعة | Block stock |
| `MBUS` | فك عزل بضاعة | Unblock stock |
| `MBSC` | إتلاف بضاعة معزولة | Scrap blocked stock |
| `MB03` | عرض مستند مادي | Display material document |
| `MB59` | قائمة المستندات المادية | List of material documents |

### الحجوزات

| الكود | العملية | Transaction |
|---|---|---|
| `MB21` | إنشاء حجز مواد | Create reservation |
| `MB22` | تغيير حجز | Change reservation |
| `MB23` | عرض حجز | Display reservation |
| `MB25` | قائمة الحجوزات | List of reservations |
| `MB26` | التقاط وصرف الحجوزات | Pick reservations |
| `MBGR` | صرف حجز | Issue goods for a reservation |
| `MBTR` | نقل حجز إلى مستودع آخر | Transfer goods for a reservation |
| `ZRS1` | حجز المتاح لحجز قائم | Hold free stock for a reservation |
| `ZRS2` | تحرير مخزون محجوز | Release stock of a reservation |
| `ZRS4` | طلب شراء نقص الحجز | Request what a reservation lacks |
| `ZRS9` | إغلاق حجز | Close reservation |
| `MBVR` | إغلاق الحجوزات القديمة | Close old reservations |
| `ZPRS` | طباعة سندات الحجز | Print reservations |

### المخزون وحركاته

| الكود | العملية | Transaction |
|---|---|---|
| `MB52` | أرصدة المخزون | Stock balances |
| `MB51` | حركة المخزون | Stock ledger |
| `MI04` | تسوية مخزون | Stock adjustment |
| `ZOPN` | رصيد افتتاحي | Opening stock |
| `MI10` | جرد فعلي وترحيل الفروق | Physical count and differences |
| `ZDMG` | تسجيل بضاعة تالفة | Report damaged goods |
| `ZMB2` | تغيير سبب مستند مخزني | Change the reason of a stock document |
| `MBST` | إعادة معزول للبيع | Restore blocked goods |
| `ZSCR` | إتلاف بضاعة | Scrap goods |
| `MB5S` | قائمة التسويات والجرد والتالف | List of adjustments, counts and damage |
| `MC40` | تصنيف ABC / XYZ | ABC / XYZ analysis |

### التشغيلات والصلاحية

| الكود | العملية | Transaction |
|---|---|---|
| `MSC3N` | عرض تشغيلة وتتبعها | Display and trace a batch |
| `MSC2N` | تغيير صلاحية تشغيلة | Change batch expiry |
| `BMBC` | قائمة التشغيلات والصلاحية | List of batches and expiry |
| `MB5M` | عزل المنتهي | Set expired goods aside |

### الجودة (QM)

| الكود | العملية | Transaction |
|---|---|---|
| `QA32` | قائمة فحوصات الجودة | List of inspections |
| `QA11` | تسجيل قرار الفحص | Record inspection decision |
| `QA03` | عرض فحص جودة | Display inspection |
| `QP01` | إنشاء خطة فحص | Create inspection plan |
| `QP02` | تغيير خطة فحص | Change inspection plan |
| `QP03` | عرض خطة فحص | Display inspection plan |
| `QP05` | قائمة خطط الفحص | List of inspection plans |

### الأطقم (KD)

| الكود | العملية | Transaction |
|---|---|---|
| `ZKD1` | تجميع أو تفكيك طقم | Assemble or disassemble a kit |
| `ZKD` | قائمة عمليات الأطقم | List of kit operations |

### التخطيط والتوزيع

| الكود | العملية | Transaction |
|---|---|---|
| `MD40` | تخطيط التجديد | Replenishment planning |
| `MD41` | إنشاء المستندات المقترحة | Create proposed documents |
| `WA01` | توزيع على الفروع | Store distribution |

### أوامر النقل (STO)

| الكود | العملية | Transaction |
|---|---|---|
| `ME27` | إنشاء أمر نقل | Create stock transfer |
| `ZST2` | تغيير أمر نقل | Change stock transfer |
| `ZST3` | عرض أمر نقل | Display stock transfer |
| `ME2W` | قائمة أوامر النقل | List of stock transfers |
| `ZST1` | تأكيد أمر نقل | Confirm stock transfer |
| `ZST4` | تخصيص المخزون لأمر نقل | Allocate stock to a transfer |
| `VL10B` | شحن أمر نقل | Ship stock transfer |
| `MB0A` | استلام أمر نقل | Receive stock transfer |
| `ZST9` | إلغاء أمر نقل | Cancel stock transfer |

### التخصيص وموجات الصرف

| الكود | العملية | Transaction |
|---|---|---|
| `ARUN` | تخصيص المخزون | Stock allocation |
| `ZAR1` | تخصيص بالأولوية | Allocate by priority |
| `ZAR2` | تخصيص بالتناسب | Allocate fair shares |
| `VL35` | إطلاق موجة صرف | Release a wave |
| `LT12` | التقاط موجة صرف | Pick a wave |
| `ZWV2` | إسناد موجة للملتقطين | Assign pickers to a wave |
| `VL06G` | ترحيل موجة صرف | Post goods issue of a wave |
| `VL37` | قائمة موجات الصرف | List of waves |
| `ZWV9` | إلغاء موجة صرف | Cancel a wave |

### الرفوف والباركود

| الكود | العملية | Transaction |
|---|---|---|
| `LT06` | الترفيف | Put-away |
| `LX02` | محتويات الرفوف | Bin contents |
| `LS01N` | إنشاء رف | Create bin |
| `LS02N` | تغيير رف | Change bin |
| `LS03N` | عرض رف | Display bin |
| `LX03` | قائمة الرفوف | List of bins |
| `LS10` | إنشاء ممر كامل | Create a whole aisle |
| `LM01` | إدخال بالباركود | Barcode entry |

### المستودعات والفروع

| الكود | العملية | Transaction |
|---|---|---|
| `ZWH1` | إنشاء مستودع أو فرع | Create site |
| `ZWH2` | تغيير مستودع أو فرع | Change site |
| `ZWH3` | عرض مستودع أو فرع | Display site |
| `OX10` | قائمة المستودعات والفروع | List of sites |

## تخطيط الإنتاج (PP)

### أوامر الإنتاج

| الكود | العملية | Transaction |
|---|---|---|
| `CO01` | إنشاء أمر إنتاج | Create production order |
| `CO02` | تغيير أمر إنتاج | Change production order |
| `CO03` | عرض أمر إنتاج | Display production order |
| `COOIS` | قائمة أوامر الإنتاج | List of production orders |
| `CO27` | صرف مواد لأمر إنتاج | Issue materials to production |
| `CO15` | إتمام أمر إنتاج | Confirm production order |
| `ZCO9` | إلغاء أمر إنتاج | Cancel production order |

### تخطيط الاحتياجات

| الكود | العملية | Transaction |
|---|---|---|
| `MD05` | قائمة تخطيط الاحتياجات (MRP) | MRP list |
| `MD01` | إنشاء الأوامر المقترحة | Create proposed orders |

### البيانات الأساسية

| الكود | العملية | Transaction |
|---|---|---|
| `CS01` | إنشاء قائمة مواد | Create bill of materials |
| `CS02` | تغيير قائمة مواد | Change bill of materials |
| `CS03` | قوائم المواد | Bills of materials |
| `CR01` | إنشاء مركز عمل | Create work center |
| `CR02` | تغيير مركز عمل | Change work center |
| `CR03` | عرض مركز عمل | Display work center |
| `CR05` | قائمة مراكز العمل | List of work centers |

## المحاسبة المالية (FI)

### الأستاذ العام

| الكود | العملية | Transaction |
|---|---|---|
| `FB50` | إدخال قيد يومية | Enter journal entry |
| `FB02` | تغيير بيان قيد | Change the text of a journal entry |
| `FB03` | عرض قيد | Display journal entry |
| `FB03L` | قائمة قيود اليومية | List of journal entries |
| `FB08` | عكس قيد | Reverse journal entry |
| `FS01` | إنشاء حساب | Create G/L account |
| `FS02` | تغيير حساب | Change G/L account |
| `FS03` | عرض حساب | Display G/L account |
| `F.10` | قائمة الحسابات (دليل الحسابات) | List of accounts (chart) |

### القيود المتكررة

| الكود | العملية | Transaction |
|---|---|---|
| `FBD1` | إنشاء قيد متكرر | Create recurring entry |
| `FBD2` | تغيير قيد متكرر | Change recurring entry |
| `FBD3` | عرض قيد متكرر | Display recurring entry |
| `F.15` | قائمة القيود المتكررة | List of recurring entries |
| `F.14` | ترحيل القيود المتكررة المستحقة | Post due recurring entries |

### المقبوضات والمدفوعات

| الكود | العملية | Transaction |
|---|---|---|
| `F-28` | سند قبض من عميل | Incoming payment |
| `F-53` | سند صرف لمورد | Outgoing payment |
| `FBZP` | قائمة السندات | List of vouchers |
| `ZFP2` | تغيير سند (الطريقة والمرجع) | Change voucher (method, reference) |
| `F-32` | استخدام دفعة مقدمة في الفواتير | Clear an advance against invoices |
| `FBRA` | إلغاء سند | Void a voucher |

### البنك والعملات

| الكود | العملية | Transaction |
|---|---|---|
| `FEBAN` | التسوية البنكية | Bank reconciliation |
| `FF_5` | استيراد كشف بنك | Import bank statement |
| `FF7A` | التدفقات النقدية | Cash flow |
| `TBD4` | أسعار الصرف: يدوي أو من نشرات البنوك والسوق الموازي | Exchange rates: by hand, or from the banks and the parallel market |
| `TBDM` | تحديث أسعار الصرف الآن | Update exchange rates now |
| `FAGL_FC_VAL` | إعادة تقييم العملات | Foreign currency valuation |
| `ZOB1` | إنشاء عملة وسعر صرف | Create currency and rate |
| `ZOB2` | تغيير عملة وسعر صرف | Change currency and rate |
| `ZOB3` | عرض عملة وسعر صرف | Display currency and rate |
| `OB08` | قائمة العملات وأسعار الصرف | List of currencies and rates |

### التقارير

| الكود | العملية | Transaction |
|---|---|---|
| `FF7B` | توقع السيولة 13 أسبوعاً | Cash forecast, 13 weeks |
| `F.08` | ميزان المراجعة | Trial balance |
| `ZPL` | قائمة الدخل | Income statement |
| `F.01` | المركز المالي | Balance sheet |
| `FBL3N` | كشف حساب | Account statement |
| `FBL5N` | أعمار الذمم | Ageing of receivables and payables |
| `ZVAT` | الإقرار الضريبي | VAT return |
| `CX20` | القوائم الموحدة للمجموعة | Consolidated statements |

### الإقفال والضرائب

| الكود | العملية | Transaction |
|---|---|---|
| `OB52` | فتح وإقفال الفترات المالية | Open and close periods |
| `F.16` | إقفال السنة المالية | Close the fiscal year |
| `F.03` | مطابقة الإدارات | Reconciliation |
| `ZTX1` | إنشاء ضريبة | Create tax |
| `ZTX2` | تغيير ضريبة | Change tax |
| `ZTX3` | عرض ضريبة | Display tax |
| `FTXP` | قائمة الضرائب | List of taxes |

### الأصول الثابتة (AA)

| الكود | العملية | Transaction |
|---|---|---|
| `ABZON` | شراء أصل ثابت | Acquire a fixed asset |
| `AS02` | تغيير بيانات أصل | Change asset master |
| `AR01` | قائمة الأصول الثابتة | List of fixed assets |
| `AFAB` | تشغيل الإهلاك | Run depreciation |
| `ABAVN` | استبعاد أصل | Dispose of an asset |

## محاسبة التكاليف (CO)

### مراكز التكلفة والموازنات

| الكود | العملية | Transaction |
|---|---|---|
| `KS01` | إنشاء مركز تكلفة | Create cost center |
| `KS02` | تغيير مركز تكلفة | Change cost center |
| `KS03` | عرض مركز تكلفة | Display cost center |
| `KS13` | قائمة مراكز التكلفة | List of cost centers |
| `KSB1` | ربحية مراكز التكلفة | Cost center results |
| `KP06` | إنشاء بند موازنة | Create budget item |
| `ZKP2` | تغيير بند موازنة | Change budget item |
| `KP07` | عرض بند موازنة | Display budget item |
| `ZKP` | قائمة الموازنات | List of budgets |
| `KP65` | الموازنة مقابل الفعلي | Budget against actual |

## الموارد البشرية (HR)

### الموظفون والأقسام

| الكود | العملية | Transaction |
|---|---|---|
| `PA40` | إنشاء موظف | Create employee |
| `PA30` | تغيير موظف | Change employee |
| `PA20` | عرض موظف | Display employee |
| `PA00` | قائمة الموظفين | List of employees |
| `PPOC` | إنشاء قسم | Create department |
| `PPOM` | تغيير قسم | Change department |
| `PPOS` | عرض قسم | Display department |
| `PPOME` | قائمة الأقسام | List of departments |

### الحضور والإجازات

| الكود | العملية | Transaction |
|---|---|---|
| `PA61` | إنشاء سجل حضور | Create attendance record |
| `PA62` | تغيير سجل حضور | Change attendance record |
| `PA51` | عرض سجل حضور | Display attendance record |
| `PT64` | قائمة الحضور والعمل الإضافي | List of attendance and overtime |
| `ZLV1` | طلب إجازة | Request leave |
| `ZLV4` | تغيير طلب إجازة | Change leave request |
| `PTARQ` | قائمة الإجازات | List of leave |
| `ZLV2` | اعتماد إجازة | Approve leave |
| `ZLV3` | رفض إجازة | Reject leave |

### مصروفات الموظفين

| الكود | العملية | Transaction |
|---|---|---|
| `PR05` | مطالبة مصروفات | Claim expenses |
| `PR02` | تغيير مطالبة مصروفات | Change expense claim |
| `PR03` | عرض مطالبة مصروفات | Display expense claim |
| `PREX` | قائمة مطالبات المصروفات | List of expense claims |
| `PRAP` | اعتماد مطالبة مصروفات | Approve expense claim |
| `PRRJ` | رفض مطالبة مصروفات | Reject expense claim |
| `PRPY` | صرف مطالبة مصروفات | Pay expense claim |

### الرواتب ونهاية الخدمة

| الكود | العملية | Transaction |
|---|---|---|
| `PC00` | احتساب رواتب شهر | Calculate payroll |
| `ZPY3` | عرض مسيّر رواتب | Display payroll run |
| `PA03` | قائمة مسيّرات الرواتب | List of payroll runs |
| `ZPY1` | إعادة احتساب مسيّر | Recalculate payroll |
| `PCP0` | اعتماد وترحيل مسيّر | Post payroll |
| `ZPY2` | صرف الرواتب | Pay salaries |
| `ZEOS` | مكافأة نهاية الخدمة وتصفيتها | End-of-service benefits and settlement |
| `ZEOS1` | احتساب مخصص نهاية الخدمة | Provide for end of service |

## الصيانة (PM)

### المعدات والمركبات

| الكود | العملية | Transaction |
|---|---|---|
| `IE01` | إنشاء معدة أو مركبة | Create equipment |
| `IE02` | تغيير معدة أو مركبة | Change equipment |
| `IE03` | عرض معدة أو مركبة | Display equipment |
| `IH08` | قائمة المعدات والمركبات | List of equipment |

### أوامر الصيانة

| الكود | العملية | Transaction |
|---|---|---|
| `IW31` | إنشاء أمر صيانة | Create maintenance order |
| `IW32` | تغيير أمر صيانة | Change maintenance order |
| `IW33` | عرض أمر صيانة | Display maintenance order |
| `IW38` | قائمة أوامر الصيانة | List of maintenance orders |
| `IP30` | إنشاء أوامر الصيانة الدورية المستحقة | Open orders for service that is due |
| `IW41` | إنجاز أمر صيانة وصرف قطع الغيار | Complete order and issue spare parts |

## خدمة العملاء (CS)

### تذاكر الخدمة

| الكود | العملية | Transaction |
|---|---|---|
| `IW51` | إنشاء تذكرة | Create ticket |
| `IW52` | تغيير تذكرة | Change ticket |
| `IW53` | عرض تذكرة | Display ticket |
| `IW58` | قائمة التذاكر | List of tickets |
| `IWBK` | حل تذكرة | Solve ticket |

## إدارة المشاريع (PS)

### المشاريع والمهام

| الكود | العملية | Transaction |
|---|---|---|
| `CJ01` | إنشاء مشروع | Create project |
| `CJ02` | تغيير مشروع | Change project |
| `CJ03` | عرض مشروع | Display project |
| `CJ20N` | قائمة المشاريع | List of projects |
| `CN21` | إنشاء مهمة | Create task |
| `CN22` | تغيير مهمة | Change task |
| `CN23` | عرض مهمة | Display task |
| `CN41` | قائمة المهام | List of tasks |
| `DP91` | فوترة ساعات مشروع | Bill project hours |

### الساعات

| الكود | العملية | Transaction |
|---|---|---|
| `CAT2` | تسجيل ساعات | Log hours |
| `ZCAT2` | تغيير ساعات مسجلة | Change logged hours |
| `CADO` | قائمة الساعات | List of timesheets |
| `CAPS` | اعتماد ساعات | Approve hours |

## مالي الشخصي (ME)

### نظرة عامة

| الكود | العملية | Transaction |
|---|---|---|
| `ZME` | مالي الشخصي | My money |
| `ZMZK` | حاسبة الزكاة | Zakat calculator |

### الدخل والمصروف

| الكود | العملية | Transaction |
|---|---|---|
| `ZYE1` | إنشاء حركة شخصية | Create personal entry |
| `ZYE2` | تغيير حركة شخصية | Change personal entry |
| `ZYE3` | عرض حركة شخصية | Display personal entry |
| `ZYE4` | قائمة حركاتي | List of my entries |
| `ZYW1` | إنشاء محفظة أو حساب | Create wallet |
| `ZYW2` | تغيير محفظة أو حساب | Change wallet |
| `ZYW3` | عرض محفظة أو حساب | Display wallet |
| `ZYW4` | قائمة محافظي وحساباتي | List of my wallets |
| `ZYB1` | إنشاء ميزانية شهرية | Create monthly budget |
| `ZYB2` | تغيير ميزانية شهرية | Change monthly budget |
| `ZYB3` | عرض ميزانية شهرية | Display monthly budget |
| `ZYB4` | قائمة ميزانياتي | List of my budgets |

### الأهداف والديون والفواتير

| الكود | العملية | Transaction |
|---|---|---|
| `ZYG1` | إنشاء هدف ادخار | Create savings goal |
| `ZYG2` | تغيير هدف ادخار | Change savings goal |
| `ZYG3` | عرض هدف ادخار | Display savings goal |
| `ZYG4` | قائمة أهدافي | List of my goals |
| `ZYG5` | ادخار مبلغ لهدف | Save for a goal |
| `ZYD1` | إنشاء دين | Create debt |
| `ZYD2` | تغيير دين | Change debt |
| `ZYD3` | عرض دين | Display debt |
| `ZYD4` | قائمة ديوني | List of my debts |
| `ZYD5` | تسجيل سداد دين | Record repayment |
| `ZYR1` | إنشاء فاتورة متكررة | Create recurring bill |
| `ZYR2` | تغيير فاتورة متكررة | Change recurring bill |
| `ZYR3` | عرض فاتورة متكررة | Display recurring bill |
| `ZYR4` | قائمة فواتيري المتكررة | List of my recurring bills |
| `ZYR5` | سداد فاتورة متكررة | Pay recurring bill |

### مهامي

| الكود | العملية | Transaction |
|---|---|---|
| `ZYT1` | إنشاء مهمة أو ملاحظة | Create personal task |
| `ZYT2` | تغيير مهمة أو ملاحظة | Change personal task |
| `ZYT3` | عرض مهمة أو ملاحظة | Display personal task |
| `ZYT4` | قائمة مهامي وملاحظاتي | List of my tasks |

## الأدوات والإدارة (BC)

### المستخدمون

| الكود | العملية | Transaction |
|---|---|---|
| `SU01` | المستخدمون والصلاحيات | Users and roles |
| `ZSU1` | إنشاء مستخدم | Create user |
| `PFCG` | إنشاء دور وصلاحياته | Create role |
| `SU3` | بياناتي وكلمة المرور | Own data and password |

### ربط الأجهزة

| الكود | العملية | Transaction |
|---|---|---|
| `ZLINK` | ربط الهواتف برمز QR والأجهزة المرتبطة | Link phones by QR code, and the linked devices |
| `ZLINK_PC` | ربط الحواسيب برابط أو صورة أو ملف | Link computers by a link, picture or file |

### تقارير الأداء

| الكود | العملية | Transaction |
|---|---|---|
| `ZPAN` | تحليل العمليات وتقريره | Process analysis and report |
| `ZRM_ALL` | التقرير الشهري: الشركة ككل | Monthly report: the whole company |
| `ZRD_ALL` | التقرير اليومي: الشركة ككل | Daily report: the whole company |
| `ZRY_ALL` | التقرير السنوي: الشركة ككل | Yearly report: the whole company |
| `ZRM_SD` | التقرير الشهري: المبيعات | Monthly report: sales |
| `ZRD_SD` | التقرير اليومي: المبيعات | Daily report: sales |
| `ZRY_SD` | التقرير السنوي: المبيعات | Yearly report: sales |
| `ZRM_MM` | التقرير الشهري: المشتريات | Monthly report: purchasing |
| `ZRD_MM` | التقرير اليومي: المشتريات | Daily report: purchasing |
| `ZRY_MM` | التقرير السنوي: المشتريات | Yearly report: purchasing |
| `ZRM_LE` | التقرير الشهري: المخزون | Monthly report: inventory |
| `ZRD_LE` | التقرير اليومي: المخزون | Daily report: inventory |
| `ZRY_LE` | التقرير السنوي: المخزون | Yearly report: inventory |
| `ZRM_TR` | التقرير الشهري: الشحن والتوزيع | Monthly report: shipping |
| `ZRD_TR` | التقرير اليومي: الشحن والتوزيع | Daily report: shipping |
| `ZRY_TR` | التقرير السنوي: الشحن والتوزيع | Yearly report: shipping |
| `ZRM_PP` | التقرير الشهري: الإنتاج | Monthly report: production |
| `ZRD_PP` | التقرير اليومي: الإنتاج | Daily report: production |
| `ZRY_PP` | التقرير السنوي: الإنتاج | Yearly report: production |
| `ZRM_FI` | التقرير الشهري: المالية | Monthly report: finance |
| `ZRD_FI` | التقرير اليومي: المالية | Daily report: finance |
| `ZRY_FI` | التقرير السنوي: المالية | Yearly report: finance |
| `ZRM_HR` | التقرير الشهري: الموارد البشرية | Monthly report: human resources |
| `ZRD_HR` | التقرير اليومي: الموارد البشرية | Daily report: human resources |
| `ZRY_HR` | التقرير السنوي: الموارد البشرية | Yearly report: human resources |
| `ZRM_PM` | التقرير الشهري: الصيانة | Monthly report: maintenance |
| `ZRD_PM` | التقرير اليومي: الصيانة | Daily report: maintenance |
| `ZRY_PM` | التقرير السنوي: الصيانة | Yearly report: maintenance |
| `ZRM_CS` | التقرير الشهري: العملاء والخدمة | Monthly report: customers and service |
| `ZRD_CS` | التقرير اليومي: العملاء والخدمة | Daily report: customers and service |
| `ZRY_CS` | التقرير السنوي: العملاء والخدمة | Yearly report: customers and service |
| `ZRM_PS` | التقرير الشهري: المشاريع | Monthly report: projects |
| `ZRD_PS` | التقرير اليومي: المشاريع | Daily report: projects |
| `ZRY_PS` | التقرير السنوي: المشاريع | Yearly report: projects |
| `ZRM_QM` | التقرير الشهري: الجودة | Monthly report: quality |
| `ZRD_QM` | التقرير اليومي: الجودة | Daily report: quality |
| `ZRY_QM` | التقرير السنوي: الجودة | Yearly report: quality |

### الجودة وشهادات ISO

| الكود | العملية | Transaction |
|---|---|---|
| `ZISO1` | إنشاء شهادة مطابقة | Create certificate |
| `ZISO2` | تغيير شهادة مطابقة | Change certificate |
| `ZISO3` | عرض شهادة مطابقة | Display certificate |
| `ZISO` | قائمة الشهادات وفحصها | List of certificates and their checks |
| `ZISO_VER` | تسجيل التحقق من شهادة | Record a certificate check |
| `ZISO_CHK` | فحص الجاهزية لشهادات ISO | ISO readiness check |

### الطباعة والمخرجات

| الكود | العملية | Transaction |
|---|---|---|
| `NACE` | مركز الطباعة والمخرجات | Output centre |
| `ZPVA` | طباعة عروض الأسعار وأوامر البيع | Print quotations and sales orders |
| `VF31` | طباعة فواتير العملاء | Print customer invoices |
| `VL71` | طباعة سندات التسليم والاستلام | Print delivery and receipt notes |
| `VL74` | طباعة أوامر التجهيز والتسليم | Print picking and delivery orders |
| `ME9F` | طباعة أوامر الشراء | Print purchase orders |
| `ME9A` | طباعة طلبات عروض الأسعار | Print requests for quotation |
| `ME9K` | طباعة عقود التوريد | Print supply contracts |
| `ZPPR` | طباعة طلبات الشراء | Print purchase requisitions |
| `ZPMR` | طباعة فواتير الموردين | Print supplier invoices |
| `MB90` | طباعة المستندات المادية | Print material documents |
| `ZPST` | طباعة أوامر النقل | Print stock transfers |
| `LT31` | طباعة قوائم الالتقاط | Print pick lists |
| `ZPQA` | طباعة تقارير الفحص | Print inspection reports |
| `CO04` | طباعة أوامر الإنتاج | Print production orders |
| `IW3D` | طباعة أوامر الصيانة | Print maintenance orders |
| `FBZ5` | طباعة سندات القبض والصرف | Print receipt and payment vouchers |
| `ZPFB` | طباعة سندات القيد | Print journal vouchers |
| `ZPPY` | طباعة قسائم الرواتب | Print payslips |
| `ZPEX` | طباعة مطالبات المصروفات | Print expense claims |
| `ZPLB` | ملصقات باركود الأصناف | Item barcode labels |
| `ZPLT` | ملصقات التشغيلات والأرقام التسلسلية | Batch and serial number labels |
| `ZPBN` | ملصقات الرفوف | Bin labels |
| `ZPEQ` | ملصقات المعدات | Equipment labels |
| `SP01` | سجل المخرجات | Output log |
| `SPAD` | إعدادات الطباعة | Print settings |

### النظام

| الكود | العملية | Transaction |
|---|---|---|
| `SPRO` | الإعدادات | Settings |
| `OB22` | عملة الشركة: جنيه سوداني أو دولار | Company currency: pound or dollar |
| `OX02` | الشركات | Companies |
| `ZOX1` | إنشاء شركة | Create company |
| `SOST` | البريد الصادر | Outgoing mail |
| `SM20` | سجل التدقيق | Audit trail |
| `LSMW` | استيراد من إكسل | Import from Excel |
| `ZDASH` | لوحة المتابعة | Dashboard |
| `ZADV` | المستشار الذكي | Smart adviser |
| `ZRCA` | كاشف الأسباب الجذرية وعلاجها | Root cause finder and repair |
| `ZRCA_RUN` | فحص الأسباب الجذرية الآن | Look for root causes now |
| `ZRCA_TOP` | الأسباب الأكثر أثراً | Causes with the most effect |
| `ZRCA_HIST` | المشكلات التي انتهت وعلاجها | Finished problems and their remedies |
| `ZRCA_PREV` | الإجراءات الوقائية ومتابعتها | Preventive actions and follow-up |
| `ZRCA_SET` | إعداد العلاج التلقائي | Automatic repair settings |
| `SQ01` | منشئ التقارير | Report builder |
| `SE93` | دليل أكواد العمليات | Transaction codes |
| `S000` | القائمة الرئيسية | Easy access |

</div>
