using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Interop;
using KomgaReader.Services;
using Microsoft.Web.WebView2.Core;

namespace KomgaReader;

public partial class MainWindow : Window
{
    private static readonly string Version =
        typeof(MainWindow).Assembly.GetName().Version?.ToString(3) ?? "1.0.0";

    private readonly SettingsStore _settings = new();
    private readonly ThumbnailCache _thumbs = new();
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _downloads = new();
    private readonly string? _devScript = Environment.GetEnvironmentVariable("KOMGA_DEVTEST");
    private readonly bool _devTools = Environment.GetEnvironmentVariable("KOMGA_DEVTOOLS") == "1";

    private RequestRouter? _router;
    private CoreWebView2? _core;
    private KomgaConnection? _connection;
    private bool _fullscreen;
    private WindowState _prevState;
    private WindowStyle _prevStyle;
    private ResizeMode _prevResize;
    private bool _allowClose;
    private bool _devScriptRan;
    private JsonObject? _updateInfo;
    private string? _updatePath;
    private CancellationTokenSource? _updateCts;

    private bool DevMode => !string.IsNullOrEmpty(_devScript);

    public MainWindow()
    {
        InitializeComponent();
        _settings.Load();
        RestorePlacement();
        SourceInitialized += (_, _) => ApplyDarkTitleBar();
        Loaded += async (_, _) => await InitWebViewAsync();
        Closing += OnClosing;
        Task.Run(() => _thumbs.Trim());
    }

    // ------------------------------------------------------------------ WebView

