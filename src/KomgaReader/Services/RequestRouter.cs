using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace KomgaReader.Services;

/// <summary>
/// Risponde alle richieste della WebView sull'origine virtuale https://reader.invalid:
/// i file dell'interfaccia vengono serviti dalle risorse incorporate, mentre /api/* viene
/// inoltrato al server Komga con l'autenticazione (niente CORS, credenziali mai esposte al JS).
/// /komf/api/* va invece a Komf (metadati automatici), all'indirizzo salvato per il server attivo.
/// </summary>
public sealed partial class RequestRouter
{
    public const string Host = "reader.invalid";
    public const string Origin = "https://" + Host;

    private static readonly HashSet<string> ForwardedRequestHeaders = new(StringComparer.OrdinalIgnoreCase)
    {
        "Accept", "Accept-Language", "Range", "If-None-Match", "If-Modified-Since",
    };

    private static readonly HashSet<string> ForwardedResponseHeaders = new(StringComparer.OrdinalIgnoreCase)
    {
        "Content-Type", "Content-Disposition", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified",
    };

    private readonly Func<KomgaConnection?> _connection;
    private readonly Func<KomfTarget?> _komf;
    private readonly ThumbnailCache _thumbs;
    private readonly StaticFiles _static = new();
    private CoreWebView2Environment? _env;

    public RequestRouter(Func<KomgaConnection?> connection, ThumbnailCache thumbs, Func<KomfTarget?> komf)
    {
        _connection = connection;
        _komf = komf;
        _thumbs = thumbs;
    }

