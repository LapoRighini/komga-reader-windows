using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace KomgaReader.Services;

/// <summary>
/// Aggiornamenti automatici dalle release pubbliche della repository su GitHub. Il file scaricato finisce nella
/// cartella "updates" dei dati dell'app e viene verificato con l'impronta SHA-256 pubblicata da GitHub.
/// Windows, exe singolo: l'exe in uso viene rinominato in "*.old" (Windows lo permette anche mentre gira), il nuovo
/// prende il suo posto e viene avviato; all'avvio successivo i file "*.old" vengono cancellati.
/// Windows, installato con KomgaReader-Setup.exe: viene avviato il nuovo installer in modalità silenziosa, che aspetta
/// la chiusura dell'app, la aggiorna e la riapre.
/// Linux: il pacchetto (.deb o Arch) viene installato con apt o pacman, chiedendo la password di amministratore con
/// pkexec (polkit); poi l'app si riavvia.
/// Il tipo di installazione è scritto nel file "package-kind" accanto all'eseguibile ("setup", "deb" o "arch").
/// </summary>
public static class Updater
{
    public const string Repository = "Solaire97/komga-reader-windows";

    /// <summary>Solo per i test (comando devUpdateSource): sorgente con lo stesso formato dell'API di GitHub.</summary>
    public static string? DevSource { get; set; }

    // Solo per i test: KOMGA_UPDATE_URL indica un'altra sorgente con lo stesso formato dell'API di GitHub.
    private static string LatestUrl =>
        DevSource is { Length: > 0 } dev ? dev
        : Environment.GetEnvironmentVariable("KOMGA_UPDATE_URL") is { Length: > 0 } custom ? custom
        : $"https://api.github.com/repos/{Repository}/releases/latest";

    private static string UpdatesDir => Path.Combine(Paths.LocalDataDir, "updates");

    /// <summary>
    /// Windows: "setup" se installata con l'installer, altrimenti "exe" (exe singolo).
    /// Linux: "deb" o "arch" se installata da un pacchetto, altrimenti null (niente aggiornamenti automatici).
    /// </summary>
    public static string? PackageKind { get; } = DetectPackageKind();

    /// <summary>L'app può aggiornarsi da sola (su Linux solo se installata da un pacchetto).</summary>
    public static bool Supported => PackageKind is not null;

    private static string? DetectPackageKind()
    {
        string kind;
        try
        {
            var file = Path.Combine(AppContext.BaseDirectory, "package-kind");
            kind = File.Exists(file) ? File.ReadAllText(file).Trim() : "";
        }
        catch
        {
            kind = "";
        }
        if (OperatingSystem.IsWindows()) return kind == "setup" ? "setup" : "exe";
        return kind is "deb" or "arch" ? kind : null;
    }

    /// <summary>Il file della release adatto a questa installazione.</summary>
    private static bool IsOurAsset(string name) => PackageKind switch
    {
        "exe" => name == "KomgaReader.exe",
        "setup" => name == "KomgaReader-Setup.exe",
        "deb" => name.StartsWith("komga-reader_", StringComparison.Ordinal) && name.EndsWith("_amd64.deb", StringComparison.Ordinal),
        "arch" => name.StartsWith("komga-reader-", StringComparison.Ordinal) && name.EndsWith("-x86_64.pkg.tar.zst", StringComparison.Ordinal),
        _ => false,
    };

    private static string DownloadName(string version) => PackageKind switch
    {
        "deb" => $"komga-reader_{version}_amd64.deb",
        "arch" => $"komga-reader-{version}-x86_64.pkg.tar.zst",
        "setup" => $"KomgaReader-Setup-{version}.exe",
        _ => $"KomgaReader-{version}.exe",
    };

    private static readonly Lazy<HttpClient> Http = new(() =>
    {
        var handler = new SocketsHttpHandler
        {
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TimeSpan.FromSeconds(15),
            ConnectCallback = FastConnect.ConnectAsync,
        };
        var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        client.DefaultRequestHeaders.UserAgent.ParseAdd($"KomgaReader-Updater/1.0 ({AppPlatform.Display})");
        return client;
    });