    private async Task InitWebViewAsync()
    {
        try
        {
            Web.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 11, 13, 18);
            var options = new CoreWebView2EnvironmentOptions { Language = "it-IT" };
            var env = await CoreWebView2Environment.CreateAsync(null, Paths.WebViewDataDir, options);
            await Web.EnsureCoreWebView2Async(env);
            _core = Web.CoreWebView2;

            var s = _core.Settings;
            s.AreDevToolsEnabled = _devTools || DevMode;
            s.AreDefaultContextMenusEnabled = _devTools;
            s.AreBrowserAcceleratorKeysEnabled = _devTools;
            s.IsStatusBarEnabled = false;
            s.IsZoomControlEnabled = false;
            s.IsPinchZoomEnabled = false;
            s.IsSwipeNavigationEnabled = false;
            s.IsPasswordAutosaveEnabled = false;
            s.IsGeneralAutofillEnabled = false;

            _router = new RequestRouter(() => _connection, _thumbs, CurrentKomf);
            _router.Attach(_core, env);

            _core.WebMessageReceived += OnWebMessage;
            _core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                OpenExternal(e.Uri);
            };
            _core.NavigationStarting += (_, e) =>
            {
                if (!e.Uri.StartsWith(RequestRouter.Origin + "/", StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    OpenExternal(e.Uri);
                }
            };
            _core.NavigationCompleted += OnNavigationCompleted;
            _core.ProcessFailed += (_, e) =>
            {
                Log.Error("Processo WebView2 terminato: " + e.ProcessFailedKind);
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited ||
                    e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                {
                    _core?.Reload();
                }
            };

            _core.Navigate(RequestRouter.Origin + "/index.html");
        }
        catch (WebView2RuntimeNotFoundException)
        {
            var answer = MessageBox.Show(
                "Per funzionare, Komga Reader richiede Microsoft Edge WebView2 Runtime, che non risulta installato.\n\nVuoi aprire la pagina di download?",
                "Komga Reader", MessageBoxButton.YesNo, MessageBoxImage.Warning);
            if (answer == MessageBoxResult.Yes) OpenExternal("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
            _allowClose = true;
            Close();
        }
        catch (Exception ex)
        {
            Log.Error("Inizializzazione WebView2 fallita", ex);
            MessageBox.Show("Impossibile avviare il motore di visualizzazione:\n" + ex.Message, "Komga Reader",
                MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private async void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (!DevMode || _devScriptRan || _core is null) return;
        _devScriptRan = true;
        try
        {
            var script = await File.ReadAllTextAsync(_devScript!);
            await _core.ExecuteScriptAsync(script);
        }
        catch (Exception ex)
        {
            Log.Error("Script di test fallito", ex);
        }
    }

    // ------------------------------------------------------------------ Bridge

    private async void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonNode? msg;
        try
        {
            msg = JsonNode.Parse(e.WebMessageAsJson);
        }
        catch
        {
            return;
        }
        var id = msg?["id"]?.GetValue<int>() ?? 0;
        var method = msg?["method"]?.GetValue<string>() ?? "";
        var args = msg?["args"] as JsonObject ?? new JsonObject();
        try
        {
            var result = await HandleAsync(method, args);
            Reply(new JsonObject { ["id"] = id, ["ok"] = true, ["result"] = result });
        }
        catch (Exception ex)
        {
            if (ex is not ConnectException) Log.Error("Errore nel metodo " + method, ex);
            Reply(new JsonObject
            {
                ["id"] = id,
                ["ok"] = false,
                ["error"] = ex.Message,
                ["code"] = ex is NeedPasswordException ? "need_password" : null,
            });
        }
    }

    private void Reply(JsonObject payload) => Post(payload.ToJsonString());

    private void PostEvent(string name, object data)
    {
        Dispatcher.InvokeAsync(() =>
        {
            var node = JsonSerializer.SerializeToNode(data, SettingsStore.JsonOptions);
            Post(new JsonObject { ["event"] = name, ["data"] = node }.ToJsonString());
        });
    }

    private void Post(string json)
    {
        try
        {
            _core?.PostWebMessageAsJson(json);
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            // La finestra si sta chiudendo: il messaggio non serve più.
        }
    }

    private sealed class NeedPasswordException(string message) : Exception(message);

    [Flags]
    private enum ExecutionState : uint
    {
        SystemRequired = 0x00000001,
        DisplayRequired = 0x00000002,
        Continuous = 0x80000000,
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    private static extern ExecutionState SetThreadExecutionState(ExecutionState flags);

    private async Task<JsonNode?> HandleAsync(string method, JsonObject a)
    {
        switch (method)
        {
            case "getState":
                return StateNode();

            case "connect":
                return await ConnectAsync(a);

            case "useProfile":
            {
                var profile = _settings.Find(Str(a, "id")) ?? throw new ConnectException("Server non trovato.");
                var secret = Dpapi.Unprotect(profile.Secret)
                             ?? throw new NeedPasswordException("Inserisci di nuovo la password per questo server.");
                await OpenConnectionAsync(profile, secret);
                return StateNode();
            }

            case "deleteProfile":
            {
                var id = Str(a, "id");
                _settings.Data.Profiles.RemoveAll(p => p.Id == id);
                if (_settings.Data.ActiveProfileId == id) Disconnect();
                _settings.Save();
                return StateNode();
            }

            case "logout":
                Disconnect();
                _settings.Save();
                return StateNode();

            case "setKomfUrl":
            {
                var profile = _connection?.Profile ?? throw new ConnectException("Non connesso a nessun server.");
                profile.KomfUrl = KomfClient.NormalizeUrl(Str(a, "url"));
                _settings.Save();
                return StateNode();
            }

            case "saveUi":
                _settings.Data.Ui = a["ui"]?.DeepClone() as JsonObject;
                _settings.Save();
                return null;

            case "setFullscreen":
            {
                var value = a["value"] is JsonValue v ? v.GetValue<bool>() : !_fullscreen;
                SetFullscreen(value);
                return JsonValue.Create(_fullscreen);
            }

            case "setTitle":
            {
                var t = Str(a, "title");
                Title = string.IsNullOrWhiteSpace(t) ? "Komga Reader" : t + " — Komga Reader";
                return null;
            }

            case "download":
                return StartDownload(Str(a, "url"), Str(a, "fileName"));

            case "cancelDownload":
                if (_downloads.TryGetValue(Str(a, "id"), out var cts)) cts.Cancel();
                return null;

            case "showInFolder":
            {
                var path = Str(a, "path");
                if (File.Exists(path)) Process.Start("explorer.exe", $"/select,\"{path}\"");
                return null;
            }

            case "openExternal":
                OpenExternal(Str(a, "url"));
                return null;

            case "checkUpdate":
            {
                var info = await Task.Run(() => Updater.CheckAsync(Version));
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
                        (received, total) => PostEvent("update-progress", new { received, total }), updateCts.Token));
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
                Updater.Apply(_updatePath);
                _updatePath = null;
                // Chiusura normale: la pagina salva l'avanzamento di lettura, poi parte la nuova versione.
                _ = Dispatcher.BeginInvoke(Close);
                return null;
            }

            case "openServer":
                if (_connection is not null) OpenExternal(_connection.BaseUrl);
                return null;

            case "cacheInfo":
                return new JsonObject { ["bytes"] = await Task.Run(_thumbs.SizeBytes) };

            case "clearCache":
            {
                var freed = await Task.Run(_thumbs.Clear);
                if (_core is not null)
                {
                    await _core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
                }
                return new JsonObject { ["bytes"] = freed };
            }

            case "quit":
                _allowClose = true;
                // Chiude dopo aver risposto alla pagina.
                _ = Dispatcher.BeginInvoke(Close);
                return null;

            case "devUpdateSource" when DevMode:
                Updater.DevSource = Str(a, "url");
                return null;

            case "devCapture" when DevMode:
            {
                var path = Str(a, "path");
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                await using var fs = File.Create(path);
                await _core!.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
                return JsonValue.Create(path);
            }

            case "setKeepAwake":
                // Durante la lettura lo schermo non si spegne e il PC non va in sospensione.
                SetThreadExecutionState(a["value"]?.GetValue<bool>() == true
                    ? ExecutionState.Continuous | ExecutionState.DisplayRequired | ExecutionState.SystemRequired
                    : ExecutionState.Continuous);
                return null;

            case "devLog" when DevMode:
                Log.Info("[test] " + Str(a, "text"));
                return null;

            case "devResize" when DevMode:
                WindowState = WindowState.Normal;
                Width = a["width"]!.GetValue<double>();
                Height = a["height"]!.GetValue<double>();
                return null;

            default:
                throw new InvalidOperationException("Metodo sconosciuto: " + method);
        }
    }

