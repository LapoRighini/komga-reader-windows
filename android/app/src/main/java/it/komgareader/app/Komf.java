package it.komgareader.app;

import android.net.Uri;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

import javax.net.ssl.HttpsURLConnection;

/**
 * Collegamento a Komf, il servizio che scarica i metadati delle serie e li scrive in Komga.
 * Komf non ha autenticazione: le richieste partono senza le credenziali di Komga.
 */
final class Komf {
    private Komf() {
    }

    /** Indirizzo di Komf del server attivo; insecure come per Komga (certificati non attendibili). */
    static final class Target {
        final String baseUrl;
        final boolean insecure;

        Target(String baseUrl, boolean insecure) {
            this.baseUrl = baseUrl;
            this.insecure = insecure;
        }
    }

    /** Normalizza l'indirizzo inserito; null se vuoto (Komf disattivato). */
    static String normalizeUrl(String url) throws UserException {
        String u = url == null ? "" : url.trim();
        if (u.isEmpty()) return null;
        if (!u.contains("://")) u = "http://" + u;
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        if (u.toLowerCase(Locale.ROOT).endsWith("/api")) u = u.substring(0, u.length() - 4);
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        Uri parsed = Uri.parse(u);
        String scheme = parsed.getScheme() == null ? "" : parsed.getScheme().toLowerCase(Locale.ROOT);
        if (!(scheme.equals("http") || scheme.equals("https")) || parsed.getHost() == null || parsed.getHost().isEmpty()) {
            throw new UserException("Indirizzo di Komf non valido.");
        }
        return u;
    }

    static HttpURLConnection open(Target t, String method, String pathAndQuery) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(t.baseUrl + pathAndQuery).openConnection();
        if (t.insecure && h instanceof HttpsURLConnection) {
            HttpsURLConnection https = (HttpsURLConnection) h;
            https.setSSLSocketFactory(Connection.trustAllFactory());
            https.setHostnameVerifier((host, session) -> true);
        }
        h.setRequestMethod(method);
        h.setConnectTimeout(10000);
        // Il flusso degli eventi di un'operazione resta aperto finché Komf non ha finito.
        h.setReadTimeout(30 * 60 * 1000);
        h.setUseCaches(false);
        h.setRequestProperty("User-Agent", "KomgaReader (Android)");
        return h;
    }
}
