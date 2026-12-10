package it.komgareader.app;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Komga Reader per Android: una WebView a tutto schermo con la stessa interfaccia della versione Windows.
 * La pagina comunica con l'app tramite window.KomgaAndroid.postMessage(json); le risposte arrivano
 * a window.__krNative.receive(messaggio).
 */
public final class MainActivity extends Activity {
    static final String TAG = "KomgaReader";
    static final String HOST = "reader.invalid";
    static final String ORIGIN = "https://" + HOST;
    private static final int BG = 0xFF0B0D12;

    private FrameLayout root;
    private WebView web;
    private Store store;
    private Proxy proxy;
    private Downloads downloads;
    private Updater updater;
    /** L'attività in primo piano, per ricevere l'esito dell'installer degli aggiornamenti. */
    static volatile MainActivity current;
    volatile Connection connection;
    static final String KOMF_NOT_CONFIGURED = "{\"error\":\"komf_not_configured\",\"message\":\"Komf non è configurato per questo server.\"}";
    private final ExecutorService exec = Executors.newCachedThreadPool();
    private boolean fullscreen;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        store = new Store(this);
        proxy = new Proxy(this);
        downloads = new Downloads(this);
        updater = new Updater(this);
        current = this;
        exec.execute(updater::cleanup);

        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        setContentView(root);
        setupWindow();
        createWebView();
        web.loadUrl(ORIGIN + "/");
    }

    private void setupWindow() {
        if (Build.VERSION.SDK_INT >= 30) {
            // Disegno da bordo a bordo: i margini per barre di sistema, ritagli dello schermo e tastiera
            // vengono applicati come padding, così l'interfaccia non finisce sotto le barre.
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
                return WindowInsets.CONSUMED;
            });
        }
    }

    private void createWebView() {
        web = new WebView(this);
        web.setBackgroundColor(BG);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(s.getUserAgentString() + " KomgaReader/" + version());

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        web.addJavascriptInterface(new Bridge(), "KomgaAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return proxy.handle(request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (HOST.equals(u.getHost())) return false;
                openExternal(u.toString());
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // Il sistema ha chiuso il motore della pagina (memoria): ricrea la WebView e ricarica.
                Log.w(TAG, "Processo della WebView terminato, ricarico");
                root.removeView(web);
                web.destroy();
                createWebView();
                web.loadUrl(ORIGIN + "/");
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                String line = m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")";
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.e(TAG, line);
                else if (m.messageLevel() == ConsoleMessage.MessageLevel.WARNING) Log.w(TAG, line);
                else Log.d(TAG, line);
                return true;
            }
        });
    }

    // ------------------------------------------------------------------ Ciclo di vita

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Il tasto Indietro chiude menu, finestre e lettore come nell'app; alla fine manda l'app in secondo piano.
        web.evaluateJavascript("(window.__krBack && window.__krBack()) ? 'y' : 'n'", (v) -> {
            if (!"\"y\"".equals(v)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Di ritorno dalle impostazioni dove si consente l'installazione di app: riprende l'aggiornamento.
        if (updater != null && updater.waitingForPermission) exec.execute(updater::resumeAfterPermission);
    }

    @Override
    protected void onPause() {
        super.onPause();
        emit("app-background", new JSONObject());
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && fullscreen && Build.VERSION.SDK_INT < 30) applyFullscreen(true);
    }

    @Override
    protected void onDestroy() {
        if (current == this) current = null;
        if (updater != null) updater.cancel();
        exec.shutdownNow();
        if (web != null) {
            root.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // ------------------------------------------------------------------ Ponte con la pagina

    private final class Bridge {
        @JavascriptInterface
        public void postMessage(String json) {
            exec.execute(() -> handle(json));
        }
    }

    private void handle(String json) {
        Object id = JSONObject.NULL;
        String method = "";
        try {
            JSONObject msg = new JSONObject(json);
            id = msg.opt("id");
            method = msg.optString("method");
            JSONObject args = msg.optJSONObject("args");
            Object result = dispatch(method, args == null ? new JSONObject() : args);
            send(new JSONObject().put("id", id).put("ok", true).put("result", result == null ? JSONObject.NULL : result));
        } catch (Throwable e) {
            boolean user = e instanceof UserException;
            if (!user) Log.e(TAG, "Errore nel comando " + method, e);
            try {
                send(new JSONObject()
                        .put("id", id)
                        .put("ok", false)
                        .put("error", user ? e.getMessage() : "Errore imprevisto: " + e)
                        .put("code", user && ((UserException) e).code != null ? ((UserException) e).code : JSONObject.NULL));
            } catch (JSONException ignored) {
            }
        }
    }

    private void send(JSONObject message) {
        String js = "window.__krNative && window.__krNative.receive(" + message + ")";
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    void emit(String event, Object data) {
        try {
            send(new JSONObject().put("event", event).put("data", data == null ? JSONObject.NULL : data));
        } catch (JSONException ignored) {
        }
    }

    private Object dispatch(String method, JSONObject a) throws Exception {
        switch (method) {
            case "getState":
                return state();
            case "connect":
                return connect(a);
            case "useProfile": {
                JSONObject p = store.find(str(a, "id"));
                if (p == null) throw new UserException("Server non trovato.");
                String secret = Store.unprotect(str(p, "secret"));
                if (secret == null) throw new UserException("Inserisci di nuovo la password per questo server.", "need_password");
                openConnection(p, secret);
                return state();
            }
            case "deleteProfile": {
                String id = str(a, "id");
                store.removeProfile(id);
                if (id.equals(store.activeId())) disconnect();
                store.save();
                return state();
            }
            case "logout":
                disconnect();
                store.save();
                return state();
            case "setKomfUrl": {
                requireConnection();
                JSONObject p = store.find(store.activeId());
                if (p == null) throw new UserException("Non connesso a nessun server.");
                String url = Komf.normalizeUrl(str(a, "url"));
                p.put("komfUrl", url == null ? JSONObject.NULL : url);
                store.upsert(p);
                store.save();
                return state();
            }
            case "saveUi":
                store.setUi(a.opt("ui"));
                store.save();
                return null;
            case "setFullscreen": {
                boolean want = a.has("value") && !a.isNull("value") ? a.optBoolean("value") : !fullscreen;
                runOnUiThread(() -> applyFullscreen(want));
                return want;
            }
            case "setKeepAwake": {
                boolean on = a.optBoolean("value");
                runOnUiThread(() -> {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                });
                return null;
            }
            case "openExternal":
                openExternal(str(a, "url"));
                return null;
            case "openServer": {
                Connection c = connection;
                if (c != null) openExternal(c.baseUrl);
                return null;
            }
            case "download":
                return downloads.start(requireConnection(), str(a, "url"), str(a, "fileName"));
            case "cancelDownload":
                downloads.cancel(str(a, "id"));
                return null;
            case "showInFolder":
                downloads.showAll();
                return null;
            case "checkUpdate":
                return updater.check(version());
            case "downloadUpdate":
                return updater.download();
            case "cancelUpdate":
                updater.cancel();
                return null;
            case "installUpdate":
                return updater.install();
            case "devUpdateSource":
                updater.setDevSource(str(a, "url"));
                return null;
            case "cacheInfo":
                return new JSONObject().put("bytes", proxy.cacheBytes());
            case "clearCache": {
                long freed = proxy.clearCache();
                runOnUiThread(() -> {
                    if (web != null) web.clearCache(true);
                });
                return new JSONObject().put("bytes", freed);
            }
            case "http":
                return http(a);
            case "quit":
                runOnUiThread(this::finish);
                return null;
            default:
                // setTitle e i comandi solo per Windows non servono qui.
                return null;
        }
    }

    // ------------------------------------------------------------------ Server

    private JSONObject connect(JSONObject a) throws Exception {
        JSONObject existing = store.find(str(a, "profileId"));
        String authType = "apikey".equals(str(a, "authType")) ? "apikey" : "basic";
        boolean apiKey = authType.equals("apikey");
        String url = Connection.normalizeUrl(str(a, "url"));
        String secret = apiKey ? str(a, "apiKey") : str(a, "password");
        if (secret.isEmpty() && existing != null && authType.equals(existing.optString("authType"))) {
            String old = Store.unprotect(str(existing, "secret"));
            secret = old == null ? "" : old;
        }
        String username = str(a, "username").trim();
        if (!apiKey && username.isEmpty()) throw new UserException("Inserisci l'email dell'account Komga.");
        if (secret.isEmpty()) throw new UserException(apiKey ? "Inserisci la API key." : "Inserisci la password.");

        JSONObject p = existing != null ? existing : new JSONObject().put("id", UUID.randomUUID().toString().replace("-", ""));
        String name = str(a, "name").trim();
        p.put("name", name.isEmpty() ? Uri.parse(url).getHost() : name);
        p.put("url", url);
        p.put("authType", authType);
        p.put("username", apiKey ? JSONObject.NULL : username);
        p.put("insecure", a.optBoolean("insecure"));

        openConnection(p, secret);

        boolean remember = !a.has("remember") || a.optBoolean("remember", true);
        p.put("secret", remember ? Store.protect(secret) : JSONObject.NULL);
        store.upsert(p);
        store.save();
        return state();
    }

    private void openConnection(JSONObject profile, String secret) throws Exception {
        Connection c = new Connection(profile, secret, version());
        c.user = c.fetchUser();
        connection = c;
        profile.put("lastUsed", System.currentTimeMillis());
        store.upsert(profile);
        store.setActive(profile.getString("id"));
        store.save();
        Log.i(TAG, "Connesso a " + c.baseUrl);
    }

    private void disconnect() {
        connection = null;
        store.setActive(null);
    }

    /** Komf collegato al server attivo, o null. */
    Komf.Target komfTarget() {
        if (connection == null) return null;
        JSONObject p = store.find(store.activeId());
        String url = str(p, "komfUrl");
        return url.isEmpty() ? null : new Komf.Target(url, p.optBoolean("insecure"));
    }

    private Connection requireConnection() throws UserException {
        Connection c = connection;
        if (c == null) throw new UserException("Non connesso a nessun server.");
        return c;
    }

    private JSONObject state() throws JSONException {
        Connection c = connection;
        JSONArray profiles = new JSONArray();
        List<JSONObject> list = store.profiles();
        list.sort((x, y) -> Long.compare(y.optLong("lastUsed"), x.optLong("lastUsed")));
        for (JSONObject p : list) {
            profiles.put(new JSONObject()
                    .put("id", p.optString("id"))
                    .put("name", p.optString("name"))
                    .put("url", p.optString("url"))
                    .put("authType", p.optString("authType"))
                    .put("username", p.isNull("username") ? JSONObject.NULL : p.optString("username"))
                    .put("insecure", p.optBoolean("insecure"))
                    .put("hasSecret", !str(p, "secret").isEmpty())
                    .put("komfUrl", str(p, "komfUrl").isEmpty() ? JSONObject.NULL : str(p, "komfUrl")));
        }
        String active = store.activeId();
        Komf.Target komf = komfTarget();
        return new JSONObject()
                .put("version", version())
                .put("platform", "android")
                .put("profiles", profiles)
                .put("activeProfileId", active == null ? JSONObject.NULL : active)
                .put("connected", c != null)
                .put("serverUrl", c != null ? c.baseUrl : JSONObject.NULL)
                .put("komfUrl", komf != null ? komf.baseUrl : JSONObject.NULL)
                .put("user", c != null && c.user != null ? c.user : JSONObject.NULL)
                .put("ui", store.ui())
                .put("fullscreen", fullscreen)
                .put("dev", false);
    }

    /** Richieste con corpo (PUT, PATCH, POST, DELETE): la WebView non espone il corpo a shouldInterceptRequest. */
    private JSONObject http(JSONObject a) throws Exception {
        if (str(a, "path").startsWith("/komf/")) return komfHttp(a);
        Connection c = connection;
        if (c == null) return new JSONObject().put("status", 401).put("body", "{\"message\":\"Non connesso a nessun server.\"}");
        String method = str(a, "method").toUpperCase(Locale.ROOT);
        String path = str(a, "path");
        if (!path.startsWith("/api/")) throw new UserException("Percorso non valido.");
        HttpURLConnection h = c.open(method.isEmpty() ? "POST" : method, path);
        JSONObject headers = a.optJSONObject("headers");
        if (headers != null) {
            for (String name : new String[]{"Content-Type", "Accept"}) {
                String v = headers.has(name) ? headers.optString(name) : null;
                if (v != null && !v.isEmpty()) h.setRequestProperty(name, v);
            }
        }
        if (!a.isNull("body") && a.has("body")) {
            byte[] body = a.optString("body").getBytes(StandardCharsets.UTF_8);
            h.setDoOutput(true);
            h.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = h.getOutputStream()) {
                out.write(body);
            }
        }
        int status = c.status(h);
        String text = Util.readText(status >= 400 ? h.getErrorStream() : h.getInputStream());
        if (status >= 300 && status < 400) status = 502;
        String type = h.getContentType();
        return new JSONObject().put("status", status).put("body", text).put("contentType", type == null ? "application/json" : type);
    }

    /** Come http(), ma verso Komf (nessuna credenziale di Komga). */
    private JSONObject komfHttp(JSONObject a) throws Exception {
        Komf.Target t = komfTarget();
        if (t == null) return new JSONObject().put("status", 404).put("body", KOMF_NOT_CONFIGURED);
        String rest = str(a, "path").substring("/komf".length());
        if (!rest.startsWith("/api/")) throw new UserException("Percorso non valido.");
        String method = str(a, "method").toUpperCase(Locale.ROOT);
        int status;
        String text;
        String type;
        try {
            HttpURLConnection h = Komf.open(t, method.isEmpty() ? "POST" : method, rest);
            JSONObject headers = a.optJSONObject("headers");
            if (headers != null) {
                for (String name : new String[]{"Content-Type", "Accept"}) {
                    String v = headers.has(name) ? headers.optString(name) : null;
                    if (v != null && !v.isEmpty()) h.setRequestProperty(name, v);
                }
            }
            if (a.has("body") && !a.isNull("body")) {
                byte[] body = a.optString("body").getBytes(StandardCharsets.UTF_8);
                h.setDoOutput(true);
                h.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = h.getOutputStream()) {
                    out.write(body);
                }
            }
            status = h.getResponseCode();
            text = Util.readText(status >= 400 ? h.getErrorStream() : h.getInputStream());
            type = h.getContentType();
        } catch (java.io.IOException e) {
            return new JSONObject().put("status", 503).put("body", new JSONObject().put("error", "unreachable").put("message", String.valueOf(e.getMessage())).toString());
        }
        if (status >= 300 && status < 400) status = 502;
        return new JSONObject().put("status", status).put("body", text).put("contentType", type == null ? "application/json" : type);
    }

    // ------------------------------------------------------------------ Varie

    private void applyFullscreen(boolean on) {
        fullscreen = on;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                if (on) {
                    c.hide(WindowInsets.Type.systemBars());
                    c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                } else {
                    c.show(WindowInsets.Type.systemBars());
                }
            }
        } else {
            applyLegacyFullscreen(on);
        }
        emit("fullscreen", new JSONObjectBuilder().put("value", on).build());
    }

    @SuppressWarnings("deprecation")
    private void applyLegacyFullscreen(boolean on) {
        getWindow().getDecorView().setSystemUiVisibility(on
                ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                : 0);
    }

    private void openExternal(String url) {
        if (url == null || url.isEmpty()) return;
        Uri u = Uri.parse(url);
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https") && !scheme.equals("mailto")) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            Log.w(TAG, "Nessuna app per aprire " + url);
        }
    }

    private String version() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    /** Valore testuale di un campo JSON ("" se manca o è null). */
    private static String str(JSONObject o, String key) {
        if (o == null || !o.has(key) || o.isNull(key)) return "";
        return o.optString(key, "");
    }

    private static final class JSONObjectBuilder {
        private final JSONObject o = new JSONObject();

        JSONObjectBuilder put(String k, Object v) {
            try {
                o.put(k, v);
            } catch (JSONException ignored) {
            }
            return this;
        }

        JSONObject build() {
            return o;
        }
    }
}