    public void Attach(CoreWebView2 core, CoreWebView2Environment env)
    {
        _env = env;
        core.AddWebResourceRequestedFilter(Origin + "/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += OnWebResourceRequested;
    }

    private async void OnWebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var deferral = e.GetDeferral();
        try
        {
            var uri = new Uri(e.Request.Uri);
            if (uri.AbsolutePath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
            {
                e.Response = await ProxyAsync(e.Request, uri);
            }
            else if (uri.AbsolutePath.StartsWith("/komf/", StringComparison.OrdinalIgnoreCase))
            {
                e.Response = await ProxyKomfAsync(e.Request, uri);
            }
            else
            {
                e.Response = ServeStatic(uri.AbsolutePath);
            }
        }
        catch (Exception ex)
        {
            Log.Error("Errore nella richiesta " + e.Request.Uri, ex);
            e.Response = Json(502, "Bad Gateway", $"{{\"error\":\"proxy\",\"message\":{System.Text.Json.JsonSerializer.Serialize(ex.Message)}}}");
        }
        finally
        {
            deferral.Complete();
        }
    }

    private CoreWebView2WebResourceResponse ServeStatic(string path)
    {
        if (path == "/" || path.Length == 0) path = "/index.html";
        var file = _static.Get(path.TrimStart('/'));
        if (file is null) return Text(404, "Not Found", "text/plain", "Not found");
        return _env!.CreateWebResourceResponse(new MemoryStream(file.Value.Data), 200, "OK",
            $"Content-Type: {file.Value.ContentType}\r\nCache-Control: no-cache");
    }

    private async Task<CoreWebView2WebResourceResponse> ProxyAsync(CoreWebView2WebResourceRequest request, Uri uri)
    {
        var conn = _connection();
        if (conn is null)
        {
            return Json(401, "Unauthorized", "{\"error\":\"not_connected\"}");
        }

        var pathAndQuery = uri.PathAndQuery;
        var method = request.Method.ToUpperInvariant();
        var cacheable = method == "GET" && ThumbnailPath().IsMatch(uri.AbsolutePath);

        if (cacheable)
        {
            var cached = await _thumbs.TryGetAsync(conn.Profile.Id, pathAndQuery);
            if (cached is not null)
            {
                return _env!.CreateWebResourceResponse(new MemoryStream(cached.Value.Data), 200, "OK",
                    $"Content-Type: {cached.Value.ContentType}\r\nCache-Control: private, max-age=86400");
            }
        }

        // Il corpo va letto subito, prima di qualsiasi await sul thread dell'interfaccia.
        byte[]? body = null;
        if (method is not ("GET" or "HEAD") && request.Content is not null)
        {
            using var ms = new MemoryStream();
            request.Content.CopyTo(ms);
            body = ms.ToArray();
        }

        string? contentType = null;
        var forwarded = new List<KeyValuePair<string, string>>();
        foreach (var header in request.Headers)
        {
            if (header.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) contentType = header.Value;
            else if (ForwardedRequestHeaders.Contains(header.Key)) forwarded.Add(header);
        }

        using var msg = conn.CreateRequest(new HttpMethod(method), pathAndQuery);
        foreach (var h in forwarded) msg.Headers.TryAddWithoutValidation(h.Key, h.Value);
        if (body is not null)
        {
            msg.Content = new ByteArrayContent(body);
            if (contentType is not null) msg.Content.Headers.TryAddWithoutValidation("Content-Type", contentType);
        }

        HttpResponseMessage resp;
        try
        {
            resp = await conn.Client.SendAsync(msg, HttpCompletionOption.ResponseHeadersRead);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            return Json(503, "Service Unavailable",
                $"{{\"error\":\"unreachable\",\"message\":{System.Text.Json.JsonSerializer.Serialize(ex.Message)}}}");
        }

        using (resp)
        {
            var data = await resp.Content.ReadAsByteArrayAsync();
            var headers = new StringBuilder();
            foreach (var h in resp.Headers.Concat(resp.Content.Headers))
            {
                if (ForwardedResponseHeaders.Contains(h.Key))
                {
                    headers.Append(h.Key).Append(": ").Append(string.Join(", ", h.Value)).Append("\r\n");
                }
            }
            var respType = resp.Content.Headers.ContentType?.ToString() ?? "";
            var isImage = respType.StartsWith("image/", StringComparison.OrdinalIgnoreCase);
            headers.Append(isImage ? "Cache-Control: private, max-age=3600" : "Cache-Control: no-store");

            if (cacheable && resp.IsSuccessStatusCode && isImage && data.Length > 0)
            {
                _ = _thumbs.PutAsync(conn.Profile.Id, pathAndQuery, respType, data);
            }

            var status = (int)resp.StatusCode;
            return _env!.CreateWebResourceResponse(new MemoryStream(data), status,
                string.IsNullOrEmpty(resp.ReasonPhrase) ? status.ToString() : resp.ReasonPhrase, headers.ToString());
        }
    }

    private async Task<CoreWebView2WebResourceResponse> ProxyKomfAsync(CoreWebView2WebResourceRequest request, Uri uri)
    {
        var target = _komf();
        if (target is null)
        {
            return Json(404, "Not Found", "{\"error\":\"komf_not_configured\",\"message\":\"Komf non è configurato per questo server.\"}");
        }
        var rest = uri.PathAndQuery["/komf".Length..];
        if (!rest.StartsWith("/api/", StringComparison.Ordinal)) return Json(404, "Not Found", "{}");

        var method = request.Method.ToUpperInvariant();
        byte[]? body = null;
        if (method is not ("GET" or "HEAD") && request.Content is not null)
        {
            using var ms = new MemoryStream();
            request.Content.CopyTo(ms);
            body = ms.ToArray();
        }
        string? contentType = null, accept = null;
        foreach (var header in request.Headers)
        {
            if (header.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) contentType = header.Value;
            else if (header.Key.Equals("Accept", StringComparison.OrdinalIgnoreCase)) accept = header.Value;
        }

        using var msg = new HttpRequestMessage(new HttpMethod(method), target.Value.BaseUrl + rest);
        if (accept is not null) msg.Headers.TryAddWithoutValidation("Accept", accept);
        if (body is not null)
        {
            msg.Content = new ByteArrayContent(body);
            if (contentType is not null) msg.Content.Headers.TryAddWithoutValidation("Content-Type", contentType);
        }

        HttpResponseMessage resp;
        try
        {
            resp = await KomfClient.For(target.Value.Insecure).SendAsync(msg, HttpCompletionOption.ResponseHeadersRead);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            return Json(503, "Service Unavailable",
                $"{{\"error\":\"unreachable\",\"message\":{System.Text.Json.JsonSerializer.Serialize(ex.Message)}}}");
        }

        using (resp)
        {
            var data = await resp.Content.ReadAsByteArrayAsync();
            var type = resp.Content.Headers.ContentType?.ToString();
            var isImage = type?.StartsWith("image/", StringComparison.OrdinalIgnoreCase) == true || rest.Contains("/series-cover");
            var headers = $"Content-Type: {(string.IsNullOrEmpty(type) ? "application/octet-stream" : type)}\r\nCache-Control: {(isImage ? "private, max-age=3600" : "no-store")}";
            var status = (int)resp.StatusCode;
            return _env!.CreateWebResourceResponse(new MemoryStream(data), status,
                string.IsNullOrEmpty(resp.ReasonPhrase) ? status.ToString() : resp.ReasonPhrase, headers);
        }
    }

    private CoreWebView2WebResourceResponse Json(int status, string reason, string json) =>
        Text(status, reason, "application/json", json);

    private CoreWebView2WebResourceResponse Text(int status, string reason, string type, string text) =>
        _env!.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(text)), status, reason,
            $"Content-Type: {type}; charset=utf-8\r\nCache-Control: no-store");

    [GeneratedRegex(@"^/api/v1/(series|books|collections|readlists)/[^/]+/(thumbnail|pages/\d+/thumbnail)$", RegexOptions.IgnoreCase)]
    private static partial Regex ThumbnailPath();
}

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

