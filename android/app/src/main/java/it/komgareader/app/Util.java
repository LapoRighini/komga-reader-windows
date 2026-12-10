package it.komgareader.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

final class Util {
    private Util() {
    }

    static byte[] readAll(InputStream in) throws IOException {
        if (in == null) return new byte[0];
        try (InputStream s = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = s.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    static String readText(InputStream in) throws IOException {
        return new String(readAll(in), StandardCharsets.UTF_8);
    }

    /** "text/html; charset=utf-8" → "text/html". */
    static String mimeOf(String contentType) {
        if (contentType == null || contentType.isEmpty()) return "application/octet-stream";
        int i = contentType.indexOf(';');
        return (i >= 0 ? contentType.substring(0, i) : contentType).trim();
    }

    static String charsetOf(String contentType) {
        if (contentType == null) return null;
        for (String part : contentType.split(";")) {
            String p = part.trim();
            if (p.toLowerCase(java.util.Locale.ROOT).startsWith("charset=")) return p.substring(8).replace("\"", "").trim();
        }
        return null;
    }
}
