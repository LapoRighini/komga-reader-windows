using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

namespace KomgaReader.Services;

public sealed class ConnectException(string message) : Exception(message);

/// <summary>Connessione autenticata a un server Komga.</summary>
public sealed class KomgaConnection : IDisposable
{
    private readonly string? _basicAuth;
    private readonly string? _apiKey;

    public ServerProfile Profile { get; }
    public string BaseUrl { get; }
    public HttpClient Client { get; }
    public JsonNode? User { get; private set; }

    private KomgaConnection(ServerProfile profile, string secret)
    {
        Profile = profile;
        BaseUrl = NormalizeUrl(profile.Url);
        if (profile.AuthType == "apikey")
        {
            _apiKey = secret;
        }
        else
        {
            _basicAuth = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{profile.Username}:{secret}"));
        }

        var handler = new SocketsHttpHandler
        {
            CookieContainer = new CookieContainer(),
            UseCookies = true,
            AutomaticDecompression = DecompressionMethods.All,
            MaxConnectionsPerServer = 16,
            PooledConnectionLifetime = TimeSpan.FromMinutes(10),
            ConnectTimeout = TimeSpan.FromSeconds(15),
            ConnectCallback = FastConnect.ConnectAsync,
        };
        if (profile.Insecure)
        {
            handler.SslOptions.RemoteCertificateValidationCallback = (_, _, _, _) => true;
        }

        Client = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(5) };
        Client.DefaultRequestHeaders.UserAgent.ParseAdd($"KomgaReader/1.0 ({AppPlatform.Display})");
    }

    /// <summary>Normalizza l'indirizzo inserito dall'utente (schema, slash finali, suffisso /api).</summary>
    public static string NormalizeUrl(string url)
    {
        var u = (url ?? "").Trim();
        if (u.Length == 0) throw new ConnectException("Inserisci l'indirizzo del server.");
        if (!u.Contains("://")) u = "http://" + u;
        u = u.TrimEnd('/');
        foreach (var suffix in new[] { "/api/v1", "/api/v2", "/api" })
        {
            if (u.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) u = u[..^suffix.Length];
        }
        if (!Uri.TryCreate(u, UriKind.Absolute, out var parsed) || (parsed.Scheme != "http" && parsed.Scheme != "https"))
        {
            throw new ConnectException("Indirizzo del server non valido.");
        }
        return u.TrimEnd('/');
    }

    public HttpRequestMessage CreateRequest(HttpMethod method, string pathAndQuery)
    {
        var req = new HttpRequestMessage(method, BaseUrl + pathAndQuery);
        if (_apiKey is not null) req.Headers.TryAddWithoutValidation("X-API-Key", _apiKey);
        if (_basicAuth is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Basic", _basicAuth);
        // Evita che Komga risponda con la pagina di login HTML.
        req.Headers.TryAddWithoutValidation("X-Requested-With", "XMLHttpRequest");
        return req;
    }

    /// <summary>Crea la connessione e verifica le credenziali leggendo l'utente corrente.</summary>
    public static async Task<KomgaConnection> OpenAsync(ServerProfile profile, string secret, CancellationToken ct = default)
    {
        var conn = new KomgaConnection(profile, secret);
        try
        {
            conn.User = await conn.FetchUserAsync(ct);
            return conn;
        }
        catch
        {
            conn.Dispose();
            throw;
        }
    }

    private async Task<JsonNode?> FetchUserAsync(CancellationToken ct)
    {
        HttpResponseMessage resp;
        try
        {
            using var req = CreateRequest(HttpMethod.Get, "/api/v2/users/me");
            resp = await Client.SendAsync(req, ct);
            if (resp.StatusCode == HttpStatusCode.NotFound)
            {
                resp.Dispose();
                using var legacy = CreateRequest(HttpMethod.Get, "/api/v1/users/me");
                resp = await Client.SendAsync(legacy, ct);
            }
        }
        catch (HttpRequestException ex) when (ex.InnerException is System.Security.Authentication.AuthenticationException)
        {
            throw new ConnectException("Certificato HTTPS non valido. Se il server usa un certificato autofirmato, attiva \"Accetta certificati non attendibili\".");
        }
        catch (HttpRequestException ex)
        {
            throw new ConnectException("Impossibile contattare il server: " + ex.Message);
        }
        catch (TaskCanceledException)
        {
            throw new ConnectException("Il server non risponde (timeout).");
        }

        using (resp)
        {
            if (resp.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            {
                throw new ConnectException(Profile.AuthType == "apikey" ? "API key non valida." : "Email o password non corretti.");
            }
            if (!resp.IsSuccessStatusCode)
            {
                throw new ConnectException($"Il server ha risposto con errore {(int)resp.StatusCode} {resp.ReasonPhrase}. È davvero un server Komga?");
            }
            var text = await resp.Content.ReadAsStringAsync(ct);
            try
            {
                var node = JsonNode.Parse(text);
                if (node?["id"] is null) throw new FormatException();
                return node;
            }
            catch
            {
                throw new ConnectException("La risposta del server non è quella di Komga. Controlla l'indirizzo.");
            }
        }
    }

    public void Dispose() => Client.Dispose();
}

/// <summary>
/// Apre la connessione TCP provando in parallelo tutti gli indirizzi del server (IPv6 e IPv4)
/// e usa il primo che risponde. Evita i ~2 secondi che Windows impiega a rifiutare ogni
/// connessione quando, ad esempio, "localhost" risolve anche in ::1 ma Komga ascolta solo su IPv4.
/// </summary>
internal static class FastConnect
{
    public static async ValueTask<Stream> ConnectAsync(SocketsHttpConnectionContext context, CancellationToken ct)
    {
        var endPoint = context.DnsEndPoint;
        var addresses = IPAddress.TryParse(endPoint.Host, out var literal)
            ? [literal]
            : await Dns.GetHostAddressesAsync(endPoint.Host, ct);
        if (addresses.Length == 0) throw new System.Net.Sockets.SocketException((int)System.Net.Sockets.SocketError.HostNotFound);
        if (addresses.Length == 1) return await ConnectOneAsync(addresses[0], endPoint.Port, ct);

        using var race = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var pending = addresses.Select(a => ConnectOneAsync(a, endPoint.Port, race.Token)).ToList();
        Exception? lastError = null;
        while (pending.Count > 0)
        {
            var finished = await Task.WhenAny(pending);
            pending.Remove(finished);
            if (finished.IsCompletedSuccessfully)
            {
                race.Cancel();
                foreach (var other in pending)
                {
                    _ = other.ContinueWith(t => { if (t.IsCompletedSuccessfully) t.Result.Dispose(); }, TaskScheduler.Default);
                }
                return finished.Result;
            }
            lastError = finished.Exception?.GetBaseException() ?? lastError;
        }
        ct.ThrowIfCancellationRequested();
        throw lastError ?? new System.Net.Sockets.SocketException((int)System.Net.Sockets.SocketError.HostUnreachable);
    }

    private static async Task<Stream> ConnectOneAsync(IPAddress address, int port, CancellationToken ct)
    {
        var socket = new System.Net.Sockets.Socket(address.AddressFamily, System.Net.Sockets.SocketType.Stream, System.Net.Sockets.ProtocolType.Tcp)
        {
            NoDelay = true,
        };
        try
        {
            await socket.ConnectAsync(new IPEndPoint(address, port), ct);
            return new System.Net.Sockets.NetworkStream(socket, ownsSocket: true);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }
}
