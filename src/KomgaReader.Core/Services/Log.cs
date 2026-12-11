namespace KomgaReader.Services;

/// <summary>Log minimale su file (Windows: %LOCALAPPDATA%\KomgaReader\app.log; Linux: ~/.local/share/komga-reader/app.log).</summary>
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

/// <summary>
/// Cartelle dei dati. Windows: %APPDATA%\KomgaReader (impostazioni) e %LOCALAPPDATA%\KomgaReader (cache, log).
/// Linux (XDG): ~/.config/komga-reader, ~/.local/share/komga-reader e ~/.cache/komga-reader.
/// </summary>
public static class Paths
{
    // KOMGA_DATA_DIR (solo per i test) sposta tutti i dati dell'app in una cartella a parte.
    private static readonly string? Override = Environment.GetEnvironmentVariable("KOMGA_DATA_DIR");
    private static readonly string Name = OperatingSystem.IsWindows() ? "KomgaReader" : "komga-reader";

    // DoNotVerify: su Linux ~/.config o ~/.local/share possono non esistere ancora (verranno create).
    public static string AppDataDir { get; } = string.IsNullOrEmpty(Override)
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData, Environment.SpecialFolderOption.DoNotVerify), Name)
        : Path.Combine(Override, "roaming");

    public static string LocalDataDir { get; } = string.IsNullOrEmpty(Override)
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData, Environment.SpecialFolderOption.DoNotVerify), Name)
        : Path.Combine(Override, "local");

    public static string CacheDir { get; } = !string.IsNullOrEmpty(Override) || OperatingSystem.IsWindows()
        ? Path.Combine(LocalDataDir, "cache")
        : Path.Combine(Environment.GetEnvironmentVariable("XDG_CACHE_HOME") is { Length: > 0 } xdg
            ? xdg
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".cache"), Name);

    public static string WebViewDataDir => Path.Combine(LocalDataDir, OperatingSystem.IsWindows() ? "WebView2" : "webkit");
}

/// <summary>Piattaforma su cui gira l'app (per User-Agent, aggiornamenti e interfaccia).</summary>
public static class AppPlatform
{
    public static string Name { get; } = OperatingSystem.IsWindows() ? "windows" : OperatingSystem.IsLinux() ? "linux" : "other";

    public static string Display { get; } = OperatingSystem.IsWindows() ? "Windows" : OperatingSystem.IsLinux() ? "Linux" : "Desktop";
}