    private static string Str(JsonObject a, string key) => a[key]?.GetValue<string>() ?? "";

    private async Task<JsonNode?> ConnectAsync(JsonObject a)
    {
        var existing = _settings.Find(Str(a, "profileId"));
        var authType = Str(a, "authType") == "apikey" ? "apikey" : "basic";
        var url = KomgaConnection.NormalizeUrl(Str(a, "url"));
        var secret = authType == "apikey" ? Str(a, "apiKey") : Str(a, "password");
        if (string.IsNullOrEmpty(secret) && existing is not null && existing.AuthType == authType)
        {
            secret = Dpapi.Unprotect(existing.Secret) ?? "";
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
        profile.Secret = remember ? Dpapi.Protect(secret) : null;
        if (existing is null) _settings.Data.Profiles.Add(profile);
        _settings.Save();
        return StateNode();
    }

    private async Task OpenConnectionAsync(ServerProfile profile, string secret)
    {
        var conn = await KomgaConnection.OpenAsync(profile, secret);
        var old = _connection;
        _connection = conn;
        old?.Dispose();
        profile.LastUsed = DateTime.UtcNow;
        _settings.Data.ActiveProfileId = profile.Id;
        _settings.Save();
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
        _settings.Data.ActiveProfileId = null;
    }

    private JsonNode StateNode()
    {
        var profiles = new JsonArray();
        foreach (var p in _settings.Data.Profiles.OrderByDescending(p => p.LastUsed ?? DateTime.MinValue))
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
            ["version"] = Version,
            ["profiles"] = profiles,
            ["activeProfileId"] = _settings.Data.ActiveProfileId,
            ["connected"] = _connection is not null,
            ["serverUrl"] = _connection?.BaseUrl,
            ["komfUrl"] = _connection?.Profile.KomfUrl,
            ["user"] = _connection?.User?.DeepClone(),
            ["ui"] = _settings.Data.Ui?.DeepClone(),
            ["fullscreen"] = _fullscreen,
            ["dev"] = DevMode,
        };
    }

    // ------------------------------------------------------------------ Download

    private JsonNode? StartDownload(string url, string fileName)
    {
        var conn = _connection ?? throw new ConnectException("Non connesso a nessun server.");
        if (!url.StartsWith("/api/", StringComparison.Ordinal)) throw new InvalidOperationException("URL non valido.");

        foreach (var c in Path.GetInvalidFileNameChars()) fileName = fileName.Replace(c, '_');
        var dialog = new Microsoft.Win32.SaveFileDialog
        {
            FileName = string.IsNullOrWhiteSpace(fileName) ? "download" : fileName,
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) + "\\Downloads",
            Title = "Salva file",
        };
        var ext = Path.GetExtension(fileName);
        if (!string.IsNullOrEmpty(ext)) dialog.Filter = $"File {ext.TrimStart('.').ToUpperInvariant()}|*{ext}|Tutti i file|*.*";
        if (dialog.ShowDialog(this) != true) return null;

