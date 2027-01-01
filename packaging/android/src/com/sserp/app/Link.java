package com.sserp.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URI;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** The link of this phone to a computer; the same rules as apps/api/src/linkclient.ts. Plain Java, so that it can be tried without a phone. */
final class Link {
  final List<String> addresses; final int device; final String key, host, name;
  Link(List<String> addresses, int device, String key, String host, String name) { this.addresses = addresses; this.device = device; this.key = key; this.host = host; this.name = name; }

  /** What a QR code says: where the computer is and a token that works for a short time. */
  static final class Invite { List<String> addresses; String token, host, name; }
  /** An error whose text is fit for the user. */
  static final class Refused extends Exception { Refused(String m) { super(m); } }

  static boolean isAddress(String s) {
    try {
      URI u = new URI(s);
      return ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) && u.getHost() != null && u.getUserInfo() == null && s.equals(u.getScheme() + "://" + u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : ""));
    } catch (Exception e) { return false; }
  }
  static Invite read(String text) {
    Matcher m = Pattern.compile("(https?://[^\\s/#]+)/link#(\\S+)").matcher(text == null ? "" : text);
    if (!m.find()) return null;
    Invite i = new Invite(); i.token = ""; i.host = ""; i.name = "";
    LinkedHashSet<String> list = new LinkedHashSet<>(); list.add(m.group(1));
    for (String part : m.group(2).split("&")) {
      int e = part.indexOf('='); if (e < 1) continue;
      String v; try { v = URLDecoder.decode(part.substring(e + 1), "UTF-8"); } catch (Exception x) { return null; }
      switch (part.substring(0, e)) { case "t": i.token = v; break; case "h": i.host = v; break; case "n": i.name = v.length() > 100 ? v.substring(0, 100) : v; break; case "a": Collections.addAll(list, v.split(",")); break; default: }
    }
    i.addresses = new ArrayList<>();
    for (String a : list) if (isAddress(a) && i.addresses.size() < 8) i.addresses.add(a);
    return i.token.matches("[\\w-]{20,100}") && i.host.matches("[\\w-]{8,60}") && !i.addresses.isEmpty() ? i : null;
  }

  String save() { return device + "\n" + key + "\n" + host + "\n" + name.replace('\n', ' ') + "\n" + String.join(",", addresses); }
  static Link load(String s) {
    String[] p = s == null ? new String[0] : s.split("\n", -1);
    return p.length == 5 ? new Link(new ArrayList<>(java.util.Arrays.asList(p[4].split(","))), Integer.parseInt(p[0]), p[1], p[2], p[3]) : null;
  }
  Link at(String address) {
    LinkedHashSet<String> l = new LinkedHashSet<>(); l.add(address); l.addAll(addresses);
    List<String> n = new ArrayList<>(l); return new Link(n.size() > 8 ? new ArrayList<>(n.subList(0, 8)) : n, device, key, host, name);
  }

  static Link join(Invite i, String phone, boolean arabic) throws Exception {
    for (String a : i.addresses) {
      try { if (!i.host.equals(field(http("GET", a + "/api/link/host", null, null, 4000)[1], "host"))) continue; } catch (IOException e) { continue; }
      String[] r = http("POST", a + "/api/link/join", "{\"token\":\"" + i.token + "\",\"kind\":\"phone\",\"name\":\"" + quote(phone) + "\"}", null, 10000);
      String key = field(r[1], "key"), id = number(r[1], "device");
      if (!r[0].equals("200") || key == null || id == null) { String why = field(r[1], arabic ? "ar" : "en"); throw new Refused(why != null ? why : "HTTP " + r[0]); }
      String name = field(r[1], "name");
      return new Link(i.addresses, Integer.parseInt(id), key, i.host, name == null || name.isEmpty() ? i.name : name).at(a);
    }
    return null;
  }
  /** Ends the link from this side. The computer may be away: then the phone simply forgets it. */
  void leave() { for (String a : addresses) try { if (check(a, 2500) == 0) { http("POST", a + "/api/link/leave", "{}", key, 5000); return; } } catch (Exception ignored) { } }

  static final int GONE = -1;
  /** 0: this is the computer the link was made with; 1: it is, and the link was ended there; GONE: another one, or nobody. The key itself is never sent. */
  int check(String address, int ms) {
    try {
      byte[] n = new byte[16]; new SecureRandom().nextBytes(n); String nonce = hex(n), body = http("GET", address + "/api/link/proof?device=" + device + "&nonce=" + nonce, null, null, ms)[1];
      boolean ended = body.contains("\"ended\":true"); String proof = field(body, "proof");
      return proof != null && MessageDigest.isEqual(proof.getBytes(StandardCharsets.US_ASCII), proof(key, nonce, ended).getBytes(StandardCharsets.US_ASCII)) ? (ended ? 1 : 0) : GONE;
    } catch (Exception e) { return GONE; }
  }
  static String proof(String key, String nonce, boolean ended) throws Exception {
    String hash = hex(MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8)));
    Mac mac = Mac.getInstance("HmacSHA256"); mac.init(new SecretKeySpec(hash.getBytes(StandardCharsets.US_ASCII), "HmacSHA256"));
    return hex(mac.doFinal((nonce + ":" + (ended ? 1 : 0)).getBytes(StandardCharsets.UTF_8)));
  }

  /** The answer of a search: an address, or an ended link, or neither when nobody answered. */
  static final class Found { String address; boolean ended; }
  Found find() {
    Found f = ask(addresses, 3000); if (f.address != null) return f;
    List<String> near = new ArrayList<>(); // the router may have given the computer another address; only Wi-Fi and cable are searched, never the mobile network
    LinkedHashSet<Integer> ports = new LinkedHashSet<>();
    for (String a : addresses) if (a.startsWith("http:")) { int p = URI.create(a).getPort(); ports.add(p > 0 ? p : 80); }
    try {
      for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) if (n.getName().matches("(wlan|swlan|ap|eth|en).*")) for (InetAddress a : Collections.list(n.getInetAddresses())) if (a instanceof Inet4Address && !a.isLoopbackAddress() && !a.isLinkLocalAddress()) {
        String own = a.getHostAddress(), base = own.substring(0, own.lastIndexOf('.') + 1);
        for (int p : ports) for (int i = 1; i < 255; i++) near.add("http://" + base + i + ":" + p);
      }
    } catch (Exception ignored) { }
    return near.isEmpty() ? f : ask(near, 1200);
  }
  private Found ask(List<String> list, int ms) {
    Found f = new Found(); ExecutorService pool = Executors.newFixedThreadPool(Math.min(64, list.size())); ExecutorCompletionService<Object[]> done = new ExecutorCompletionService<>(pool);
    try {
      for (String a : list) done.submit(() -> new Object[] { a, check(a, ms) });
      for (int i = 0; i < list.size(); i++) { Object[] r = done.take().get(); if ((int) r[1] != GONE) { f.address = (String) r[0]; f.ended = (int) r[1] == 1; break; } }
    } catch (Exception ignored) { } finally { pool.shutdownNow(); }
    return f;
  }

  private static String[] http(String method, String url, String body, String key, int ms) throws IOException {
    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
    try {
      c.setRequestMethod(method); c.setConnectTimeout(ms); c.setReadTimeout(ms); c.setInstanceFollowRedirects(false); c.setUseCaches(false);
      if (key != null) c.setRequestProperty("Cookie", "dev=" + key);
      if (body != null) { c.setDoOutput(true); c.setRequestProperty("Content-Type", "application/json"); c.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8)); }
      int status = c.getResponseCode(); ByteArrayOutputStream o = new ByteArrayOutputStream();
      try (InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream()) { byte[] b = new byte[4096]; for (int n; in != null && o.size() < 65536 && (n = in.read(b)) > 0; ) o.write(b, 0, n); }
      return new String[] { String.valueOf(status), new String(o.toByteArray(), StandardCharsets.UTF_8) };
    } finally { c.disconnect(); }
  }
  // the answers are small and flat, and org.json exists only on a phone
  private static String field(String json, String name) { Matcher m = Pattern.compile("\"" + name + "\":\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(json); return m.find() ? m.group(1).replaceAll("\\\\(.)", "$1") : null; }
  private static String number(String json, String name) { Matcher m = Pattern.compile("\"" + name + "\":(\\d{1,9})\\b").matcher(json); return m.find() ? m.group(1) : null; }
  private static String quote(String s) { String t = s.replaceAll("[\\p{Cntrl}\"\\\\]", " ").trim(); return t.isEmpty() ? "Android" : t.length() > 100 ? t.substring(0, 100) : t; }
  private static String hex(byte[] b) { StringBuilder s = new StringBuilder(); for (byte x : b) s.append(String.format("%02x", x)); return s.toString(); }
}
