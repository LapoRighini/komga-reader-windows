package it.komgareader.app;

import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Aggiornamenti automatici dalle release pubbliche della repository su GitHub: legge l'ultima release,
 * scarica l'APK, ne verifica l'impronta SHA-256 pubblicata da GitHub e lo passa all'installer di Android
 * (PackageInstaller), che chiede conferma all'utente. Android accetta l'aggiornamento solo se l'APK
 * è firmato con la stessa chiave dell'app installata.
 */
final class Updater {
    static final String REPOSITORY = "LapoRighini/komga-reader-windows";
    private static final String ASSET = "KomgaReader.apk";
    private static final String TAG = MainActivity.TAG;

    private final MainActivity app;
    private JSONObject info;
    private File downloaded;
    private volatile boolean downloading;
    private volatile boolean cancelled;
    private volatile HttpURLConnection current;
    /** In attesa che l'utente consenta l'installazione di app da Komga Reader. */
    volatile boolean waitingForPermission;
    /** Solo nelle build di debug: sorgente alternativa con lo stesso formato dell'API di GitHub. */
    private static volatile String devSource;

    Updater(MainActivity app) {
        this.app = app;
    }

    private String latestUrl() {
        String s = devSource;
        return s != null && !s.isEmpty() ? s : "https://api.github.com/repos/" + REPOSITORY + "/releases/latest";
    }

