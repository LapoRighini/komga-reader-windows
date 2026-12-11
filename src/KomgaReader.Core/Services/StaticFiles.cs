using System.Reflection;

namespace KomgaReader.Services;

/// <summary>File dell'interfaccia: incorporati nell'eseguibile, oppure letti da disco (KOMGA_UI_DIR) durante lo sviluppo.</summary>
public sealed class StaticFiles
{
    private readonly Dictionary<string, string> _resourceNames = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, (byte[] Data, string ContentType)> _cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly string? _devDir = Environment.GetEnvironmentVariable("KOMGA_UI_DIR");
    private readonly Assembly _asm = typeof(StaticFiles).Assembly;

    public StaticFiles()
    {
        foreach (var name in _asm.GetManifestResourceNames())
        {
            var normalized = name.Replace('\\', '/');
            if (normalized.StartsWith("wwwroot/", StringComparison.OrdinalIgnoreCase))
            {
                _resourceNames[normalized["wwwroot/".Length..]] = name;
            }
        }
    }

    public (byte[] Data, string ContentType)? Get(string relativePath)
    {
        relativePath = Uri.UnescapeDataString(relativePath).Replace('\\', '/');
        if (relativePath.Contains("..")) return null;
        var type = ContentTypeFor(relativePath);

        if (!string.IsNullOrEmpty(_devDir))
        {
            var full = Path.Combine(_devDir, relativePath.Replace('/', Path.DirectorySeparatorChar));
            return File.Exists(full) ? (File.ReadAllBytes(full), type) : null;
        }

        lock (_cache)
        {
            if (_cache.TryGetValue(relativePath, out var hit)) return hit;
            if (!_resourceNames.TryGetValue(relativePath, out var resName)) return null;
            using var stream = _asm.GetManifestResourceStream(resName);
            if (stream is null) return null;
            using var ms = new MemoryStream();
            stream.CopyTo(ms);
            var entry = (ms.ToArray(), type);
            _cache[relativePath] = entry;
            return entry;
        }
    }

    private static string ContentTypeFor(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".html" => "text/html; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".webp" => "image/webp",
        ".ico" => "image/x-icon",
        ".woff2" => "font/woff2",
        _ => "application/octet-stream",
    };
}
