package it.komgareader.app;

import android.content.res.AssetManager;
import android.net.Uri;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Risponde alle richieste della pagina: i file dell'interfaccia vengono dagli asset dell'app,
 * le chiamate /api/* sono inoltrate al server Komga con le credenziali (la pagina non le vede mai),
 * quelle /komf/api/* a Komf (metadati automatici), all'indirizzo salvato per il server attivo.
 * Le copertine sono conservate in una cache su disco.
 */
final class Proxy {
    private static final Pattern THUMBNAIL = Pattern.compile(
            "^/api/v1/(series|books|collections|readlists)/[^/]+/(thumbnail|pages/\\d+/thumbnail)$", Pattern.CASE_INSENSITIVE);
    private static final long THUMBNAIL_TTL = 3L * 24 * 3600 * 1000;
    private static final long CACHE_MAX_BYTES = 300L * 1024 * 1024;
    private static final String[] FORWARD_REQUEST = {"Accept", "Accept-Language", "Range"};
    private static final String[] FORWARD_RESPONSE = {"Content-Disposition", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"};

    private final MainActivity app;
    private final AssetManager assets;
    private final File cacheDir;

    Proxy(MainActivity app) {
        this.app = app;
        this.assets = app.getAssets();
        this.cacheDir = new File(app.getCacheDir(), "thumbnails");
        new Thread(this::trimCache, "trim-cache").start();
    }

    WebResourceResponse handle(WebResourceRequest req) {
        Uri u = req.getUrl();
        if (!MainActivity.HOST.equals(u.getHost())) return null;
        String path = u.getPath();
        if (path == null || path.isEmpty()) path = "/";
        try {
            if (path.startsWith("/api/")) return api(req, u, path);
            if (path.startsWith("/komf/")) return komf(req, u);
            return asset(path);
        } catch (Exception e) {
            Log.w(MainActivity.TAG, "Errore nella richiesta " + path, e);
            return json(503, "Service Unavailable", "{\"error\":\"proxy\",\"message\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
        }
    }

    // ------------------------------------------------------------------ Interfaccia

    private WebResourceResponse asset(String path) {
        if (path.equals("/")) path = "/index.html";
        String name = path.substring(1);
        if (name.contains("..")) return json(404, "Not Found", "{}");
        try {
            InputStream in = assets.open(name);
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            String mime = assetMime(name);
            String charset = mime.startsWith("text/") || mime.endsWith("json") || mime.endsWith("javascript") ? "utf-8" : null;
            return new WebResourceResponse(mime, charset, 200, "OK", headers, in);
        } catch (IOException e) {
            return json(404, "Not Found", "{\"error\":\"not found\"}");
        }
    }

    private static String assetMime(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".woff")) return "font/woff";
        if (n.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------------ API Komga

    private WebResourceResponse api(WebResourceRequest req, Uri u, String path) throws IOException {
        Connection c = app.connection;
        if (c == null) return json(401, "Unauthorized", "{\"message\":\"Non connesso a nessun server.\"}");

        String method = req.getMethod() == null ? "GET" : req.getMethod().toUpperCase(Locale.ROOT);
        String pathAndQuery = u.getEncodedPath() + (u.getEncodedQuery() != null ? "?" + u.getEncodedQuery() : "");
        boolean thumbnail = method.equals("GET") && THUMBNAIL.matcher(path).matches();

        File cached = thumbnail ? cacheFile(c.baseUrl + pathAndQuery) : null;
        if (cached != null && cached.isFile() && System.currentTimeMillis() - cached.lastModified() < THUMBNAIL_TTL) {
            File typeFile = new File(cached.getPath() + ".type");
            String type = typeFile.isFile() ? Util.readText(new FileInputStream(typeFile)).trim() : "image/jpeg";
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "private, max-age=86400");
            return new WebResourceResponse(Util.mimeOf(type), null, 200, "OK", headers, new FileInputStream(cached));
        }

        HttpURLConnection h = c.open(method, pathAndQuery);
        Map<String, String> reqHeaders = req.getRequestHeaders();
        if (reqHeaders != null) {
            for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
                for (String name : FORWARD_REQUEST) {
                    if (name.equalsIgnoreCase(e.getKey())) h.setRequestProperty(name, e.getValue());
                }
            }
        }
        int status = c.status(h);
        InputStream in = status >= 400 ? h.getErrorStream() : h.getInputStream();
        if (in == null) in = new ByteArrayInputStream(new byte[0]);

        // WebResourceResponse non accetta i codici 3xx.
        if (status >= 300 && status < 400) {
            in.close();
            return json(502, "Bad Gateway", "{\"message\":\"Il server ha risposto con un reindirizzamento (" + status + ").\"}");
        }

        String contentType = h.getContentType();
        Map<String, String> headers = new HashMap<>();
        for (String name : FORWARD_RESPONSE) {
            String v = h.getHeaderField(name);
            if (v != null) headers.put(name, v);
        }
        boolean image = contentType != null && contentType.startsWith("image/");
        headers.put("Cache-Control", image ? "private, max-age=3600" : "no-store");

        if (thumbnail && status == 200) {
            byte[] bytes = Util.readAll(in);
            writeCache(cached, bytes, contentType);
            in = new ByteArrayInputStream(bytes);
        }

        String reason = h.getResponseMessage();
        if (reason == null || reason.trim().isEmpty()) reason = status < 400 ? "OK" : "Error";
        return new WebResourceResponse(Util.mimeOf(contentType), Util.charsetOf(contentType), status, reason, headers, in);
    }

