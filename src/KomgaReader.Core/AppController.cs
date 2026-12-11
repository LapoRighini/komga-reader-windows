using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using KomgaReader.Services;

namespace KomgaReader;

/// <summary>Ciò che ogni app (Windows, Linux) mette a disposizione del controller: finestra, file, sistema.</summary>
public interface IHostPlatform
{
    string Version { get; }
    bool IsFullscreen { get; }

    /// <summary>Invia un evento alla pagina (da qualsiasi thread).</summary>
    void PostEvent(string name, object data);

    Task<bool> SetFullscreenAsync(bool value);
    Task SetTitleAsync(string title);

    /// <summary>Percorso dove salvare un download (null se l'utente annulla).</summary>
    Task<string?> ChooseDownloadPathAsync(string fileName);

    void OpenExternal(string url);
    void ShowInFolder(string path);
    Task ClearWebCacheAsync();
    void SetKeepAwake(bool on);

    /// <summary>Chiusura normale: la pagina salva l'avanzamento di lettura, poi la finestra si chiude.</summary>
    void RequestClose();

    /// <summary>Chiusura immediata (la pagina ha già salvato).</summary>
    void Quit();

    Task CaptureAsync(string path);
    Task ResizeAsync(double width, double height);
}

/// <summary>Errore di credenziali mancanti: l'interfaccia chiede di nuovo la password.</summary>
public sealed class NeedPasswordException(string message) : Exception(message);

/// <summary>
/// I comandi che la pagina invia all'app (window.chrome.webview su Windows, window.webkit.messageHandlers su Linux):
/// profili e connessione, Komf, download, cache, aggiornamenti. Comune a Windows e Linux.
/// </summary>
public sealed class AppController
{
    private readonly IHostPlatform _host;
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _downloads = new();
    private KomgaConnection? _connection;
    private JsonObject? _updateInfo;
    private string? _updatePath;
    private CancellationTokenSource? _updateCts;

    public AppController(IHostPlatform host, bool devMode)
    {
        _host = host;
        DevMode = devMode;
        Settings.Load();
        Proxy = new Proxy(() => _connection, Thumbs, CurrentKomf);
        Task.Run(() => Thumbs.Trim());
    }

    public bool DevMode { get; }
    public SettingsStore Settings { get; } = new();
    public ThumbnailCache Thumbs { get; } = new();
    public Proxy Proxy { get; }
    public KomgaConnection? Connection => _connection;

