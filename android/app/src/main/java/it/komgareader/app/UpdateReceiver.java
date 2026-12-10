package it.komgareader.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.util.Log;

import org.json.JSONObject;

/** Riceve l'esito dell'installer di Android per l'aggiornamento dell'app. */
public final class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // Android chiede all'utente di confermare l'aggiornamento.
            Intent confirm = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                    : intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(confirm);
            }
            return;
        }
        String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        Log.i(MainActivity.TAG, "Esito dell'aggiornamento: " + status + " " + message);
        MainActivity a = MainActivity.current;
        if (a == null || status == PackageInstaller.STATUS_SUCCESS) return;
        try {
            boolean aborted = status == PackageInstaller.STATUS_FAILURE_ABORTED;
            String text;
            switch (status) {
                case PackageInstaller.STATUS_FAILURE_ABORTED:
                    text = "Hai annullato l'installazione.";
                    break;
                case PackageInstaller.STATUS_FAILURE_CONFLICT:
                    text = "Android non ha accettato l'aggiornamento: l'APK è firmato con una chiave diversa da quella dell'app installata.";
                    break;
                case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                    text = "L'aggiornamento non è compatibile con questo dispositivo.";
                    break;
                case PackageInstaller.STATUS_FAILURE_STORAGE:
                    text = "Spazio insufficiente per installare l'aggiornamento.";
                    break;
                case PackageInstaller.STATUS_FAILURE_BLOCKED:
                    text = "L'installazione è stata bloccata dal sistema.";
                    break;
                default:
                    text = message != null && !message.isEmpty() ? message : "Errore " + status;
            }
            a.emit("update-install-result", new JSONObject().put("ok", false).put("cancelled", aborted).put("message", text));
        } catch (Exception ignored) {
        }
    }
}
