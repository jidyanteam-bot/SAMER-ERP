package com.sserp.app;

import android.content.Context;
import android.os.Build;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/** The complete system on this device: a private Node.js process with the database inside it. Call from a background thread. */
final class Engine {
  private static volatile Process process;
  private static int port;

  static File data(Context c) { return new File(c.getFilesDir(), "data"); }
  /** Written after the first successful start, so an interrupted first use begins again instead of locking its owner out. */
  private static File ready(Context c) { return new File(data(c), "ready"); }
  static boolean hasData(Context c) { return ready(c).exists(); }
  static boolean supported(Context c) { return new File(c.getApplicationInfo().nativeLibraryDir, "libnode.so").exists(); }
  static boolean running() { Process p = process; return p != null && alive(p); }
  private static boolean alive(Process p) { try { p.exitValue(); return false; } catch (IllegalThreadStateException e) { return true; } }

  /** Starts the system unless it is running, and returns its address. The sign-in is used only when there is no data yet. */
  static synchronized String start(Context c, String email, String password) throws Exception {
    if (running()) return "http://127.0.0.1:" + port;
    File app = unpack(c);
    if (!hasData(c)) {
      delete(data(c));
      try (InputStream in = c.getAssets().open("database.zip")) { unzip(in, data(c)); }
    }
    ProcessBuilder b = new ProcessBuilder(c.getApplicationInfo().nativeLibraryDir + "/libnode.so", "--use-bundled-ca", "--liftoff-only", "--max-semi-space-size=8", "apps/api/src/embedded.ts");
    b.directory(new File(app, "app")).redirectErrorStream(true);
    b.environment().put("LD_LIBRARY_PATH", new File(app, "lib").getPath());
    b.environment().put("HOME", c.getFilesDir().getPath());
    b.environment().put("TMPDIR", c.getCacheDir().getPath());
    b.environment().put("DATA_DIR", data(c).getPath());
    b.environment().put("NODE_ENV", "production");
    b.environment().put("WITH_PARENT", "1");
    if (password != null) { b.environment().put("ADMIN_EMAIL", email); b.environment().put("ADMIN_PASSWORD", password); }
    process = b.start();
    BufferedReader out = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8));
    ArrayDeque<String> last = new ArrayDeque<>();
    for (String line; (line = out.readLine()) != null; ) {
      if (line.startsWith("READY ")) {
        port = Integer.parseInt(line.substring(6).trim());
        if (!hasData(c) && !ready(c).createNewFile()) throw new IOException("cannot write");
        Thread t = new Thread(() -> { try { while (out.readLine() != null) { } } catch (IOException ignored) { } }); // an unread pipe would stop the process
        t.setDaemon(true);
        t.start();
        return "http://127.0.0.1:" + port;
      }
      if (last.size() == 12) last.removeFirst();
      last.add(line.length() > 300 ? line.substring(0, 300) : line);
    }
    process = null;
    throw new IOException(String.join("\n", last));
  }

  /** Closes the database properly. */
  static synchronized void stop() throws Exception {
    Process p = process;
    if (!running()) return;
    p.getOutputStream().close(); // the process ends when this side goes away
    for (int i = 0; alive(p); i++) {
      if (i == 200) p.destroy();
      if (i == 250) throw new IOException("still running");
      Thread.sleep(100);
    }
    process = null;
  }

  private static File unpack(Context c) throws Exception {
    long stamp = c.getPackageManager().getPackageInfo(c.getPackageName(), 0).lastUpdateTime;
    File dir = new File(c.getFilesDir(), "system"), done = new File(dir, "unpacked-" + stamp);
    if (done.exists()) return dir;
    delete(dir);
    try (InputStream in = c.getAssets().open("app.zip")) { unzip(in, dir); }
    try (InputStream in = c.getAssets().open("lib-" + abi(c) + ".zip")) { unzip(in, new File(dir, "lib")); }
    if (!done.createNewFile()) throw new IOException("cannot write");
    return dir;
  }
  /** The processor type the installer chose the program for: the last part of its folder names it. */
  private static String abi(Context c) throws IOException {
    String lib = new File(c.getApplicationInfo().nativeLibraryDir).getName(), abi = lib.equals("arm64") ? "arm64-v8a" : lib.equals("arm") ? "armeabi-v7a" : lib;
    for (String f : c.getAssets().list("")) if (f.equals("lib-" + abi + ".zip")) return abi;
    throw new IOException("unsupported processor: " + lib + " " + Build.SUPPORTED_ABIS[0]);
  }

  static void backup(Context c, OutputStream to) throws Exception {
    stop();
    try (ZipOutputStream z = new ZipOutputStream(to)) { add(z, data(c), ""); }
  }
  /** Replaces the data on this device; what was there is removed only after the backup has been unpacked and checked. */
  static void restore(Context c, InputStream from) throws Exception {
    stop();
    File fresh = new File(c.getFilesDir(), "restore"), old = new File(c.getFilesDir(), "before-restore");
    delete(fresh);
    try { unzip(from, fresh); } catch (Exception e) { delete(fresh); throw e; }
    if (!new File(fresh, "ready").exists() || !new File(fresh, "database/global/pg_control").exists()) { delete(fresh); throw new IOException(MainActivity.tr("الملف ليس نسخة احتياطية من SAM ERP", "The file is not a SAM ERP backup")); }
    delete(old);
    if (data(c).exists() && !data(c).renameTo(old)) throw new IOException("cannot replace");
    if (!fresh.renameTo(data(c))) { old.renameTo(data(c)); throw new IOException("cannot replace"); }
    delete(old);
  }

  private static void add(ZipOutputStream z, File f, String name) throws IOException {
    if (f.isDirectory()) {
      if (!name.isEmpty()) { z.putNextEntry(new ZipEntry(name + "/")); z.closeEntry(); } // PostgreSQL needs its empty folders too
      File[] all = f.listFiles();
      if (all == null) throw new IOException("cannot read " + name);
      for (File x : all) add(z, x, name.isEmpty() ? x.getName() : name + "/" + x.getName());
    } else if (f.isFile()) {
      z.putNextEntry(new ZipEntry(name));
      try (InputStream in = new FileInputStream(f)) { copy(in, z); }
      z.closeEntry();
    }
  }
  private static void unzip(InputStream from, File dir) throws IOException {
    String root = dir.getCanonicalPath() + File.separator;
    dir.mkdirs();
    try (ZipInputStream z = new ZipInputStream(new BufferedInputStream(from, 1 << 16))) {
      for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
        File f = new File(dir, e.getName());
        if (!(f.getCanonicalPath() + File.separator).startsWith(root)) throw new IOException("bad path"); // never outside our folder
        if (e.isDirectory()) { f.mkdirs(); continue; }
        f.getParentFile().mkdirs();
        try (OutputStream o = new FileOutputStream(f)) { copy(z, o); }
      }
    }
  }
  private static void copy(InputStream in, OutputStream out) throws IOException {
    byte[] b = new byte[1 << 16];
    for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
  }
  private static void delete(File f) {
    File[] all = f.isDirectory() ? f.listFiles() : null;
    if (all != null) for (File x : all) delete(x);
    f.delete();
  }
}
