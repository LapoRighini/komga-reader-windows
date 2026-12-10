using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace KomgaReader.Services;

/// <summary>
/// Aggiornamenti automatici dalle release pubbliche della repository su GitHub.
/// Il nuovo exe viene scaricato in %LOCALAPPDATA%\KomgaReader\updates, verificato con l'impronta SHA-256
/// pubblicata da GitHub e poi messo al posto di quello in uso: Windows permette di rinominare un exe
/// in esecuzione, quindi il vecchio diventa "*.old", il nuovo prende il suo nome e viene avviato;
/// all'avvio successivo i file "*.old" vengono cancellati.
/// </summary>
public static class Updater
{
    public const string Repository = "LapoRighini/komga-reader-windows";
    private const string AssetName = "KomgaReader.exe";

    /// <summary>Solo per i test (comando devUpdateSource): sorgente con lo stesso formato dell'API di GitHub.</summary>
    public static string? DevSource { get; set; }

    // Solo per i test: KOMGA_UPDATE_URL indica un'altra sorgente con lo stesso formato dell'API di GitHub.
    private static string LatestUrl =>
        DevSource is { Length: > 0 } dev ? dev
        : Environment.GetEnvironmentVariable("KOMGA_UPDATE_URL") is { Length: > 0 } custom ? custom
        : $"https://api.github.com/repos/{Repository}/releases/latest";

    private static string UpdatesDir => Path.Combine(Paths.LocalDataDir, "updates");

