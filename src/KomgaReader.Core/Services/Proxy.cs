using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace KomgaReader.Services;

/// <summary>Risposta del proxy, indipendente dal motore web (WebView2 su Windows, WebKitGTK su Linux).</summary>
public sealed record ProxyResponse(int Status, string Reason, IReadOnlyList<KeyValuePair<string, string>> Headers, byte[] Body)
{
    public string? Header(string name) =>
        Headers.FirstOrDefault(h => h.Key.Equals(name, StringComparison.OrdinalIgnoreCase)).Value;
}

/// <summary>
/// Risponde alle richieste della pagina: i file dell'interfaccia vengono serviti dalle risorse incorporate,
/// /api/* viene inoltrato al server Komga con l'autenticazione (niente CORS, credenziali mai esposte al JS)
/// e /komf/api/* va a Komf (metadati automatici), all'indirizzo salvato per il server attivo.
/// </summary>
public sealed partial class Proxy
{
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

    public Proxy(Func<KomgaConnection?> connection, ThumbnailCache thumbs, Func<KomfTarget?> komf)
    {
        _connection = connection;
        _komf = komf;
        _thumbs = thumbs;
    }

    /// <param name="pathAndQuery">Percorso con la query, per esempio "/api/v1/series?page=0".</param>
    public async Task<ProxyResponse> HandleAsync(string method, string pathAndQuery,
        IEnumerable<KeyValuePair<string, string>> headers, byte[]? body)
    {
        var path = pathAndQuery.Split('?', 2)[0];
        try
        {
            if (path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                return await ProxyKomgaAsync(method.ToUpperInvariant(), pathAndQuery, path, headers, body);
            if (path.StartsWith("/komf/", StringComparison.OrdinalIgnoreCase))
                return await ProxyKomfAsync(method.ToUpperInvariant(), pathAndQuery, headers, body);
            return ServeStatic(path);
        }
        catch (Exception ex)
        {
            Log.Error("Errore nella richiesta " + pathAndQuery, ex);
            return Json(502, "Bad Gateway", $"{{\"error\":\"proxy\",\"message\":{JsonSerializer.Serialize(ex.Message)}}}");
        }
    }

    private ProxyResponse ServeStatic(string path)
    {
        if (path == "/" || path.Length == 0) path = "/index.html";
        var file = _static.Get(path.TrimStart('/'));
        if (file is null) return Text(404, "Not Found", "text/plain", "Not found");
        return new ProxyResponse(200, "OK",
            [new("Content-Type", file.Value.ContentType), new("Cache-Control", "no-cache")], file.Value.Data);
    }

    private async Task<ProxyResponse> ProxyKomgaAsync(string method, string pathAndQuery, string path,
        IEnumerable<KeyValuePair<string, string>> headers, byte[]? body)
    {
        var conn = _connection();
        if (conn is null) return Json(401, "Unauthorized", "{\"error\":\"not_connected\"}");

        var cacheable = method == "GET" && ThumbnailPath().IsMatch(path);
        if (cacheable)
        {
            var cached = await _thumbs.TryGetAsync(conn.Profile.Id, pathAndQuery);
            if (cached is not null)
            {
                return new ProxyResponse(200, "OK",
                    [new("Content-Type", cached.Value.ContentType), new("Cache-Control", "private, max-age=86400")], cached.Value.Data);
            }
        }

        string? contentType = null;
        using var msg = conn.CreateRequest(new HttpMethod(method), pathAndQuery);
        foreach (var h in headers)
        {
            if (h.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) contentType = h.Value;
            else if (ForwardedRequestHeaders.Contains(h.Key)) msg.Headers.TryAddWithoutValidation(h.Key, h.Value);
        }
        if (body is not null && method is not ("GET" or "HEAD"))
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
            return Json(503, "Service Unavailable", $"{{\"error\":\"unreachable\",\"message\":{JsonSerializer.Serialize(ex.Message)}}}");
        }

        using (resp)
        {
            var data = await resp.Content.ReadAsByteArrayAsync();
            var outHeaders = new List<KeyValuePair<string, string>>();
            foreach (var h in resp.Headers.Concat(resp.Content.Headers))
            {
                if (ForwardedResponseHeaders.Contains(h.Key)) outHeaders.Add(new(h.Key, string.Join(", ", h.Value)));
            }
            var respType = resp.Content.Headers.ContentType?.ToString() ?? "";
            var isImage = respType.StartsWith("image/", StringComparison.OrdinalIgnoreCase);
            outHeaders.Add(new("Cache-Control", isImage ? "private, max-age=3600" : "no-store"));

            if (cacheable && resp.IsSuccessStatusCode && isImage && data.Length > 0)
            {
                _ = _thumbs.PutAsync(conn.Profile.Id, pathAndQuery, respType, data);
            }
            var status = (int)resp.StatusCode;
            return new ProxyResponse(status, string.IsNullOrEmpty(resp.ReasonPhrase) ? status.ToString() : resp.ReasonPhrase, outHeaders, data);
        }
    }

    private async Task<ProxyResponse> ProxyKomfAsync(string method, string pathAndQuery,
        IEnumerable<KeyValuePair<string, string>> headers, byte[]? body)
    {
        var target = _komf();
        if (target is null)
        {
            return Json(404, "Not Found", "{\"error\":\"komf_not_configured\",\"message\":\"Komf non è configurato per questo server.\"}");
        }
        var rest = pathAndQuery["/komf".Length..];
        if (!rest.StartsWith("/api/", StringComparison.Ordinal)) return Json(404, "Not Found", "{}");

        string? contentType = null, accept = null;
        foreach (var h in headers)
        {
            if (h.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) contentType = h.Value;
            else if (h.Key.Equals("Accept", StringComparison.OrdinalIgnoreCase)) accept = h.Value;
        }

        using var msg = new HttpRequestMessage(new HttpMethod(method), target.Value.BaseUrl + rest);
        if (accept is not null) msg.Headers.TryAddWithoutValidation("Accept", accept);
        if (body is not null && method is not ("GET" or "HEAD"))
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
            return Json(503, "Service Unavailable", $"{{\"error\":\"unreachable\",\"message\":{JsonSerializer.Serialize(ex.Message)}}}");
        }

        using (resp)
        {
            var data = await resp.Content.ReadAsByteArrayAsync();
            var type = resp.Content.Headers.ContentType?.ToString();
            var isImage = type?.StartsWith("image/", StringComparison.OrdinalIgnoreCase) == true || rest.Contains("/series-cover");
            var status = (int)resp.StatusCode;
            return new ProxyResponse(status, string.IsNullOrEmpty(resp.ReasonPhrase) ? status.ToString() : resp.ReasonPhrase,
                [new("Content-Type", string.IsNullOrEmpty(type) ? "application/octet-stream" : type),
                 new("Cache-Control", isImage ? "private, max-age=3600" : "no-store")], data);
        }
    }

    private static ProxyResponse Json(int status, string reason, string json) => Text(status, reason, "application/json", json);

    private static ProxyResponse Text(int status, string reason, string type, string text) =>
        new(status, reason, [new("Content-Type", type + "; charset=utf-8"), new("Cache-Control", "no-store")], Encoding.UTF8.GetBytes(text));

    [GeneratedRegex(@"^/api/v1/(series|books|collections|readlists)/[^/]+/(thumbnail|pages/\d+/thumbnail)$", RegexOptions.IgnoreCase)]
    private static partial Regex ThumbnailPath();
}
