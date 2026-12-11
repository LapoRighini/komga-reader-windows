using KomgaReader.Services;

[assembly: System.Runtime.Versioning.SupportedOSPlatform("linux")]

namespace KomgaReader.Linux;

public static class Program
{
    /// <summary>Identificativo dell'app (D-Bus, file .desktop e icona sotto Wayland).</summary>
    public const string AppId = "it.komgareader.KomgaReader";

    public static int Main(string[] args)
    {
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Error("Eccezione non gestita", e.ExceptionObject as Exception);
        TaskScheduler.UnobservedTaskException += (_, e) =>
        {
            Log.Error("Task non osservato", e.Exception);
            e.SetObserved();
        };

        if (args.Contains("--version"))
        {
            Console.WriteLine("Komga Reader " + LinuxHost.AppVersion);
            return 0;
        }

        // Dopo un aggiornamento: aspetta che la versione precedente si chiuda e cancella i file rimasti.
        Updater.CleanupAtStartup(args);

        Gtk.Module.Initialize();
        WebKit.Module.Initialize();
        GLib.Functions.SetPrgname("komga-reader");
        GLib.Functions.SetApplicationName("Komga Reader");

        var app = Gtk.Application.New(AppId, Gio.ApplicationFlags.DefaultFlags);
        LinuxHost? host = null;
        app.OnActivate += (_, _) =>
        {
            // Una sola finestra: se l'app è già aperta, la riporta in primo piano.
            host ??= new LinuxHost(app);
            host.Present();
        };
        Log.Info($"Avvio di Komga Reader {LinuxHost.AppVersion} per Linux");
        return app.RunWithSynchronizationContext([]);
    }
}