        var id = Guid.NewGuid().ToString("N")[..8];
        var cts = new CancellationTokenSource();
        _downloads[id] = cts;
        var target = dialog.FileName;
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
                        PostEvent("download-progress", new { id, received, total });
                    }
                }
            }
            File.Move(tmp, target, overwrite: true);
            PostEvent("download-done", new { id, path = target });
        }
        catch (OperationCanceledException)
        {
            TryDelete(tmp);
            PostEvent("download-error", new { id, cancelled = true, message = "Download annullato" });
        }
        catch (Exception ex)
        {
            TryDelete(tmp);
            Log.Error("Download fallito", ex);
            PostEvent("download-error", new { id, cancelled = false, message = ex.Message });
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

    // ------------------------------------------------------------------ Finestra

    private static void OpenExternal(string url)
    {
        if (Uri.TryCreate(url, UriKind.Absolute, out var u) && (u.Scheme == "http" || u.Scheme == "https"))
        {
            Process.Start(new ProcessStartInfo(u.ToString()) { UseShellExecute = true });
        }
    }

    private void SetFullscreen(bool on)
    {
        if (on == _fullscreen) return;
        if (on)
        {
            _prevState = WindowState;
            _prevStyle = WindowStyle;
            _prevResize = ResizeMode;
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            if (WindowState == WindowState.Maximized) WindowState = WindowState.Normal;
            WindowState = WindowState.Maximized;
        }
        else
        {
            WindowStyle = _prevStyle;
            ResizeMode = _prevResize;
            WindowState = _prevState;
        }
        _fullscreen = on;
        PostEvent("fullscreen", new { value = on });
    }

    private void OnClosing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        if (!_allowClose && _core is not null)
        {
            // Lascia all'interfaccia il tempo di salvare l'avanzamento di lettura.
            e.Cancel = true;
            _allowClose = true;
            PostEvent("app-closing", new { });
            _ = Task.Delay(1500).ContinueWith(_ => Dispatcher.Invoke(Close));
            return;
        }
        SavePlacement();
        foreach (var cts in _downloads.Values) cts.Cancel();
        _updateCts?.Cancel();
        _connection?.Dispose();
    }

    private void RestorePlacement()
    {
        var p = _settings.Data.Window;
        if (p is null || p.Width < 400 || p.Height < 300) return;
        var vs = new Rect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop,
            SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight);
        if (!vs.IntersectsWith(new Rect(p.Left, p.Top, p.Width, p.Height))) return;
        WindowStartupLocation = WindowStartupLocation.Manual;
        Left = p.Left;
        Top = p.Top;
        Width = p.Width;
        Height = p.Height;
        if (p.Maximized) WindowState = WindowState.Maximized;
    }

    private void SavePlacement()
    {
        if (_fullscreen) SetFullscreen(false);
        var b = RestoreBounds;
        if (b.IsEmpty) return;
        _settings.Data.Window = new WindowPlacement
        {
            Left = b.Left,
            Top = b.Top,
            Width = b.Width,
            Height = b.Height,
            Maximized = WindowState == WindowState.Maximized,
        };
        _settings.Save();
    }

    private void ApplyDarkTitleBar()
    {
        try
        {
            var hwnd = new WindowInteropHelper(this).Handle;
            int dark = 1;
            DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int)); // DWMWA_USE_IMMERSIVE_DARK_MODE
            int caption = 0x00120D0B; // #0B0D12 in COLORREF (0x00BBGGRR)
            DwmSetWindowAttribute(hwnd, 35, ref caption, sizeof(int)); // DWMWA_CAPTION_COLOR
            int text = 0x00F2EBE8;
            DwmSetWindowAttribute(hwnd, 36, ref text, sizeof(int)); // DWMWA_TEXT_COLOR
            int border = 0x00261F1C;
            DwmSetWindowAttribute(hwnd, 34, ref border, sizeof(int)); // DWMWA_BORDER_COLOR
        }
        catch
        {
            // Versioni di Windows più vecchie: si usa la barra standard.
        }
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
}
