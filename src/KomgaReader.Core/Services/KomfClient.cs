using System.Net;

namespace KomgaReader.Services;

/// <summary>Indirizzo di Komf del server attivo (e se accettare certificati non attendibili, come per Komga).</summary>
public readonly record struct KomfTarget(string BaseUrl, bool Insecure);

/// <summary>
/// Collegamento a Komf, il servizio che scarica i metadati delle serie e li scrive in Komga.
/// Komf non ha autenticazione: le richieste partono senza le credenziali di Komga.
/// </summary>
public static class KomfClient
{
    private static readonly Lazy<HttpClient> Secure = new(() => Create(false));
    private static readonly Lazy<HttpClient> Trusting = new(() => Create(true));

    public static HttpClient For(bool insecure) => insecure ? Trusting.Value : Secure.Value;

    private static HttpClient Create(bool insecure)
    {
        var handler = new SocketsHttpHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            UseCookies = false,
            ConnectTimeout = TimeSpan.FromSeconds(10),
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            ConnectCallback = FastConnect.ConnectAsync,
        };
        if (insecure)
        {
            handler.SslOptions.RemoteCertificateValidationCallback = (_, _, _, _) => true;
        }
        // Il flusso degli eventi di un'operazione resta aperto finché Komf non ha finito.
        var client = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(30) };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("KomgaReader/1.0 (Windows)");
        return client;
    }

    /// <summary>Normalizza l'indirizzo inserito; null se vuoto (Komf disattivato).</summary>
    public static string? NormalizeUrl(string? url)
    {
        var u = (url ?? "").Trim();
        if (u.Length == 0) return null;
        if (!u.Contains("://")) u = "http://" + u;
        u = u.TrimEnd('/');
        if (u.EndsWith("/api", StringComparison.OrdinalIgnoreCase)) u = u[..^4].TrimEnd('/');
        if (!Uri.TryCreate(u, UriKind.Absolute, out var parsed) ||
            (parsed.Scheme != "http" && parsed.Scheme != "https") || string.IsNullOrEmpty(parsed.Host))
        {
            throw new ConnectException("Indirizzo di Komf non valido.");
        }
        return u;
    }
}
