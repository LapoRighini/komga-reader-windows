using System.Windows;
using System.Windows.Threading;
using KomgaReader.Services;

namespace KomgaReader;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        DispatcherUnhandledException += OnDispatcherUnhandledException;
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
            Log.Error("Eccezione non gestita", args.ExceptionObject as Exception);
        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            Log.Error("Task non osservato", args.Exception);
            args.SetObserved();
        };
        // Dopo un aggiornamento: aspetta che la versione precedente si chiuda e cancella i file rimasti.
        Updater.CleanupAtStartup(e.Args);
        base.OnStartup(e);
    }

    private void OnDispatcherUnhandledException(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        Log.Error("Errore dell'interfaccia", e.Exception);
        MessageBox.Show(
            "Si è verificato un errore imprevisto:\n\n" + e.Exception.Message +
            "\n\nDettagli nel file di log:\n" + Log.FilePath,
            "Komga Reader", MessageBoxButton.OK, MessageBoxImage.Error);
        e.Handled = true;
    }
}
