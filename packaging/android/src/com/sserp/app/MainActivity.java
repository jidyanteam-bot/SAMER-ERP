package com.sserp.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** The interface of SAMER ERP, either of the system on this device or of a server; the choice is made once. */
public class MainActivity extends Activity {
  /** Arabic on an Arabic device, English on any other. */
  static final boolean ARABIC = "ar".equals(java.util.Locale.getDefault().getLanguage());
  static String tr(String ar, String en) { return ARABIC ? ar : en; }
  private FrameLayout root;
  private WebView web;
  private static final String LOCAL = "local", DEMO = "demo", LINK = "link"; // stored in place of an address: the system, or its sample company, runs on this device
  private boolean here() { return LOCAL.equals(choice) || DEMO.equals(choice); }
  private String choice; // LOCAL or the address of a server
  private String server; // scheme://host[:port] of what is shown now
  private Link link; // the computer this phone is linked to; kept until one of the two ends it, also while the phone shows its own system
  private Thread work;
  private byte[] pendingFile;
  private ValueCallback<Uri[]> chooser;
  private boolean failed;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    root = new FrameLayout(this);
    root.setBackgroundColor(0xFF12284C);
    root.setOnApplyWindowInsetsListener((v, i) -> { // keep clear of system bars and the keyboard
      v.setPadding(i.getSystemWindowInsetLeft(), i.getSystemWindowInsetTop(), i.getSystemWindowInsetRight(), i.getSystemWindowInsetBottom());
      return i.consumeSystemWindowInsets();
    });
    setContentView(root);
    choice = getPreferences(MODE_PRIVATE).getString("server", null);
    link = Link.load(getPreferences(MODE_PRIVATE).getString("link", null));
    if (!invited(getIntent())) start();
  }
  private void start() { if (choice == null) welcome(null); else begin(); }
  @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); invited(i); }
  /** Opened through a link. Any web page can do that, so nothing happens before the user agrees. */
  private boolean invited(Intent i) {
    Uri u = i.getData();
    if (u == null || !"samererp".equals(u.getScheme()) || (i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
    setIntent(new Intent());
    Link.Invite v = Link.read(u.getQueryParameter("u"));
    if (v == null || work != null) return false;
    if (web == null) welcome(null);
    offer(v);
    return true;
  }

  private void choose(String c) { choice = c; getPreferences(MODE_PRIVATE).edit().putString("server", c).apply(); begin(); }
  private void begin() {
    if (LINK.equals(choice)) { if (link == null) welcome(null); else connect(); }
    else if (!here()) { server = choice; open(); }
    else if (LOCAL.equals(choice) && !Engine.hasData(this)) firstUse(null);
    else startLocal(null, null);
  }

  // ── linked to a computer ──
  private void offer(Link.Invite v) {
    String m = tr("ربط هذا الجوال بـ «", "Link this phone to “") + v.name + tr("»؟\n", "”?\n") + v.addresses.get(0) + (link == null ? "" : tr("\n\nينتهي بذلك ربطه الحالي بـ «", "\n\nThis ends its present link to “") + link.name + tr("».", "”."));
    new AlertDialog.Builder(this).setMessage(m).setPositiveButton(tr("ربط", "Link"), (d, w) -> {
      Link old = link, made[] = { null };
      background(tr("يجري الربط بالكمبيوتر…", "Linking to the computer…"), () -> {
        made[0] = Link.join(v, android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL, ARABIC);
        if (made[0] == null) throw new Exception(tr("لا يمكن الوصول إلى الكمبيوتر. تأكد أنه يعمل، وأن الجوال على شبكة Wi-Fi نفسها، وأن الاتصال من الشبكة مسموح فيه.", "The computer cannot be reached. Check that it is on, that the phone is on the same Wi-Fi network, and that it allows connections from the network."));
        if (old != null) old.leave();
      }, () -> { if (old != null) forget(); keep(made[0]); choose(LINK); }, tr("لم يتم الربط.", "Not linked."));
    }).setNegativeButton(tr("إلغاء", "Cancel"), null).show();
  }
  private void keep(Link l) { link = l; getPreferences(MODE_PRIVATE).edit().putString("link", l.save()).apply(); }
  private void forget() {
    if (link != null) for (String a : link.addresses) for (String c : new String[] { "dev", "sid" }) CookieManager.getInstance().setCookie(a, c + "=; Path=/; Max-Age=0");
    link = null; android.content.SharedPreferences.Editor e = getPreferences(MODE_PRIVATE).edit().remove("link");
    if (LINK.equals(choice)) { choice = null; e.remove("server"); }
    e.apply();
  }
  /** Finds the computer, also when the router gave it another address, and opens its system already signed in. */
  private void connect() {
    Link l = link; Link.Found[] f = { null };
    background(tr("يجري الاتصال بالكمبيوتر المرتبط…", "Connecting to the linked computer…"), () -> f[0] = l.find(), () -> {
      if (l != link || !LINK.equals(choice)) return;
      if (f[0].ended) { String n = l.name; forget(); welcome(tr("انتهى ربط هذا الجوال بـ «", "The link of this phone to “") + n + tr("». للربط من جديد امسح رمزاً جديداً.", "” has ended. To link again, scan a new code.")); return; }
      if (f[0].address == null) { away(); return; }
      if (!f[0].address.equals(l.addresses.get(0))) keep(l.at(f[0].address));
      server = f[0].address;
      CookieManager.getInstance().setCookie(server, "dev=" + l.key + "; Path=/; HttpOnly; SameSite=Strict" + (server.startsWith("https") ? "; Secure" : ""), ok -> { if (link != null && LINK.equals(choice)) open(); });
    }, tr("تعذر الاتصال.", "Could not connect."));
  }
  private void away() {
    LinearLayout box = page();
    box.addView(text(tr("الكمبيوتر الرئيسي «", "The main computer “") + link.name + tr("» غير متاح الآن. تأكد أنه يعمل وأن الجوال على الشبكة نفسها. الربط باقٍ كما هو.", "” cannot be reached now. Check that it is on and that the phone is on the same network. The link stays as it is."), 15, 0xFF55647D));
    button(box, tr("إعادة المحاولة", "Try again"), this::connect);
    button(box, tr("خيارات أخرى", "Other options"), () -> welcome(null));
  }
  private void unlink() {
    new AlertDialog.Builder(this).setMessage(tr("إنهاء ربط هذا الجوال بـ «", "End the link of this phone to “") + link.name + tr("»؟ للعودة يلزم مسح رمز جديد.", "”? To return, a new code must be scanned."))
      .setPositiveButton(tr("إنهاء الربط", "Unlink"), (d, w) -> { Link l = link; background(tr("يجري إنهاء الربط…", "Ending the link…"), l::leave, () -> { forget(); welcome(null); }, ""); })
      .setNegativeButton(tr("إلغاء", "Cancel"), null).show();
  }

  // ── the camera ──
  private java.util.function.Consumer<Boolean> asked;
  private void camera(java.util.function.Consumer<Boolean> then) {
    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) { then.accept(true); return; }
    if (asked != null) asked.accept(false);
    asked = then; requestPermissions(new String[] { Manifest.permission.CAMERA }, 7);
  }
  @Override public void onRequestPermissionsResult(int request, String[] names, int[] results) {
    if (request != 7 || asked == null) return;
    java.util.function.Consumer<Boolean> then = asked; asked = null; then.accept(results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED);
  }
  private static final String SCAN = "https://scan.samererp.invalid"; // not on the internet: answered from the app itself; the camera needs a https page
  private void scan() {
    page(); root.removeAllViews();
    WebView v = web = new WebView(this);
    v.getSettings().setJavaScriptEnabled(true); v.getSettings().setMediaPlaybackRequiresUserGesture(false); v.getSettings().setAllowFileAccess(false);
    v.addJavascriptInterface(new Scan(), "SamerScan");
    server = SCAN;
    v.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) { return true; }
      @Override public WebResourceResponse shouldInterceptRequest(WebView w, WebResourceRequest r) {
        String f = r.getUrl().getPath(); f = f == null || f.equals("/") ? "index.html" : f.substring(1);
        String type = f.endsWith(".html") ? "text/html" : f.endsWith(".js") ? "text/javascript" : f.endsWith(".wasm") ? "application/wasm" : null;
        try { if (type != null && SCAN.equals(origin(r.getUrl())) && !f.contains("/")) return new WebResourceResponse(type, type.startsWith("text") ? "utf-8" : null, getAssets().open("scan/" + f)); } catch (java.io.IOException ignored) { }
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", new java.util.HashMap<>(), new java.io.ByteArrayInputStream(new byte[0]));
      }
      @android.annotation.TargetApi(26) @Override public boolean onRenderProcessGone(WebView w, RenderProcessGoneDetail d) { if (w == web) welcome(null); else w.destroy(); return true; }
    });
    v.setWebChromeClient(new Chrome());
    root.addView(v, new FrameLayout.LayoutParams(-1, -1));
    v.loadUrl(SCAN + "/?ar=" + (ARABIC ? 1 : 0));
  }
  private class Scan {
    /** True when this is the code of a computer; the camera then stops. */
    @JavascriptInterface public boolean code(String text) { Link.Invite v = Link.read(text); if (v == null) return false; runOnUiThread(() -> { if (web == null || !SCAN.equals(server)) return; welcome(null); offer(v); }); return true; }
    @JavascriptInterface public void back() { runOnUiThread(() -> welcome(null)); }
    @JavascriptInterface public void paste() { runOnUiThread(() -> pasteLink()); }
  }
  private void pasteLink() {
    LinearLayout box = page();
    box.addView(text(tr("الصق رابط الربط كما وصلك من الكمبيوتر.", "Paste the link as you received it from the computer."), 15, 0xFF55647D));
    EditText input = input(box, tr("رابط الربط", "Link"), "http://192.168.1.10:3939/link#…", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    button(box, tr("ربط", "Link"), () -> { Link.Invite v = Link.read(input.getText().toString()); if (v == null) input.setError(tr("ليس رابط ربط صحيحاً", "Not a valid link")); else offer(v); });
    button(box, tr("رجوع", "Back"), () -> welcome(null));
  }

  private interface Job { void run() throws Exception; }
  /** Runs something slow behind a waiting screen. */
  private void background(String message, Job job, Runnable then, String failure) {
    LinearLayout box = page();
    box.addView(new ProgressBar(this));
    box.addView(text(message, 16, 0xFF14233D));
    work = new Thread(() -> {
      String error = null;
      try { job.run(); } catch (Exception e) { android.util.Log.e("SAMERERP", failure, e); error = failure + (e.getMessage() == null ? "" : "\n" + e.getMessage()); }
      String result = error;
      runOnUiThread(() -> { work = null; if (isDestroyed()) return; if (result == null) then.run(); else welcome(result); });
    });
    work.start();
  }
  private void startLocal(String email, String password) {
    boolean demo = DEMO.equals(choice);
    background(demo && !Engine.hasData(this, true) ? tr("يجري تجهيز الشركة التجريبية: ستة أشهر من النشاط بتواريخ حديثة. قد يستغرق ذلك دقائق في المرة الأولى، فأبقِ التطبيق مفتوحاً…", "Preparing the sample company: six months of activity with recent dates. The first time can take some minutes. Keep the app open…") : password == null ? tr("يجري تشغيل النظام…", "Starting the system…") : tr("يجري تجهيز النظام على جهازك للمرة الأولى. قد يستغرق ذلك دقيقة أو أكثر…", "Preparing the system on your device for the first time. This can take a minute or more…"), () -> server = Engine.start(getApplicationContext(), demo, email, password), this::open, tr("تعذر تشغيل النظام على هذا الجهاز.", "Could not start the system on this device."));
  }
  /** Android may have stopped the system while another app was in front. */
  @Override protected void onResume() {
    super.onResume();
    if (here() && web != null && work == null && !Engine.running(DEMO.equals(choice))) startLocal(null, null);
  }

  private LinearLayout page() {
    if (web != null) { web.destroy(); web = null; }
    root.removeAllViews();
    int p = dp(24);
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER);
    box.setLayoutDirection(ARABIC ? View.LAYOUT_DIRECTION_RTL : View.LAYOUT_DIRECTION_LTR);
    box.setPadding(p, p, p, p);
    ImageView logo = new ImageView(this);
    logo.setImageResource(R.drawable.logo);
    box.addView(logo, new LinearLayout.LayoutParams(p * 3, p * 3));
    box.addView(text("SAMER ERP", 24, 0xFF12284C));
    ScrollView scroll = new ScrollView(this);
    scroll.setFillViewport(true);
    scroll.setBackgroundColor(0xFFFFFFFF);
    scroll.addView(box, new FrameLayout.LayoutParams(-1, -2));
    root.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
    return box;
  }
  private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density); }
  /** The first button of a screen is the main one: filled navy; the others are outlined. */
  private void button(LinearLayout box, String label, Runnable run) {
    Button b = new Button(this);
    boolean main = box.findViewWithTag("main") == null;
    if (main) b.setTag("main");
    GradientDrawable shape = new GradientDrawable();
    float wide = dp(18), tight = dp(6); // the leaf of the logo
    shape.setCornerRadii(new float[] {wide, wide, tight, tight, wide, wide, tight, tight});
    shape.setColor(main ? 0xFF12284C : 0xFFFFFFFF);
    if (!main) shape.setStroke(dp(1), 0xFF8593AA);
    b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33A9C1E8), shape, null));
    b.setTextColor(main ? 0xFFFFFFFF : 0xFF2B559C); b.setStateListAnimator(null); b.setMinHeight(dp(50));
    b.setText(label); b.setAllCaps(false); b.setTextSize(16);
    b.setOnClickListener(v -> run.run());
    LinearLayout.LayoutParams l = new LinearLayout.LayoutParams(-1, -2);
    l.topMargin = dp(8);
    box.addView(b, l);
  }
  private EditText input(LinearLayout box, String label, String hint, int type) {
    EditText i = new EditText(this);
    i.setInputType(type); i.setSingleLine(); i.setHint(hint); i.setContentDescription(label); i.setTextDirection(View.TEXT_DIRECTION_LTR);
    if (type == PASSWORD) i.setTransformationMethod(android.text.method.PasswordTransformationMethod.getInstance());
    TextView t = text(label, 14, 0xFF55647D);
    t.setGravity(Gravity.START); t.setPadding(0, dp(8), 0, 0);
    box.addView(t, new LinearLayout.LayoutParams(-1, -2));
    box.addView(i, new LinearLayout.LayoutParams(-1, -2));
    return i;
  }
  private static final int PASSWORD = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD;

  private void welcome(String error) {
    LinearLayout box = page();
    if (error != null) { TextView e = text(error, 14, 0xFFB3261E); e.setTextIsSelectable(true); box.addView(e); }
    boolean can = Engine.supported(this), has = Engine.hasData(this);
    if (link != null) {
      box.addView(text(tr("هذا الجوال مرتبط بـ «", "This phone is linked to “") + link.name + tr("».", "”."), 15, 0xFF14233D));
      button(box, tr("فتح النظام المرتبط", "Open the linked system"), () -> choose(LINK));
      button(box, tr("إنهاء الربط", "Unlink"), this::unlink);
    } else {
      box.addView(text(tr("ربط بالكمبيوتر: امسح الرمز الظاهر على الكمبيوتر، ويعمل الجميع على البيانات نفسها لحظة بلحظة.", "Link to a computer: scan the code on its screen, and everyone works on the same data at the same moment."), 15, 0xFF55647D));
      button(box, tr("مسح رمز الكمبيوتر", "Scan the code of a computer"), this::scan);
    }
    if (can) {
      box.addView(text(tr("على هذا الجهاز: النظام كاملاً مع بياناته في جوالك، ويعمل بلا إنترنت.", "On this device: the whole system and its data on your phone. Works without internet."), 15, 0xFF55647D));
      button(box, tr("استخدام النظام على هذا الجهاز", "Use the system on this device"), () -> choose(LOCAL));
      button(box, tr("تجربة ببيانات جاهزة", "Try with sample data"), () -> {
        if (!Engine.hasData(this, true)) { choose(DEMO); return; }
        new AlertDialog.Builder(this).setMessage(tr("لديك شركة تجريبية على هذا الجهاز. البدء من جديد يمسح ما غيّرته فيها ويجدد تواريخها، ولا يمس بياناتك الحقيقية.", "There is a sample company on this device. Starting again erases your changes in it and renews its dates; your real data is not touched."))
          .setPositiveButton(tr("متابعة", "Continue"), (d, w) -> choose(DEMO))
          .setNegativeButton(tr("من جديد", "Start again"), (d, w) -> background(tr("يجري المسح…", "Erasing…"), () -> Engine.forgetDemo(getApplicationContext()), () -> choose(DEMO), tr("تعذر المسح.", "Could not erase."))).show();
      });
      box.addView(text(tr("شركة تجريبية بستة أشهر من النشاط، منفصلة تماماً عن بياناتك.", "A sample company with six months of activity, fully separate from your data."), 13, 0xFF55647D));
    }
    box.addView(text(tr("مع فريق العمل: اتصل بخادم الشركة ليعمل الجميع على البيانات نفسها.", "With your team: connect to the company server so that everyone works on the same data."), 15, 0xFF55647D));
    button(box, tr("الاتصال بخادم", "Connect to a server"), () -> askServer(null));
    if (!can) return;
    if (has) button(box, tr("حفظ نسخة احتياطية من بيانات هذا الجهاز", "Back up the data on this device"), () -> {
      String name = "SAMER-ERP-" + new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT).format(new java.util.Date()) + ".zip";
      try { startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/zip").putExtra(Intent.EXTRA_TITLE, name), 3); }
      catch (ActivityNotFoundException e) { Toast.makeText(this, tr("تعذر الحفظ", "Could not save"), Toast.LENGTH_LONG).show(); }
    });
    Runnable pick = () -> {
      try { startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), 4); }
      catch (ActivityNotFoundException e) { Toast.makeText(this, tr("تعذر فتح الملفات", "Could not open files"), Toast.LENGTH_LONG).show(); }
    };
    button(box, tr("استعادة نسخة احتياطية", "Restore a backup"), () -> {
      if (!has) { pick.run(); return; }
      new AlertDialog.Builder(this).setMessage(tr("ستحل النسخة محل كل البيانات الموجودة الآن على هذا الجهاز، ولا يمكن التراجع.", "The backup replaces all data now on this device. This cannot be undone.")).setPositiveButton(tr("اختيار النسخة", "Choose the backup"), (d, w) -> pick.run()).setNegativeButton(tr("إلغاء", "Cancel"), null).show();
    });
  }

  private void firstUse(String error) {
    LinearLayout box = page();
    box.addView(text(tr("اختر بيانات الدخول إلى نظامك. احفظها جيداً: البيانات على جهازك وحده، ولا توجد جهة تستطيع استعادة كلمة المرور.", "Choose how you will sign in. Keep it safe: the data is on your device only, and nobody can recover the password."), 15, 0xFF55647D));
    EditText email = input(box, tr("بريدك في الشركة (ما قبل @ هو اسم المستخدم للدخول)", "Your company e-mail (the part before @ is your user name)"), "you@example.com", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
    EditText pass = input(box, tr("كلمة المرور (10 أحرف فأكثر)", "Password (10 characters or more)"), "", PASSWORD);
    if (error != null) box.addView(text(error, 14, 0xFFB3261E));
    button(box, tr("بدء الاستخدام", "Start"), () -> {
      String e = email.getText().toString().trim(), p = pass.getText().toString();
      if (!android.util.Patterns.EMAIL_ADDRESS.matcher(e).matches()) { email.setError(tr("اكتب بريداً صحيحاً", "Enter a valid e-mail")); return; }
      if (p.length() < 10) { pass.setError(tr("10 أحرف على الأقل", "At least 10 characters")); return; }
      startLocal(e, p);
    });
    button(box, tr("رجوع", "Back"), () -> welcome(null));
  }

  private void askServer(String error) {
    LinearLayout box = page();
    box.addView(text(tr("اكتب عنوان خادم SAMER ERP. تجده في شاشة الإعدادات على جهاز الكمبيوتر.", "Enter the address of the SAMER ERP server. You find it on the Settings screen of the computer."), 15, 0xFF55647D));
    EditText input = input(box, tr("عنوان الخادم", "Server address"), "http://192.168.1.10:3939", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    if (choice != null && !here() && !LINK.equals(choice)) input.setText(choice);
    if (error != null) box.addView(text(error, 14, 0xFFB3261E));
    button(box, tr("اتصال", "Connect"), () -> {
      String s = input.getText().toString().trim();
      if (!s.contains("://")) s = "http://" + s;
      Uri u = Uri.parse(s);
      boolean ok = u.getHost() != null && !u.getHost().isEmpty() && u.getUserInfo() == null && ("http".equals(u.getScheme()) || "https".equals(u.getScheme()));
      if (!ok) { input.setError(tr("عنوان غير صالح", "Not a valid address")); return; }
      choose(origin(u));
    });
    button(box, tr("خيارات أخرى", "Other options"), () -> welcome(null));
  }

  private TextView text(String s, int size, int color) {
    TextView t = new TextView(this);
    t.setText(s); t.setTextSize(size); t.setTextColor(color); t.setGravity(Gravity.CENTER); t.setPadding(0, 16, 0, 16);
    return t;
  }

  private static String origin(Uri u) {
    return u.getScheme() + "://" + u.getHost().toLowerCase() + (u.getPort() > 0 ? ":" + u.getPort() : "");
  }

  private void open() {
    root.removeAllViews();
    failed = false;
    web = new WebView(this);
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    web.getSettings().setAllowFileAccess(false);
    web.addJavascriptInterface(new Bridge(), "SSERPAndroid");
    web.setWebViewClient(new WebViewClient() {
      // only the chosen server may run in this view (and reach the bridge); other links open in the browser
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        Uri u = r.getUrl();
        if (u.getHost() != null && origin(u).equals(server)) return false;
        try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
        return true;
      }
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        if (!r.isForMainFrame() || failed) return;
        failed = true;
        root.post(() -> { if (v != web) return; if (here()) startLocal(null, null); else if (LINK.equals(choice)) connect(); else askServer(tr("تعذر الاتصال بالخادم. تأكد أنه يعمل، وأن الجوال على الشبكة نفسها.\n(", "Cannot reach the server. Check that it is running and that the phone is on the same network.\n(") + e.getDescription() + ")"); });
      }
      // without this, Android closes the whole app when it reclaims or loses the page's process
      @android.annotation.TargetApi(26) @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
        if (v != web) v.destroy(); else if (here()) startLocal(null, null); else if (LINK.equals(choice)) connect(); else askServer(tr("توقفت الصفحة. اضغط «اتصال» لفتحها من جديد.", "The page stopped. Press “Connect” to open it again."));
        return true;
      }
      @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
        if (!url.startsWith("http") || !origin(Uri.parse(url)).equals(server)) v.stopLoading();
      }
    });
    web.setWebChromeClient(new Chrome());
    java.util.regex.Matcher m = java.util.regex.Pattern.compile("Chrome/(\\d+)").matcher(web.getSettings().getUserAgentString());
    if (m.find() && Integer.parseInt(m.group(1)) < 111) { // the interface needs a 2023 or newer engine
      welcome(tr("متصفح النظام على هذا الجهاز قديم. حدّث «Android System WebView» و«Chrome» من متجر Play ثم أعد المحاولة.", "The system browser on this device is out of date. Update “Android System WebView” and “Chrome” from the Play Store, then try again."));
      return;
    }
    root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    web.loadUrl(server + (DEMO.equals(choice) ? "/?demo" : "/")); // the sample company signs you in by itself
  }

  private class Chrome extends WebChromeClient {
    @Override public void onPermissionRequest(PermissionRequest r) {
      runOnUiThread(() -> {
        boolean mine = server != null && server.equals(origin(r.getOrigin())), video = r.getResources().length == 1 && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r.getResources()[0]);
        if (!mine || !video) { r.deny(); return; }
        camera(ok -> { if (ok) r.grant(r.getResources()); else r.deny(); });
      });
    }
    @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams params) {
      if (chooser != null) chooser.onReceiveValue(null);
      chooser = done;
      Photo.file(MainActivity.this).delete();
      boolean capture = params.isCaptureEnabled();
      if (SCAN.equals(server)) choose(false, false); else camera(ok -> choose(ok, capture)); // an app that names the camera permission must hold it to call the camera app
      return true;
    }
    private void choose(boolean mayShoot, boolean capture) {
      Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, Photo.URI).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
      camera.setClipData(ClipData.newRawUri("", Photo.URI));
      Intent files = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(capture ? "image/*" : "*/*");
      try {
        if (mayShoot && capture) try { startActivityForResult(camera, 2); return; } catch (ActivityNotFoundException e) { /* no camera app: offer the gallery */ }
        Intent pick = Intent.createChooser(files, null);
        if (mayShoot) pick.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { camera });
        startActivityForResult(pick, 2);
      } catch (ActivityNotFoundException e) { if (chooser != null) chooser.onReceiveValue(null); chooser = null; }
    }
  }

  @Override public void onBackPressed() {
    if (web != null && SCAN.equals(server)) welcome(null);
    else if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
  }
  @Override protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }

  @Override protected void onActivityResult(int request, int result, Intent data) {
    if (request == 2 && chooser != null) { // null tells the page that nothing was chosen; otherwise the next choice never opens
      Uri[] picked = result == RESULT_OK && data != null ? WebChromeClient.FileChooserParams.parseResult(result, data) : null;
      if (result == RESULT_OK && picked == null && Photo.file(this).length() > 0) picked = new Uri[] { Photo.URI };
      chooser.onReceiveValue(picked);
      chooser = null;
    }
    Uri file = result == RESULT_OK && data != null ? data.getData() : null;
    if (request == 3 && file != null) background(tr("يجري حفظ النسخة الاحتياطية…", "Saving the backup…"),
      () -> { try (OutputStream o = getContentResolver().openOutputStream(file)) { Engine.backup(getApplicationContext(), o); } },
      () -> { Toast.makeText(this, tr("تم حفظ النسخة الاحتياطية", "Backup saved"), Toast.LENGTH_LONG).show(); welcome(null); }, tr("تعذر حفظ النسخة الاحتياطية.", "Could not save the backup."));
    if (request == 4 && file != null) background(tr("تجري استعادة النسخة الاحتياطية…", "Restoring the backup…"),
      () -> { try (java.io.InputStream i = getContentResolver().openInputStream(file)) { Engine.restore(getApplicationContext(), i); } },
      () -> { Toast.makeText(this, tr("تمت الاستعادة", "Restored"), Toast.LENGTH_LONG).show(); choose(LOCAL); }, tr("تعذرت الاستعادة، وبقيت بيانات الجهاز كما كانت.", "Could not restore. The data on this device is unchanged."));
    if (request != 1) return;
    if (result == RESULT_OK && data != null && data.getData() != null && pendingFile != null) {
      try (OutputStream o = getContentResolver().openOutputStream(data.getData())) {
        o.write(pendingFile);
        Toast.makeText(this, tr("تم الحفظ", "Saved"), Toast.LENGTH_SHORT).show();
      } catch (Exception e) { Toast.makeText(this, tr("تعذر الحفظ", "Could not save"), Toast.LENGTH_LONG).show(); }
    }
    pendingFile = null;
  }

  private class Bridge {
    @JavascriptInterface public void saveFile(String name, String content) { save(name, "text/csv", content.getBytes(StandardCharsets.UTF_8)); }
    @JavascriptInterface public void saveData(String name, String type, String base64) { save(name, type, Base64.decode(base64, Base64.DEFAULT)); }
    private void save(String name, String type, byte[] content) {
      runOnUiThread(() -> {
        pendingFile = content;
        try { startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name), 1); }
        catch (ActivityNotFoundException e) { Toast.makeText(MainActivity.this, tr("تعذر الحفظ", "Could not save"), Toast.LENGTH_LONG).show(); }
      });
    }
    @JavascriptInterface public void print() {
      runOnUiThread(() -> { if (web != null) ((PrintManager) getSystemService(PRINT_SERVICE)).print("SAMER ERP", web.createPrintDocumentAdapter("SAMER ERP"), new PrintAttributes.Builder().build()); });
    }
    @JavascriptInterface public void changeServer() { runOnUiThread(() -> welcome(null)); }
    /** The page heard that the link was ended; the computer is asked for proof before anything is forgotten. */
    @JavascriptInterface public void unlinked() { runOnUiThread(() -> { if (LINK.equals(choice) && link != null && work == null) connect(); }); }
  }
}
