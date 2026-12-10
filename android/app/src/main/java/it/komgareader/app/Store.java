package it.komgareader.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Impostazioni dell'app (server salvati, server attivo, preferenze dell'interfaccia) in un file JSON privato.
 * Password e API key sono cifrate con una chiave AES conservata nel Keystore di Android.
 */
final class Store {
    private static final String KEY_ALIAS = "komga-reader-secrets";
    private static final int IV_LENGTH = 12;

    private final File file;
    private JSONObject data;

    Store(Context ctx) {
        file = new File(ctx.getFilesDir(), "settings.json");
        load();
    }

    private synchronized void load() {
        try {
            data = new JSONObject(Util.readText(new FileInputStream(file)));
        } catch (Exception e) {
            data = new JSONObject();
        }
    }

    synchronized void save() {
        File tmp = new File(file.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(data.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (IOException e) {
            Log.e(MainActivity.TAG, "Impossibile salvare le impostazioni", e);
            return;
        }
        if (!tmp.renameTo(file)) Log.e(MainActivity.TAG, "Impossibile sostituire il file delle impostazioni");
    }

    private JSONArray profilesArray() {
        JSONArray a = data.optJSONArray("profiles");
        if (a == null) {
            a = new JSONArray();
            put("profiles", a);
        }
        return a;
    }

    /** Copia dei profili salvati. */
    synchronized List<JSONObject> profiles() {
        List<JSONObject> list = new ArrayList<>();
        JSONArray a = profilesArray();
        for (int i = 0; i < a.length(); i++) {
            JSONObject p = a.optJSONObject(i);
            if (p != null) list.add(copy(p));
        }
        return list;
    }

    synchronized JSONObject find(String id) {
        if (id == null || id.isEmpty()) return null;
        JSONArray a = profilesArray();
        for (int i = 0; i < a.length(); i++) {
            JSONObject p = a.optJSONObject(i);
            if (p != null && id.equals(p.optString("id"))) return copy(p);
        }
        return null;
    }

    /** Aggiunge o sostituisce un profilo (stesso id). */
    synchronized void upsert(JSONObject profile) {
        JSONArray a = profilesArray();
        String id = profile.optString("id");
        for (int i = 0; i < a.length(); i++) {
            JSONObject p = a.optJSONObject(i);
            if (p != null && id.equals(p.optString("id"))) {
                try {
                    a.put(i, copy(profile));
                } catch (JSONException ignored) {
                }
                return;
            }
        }
        a.put(copy(profile));
    }

    synchronized void removeProfile(String id) {
        JSONArray a = profilesArray();
        for (int i = a.length() - 1; i >= 0; i--) {
            JSONObject p = a.optJSONObject(i);
            if (p != null && p.optString("id").equals(id)) a.remove(i);
        }
    }

    synchronized String activeId() {
        return data.isNull("activeProfileId") ? null : data.optString("activeProfileId", null);
    }

    synchronized void setActive(String id) {
        put("activeProfileId", id == null ? JSONObject.NULL : id);
    }

    synchronized Object ui() {
        Object ui = data.opt("ui");
        return ui == null ? JSONObject.NULL : ui;
    }

    synchronized void setUi(Object ui) {
        put("ui", ui == null ? JSONObject.NULL : ui);
    }

    private void put(String key, Object value) {
        try {
            data.put(key, value);
        } catch (JSONException ignored) {
        }
    }

    private static JSONObject copy(JSONObject o) {
        try {
            return new JSONObject(o.toString());
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    // ------------------------------------------------------------------ Cifratura

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return gen.generateKey();
    }

    static synchronized String protect(String plain) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = c.getIV();
        byte[] enc = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        byte[] out = new byte[iv.length + enc.length];
        System.arraycopy(iv, 0, out, 0, iv.length);
        System.arraycopy(enc, 0, out, iv.length, enc.length);
        return Base64.getEncoder().encodeToString(out);
    }

    /** Restituisce null se il dato manca o non si può più decifrare (es. app reinstallata). */
    static synchronized String unprotect(String blob) {
        if (blob == null || blob.isEmpty() || "null".equals(blob)) return null;
        try {
            byte[] all = Base64.getDecoder().decode(blob);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, all, 0, IV_LENGTH));
            return new String(c.doFinal(all, IV_LENGTH, all.length - IV_LENGTH), StandardCharsets.UTF_8);
        } catch (Exception e) {
            Log.w(MainActivity.TAG, "Credenziali non decifrabili", e);
            return null;
        }
    }
}
