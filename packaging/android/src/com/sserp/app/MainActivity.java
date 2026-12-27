package com.sserp.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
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
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** A window onto one SAM ERP server: asks for its address once, then shows its interface. */
public class MainActivity extends Activity {
  private FrameLayout root;
  private WebView web;
  private String server; // scheme://host[:port]
  private byte[] pendingFile;
  private ValueCallback<Uri[]> chooser;
  private boolean failed;

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    root = new FrameLayout(this);
    root.setBackgroundColor(0xFF0D3331);
    root.setOnApplyWindowInsetsListener((v, i) -> { // keep clear of system bars and the keyboard
      v.setPadding(i.getSystemWindowInsetLeft(), i.getSystemWindowInsetTop(), i.getSystemWindowInsetRight(), i.getSystemWindowInsetBottom());
      return i.consumeSystemWindowInsets();
    });
    setContentView(root);
    server = getPreferences(MODE_PRIVATE).getString("server", null);
    if (server == null) askServer(null); else open();
  }

  private void askServer(String error) {
    if (web != null) { web.destroy(); web = null; }
    root.removeAllViews();
    int p = (int) (24 * getResources().getDisplayMetrics().density);
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER);
    box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
    box.setPadding(p, p, p, p);
    box.setBackgroundColor(0xFFFFFFFF);
    ImageView logo = new ImageView(this);
    logo.setImageResource(R.mipmap.icon);
    box.addView(logo, new LinearLayout.LayoutParams(p * 3, p * 3));
    box.addView(text("SAM ERP", 24, 0xFF17211F));
    box.addView(text("اكتب عنوان خادم SAM ERP. تجده في شاشة الإعدادات على جهاز الكمبيوتر.", 15, 0xFF5C6A67));
    EditText input = new EditText(this);
    input.setHint("http://192.168.1.10:3939");
    input.setContentDescription("عنوان الخادم");
    input.setSingleLine();
    input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    input.setTextDirection(View.TEXT_DIRECTION_LTR);
    if (server != null) input.setText(server);
    box.addView(input, new LinearLayout.LayoutParams(-1, -2));
    if (error != null) box.addView(text(error, 14, 0xFFB3261E));
    Button go = new Button(this);
    go.setText("اتصال");
    go.setOnClickListener(v -> {
      String s = input.getText().toString().trim();
      if (!s.contains("://")) s = "http://" + s;
      Uri u = Uri.parse(s);
      boolean ok = u.getHost() != null && !u.getHost().isEmpty() && u.getUserInfo() == null && ("http".equals(u.getScheme()) || "https".equals(u.getScheme()));
      if (!ok) { input.setError("عنوان غير صالح"); return; }
      server = origin(u);
      getPreferences(MODE_PRIVATE).edit().putString("server", server).apply();
      open();
    });
    box.addView(go, new LinearLayout.LayoutParams(-1, -2));
    root.addView(box, new FrameLayout.LayoutParams(-1, -1));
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
        root.post(() -> { if (v == web) askServer("تعذر الاتصال بالخادم. تأكد أنه يعمل، وأن الجوال على الشبكة نفسها.\n(" + e.getDescription() + ")"); });
      }
      // without this, Android closes the whole app when it reclaims or loses the page's process
      @android.annotation.TargetApi(26) @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
        if (v == web) askServer("توقفت الصفحة. اضغط «اتصال» لفتحها من جديد."); else v.destroy();
        return true;
      }
      @Override public void onPageStarted(WebView v, String url, Bitmap icon) {
        if (!url.startsWith("http") || !origin(Uri.parse(url)).equals(server)) v.stopLoading();
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams params) {
        if (chooser != null) chooser.onReceiveValue(null);
        chooser = done;
        Photo.file(MainActivity.this).delete();
        Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, Photo.URI).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        camera.setClipData(ClipData.newRawUri("", Photo.URI));
        Intent files = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(params.isCaptureEnabled() ? "image/*" : "*/*");
        try {
          if (params.isCaptureEnabled()) try { startActivityForResult(camera, 2); return true; } catch (ActivityNotFoundException e) { /* no camera app: offer the gallery */ }
          startActivityForResult(Intent.createChooser(files, null).putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { camera }), 2);
        } catch (ActivityNotFoundException e) { chooser = null; return false; }
        return true;
      }
    });
    java.util.regex.Matcher m = java.util.regex.Pattern.compile("Chrome/(\\d+)").matcher(web.getSettings().getUserAgentString());
    if (m.find() && Integer.parseInt(m.group(1)) < 111) { // the interface needs a 2023 or newer engine
      askServer("متصفح النظام على هذا الجهاز قديم. حدّث «Android System WebView» و«Chrome» من متجر Play ثم أعد المحاولة.");
      return;
    }
    root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    web.loadUrl(server + "/");
  }

  @Override public void onBackPressed() {
    if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
  }
  @Override protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }

  @Override protected void onActivityResult(int request, int result, Intent data) {
    if (request == 2 && chooser != null) { // null tells the page that nothing was chosen; otherwise the next choice never opens
      Uri[] picked = result == RESULT_OK && data != null ? WebChromeClient.FileChooserParams.parseResult(result, data) : null;
      if (result == RESULT_OK && picked == null && Photo.file(this).length() > 0) picked = new Uri[] { Photo.URI };
      chooser.onReceiveValue(picked);
      chooser = null;
    }
    if (request != 1) return;
    if (result == RESULT_OK && data != null && data.getData() != null && pendingFile != null) {
      try (OutputStream o = getContentResolver().openOutputStream(data.getData())) {
        o.write(pendingFile);
        Toast.makeText(this, "تم الحفظ", Toast.LENGTH_SHORT).show();
      } catch (Exception e) { Toast.makeText(this, "تعذر الحفظ", Toast.LENGTH_LONG).show(); }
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
        catch (ActivityNotFoundException e) { Toast.makeText(MainActivity.this, "تعذر الحفظ", Toast.LENGTH_LONG).show(); }
      });
    }
    @JavascriptInterface public void print() {
      runOnUiThread(() -> { if (web != null) ((PrintManager) getSystemService(PRINT_SERVICE)).print("SAM ERP", web.createPrintDocumentAdapter("SAM ERP"), new PrintAttributes.Builder().build()); });
    }
    @JavascriptInterface public void changeServer() { runOnUiThread(() -> askServer(null)); }
  }
}
