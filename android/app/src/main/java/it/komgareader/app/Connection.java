package it.komgareader.app;

import android.net.Uri;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/** Connessione autenticata a un server Komga (Basic o API key), con i propri cookie di sessione. */
final class Connection {
    final String baseUrl;
    final boolean apiKeyAuth;
    private final String authHeader;
    private final String authValue;
    private final boolean insecure;
    private final String userAgent;
    // Ogni connessione ha i suoi cookie: così un vecchio cookie di sessione non "convalida" una password sbagliata.
    private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
    volatile JSONObject user;

    Connection(JSONObject profile, String secret, String version) throws UserException {
        baseUrl = normalizeUrl(profile.optString("url"));
        apiKeyAuth = "apikey".equals(profile.optString("authType"));
        if (apiKeyAuth) {
            authHeader = "X-API-Key";
            authValue = secret;
        } else {
            String user = profile.isNull("username") ? "" : profile.optString("username");
            authHeader = "Authorization";
            authValue = "Basic " + Base64.getEncoder().encodeToString((user + ":" + secret).getBytes(StandardCharsets.UTF_8));
        }
        insecure = profile.optBoolean("insecure");
        userAgent = "KomgaReader/" + version + " (Android)";
    }

    /** Normalizza l'indirizzo inserito dall'utente (schema, slash finali, suffisso /api). */
    static String normalizeUrl(String url) throws UserException {
        String u = url == null ? "" : url.trim();
        if (u.isEmpty()) throw new UserException("Inserisci l'indirizzo del server.");
        if (!u.contains("://")) u = "http://" + u;
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        for (String suffix : new String[]{"/api/v1", "/api/v2", "/api"}) {
            if (u.toLowerCase(Locale.ROOT).endsWith(suffix)) u = u.substring(0, u.length() - suffix.length());
        }
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        Uri parsed = Uri.parse(u);
        String scheme = parsed.getScheme() == null ? "" : parsed.getScheme().toLowerCase(Locale.ROOT);
        if (!(scheme.equals("http") || scheme.equals("https")) || parsed.getHost() == null || parsed.getHost().isEmpty()) {
            throw new UserException("Indirizzo del server non valido.");
        }
        return u;
    }

    /** Apre una richiesta verso il server, con autenticazione e cookie. */
    HttpURLConnection open(String method, String pathAndQuery) throws IOException {
        URL url = new URL(baseUrl + pathAndQuery);
        HttpURLConnection h = (HttpURLConnection) url.openConnection();
        if (insecure && h instanceof HttpsURLConnection) {
            HttpsURLConnection https = (HttpsURLConnection) h;
            https.setSSLSocketFactory(trustAllFactory());
            https.setHostnameVerifier((host, session) -> true);
        }
        h.setRequestMethod(method);
        h.setConnectTimeout(15000);
        h.setReadTimeout(120000);
        h.setUseCaches(false);
        h.setRequestProperty("User-Agent", userAgent);
        h.setRequestProperty(authHeader, authValue);
        // Evita che Komga risponda con la pagina di login HTML.
        h.setRequestProperty("X-Requested-With", "XMLHttpRequest");
        try {
            Map<String, List<String>> ck = cookies.get(url.toURI(), Collections.emptyMap());
            for (Map.Entry<String, List<String>> e : ck.entrySet()) {
                if (e.getValue().isEmpty()) continue;
                h.setRequestProperty(e.getKey(), String.join("; ", e.getValue()));
            }
        } catch (Exception ignored) {
        }
        return h;
    }

    /** Esegue la richiesta e memorizza gli eventuali cookie ricevuti. */
    int status(HttpURLConnection h) throws IOException {
        int s = h.getResponseCode();
        try {
            cookies.put(h.getURL().toURI(), h.getHeaderFields());
        } catch (Exception ignored) {
        }
        return s;
    }

    /** Intestazioni per il DownloadManager di sistema. */
    String authHeader() {
        return authHeader;
    }

    String authValue() {
        return authValue;
    }

    JSONObject fetchUser() throws UserException {
        HttpURLConnection h = null;
        try {
            h = open("GET", "/api/v2/users/me");
            h.setRequestProperty("Accept", "application/json");
            int s = status(h);
            if (s == 404) {
                h.disconnect();
                h = open("GET", "/api/v1/users/me");
                h.setRequestProperty("Accept", "application/json");
                s = status(h);
            }
            if (s == 401 || s == 403) {
                throw new UserException(apiKeyAuth ? "API key non valida." : "Email o password non corretti.");
            }
            if (s < 200 || s >= 300) {
                String reason = h.getResponseMessage() == null ? "" : " " + h.getResponseMessage();
                throw new UserException("Il server ha risposto con errore " + s + reason + ". È davvero un server Komga?");
            }
            String text = Util.readText(h.getInputStream());
            try {
                JSONObject o = new JSONObject(text);
                if (!o.has("id")) throw new JSONException("id");
                return o;
            } catch (JSONException e) {
                throw new UserException("La risposta del server non è quella di Komga. Controlla l'indirizzo.");
            }
        } catch (SSLException e) {
            throw new UserException("Certificato HTTPS non valido. Se il server usa un certificato autofirmato, attiva \"Accetta certificati non attendibili\".");
        } catch (SocketTimeoutException e) {
            throw new UserException("Il server non risponde (timeout).");
        } catch (UnknownHostException e) {
            throw new UserException("Impossibile contattare il server: indirizzo non trovato.");
        } catch (IOException e) {
            throw new UserException("Impossibile contattare il server: " + e.getMessage());
        } finally {
            if (h != null) h.disconnect();
        }
    }

    // ------------------------------------------------------------------ Certificati non attendibili (scelta dell'utente)

    private static SSLSocketFactory trustAll;

    private static synchronized SSLSocketFactory trustAllFactory() throws IOException {
        if (trustAll == null) {
            try {
                TrustManager[] tm = {new X509TrustManager() {
                    @Override
                    public void checkClientTrusted(X509Certificate[] chain, String authType) {
                    }

                    @Override
                    public void checkServerTrusted(X509Certificate[] chain, String authType) {
                    }

                    @Override
                    public X509Certificate[] getAcceptedIssuers() {
                        return new X509Certificate[0];
                    }
                }};
                SSLContext ctx = SSLContext.getInstance("TLS");
                ctx.init(null, tm, new SecureRandom());
                trustAll = ctx.getSocketFactory();
            } catch (Exception e) {
                throw new IOException(e);
            }
        }
        return trustAll;
    }
}
