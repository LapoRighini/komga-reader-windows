package it.komgareader.app;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/** Download di libri e serie con il gestore di sistema (notifica, cartella Download/Komga). */
final class Downloads {
    private final MainActivity app;
    private final DownloadManager dm;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Map<Long, String> active = new HashMap<>();
    private boolean polling;

    Downloads(MainActivity app) {
        this.app = app;
        this.dm = (DownloadManager) app.getSystemService(Context.DOWNLOAD_SERVICE);
    }

    JSONObject start(Connection c, String path, String fileName) throws Exception {
        if (path == null || !path.startsWith("/api/")) throw new UserException("URL non valido.");
        String name = fileName == null ? "" : fileName.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (name.isEmpty()) name = "download";

        DownloadManager.Request r = new DownloadManager.Request(Uri.parse(c.baseUrl + path));
        r.addRequestHeader(c.authHeader(), c.authValue());
        r.addRequestHeader("X-Requested-With", "XMLHttpRequest");
        r.setTitle(name);
        r.setDescription("Komga Reader");
        r.setMimeType(name.toLowerCase().endsWith(".zip") ? "application/zip" : null);
        r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        if (Build.VERSION.SDK_INT >= 29) {
            r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "Komga/" + name);
        } else {
            r.setDestinationInExternalFilesDir(app, Environment.DIRECTORY_DOWNLOADS, name);
        }
        long id = dm.enqueue(r);
        synchronized (active) {
            active.put(id, name);
        }
        handler.post(this::ensurePolling);
        return new JSONObject().put("id", String.valueOf(id)).put("name", name);
    }

    void cancel(String id) {
        try {
            dm.remove(Long.parseLong(id));
        } catch (NumberFormatException ignored) {
        }
    }

    void showAll() {
        Intent i = new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            app.startActivity(i);
        } catch (Exception ignored) {
        }
    }

    private void ensurePolling() {
        if (polling) return;
        polling = true;
        handler.postDelayed(this::poll, 700);
    }

    private void poll() {
        Map<Long, String> snapshot;
        synchronized (active) {
            snapshot = new HashMap<>(active);
        }
        if (snapshot.isEmpty()) {
            polling = false;
            return;
        }
        long[] ids = new long[snapshot.size()];
        int k = 0;
        for (long id : snapshot.keySet()) ids[k++] = id;

        Map<Long, Boolean> seen = new HashMap<>();
        try (Cursor cur = dm.query(new DownloadManager.Query().setFilterById(ids))) {
            while (cur != null && cur.moveToNext()) {
                long id = cur.getLong(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_ID));
                int status = cur.getInt(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                long received = cur.getLong(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                long total = cur.getLong(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                seen.put(id, true);
                String sid = String.valueOf(id);
                if (status == DownloadManager.STATUS_SUCCESSFUL) {
                    finish(id);
                    String where = Build.VERSION.SDK_INT >= 29 ? "Download/Komga/" + snapshot.get(id) : snapshot.get(id);
                    app.emit("download-done", obj("id", sid, "path", where));
                } else if (status == DownloadManager.STATUS_FAILED) {
                    finish(id);
                    int reason = cur.getInt(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                    app.emit("download-error", obj("id", sid, "message", reasonText(reason)));
                } else {
                    JSONObject p = obj("id", sid, "received", received);
                    if (total > 0) put(p, "total", total);
                    app.emit("download-progress", p);
                }
            }
        } catch (Exception ignored) {
        }
        for (long id : ids) {
            if (!seen.containsKey(id)) {
                finish(id);
                JSONObject e = obj("id", String.valueOf(id), "cancelled", true);
                app.emit("download-error", e);
            }
        }
        handler.postDelayed(this::poll, 700);
    }

    private void finish(long id) {
        synchronized (active) {
            active.remove(id);
        }
    }

    private static String reasonText(int reason) {
        if (reason == 401 || reason == 403) return "Accesso negato dal server.";
        if (reason == 404) return "File non trovato sul server.";
        if (reason == DownloadManager.ERROR_INSUFFICIENT_SPACE) return "Spazio insufficiente sul dispositivo.";
        if (reason == DownloadManager.ERROR_CANNOT_RESUME) return "Download interrotto.";
        if (reason >= 400 && reason < 600) return "Il server ha risposto con errore " + reason + ".";
        return "Errore di rete (" + reason + ").";
    }

    private static JSONObject obj(Object... kv) {
        JSONObject o = new JSONObject();
        for (int i = 0; i + 1 < kv.length; i += 2) put(o, (String) kv[i], kv[i + 1]);
        return o;
    }

    private static void put(JSONObject o, String k, Object v) {
        try {
            o.put(k, v);
        } catch (JSONException ignored) {
        }
    }
}
