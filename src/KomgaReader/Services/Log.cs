namespace KomgaReader.Services;

/// <summary>Log minimale su file in %LOCALAPPDATA%\KomgaReader\app.log.</summary>
public static class Log
{
    private static readonly object Gate = new();

    public static string FilePath { get; } = Path.Combine(Paths.LocalDataDir, "app.log");

    public static void Info(string message) => Write("INFO", message, null);

    public static void Error(string message, Exception? ex = null) => Write("ERROR", message, ex);

    private static void Write(string level, string message, Exception? ex)
    {
        try
        {
            lock (Gate)
            {
                Directory.CreateDirectory(Paths.LocalDataDir);
                var info = new FileInfo(FilePath);
                if (info.Exists && info.Length > 2 * 1024 * 1024)
                {
                    File.Move(FilePath, FilePath + ".old", overwrite: true);
                }
                File.AppendAllText(FilePath,
                    $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} [{level}] {message}{(ex is null ? "" : Environment.NewLine + ex)}{Environment.NewLine}");
            }
        }
        catch
        {
            // Il log non deve mai far fallire l'app.
        }
    }
}

public static class Paths
{
    // KOMGA_DATA_DIR (solo per i test) sposta tutti i dati dell'app in una cartella a parte.
    private static readonly string? Override = Environment.GetEnvironmentVariable("KOMGA_DATA_DIR");

    public static string AppDataDir { get; } = string.IsNullOrEmpty(Override)
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "KomgaReader")
        : Path.Combine(Override, "roaming");

    public static string LocalDataDir { get; } = string.IsNullOrEmpty(Override)
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KomgaReader")
        : Path.Combine(Override, "local");

    public static string CacheDir => Path.Combine(LocalDataDir, "cache");

    public static string WebViewDataDir => Path.Combine(LocalDataDir, "WebView2");
}