    /// <summary>Esegue un comando; le eccezioni vanno mostrate all'utente (codice "need_password" per <see cref="NeedPasswordException"/>).</summary>
    public async Task<JsonNode?> HandleAsync(string method, JsonObject a)
    {
        switch (method)
        {
            case "getState":
                return StateNode();

            case "connect":
                return await ConnectAsync(a);

            case "useProfile":
            {
                var profile = Settings.Find(Str(a, "id")) ?? throw new ConnectException("Server non trovato.");
                var secret = Secrets.Unprotect(profile.Secret)
                             ?? throw new NeedPasswordException("Inserisci di nuovo la password per questo server.");
                await OpenConnectionAsync(profile, secret);
                return StateNode();
            }

            case "deleteProfile":
            {
                var id = Str(a, "id");
                foreach (var p in Settings.Data.Profiles.Where(p => p.Id == id)) Secrets.Forget(p.Secret);
                Settings.Data.Profiles.RemoveAll(p => p.Id == id);
                if (Settings.Data.ActiveProfileId == id) Disconnect();
                Settings.Save();
                return StateNode();
            }

            case "logout":
                Disconnect();
                Settings.Save();
                return StateNode();

            case "setKomfUrl":
            {
                var profile = _connection?.Profile ?? throw new ConnectException("Non connesso a nessun server.");
                profile.KomfUrl = KomfClient.NormalizeUrl(Str(a, "url"));
                Settings.Save();
                return StateNode();
            }

            case "saveUi":
                Settings.Data.Ui = a["ui"]?.DeepClone() as JsonObject;
                Settings.Save();
                return null;

            case "setFullscreen":
            {
                var value = a["value"] is JsonValue v ? v.GetValue<bool>() : !_host.IsFullscreen;
                return JsonValue.Create(await _host.SetFullscreenAsync(value));
            }

            case "setTitle":
            {
                var t = Str(a, "title");
                await _host.SetTitleAsync(string.IsNullOrWhiteSpace(t) ? "Komga Reader" : t + " — Komga Reader");
                return null;
            }

            case "http":
                // Richieste con corpo (POST, PATCH…) quando il motore web non lo passa al proxy (Linux, come Android).
                return await HttpAsync(a);

            case "download":
                return await StartDownloadAsync(Str(a, "url"), Str(a, "fileName"));

            case "cancelDownload":
                if (_downloads.TryGetValue(Str(a, "id"), out var cts)) cts.Cancel();
                return null;

            case "showInFolder":
            {
                var path = Str(a, "path");
                if (File.Exists(path)) _host.ShowInFolder(path);
                return null;
            }

            case "openExternal":
                _host.OpenExternal(Str(a, "url"));
                return null;

            case "openServer":
                if (_connection is not null) _host.OpenExternal(_connection.BaseUrl);
                return null;

            case "checkUpdate":
            {
                var info = await Task.Run(() => Updater.CheckAsync(_host.Version));
                _updateInfo = info;
                if (_updatePath is not null && info["latest"]?.GetValue<string>() is { } latest && !_updatePath.Contains(latest)) _updatePath = null;
                var result = (JsonObject)info.DeepClone();
                result["ready"] = _updatePath is not null && File.Exists(_updatePath);
                return result;
            }

            case "downloadUpdate":
            {
                var info = _updateInfo;
                if (info?["available"]?.GetValue<bool>() != true) throw new ConnectException("Nessun aggiornamento disponibile.");
                if (_updateCts is not null) throw new ConnectException("Il download dell'aggiornamento è già in corso.");
                using var updateCts = _updateCts = new CancellationTokenSource();
                try
                {
                    _updatePath = await Task.Run(() => Updater.DownloadAsync(info,
                        (received, total) => _host.PostEvent("update-progress", new { received, total }), updateCts.Token));
                }
                finally
                {
                    _updateCts = null;
                }
                return new JsonObject { ["version"] = info["latest"]?.GetValue<string>(), ["path"] = _updatePath };
            }

            case "cancelUpdate":
                _updateCts?.Cancel();
                return null;

            case "installUpdate":
            {
                if (_updatePath is null || !File.Exists(_updatePath)) throw new ConnectException("Scarica prima l'aggiornamento.");
                var path = _updatePath;
                await Task.Run(() => Updater.ApplyAsync(path));
                _updatePath = null;
                // Chiusura normale: la pagina salva l'avanzamento di lettura, poi parte la nuova versione.
                _host.RequestClose();
                return null;
            }

            case "cacheInfo":
                return new JsonObject { ["bytes"] = await Task.Run(Thumbs.SizeBytes) };

            case "clearCache":
            {
                var freed = await Task.Run(Thumbs.Clear);
                await _host.ClearWebCacheAsync();
                return new JsonObject { ["bytes"] = freed };
            }

            case "quit":
                _host.Quit();
                return null;

            case "setKeepAwake":
                _host.SetKeepAwake(a["value"]?.GetValue<bool>() == true);
                return null;

            case "devUpdateSource" when DevMode:
                Updater.DevSource = Str(a, "url");
                return null;

            case "devCapture" when DevMode:
            {
                var path = Str(a, "path");
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                await _host.CaptureAsync(path);
                return JsonValue.Create(path);
            }

            case "devLog" when DevMode:
                Log.Info("[test] " + Str(a, "text"));
                return null;

            case "devResize" when DevMode:
                await _host.ResizeAsync(a["width"]!.GetValue<double>(), a["height"]!.GetValue<double>());
                return null;

            default:
                throw new InvalidOperationException("Metodo sconosciuto: " + method);
        }
    }

    /// <summary>Alla chiusura della finestra.</summary>
    public void Shutdown()
    {
        foreach (var c in _downloads.Values) c.Cancel();
        _updateCts?.Cancel();
        _connection?.Dispose();
    }