    /// <summary>Legge l'ultima release e dice se è più recente della versione in uso.</summary>
    public static async Task<JsonObject> CheckAsync(string currentVersion, CancellationToken ct = default)
    {
        if (!Supported)
        {
            throw new ConnectException("Questa copia dell'app non è installata da un pacchetto: aggiornala dalla pagina delle release.");
        }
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
                if (a?["name"]?.GetValue<string>() is { } name && IsOurAsset(name)) asset = a as JsonObject;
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

    /// <summary>Scarica e verifica il nuovo file; restituisce il percorso del file scaricato.</summary>
    public static async Task<string> DownloadAsync(JsonObject info, Action<long, long> progress, CancellationToken ct)
    {
        var version = info["latest"]?.GetValue<string>() ?? throw new ConnectException("Nessun aggiornamento da scaricare.");
        var url = info["url"]?.GetValue<string>() ?? throw new ConnectException("Nessun file da scaricare.");
        var size = info["size"]?.GetValue<long>() ?? 0;
        var sha = info["sha256"]?.GetValue<string>();

        Directory.CreateDirectory(UpdatesDir);
        foreach (var f in Directory.EnumerateFiles(UpdatesDir)) TryDelete(f);
        var target = Path.Combine(UpdatesDir, DownloadName(version));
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
            CheckFormat(part);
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

    /// <summary>Controllo di base che il file sia del tipo atteso (exe, pacchetto .deb o pacchetto Arch compresso zstd).</summary>
    private static void CheckFormat(string file)
    {
        var head = new byte[8];
        using (var fs = File.OpenRead(file)) _ = fs.Read(head, 0, head.Length);
        var ok = PackageKind switch
        {
            "deb" => System.Text.Encoding.ASCII.GetString(head) == "!<arch>\n",
            "arch" => head[0] == 0x28 && head[1] == 0xB5 && head[2] == 0x2F && head[3] == 0xFD,
            _ => head[0] == 'M' && head[1] == 'Z',
        };
        if (!ok) throw new ConnectException("Il file scaricato non è un pacchetto valido per questa installazione.");
    }

    /// <summary>
    /// Installa l'aggiornamento scaricato e avvia la nuova versione; poi l'app corrente deve chiudersi.
    /// Su Linux attende la fine dell'installazione (con la richiesta della password di amministratore).
    /// </summary>
    public static async Task ApplyAsync(string downloaded)
    {
        if (PackageKind == "setup") ApplySetup(downloaded);
        else if (OperatingSystem.IsWindows()) ApplyWindows(downloaded);
        else await ApplyLinuxAsync(downloaded);
    }

    /// <summary>
    /// Avvia il nuovo installer senza domande: aspetta che questa app si chiuda (/WAITPID), la aggiorna nella stessa
    /// cartella e la riapre (/RELAUNCH=1). Il registro dell'installazione finisce in setup.log nei dati dell'app.
    /// </summary>
    private static void ApplySetup(string setup)
    {
        var psi = new ProcessStartInfo(setup) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(setup)! };
        foreach (var arg in new[] { "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS", "/RELAUNCH=1" })
        {
            psi.ArgumentList.Add(arg);
        }
        psi.ArgumentList.Add($"/WAITPID={Environment.ProcessId}");
        psi.ArgumentList.Add("/LOG=" + Path.Combine(Paths.LocalDataDir, "setup.log"));
        try
        {
            Process.Start(psi);
        }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or IOException)
        {
            throw new ConnectException("Impossibile avviare l'installer: " + ex.Message);
        }
        Log.Info("Installer avviato, chiusura per l'aggiornamento");
    }

    private static void ApplyWindows(string downloaded)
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
        Restart(exe);
    }

    private static async Task ApplyLinuxAsync(string package)
    {
        var exe = Environment.ProcessPath ?? throw new ConnectException("Percorso dell'app sconosciuto.");
        var command = PackageKind == "deb"
            ? new List<string> { "apt-get", "install", "-y", "--allow-downgrades", package }
            : new List<string> { "pacman", "-U", "--noconfirm", package };
        if (!Environment.IsPrivilegedProcess)
        {
            if (FindInPath("pkexec") is null)
            {
                throw new ConnectException("Per installare l'aggiornamento serve pkexec (polkit), che non è installato. Installa a mano il file scaricato.");
            }
            command.Insert(0, "pkexec");
        }
        Log.Info("Installazione: " + string.Join(' ', command));
        var psi = new ProcessStartInfo(command[0])
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var arg in command.Skip(1)) psi.ArgumentList.Add(arg);
        psi.Environment["DEBIAN_FRONTEND"] = "noninteractive";
        using var p = Process.Start(psi) ?? throw new ConnectException("Impossibile avviare l'installazione.");
        var stdout = p.StandardOutput.ReadToEndAsync();
        var stderr = p.StandardError.ReadToEndAsync();
        await p.WaitForExitAsync();
        var errors = (await stderr).Trim();
        Log.Info($"Installazione terminata ({p.ExitCode}): {(await stdout).Trim().Split('\n').LastOrDefault()} {errors}");
        if (command[0] == "pkexec" && p.ExitCode is 126 or 127)
        {
            throw new ConnectException("Autorizzazione annullata o non riuscita: l'aggiornamento non è stato installato.");
        }
        if (p.ExitCode != 0)
        {
            var last = errors.Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.Length > 0) ?? $"codice {p.ExitCode}";
            throw new ConnectException("Installazione non riuscita: " + last);
        }
        TryDelete(package);
        Restart(exe);
    }

    private static void Restart(string exe)
    {
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe)! };
        psi.ArgumentList.Add("--updated");
        psi.ArgumentList.Add(Environment.ProcessId.ToString());
        Process.Start(psi);
        Log.Info("Aggiornamento installato, riavvio");
    }

    private static string? FindInPath(string name) =>
        (Environment.GetEnvironmentVariable("PATH") ?? "/usr/bin:/bin").Split(':')
            .Select(d => Path.Combine(d, name)).FirstOrDefault(File.Exists);

    /// <summary>All'avvio: attende la chiusura della versione precedente e cancella i file rimasti.</summary>
    public static void CleanupAtStartup(string[] args)
    {
        try
        {
            var i = Array.IndexOf(args, "--updated");
            if (i >= 0 && i + 1 < args.Length && int.TryParse(args[i + 1], out var pid))
            {
                try { Process.GetProcessById(pid).WaitForExit(15000); } catch { /* già chiusa */ }
            }
            var exe = Environment.ProcessPath;
            if (exe is not null && OperatingSystem.IsWindows())
            {
                var dir = Path.GetDirectoryName(exe)!;
                foreach (var f in Directory.EnumerateFiles(dir, Path.GetFileName(exe) + "*.old"))
                {
                    for (var n = 0; n < 10 && File.Exists(f); n++)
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