    private static readonly Lazy<HttpClient> Http = new(() =>
    {
        var handler = new SocketsHttpHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TimeSpan.FromSeconds(15),
            ConnectCallback = FastConnect.ConnectAsync,
        };
        var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("KomgaReader-Updater/1.0 (Windows)");
        return client;
    });

    /// <summary>Legge l'ultima release e dice se è più recente della versione in uso.</summary>
    public static async Task<JsonObject> CheckAsync(string currentVersion, CancellationToken ct = default)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        using var req = new HttpRequestMessage(HttpMethod.Get, LatestUrl);
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        HttpResponseMessage resp;
        try
        {
            resp = await Http.Value.SendAsync(req, timeout.Token);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            throw new ConnectException("Impossibile controllare gli aggiornamenti: GitHub non è raggiungibile.");
        }
        using (resp)
        {
            if (resp.StatusCode == HttpStatusCode.NotFound)
            {
                return new JsonObject { ["current"] = currentVersion, ["available"] = false };
            }
            if (resp.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
            {
                throw new ConnectException("GitHub ha limitato i controlli degli aggiornamenti: riprova tra un'ora.");
            }
            if (!resp.IsSuccessStatusCode)
            {
                throw new ConnectException($"Controllo degli aggiornamenti non riuscito (errore {(int)resp.StatusCode}).");
            }
            var release = JsonNode.Parse(await resp.Content.ReadAsStringAsync(timeout.Token)) as JsonObject
                          ?? throw new ConnectException("Risposta di GitHub non valida.");
            var tag = release["tag_name"]?.GetValue<string>() ?? "";
            JsonObject? asset = null;
            foreach (var a in release["assets"] as JsonArray ?? [])
            {
                if (a?["name"]?.GetValue<string>() == AssetName) asset = a as JsonObject;
            }
            var latest = Normalize(tag);
            var available = asset is not null && Compare(latest, currentVersion) > 0;
            var digest = asset?["digest"]?.GetValue<string>();
            return new JsonObject
            {
                ["current"] = currentVersion,
                ["latest"] = latest,
                ["available"] = available,
                ["notes"] = release["body"]?.GetValue<string>() ?? "",
                ["page"] = release["html_url"]?.GetValue<string>(),
                ["publishedAt"] = release["published_at"]?.GetValue<string>(),
                ["url"] = asset?["browser_download_url"]?.GetValue<string>(),
                ["size"] = asset?["size"]?.GetValue<long>() ?? 0,
                ["sha256"] = digest is not null && digest.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase) ? digest[7..].ToLowerInvariant() : null,
            };
        }
    }

    /// <summary>Scarica e verifica il nuovo exe; restituisce il percorso del file scaricato.</summary>
    public static async Task<string> DownloadAsync(JsonObject info, Action<long, long> progress, CancellationToken ct)
    {
        var version = info["latest"]?.GetValue<string>() ?? throw new ConnectException("Nessun aggiornamento da scaricare.");
        var url = info["url"]?.GetValue<string>() ?? throw new ConnectException("Nessun file da scaricare.");
        var size = info["size"]?.GetValue<long>() ?? 0;
        var sha = info["sha256"]?.GetValue<string>();

        Directory.CreateDirectory(UpdatesDir);
        foreach (var f in Directory.EnumerateFiles(UpdatesDir)) TryDelete(f);
        var target = Path.Combine(UpdatesDir, $"KomgaReader-{version}.exe");
        var part = target + ".part";

        try
        {
            using var resp = await Http.Value.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!resp.IsSuccessStatusCode) throw new ConnectException($"Download non riuscito (errore {(int)resp.StatusCode}).");
            var total = resp.Content.Headers.ContentLength ?? size;
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using (var src = await resp.Content.ReadAsStreamAsync(ct))
            await using (var dst = File.Create(part))
            {
                var buf = new byte[81920];
                long received = 0;
                var last = Stopwatch.StartNew();
                int n;
                while ((n = await src.ReadAsync(buf, ct)) > 0)
                {
                    await dst.WriteAsync(buf.AsMemory(0, n), ct);
                    hash.AppendData(buf, 0, n);
                    received += n;
                    if (last.ElapsedMilliseconds > 200)
                    {
                        progress(received, total);
                        last.Restart();
                    }
                }
                progress(received, total);
                if (size > 0 && received != size) throw new ConnectException("Il file scaricato è incompleto: riprova.");
            }
            var actual = Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();
            if (sha is not null && actual != sha)
            {
                throw new ConnectException("Il file scaricato non corrisponde a quello pubblicato (impronta SHA-256 diversa): aggiornamento annullato.");
            }
            using (var fs = File.OpenRead(part))
            {
                if (fs.ReadByte() != 'M' || fs.ReadByte() != 'Z') throw new ConnectException("Il file scaricato non è un programma Windows valido.");
            }
            File.Move(part, target, overwrite: true);
            Log.Info($"Aggiornamento {version} scaricato ({actual})");
            return target;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            TryDelete(part);
            throw new ConnectException("Download annullato.");
        }
        catch (HttpRequestException ex)
        {
            TryDelete(part);
            throw new ConnectException("Download non riuscito: " + ex.Message);
        }
        catch
        {
            TryDelete(part);
            throw;
        }
    }

    /// <summary>Mette il nuovo exe al posto di quello in uso e lo avvia; l'app corrente deve poi chiudersi.</summary>
    public static void Apply(string downloaded)
    {
        var exe = Environment.ProcessPath ?? throw new ConnectException("Percorso dell'app sconosciuto.");
        var dir = Path.GetDirectoryName(exe)!;
        if (File.Exists(Path.Combine(dir, "KomgaReader.dll")))
        {
            throw new ConnectException("Questa copia dell'app è una build di sviluppo (più file), non l'exe singolo delle release: non può aggiornarsi da sola.");
        }
        var old = exe + ".old";
        if (File.Exists(old))
        {
            try { File.Delete(old); } catch { old = $"{exe}.{Guid.NewGuid():N}.old"; }
        }
        try
        {
            File.Move(exe, old);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or IOException)
        {
            throw new ConnectException($"Non posso sostituire l'app nella cartella «{dir}» ({ex.Message}). Spostala in una cartella tua (es. Documenti) oppure avvia a mano il file scaricato.");
        }
        try
        {
            File.Copy(downloaded, exe);
        }
        catch
        {
            try { File.Move(old, exe); } catch { /* resta il file .old */ }
            throw;
        }
        try { File.SetAttributes(old, File.GetAttributes(old) | FileAttributes.Hidden); } catch { /* non importante */ }
        TryDelete(downloaded);
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = dir };
        psi.ArgumentList.Add("--updated");
        psi.ArgumentList.Add(Environment.ProcessId.ToString());
        Process.Start(psi);
        Log.Info("Aggiornamento installato, riavvio");
    }

    /// <summary>All'avvio: attende la chiusura della versione precedente e cancella i file rimasti.</summary>
    public static void CleanupAtStartup(string[] args)
    {
        try
        {
            if (args.Length >= 2 && args[0] == "--updated" && int.TryParse(args[1], out var pid))
            {
                try { Process.GetProcessById(pid).WaitForExit(15000); } catch { /* già chiusa */ }
            }
            var exe = Environment.ProcessPath;
            if (exe is not null)
            {
                var dir = Path.GetDirectoryName(exe)!;
                foreach (var f in Directory.EnumerateFiles(dir, Path.GetFileName(exe) + "*.old"))
                {
                    for (var i = 0; i < 10 && File.Exists(f); i++)
                    {
                        try { File.Delete(f); } catch { Thread.Sleep(300); }
                    }
                }
            }
            if (Directory.Exists(UpdatesDir))
            {
                foreach (var f in Directory.EnumerateFiles(UpdatesDir)) TryDelete(f);
            }
        }
        catch (Exception ex)
        {
            Log.Error("Pulizia dopo l'aggiornamento non riuscita", ex);
        }
    }

    public static string Normalize(string tag)
    {
        var s = tag.Trim().TrimStart('v', 'V');
        var cut = s.IndexOfAny(['+', '-', ' ']);
        return cut >= 0 ? s[..cut] : s;
    }

    /// <summary>Confronta due versioni "1.2.3" (anche con parti mancanti).</summary>
    public static int Compare(string a, string b)
    {
        static int[] Parts(string v) => Normalize(v).Split('.').Select(p => int.TryParse(p, out var n) ? n : 0).ToArray();
        var x = Parts(a);
        var y = Parts(b);
        for (var i = 0; i < Math.Max(x.Length, y.Length); i++)
        {
            var c = (i < x.Length ? x[i] : 0).CompareTo(i < y.Length ? y[i] : 0);
            if (c != 0) return c;
        }
        return 0;
    }

    private static void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { /* ignorato */ }
    }
}