    private static string Str(JsonObject a, string key) => a[key]?.GetValue<string>() ?? "";

    private async Task<JsonNode?> ConnectAsync(JsonObject a)
    {
        var existing = Settings.Find(Str(a, "profileId"));
        var authType = Str(a, "authType") == "apikey" ? "apikey" : "basic";
        var url = KomgaConnection.NormalizeUrl(Str(a, "url"));
        var secret = authType == "apikey" ? Str(a, "apiKey") : Str(a, "password");
        if (string.IsNullOrEmpty(secret) && existing is not null && existing.AuthType == authType)
        {
            secret = Secrets.Unprotect(existing.Secret) ?? "";
        }
        if (authType == "basic" && string.IsNullOrWhiteSpace(Str(a, "username")))
            throw new ConnectException("Inserisci l'email dell'account Komga.");
        if (string.IsNullOrEmpty(secret))
            throw new ConnectException(authType == "apikey" ? "Inserisci la API key." : "Inserisci la password.");

        var profile = existing ?? new ServerProfile();
        var name = Str(a, "name").Trim();
        profile.Name = name.Length > 0 ? name : new Uri(url).Host;
        profile.Url = url;
        profile.AuthType = authType;
        profile.Username = authType == "basic" ? Str(a, "username").Trim() : null;
        profile.Insecure = a["insecure"]?.GetValue<bool>() ?? false;

        await OpenConnectionAsync(profile, secret);

        var remember = a["remember"]?.GetValue<bool>() ?? true;
        var old = profile.Secret;
        profile.Secret = remember ? await Task.Run(() => Secrets.Protect(secret)) : null;
        if (old != profile.Secret) Secrets.Forget(old);
        if (existing is null) Settings.Data.Profiles.Add(profile);
        Settings.Save();
        return StateNode();
    }

    private async Task OpenConnectionAsync(ServerProfile profile, string secret)
    {
        var conn = await KomgaConnection.OpenAsync(profile, secret);
        var old = _connection;
        _connection = conn;
        old?.Dispose();
        profile.LastUsed = DateTime.UtcNow;
        Settings.Data.ActiveProfileId = profile.Id;
        Settings.Save();
        Log.Info("Connesso a " + conn.BaseUrl);
    }

    private KomfTarget? CurrentKomf()
    {
        var profile = _connection?.Profile;
        return string.IsNullOrEmpty(profile?.KomfUrl) ? null : new KomfTarget(profile.KomfUrl, profile.Insecure);
    }

    private void Disconnect()
    {
        _connection?.Dispose();
        _connection = null;
        Settings.Data.ActiveProfileId = null;
    }

    public JsonNode StateNode()
    {
        var profiles = new JsonArray();
        foreach (var p in Settings.Data.Profiles.OrderByDescending(p => p.LastUsed ?? DateTime.MinValue))
        {
            profiles.Add(new JsonObject
            {
                ["id"] = p.Id,
                ["name"] = p.Name,
                ["url"] = p.Url,
                ["authType"] = p.AuthType,
                ["username"] = p.Username,
                ["insecure"] = p.Insecure,
                ["hasSecret"] = !string.IsNullOrEmpty(p.Secret),
                ["komfUrl"] = p.KomfUrl,
            });
        }
        return new JsonObject
        {
            ["version"] = _host.Version,
            ["platform"] = AppPlatform.Name,
            ["updates"] = Updater.Supported,
            ["profiles"] = profiles,
            ["activeProfileId"] = Settings.Data.ActiveProfileId,
            ["connected"] = _connection is not null,
            ["serverUrl"] = _connection?.BaseUrl,
            ["komfUrl"] = _connection?.Profile.KomfUrl,
            ["user"] = _connection?.User?.DeepClone(),
            ["ui"] = Settings.Data.Ui?.DeepClone(),
            ["fullscreen"] = _host.IsFullscreen,
            ["dev"] = DevMode,
        };
    }

    // ------------------------------------------------------------------ Richieste con corpo