    boolean isDebuggable() {
        return (app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    void setDevSource(String url) throws UserException {
        if (!isDebuggable()) throw new UserException("Disponibile solo nelle build di sviluppo.");
        devSource = url;
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(15000);
        h.setReadTimeout(30000);
        h.setUseCaches(false);
        h.setInstanceFollowRedirects(true);
        h.setRequestProperty("User-Agent", "KomgaReader-Updater/1.0 (Android)");
        return h;
    }

    synchronized JSONObject check(String currentVersion) throws Exception {
        HttpURLConnection h;
        int code;
        try {
            h = open(latestUrl());
            h.setRequestProperty("Accept", "application/vnd.github+json");
            code = h.getResponseCode();
        } catch (IOException e) {
            throw new UserException("Impossibile controllare gli aggiornamenti: GitHub non è raggiungibile.");
        }
        try {
            if (code == 404) {
                info = new JSONObject().put("current", currentVersion).put("available", false);
                return result();
            }
            if (code == 403 || code == 429) throw new UserException("GitHub ha limitato i controlli degli aggiornamenti: riprova tra un'ora.");
            if (code < 200 || code >= 300) throw new UserException("Controllo degli aggiornamenti non riuscito (errore " + code + ").");
            JSONObject release = new JSONObject(readAll(h.getInputStream()));
            String latest = normalize(release.optString("tag_name"));
            JSONObject asset = null;
            JSONArray assets = release.optJSONArray("assets");
            for (int i = 0; assets != null && i < assets.length(); i++) {
                JSONObject a = assets.optJSONObject(i);
                if (a != null && ASSET.equals(a.optString("name"))) asset = a;
            }
            String digest = asset == null ? "" : asset.optString("digest");
            JSONObject r = new JSONObject()
                    .put("current", currentVersion)
                    .put("latest", latest)
                    .put("available", asset != null && compare(latest, currentVersion) > 0)
                    .put("notes", release.optString("body"))
                    .put("page", release.optString("html_url"))
                    .put("publishedAt", release.optString("published_at"))
                    .put("url", asset == null ? JSONObject.NULL : asset.optString("browser_download_url"))
                    .put("size", asset == null ? 0 : asset.optLong("size"))
                    .put("sha256", digest.toLowerCase(Locale.ROOT).startsWith("sha256:") ? digest.substring(7).toLowerCase(Locale.ROOT) : JSONObject.NULL);
            if (downloaded != null && !downloaded.getName().contains(latest)) downloaded = null;
            info = r;
            return result();
        } catch (UserException e) {
            throw e;
        } catch (IOException e) {
            throw new UserException("Impossibile controllare gli aggiornamenti: " + e.getMessage());
        } finally {
            h.disconnect();
        }
    }

    private JSONObject result() throws Exception {
        JSONObject r = new JSONObject(info.toString());
        r.put("ready", downloaded != null && downloaded.isFile());
        return r;
    }

    JSONObject download() throws Exception {
        JSONObject inf;
        synchronized (this) {
            inf = info;
            if (inf == null || !inf.optBoolean("available")) throw new UserException("Nessun aggiornamento disponibile.");
            if (downloading) throw new UserException("Il download dell'aggiornamento è già in corso.");
            downloading = true;
            cancelled = false;
        }
        String version = inf.optString("latest");
        String url = inf.optString("url");
        long size = inf.optLong("size");
        String sha = inf.isNull("sha256") ? null : inf.optString("sha256");
        File dir = new File(app.getCacheDir(), "updates");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
            f.delete();
        File target = new File(dir, "KomgaReader-" + version + ".apk");
        File part = new File(dir, target.getName() + ".part");
        try {
            HttpURLConnection h = open(url);
            current = h;
            h.setReadTimeout(60000);
            int code = h.getResponseCode();
            if (code < 200 || code >= 300) throw new UserException("Download non riuscito (errore " + code + ").");
            long total = h.getContentLengthLong() > 0 ? h.getContentLengthLong() : size;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            long received = 0;
            long last = 0;
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (cancelled) throw new UserException("Download annullato.");
                    out.write(buf, 0, n);
                    md.update(buf, 0, n);
                    received += n;
                    long now = System.currentTimeMillis();
                    if (now - last > 200) {
                        last = now;
                        app.emit("update-progress", new JSONObject().put("received", received).put("total", total));
                    }
                }
            } finally {
                h.disconnect();
                current = null;
            }
            if (cancelled) throw new UserException("Download annullato.");
            app.emit("update-progress", new JSONObject().put("received", received).put("total", total));
            if (size > 0 && received != size) throw new UserException("Il file scaricato è incompleto: riprova.");
            String actual = hex(md.digest());
            if (sha != null && !sha.equals(actual)) {
                throw new UserException("Il file scaricato non corrisponde a quello pubblicato (impronta SHA-256 diversa): aggiornamento annullato.");
            }
            if (!part.renameTo(target)) throw new UserException("Impossibile salvare l'aggiornamento.");
            synchronized (this) {
                downloaded = target;
            }
            Log.i(TAG, "Aggiornamento " + version + " scaricato (" + actual + ")");
            return new JSONObject().put("version", version).put("path", target.getAbsolutePath());
        } catch (UserException e) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw e;
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            if (cancelled) throw new UserException("Download annullato.");
            throw new UserException("Download non riuscito: " + e.getMessage());
        } finally {
            downloading = false;
        }
    }

    void cancel() {
        cancelled = true;
        HttpURLConnection h = current;
        if (h != null) {
            try {
                h.disconnect();
            } catch (Exception ignored) {
            }
        }
    }

    /** All'avvio: gli APK scaricati in precedenza non servono più (installati o da riscaricare). */
    void cleanup() {
        File[] files = new File(app.getCacheDir(), "updates").listFiles();
        if (files == null) return;
        for (File f : files) //noinspection ResultOfMethodCallIgnored
            f.delete();
    }

    /** Avvia l'installazione; se manca il permesso apre le impostazioni e riprende al ritorno nell'app. */
    JSONObject install() throws Exception {
        File apk;
        synchronized (this) {
            apk = downloaded;
        }
        if (apk == null || !apk.isFile()) throw new UserException("Scarica prima l'aggiornamento.");
        if (!app.getPackageManager().canRequestPackageInstalls()) {
            waitingForPermission = true;
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.getPackageName()));
            app.runOnUiThread(() -> app.startActivity(i));
            return new JSONObject().put("needsPermission", true);
        }
        waitingForPermission = false;
        PackageInstaller pi = app.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(app.getPackageName());
        params.setSize(apk.length());
        if (Build.VERSION.SDK_INT >= 31) {
            // Se l'app è già stata aggiornata da sé stessa Android può non chiedere conferma.
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        }
        int id = pi.createSession(params);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite("base.apk", 0, apk.length())) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                s.fsync(out);
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent pending = PendingIntent.getBroadcast(app, id, new Intent(app, UpdateReceiver.class), flags);
            s.commit(pending.getIntentSender());
        } catch (Exception e) {
            try {
                pi.abandonSession(id);
            } catch (Exception ignored) {
            }
            throw new UserException("Installazione non riuscita: " + e.getMessage());
        }
        Log.i(TAG, "Installazione dell'aggiornamento avviata");
        return new JSONObject().put("started", true);
    }

    /** Al ritorno dalle impostazioni: riprende l'installazione se il permesso ora c'è. */
    void resumeAfterPermission() {
        if (!waitingForPermission) return;
        waitingForPermission = false;
        try {
            if (app.getPackageManager().canRequestPackageInstalls()) {
                install();
            } else {
                app.emit("update-install-result", new JSONObject().put("ok", false).put("cancelled", true)
                        .put("message", "Per aggiornare consenti a Komga Reader di installare app."));
            }
        } catch (Exception e) {
            try {
                app.emit("update-install-result", new JSONObject().put("ok", false).put("message", e.getMessage()));
            } catch (Exception ignored) {
            }
        }
    }

    static String normalize(String tag) {
        String s = tag == null ? "" : tag.trim();
        while (s.startsWith("v") || s.startsWith("V")) s = s.substring(1);
        int cut = s.length();
        for (char c : new char[]{'+', '-', ' '}) {
            int i = s.indexOf(c);
            if (i >= 0 && i < cut) cut = i;
        }
        return s.substring(0, cut);
    }

    static int compare(String a, String b) {
        String[] x = normalize(a).split("\\.");
        String[] y = normalize(b).split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? parse(x[i]) : 0;
            int q = i < y.length ? parse(y[i]) : 0;
            if (p != q) return Integer.compare(p, q);
        }
        return 0;
    }

    private static int parse(String s) {
        try {
            return Integer.parseInt(s);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static String readAll(InputStream in) throws IOException {
        try (InputStream s = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = s.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(String.format(Locale.ROOT, "%02x", x));
        return sb.toString();
    }
}