/// <summary>Cache su disco delle copertine e delle miniature, per avere griglie istantanee.</summary>
public sealed class ThumbnailCache
{
    private static readonly TimeSpan VersionedTtl = TimeSpan.FromDays(60);
    private static readonly TimeSpan DefaultTtl = TimeSpan.FromDays(3);
    private readonly string _root = Path.Combine(Paths.CacheDir, "thumbs");

    private string FileFor(string profileId, string pathAndQuery)
    {
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(pathAndQuery)))[..40];
        return Path.Combine(_root, profileId, hash[..2], hash + ".bin");
    }

    public async Task<(byte[] Data, string ContentType)?> TryGetAsync(string profileId, string pathAndQuery)
    {
        try
        {
            var file = FileFor(profileId, pathAndQuery);
            var info = new FileInfo(file);
            if (!info.Exists) return null;
            var ttl = pathAndQuery.Contains("v=") ? VersionedTtl : DefaultTtl;
            if (DateTime.UtcNow - info.LastWriteTimeUtc > ttl) return null;
            var raw = await File.ReadAllBytesAsync(file);
            int len = raw[0];
            var type = Encoding.ASCII.GetString(raw, 1, len);
            return (raw[(1 + len)..], type);
        }
        catch
        {
            return null;
        }
    }

    public async Task PutAsync(string profileId, string pathAndQuery, string contentType, byte[] data)
    {
        try
        {
            var file = FileFor(profileId, pathAndQuery);
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            var typeBytes = Encoding.ASCII.GetBytes(contentType.Length > 200 ? contentType[..200] : contentType);
            var tmp = file + "." + Guid.NewGuid().ToString("N")[..6] + ".tmp";
            await using (var fs = File.Create(tmp))
            {
                fs.WriteByte((byte)typeBytes.Length);
                await fs.WriteAsync(typeBytes);
                await fs.WriteAsync(data);
            }
            File.Move(tmp, file, overwrite: true);
        }
        catch (Exception ex)
        {
            Log.Error("Scrittura cache miniature fallita", ex);
        }
    }

    public long SizeBytes()
    {
        try
        {
            return Directory.Exists(_root)
                ? new DirectoryInfo(_root).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length)
                : 0;
        }
        catch
        {
            return 0;
        }
    }

    public long Clear()
    {
        var size = SizeBytes();
        try
        {
            if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true);
        }
        catch (Exception ex)
        {
            Log.Error("Pulizia cache fallita", ex);
        }
        return size;
    }

    /// <summary>Mantiene la cache sotto il limite eliminando i file meno recenti.</summary>
    public void Trim(long maxBytes = 600L * 1024 * 1024)
    {
        try
        {
            if (!Directory.Exists(_root)) return;
            var files = new DirectoryInfo(_root).EnumerateFiles("*", SearchOption.AllDirectories)
                .OrderByDescending(f => f.LastWriteTimeUtc).ToList();
            long total = 0;
            foreach (var f in files)
            {
                total += f.Length;
                if (total > maxBytes) f.Delete();
            }
        }
        catch (Exception ex)
        {
            Log.Error("Riduzione cache fallita", ex);
        }
    }
}