    // ------------------------------------------------------------------ Komf

    private WebResourceResponse komf(WebResourceRequest req, Uri u) throws IOException {
        Komf.Target t = app.komfTarget();
        if (t == null) return json(404, "Not Found", MainActivity.KOMF_NOT_CONFIGURED);
        String rest = u.getEncodedPath().substring("/komf".length()) + (u.getEncodedQuery() != null ? "?" + u.getEncodedQuery() : "");
        if (!rest.startsWith("/api/")) return json(404, "Not Found", "{}");
        String method = req.getMethod() == null ? "GET" : req.getMethod().toUpperCase(Locale.ROOT);
        HttpURLConnection h = Komf.open(t, method, rest);
        Map<String, String> reqHeaders = req.getRequestHeaders();
        if (reqHeaders != null) {
            for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
                if ("Accept".equalsIgnoreCase(e.getKey())) h.setRequestProperty("Accept", e.getValue());
            }
        }
        int status;
        try {
            status = h.getResponseCode();
        } catch (IOException e) {
            return json(503, "Service Unavailable", "{\"error\":\"unreachable\",\"message\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
        }
        InputStream in = status >= 400 ? h.getErrorStream() : h.getInputStream();
        if (in == null) in = new ByteArrayInputStream(new byte[0]);
        if (status >= 300 && status < 400) {
            in.close();
            return json(502, "Bad Gateway", "{\"message\":\"Komf ha risposto con un reindirizzamento (" + status + ").\"}");
        }
        String contentType = h.getContentType();
        boolean image = (contentType != null && contentType.startsWith("image/")) || rest.contains("/series-cover");
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", image ? "private, max-age=3600" : "no-store");
        String reason = h.getResponseMessage();
        if (reason == null || reason.trim().isEmpty()) reason = status < 400 ? "OK" : "Error";
        return new WebResourceResponse(Util.mimeOf(contentType), Util.charsetOf(contentType), status, reason, headers, in);
    }

    static WebResourceResponse json(int status, String reason, String body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("application/json", "utf-8", status, reason, headers,
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    // ------------------------------------------------------------------ Cache delle copertine

    private File cacheFile(String key) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest(key.getBytes(StandardCharsets.UTF_8))) sb.append(String.format("%02x", b));
            return new File(cacheDir, sb.toString());
        } catch (Exception e) {
            return null;
        }
    }

    private void writeCache(File file, byte[] bytes, String contentType) {
        if (file == null) return;
        try {
            if (!cacheDir.isDirectory() && !cacheDir.mkdirs()) return;
            File tmp = new File(file.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(bytes);
            }
            try (FileOutputStream out = new FileOutputStream(file.getPath() + ".type")) {
                out.write((contentType == null ? "image/jpeg" : contentType).getBytes(StandardCharsets.UTF_8));
            }
            if (!tmp.renameTo(file)) tmp.delete();
        } catch (IOException e) {
            Log.w(MainActivity.TAG, "Cache non scrivibile", e);
        }
    }

    long cacheBytes() {
        long total = 0;
        File[] files = cacheDir.listFiles();
        if (files != null) for (File f : files) total += f.length();
        return total;
    }

    long clearCache() {
        long freed = 0;
        File[] files = cacheDir.listFiles();
        if (files != null) {
            for (File f : files) {
                long len = f.length();
                if (f.delete()) freed += len;
            }
        }
        return freed;
    }

    private void trimCache() {
        File[] files = cacheDir.listFiles();
        if (files == null) return;
        long total = 0;
        for (File f : files) total += f.length();
        if (total <= CACHE_MAX_BYTES) return;
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        for (File f : files) {
            if (total <= CACHE_MAX_BYTES * 3 / 4) break;
            long len = f.length();
            if (f.delete()) total -= len;
        }
    }
}