    private async Task<JsonNode> HttpAsync(JsonObject a)
    {
        var method = Str(a, "method");
        var path = Str(a, "path");
        if (!path.StartsWith("/api/", StringComparison.Ordinal) && !path.StartsWith("/komf/api/", StringComparison.Ordinal))
            throw new InvalidOperationException("Percorso non valido.");
        var headers = new List<KeyValuePair<string, string>>();
        if (a["headers"] is JsonObject h)
        {
            foreach (var (k, v) in h)
            {
                if (v is JsonValue value && value.TryGetValue<string>(out var s)) headers.Add(new(k, s));
            }
        }
        byte[]? body = a["body"] is JsonValue b && b.TryGetValue<string>(out var text) ? Encoding.UTF8.GetBytes(text) : null;
        var r = await Task.Run(() => Proxy.HandleAsync(method, path, headers, body));
        return new JsonObject
        {
            ["status"] = r.Status,
            ["contentType"] = r.Header("Content-Type"),
            ["body"] = Encoding.UTF8.GetString(r.Body),
        };
    }

    // ------------------------------------------------------------------ Download

    private async Task<JsonNode?> StartDownloadAsync(string url, string fileName)
    {
        var conn = _connection ?? throw new ConnectException("Non connesso a nessun server.");
        if (!url.StartsWith("/api/", StringComparison.Ordinal)) throw new InvalidOperationException("URL non valido.");
        foreach (var c in Path.GetInvalidFileNameChars().Append('/').Append('\\')) fileName = fileName.Replace(c, '_');
        var target = await _host.ChooseDownloadPathAsync(string.IsNullOrWhiteSpace(fileName) ? "download" : fileName);
        if (target is null) return null;

        var id = Guid.NewGuid().ToString("N")[..8];
        var cts = new CancellationTokenSource();
        _downloads[id] = cts;
        _ = Task.Run(() => RunDownloadAsync(id, conn, url, target, cts.Token));
        return new JsonObject { ["id"] = id, ["path"] = target, ["name"] = Path.GetFileName(target) };
    }

    private async Task RunDownloadAsync(string id, KomgaConnection conn, string url, string target, CancellationToken ct)
    {
        var tmp = target + ".part";
        try
        {
            using var req = conn.CreateRequest(HttpMethod.Get, url);
            using var resp = await conn.Client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            resp.EnsureSuccessStatusCode();
            var total = resp.Content.Headers.ContentLength;
            await using (var src = await resp.Content.ReadAsStreamAsync(ct))
            await using (var dst = File.Create(tmp))
            {
                var buffer = new byte[256 * 1024];
                long received = 0;
                var sw = Stopwatch.StartNew();
                int n;
                while ((n = await src.ReadAsync(buffer, ct)) > 0)
                {
                    await dst.WriteAsync(buffer.AsMemory(0, n), ct);
                    received += n;
                    if (sw.ElapsedMilliseconds > 250)
                    {
                        sw.Restart();
                        _host.PostEvent("download-progress", new { id, received, total });
                    }
                }
            }
            File.Move(tmp, target, overwrite: true);
            _host.PostEvent("download-done", new { id, path = target });
        }
        catch (OperationCanceledException)
        {
            TryDelete(tmp);
            _host.PostEvent("download-error", new { id, cancelled = true, message = "Download annullato" });
        }
        catch (Exception ex)
        {
            TryDelete(tmp);
            Log.Error("Download fallito", ex);
            _host.PostEvent("download-error", new { id, cancelled = false, message = ex.Message });
        }
        finally
        {
            _downloads.TryRemove(id, out _);
        }
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { /* ignorato */ }
    }

    /// <summary>Messaggio di risposta per la pagina (stesso formato su Windows, Linux e Android).</summary>
    public static string Reply(int id, JsonNode? result) =>
        new JsonObject { ["id"] = id, ["ok"] = true, ["result"] = result }.ToJsonString();

    public static string ReplyError(int id, Exception ex) =>
        new JsonObject
        {
            ["id"] = id,
            ["ok"] = false,
            ["error"] = ex.Message,
            ["code"] = ex is NeedPasswordException ? "need_password" : null,
        }.ToJsonString();

    public static string Event(string name, object data) =>
        new JsonObject { ["event"] = name, ["data"] = JsonSerializer.SerializeToNode(data, SettingsStore.JsonOptions) }.ToJsonString();
}
