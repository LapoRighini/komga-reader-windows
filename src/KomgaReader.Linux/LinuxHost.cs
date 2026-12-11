using System.Text.Json.Nodes;
using KomgaReader.Services;

namespace KomgaReader.Linux;

/// <summary>
/// La finestra GTK 4 con WebKitGTK. L'interfaccia viene caricata dallo schema interno kreader://app/, servito dal
/// proxy comune (file dell'interfaccia, /api/* verso Komga, /komf/api/* verso Komf); la pagina parla con l'app
/// tramite window.webkit.messageHandlers.kr e riceve le risposte con window.__krNative.receive.
/// </summary>
public sealed class LinuxHost : IHostPlatform
{
    public static readonly string AppVersion = typeof(LinuxHost).Assembly.GetName().Version?.ToString(3) ?? "1.0.0";

    private const string Scheme = "kreader";
    private const string Origin = Scheme + "://app";

    private readonly Gtk.Application _application;
    private readonly Gtk.ApplicationWindow _window;
    private readonly WebKit.WebView _web;
    private readonly AppController _app;
    private readonly string? _devScript = Environment.GetEnvironmentVariable("KOMGA_DEVTEST");
    private readonly bool _devTools = Environment.GetEnvironmentVariable("KOMGA_DEVTOOLS") == "1";
    private bool _allowClose;
    private bool _devScriptRan;
    private bool _fullscreen;
    private uint _inhibitCookie;

    public LinuxHost(Gtk.Application application)
    {
        _application = application;
        _app = new AppController(this, !string.IsNullOrEmpty(_devScript));

        var settings = Gtk.Settings.GetDefault();
        if (settings is not null) settings.GtkApplicationPreferDarkTheme = true;

        _window = Gtk.ApplicationWindow.New(application);
        _window.SetTitle("Komga Reader");
        _window.SetIconName(Program.AppId);
        RestorePlacement();

        var context = WebKit.WebContext.GetDefault();
        context.SetPreferredLanguages(["it-IT", "it"]);
        context.RegisterUriScheme(Scheme, OnSchemeRequest);
        var security = context.GetSecurityManager();
        security.RegisterUriSchemeAsSecure(Scheme);
        security.RegisterUriSchemeAsCorsEnabled(Scheme);

        _web = WebKit.WebView.New();
        _web.SetBackgroundColor(new Gdk.RGBA { Red = 11 / 255f, Green = 13 / 255f, Blue = 18 / 255f, Alpha = 1 });
        var ws = _web.GetSettings();
        ws.EnableDeveloperExtras = _devTools || _app.DevMode;
        ws.JavascriptCanAccessClipboard = false;
        ws.EnableBackForwardNavigationGestures = false;
        ws.MediaPlaybackRequiresUserGesture = true;

        var content = _web.GetUserContentManager();
        content.RegisterScriptMessageHandler("kr", null);
        content.OnScriptMessageReceived += (_, e) => OnWebMessage(e.Value.ToString());

        _web.OnDecidePolicy += OnDecidePolicy;
        _web.OnContextMenu += (_, _) => !_devTools; // niente menu del browser (Ricarica, Indietro…)
        _web.OnLoadChanged += (_, e) =>
        {
            if (e.LoadEvent == WebKit.LoadEvent.Finished) RunDevScript();
        };
        _web.OnWebProcessTerminated += (_, e) =>
        {
            Log.Error("Processo di WebKit terminato: " + e.Reason);
            _web.Reload();
        };

        _window.SetChild(_web);
        _window.OnCloseRequest += OnCloseRequest;
        _window.OnNotify += (_, e) =>
        {
            if (e.Pspec.GetName() != "fullscreened") return;
            var value = _window.IsFullscreen();
            if (value == _fullscreen) return;
            _fullscreen = value;
            PostEvent("fullscreen", new { value });
        };

        _web.LoadUri(Origin + "/index.html");
    }

    public void Present() => _window.Present();

    // ------------------------------------------------------------------ Schema kreader://

    private async void OnSchemeRequest(WebKit.URISchemeRequest request)
    {
        try
        {
            var uri = new Uri(request.GetUri());
            if (!uri.Host.Equals("app", StringComparison.OrdinalIgnoreCase))
            {
                Respond(request, new ProxyResponse(404, "Not Found", [], []));
                return;
            }
            var method = request.GetHttpMethod() ?? "GET";
            // MessageHeaders.Foreach di GirCore 0.8 non funziona: si leggono una per una le intestazioni che servono al proxy.
            var headers = new List<KeyValuePair<string, string>>();
            var requestHeaders = request.GetHttpHeaders();
            if (requestHeaders is not null)
            {
                foreach (var name in RequestHeaderNames)
                {
                    if (requestHeaders.GetOne(name) is { Length: > 0 } value) headers.Add(new(name, value));
                }
            }
            byte[]? body = method is "GET" or "HEAD" ? null : ReadAll(request.GetHttpBody());
            var r = await Task.Run(() => _app.Proxy.HandleAsync(method, uri.PathAndQuery, headers, body)).ConfigureAwait(false);
            Ui(() => Respond(request, r));
        }
        catch (Exception ex)
        {
            Log.Error("Errore nella richiesta " + request.GetUri(), ex);
            Ui(() => Respond(request, new ProxyResponse(502, "Bad Gateway",
                [new("Content-Type", "application/json; charset=utf-8")], "{\"error\":\"proxy\"}"u8.ToArray())));
        }
    }

    private static readonly string[] RequestHeaderNames =
        ["Accept", "Accept-Language", "Range", "If-None-Match", "If-Modified-Since", "Content-Type"];

    private static byte[]? ReadAll(Gio.InputStream? stream)
    {
        if (stream is null) return null;
        using var ms = new MemoryStream();
        var buffer = new byte[64 * 1024];
        while (true)
        {
            var n = (int)stream.Read(buffer, null);
            if (n <= 0) break;
            ms.Write(buffer, 0, n);
        }
        return ms.ToArray();
    }

    private static void Respond(WebKit.URISchemeRequest request, ProxyResponse r)
    {
        var stream = Gio.MemoryInputStream.NewFromBytes(GLib.Bytes.New(r.Body));
        var response = WebKit.URISchemeResponse.New(stream, r.Body.Length);
        response.SetStatus((uint)r.Status, r.Reason);
        response.SetContentType(r.Header("Content-Type") ?? "application/octet-stream");
        request.FinishWithResponse(response);
    }

    // ------------------------------------------------------------------ Ponte con la pagina

    private void OnWebMessage(string json)
    {
        JsonNode? msg;
        try
        {
            msg = JsonNode.Parse(json);
        }
        catch
        {
            return;
        }
        var id = msg?["id"]?.GetValue<int>() ?? 0;
        var method = msg?["method"]?.GetValue<string>() ?? "";
        var args = msg?["args"] as JsonObject ?? new JsonObject();
        // I comandi girano fuori dal thread dell'interfaccia (rete, portachiavi, file): la finestra resta reattiva.
        Task.Run(async () =>
        {
            string reply;
            try
            {
                reply = AppController.Reply(id, await _app.HandleAsync(method, args));
            }
            catch (Exception ex)
            {
                if (ex is not ConnectException and not NeedPasswordException) Log.Error("Errore nel metodo " + method, ex);
                reply = AppController.ReplyError(id, ex);
            }
            Ui(() => Send(reply));
        });
    }

    private void Send(string json)
    {
        _ = SendAsync();

        async Task SendAsync()
        {
            try
            {
                await _web.EvaluateJavascriptAsync($"window.__krNative && window.__krNative.receive({json}); null;");
            }
            catch (Exception ex)
            {
                Log.Error("Messaggio alla pagina non consegnato", ex);
            }
        }
    }

    private async void RunDevScript()
    {
        if (!_app.DevMode || _devScriptRan) return;
        _devScriptRan = true;
        try
        {
            var script = await File.ReadAllTextAsync(_devScript!);
            // Il valore finale dev'essere semplice (non una Promise), altrimenti WebKit segnala un errore.
            await _web.EvaluateJavascriptAsync(script + "\n;null;");
        }
        catch (Exception ex)
        {
            Log.Error("Script di test fallito", ex);
        }
    }

    private bool OnDecidePolicy(WebKit.WebView sender, WebKit.WebView.DecidePolicySignalArgs e)
    {
        if (e.DecisionType is not (WebKit.PolicyDecisionType.NavigationAction or WebKit.PolicyDecisionType.NewWindowAction)) return false;
        if (e.Decision is not WebKit.NavigationPolicyDecision nav) return false;
        var uri = nav.GetNavigationAction().GetRequest().GetUri();
        if (e.DecisionType == WebKit.PolicyDecisionType.NavigationAction && uri.StartsWith(Origin + "/", StringComparison.OrdinalIgnoreCase)) return false;
        // Link esterni (o nuove finestre): si aprono nel browser predefinito.
        e.Decision.Ignore();
        OpenExternal(uri);
        return true;
    }

    // ------------------------------------------------------------------ IHostPlatform

    public string Version => AppVersion;

    public bool IsFullscreen => _fullscreen;

    public void PostEvent(string name, object data)
    {
        var json = AppController.Event(name, data);
        Ui(() => Send(json));
    }

    public Task<bool> SetFullscreenAsync(bool value) => UiAsync(() =>
    {
        if (value) _window.Fullscreen();
        else _window.Unfullscreen();
        return value;
    });

    public Task SetTitleAsync(string title) => UiAsync(() =>
    {
        _window.SetTitle(title);
        return true;
    });

    /// <summary>I download finiscono nella cartella Scaricati/Komga, senza finestra di dialogo.</summary>
    public Task<string?> ChooseDownloadPathAsync(string fileName)
    {
        var downloads = GLib.Functions.GetUserSpecialDir(GLib.UserDirectory.DirectoryDownload);
        if (string.IsNullOrEmpty(downloads)) downloads = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        var dir = Path.Combine(downloads, "Komga");
        Directory.CreateDirectory(dir);
        var name = Path.GetFileNameWithoutExtension(fileName);
        var ext = Path.GetExtension(fileName);
        var path = Path.Combine(dir, fileName);
        for (var n = 2; File.Exists(path) || File.Exists(path + ".part"); n++) path = Path.Combine(dir, $"{name} ({n}){ext}");
        return Task.FromResult<string?>(path);
    }

    public void OpenExternal(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || (u.Scheme != "http" && u.Scheme != "https")) return;
        Ui(() => Launch(u.AbsoluteUri));
    }

    public void ShowInFolder(string path)
    {
        var dir = Path.GetDirectoryName(path);
        if (dir is not null) Ui(() => Launch(new Uri(dir).AbsoluteUri));
    }

    private static void Launch(string uri)
    {
        try
        {
            Gio.AppInfoHelper.LaunchDefaultForUri(uri, null);
        }
        catch (Exception ex)
        {
            Log.Error("Impossibile aprire " + uri, ex);
        }
    }

    // Le risposte dello schema kreader:// non finiscono nella cache su disco di WebKit: basta la cache delle copertine.
    public Task ClearWebCacheAsync() => Task.CompletedTask;

    // Durante la lettura lo schermo non si spegne e il PC non va in sospensione.
    public void SetKeepAwake(bool on) => Ui(() =>
    {
        if (on && _inhibitCookie == 0)
        {
            _inhibitCookie = _application.Inhibit(_window, Gtk.ApplicationInhibitFlags.Idle | Gtk.ApplicationInhibitFlags.Suspend, "Lettura in corso");
        }
        else if (!on && _inhibitCookie != 0)
        {
            _application.Uninhibit(_inhibitCookie);
            _inhibitCookie = 0;
        }
    });

    public void RequestClose() => Ui(() => _window.Close());

    public void Quit() => Ui(() =>
    {
        _allowClose = true;
        _window.Close();
    });

    public Task CaptureAsync(string path) => UiAsync(() =>
    {
        var width = _web.GetWidth();
        var height = _web.GetHeight();
        var paintable = Gtk.WidgetPaintable.New(_web);
        var snapshot = Gtk.Snapshot.New();
        paintable.Snapshot(snapshot, width, height);
        var node = snapshot.FreeToNode() ?? throw new InvalidOperationException("Niente da catturare.");
        var texture = _window.GetRenderer()!.RenderTexture(node, null);
        if (!texture.SaveToPng(path)) throw new IOException("Salvataggio della cattura non riuscito.");
        return true;
    });

    public Task ResizeAsync(double width, double height) => UiAsync(() =>
    {
        if (_window.IsMaximized()) _window.Unmaximize();
        _window.SetDefaultSize((int)width, (int)height);
        return true;
    });

    // ------------------------------------------------------------------ Finestra

    private bool OnCloseRequest(Gtk.Window sender, EventArgs e)
    {
        if (!_allowClose)
        {
            // Lascia all'interfaccia il tempo di salvare l'avanzamento di lettura.
            _allowClose = true;
            PostEvent("app-closing", new { });
            GLib.Functions.TimeoutAdd(0, 1500, () =>
            {
                _window.Close();
                return false;
            });
            return true;
        }
        SavePlacement();
        SetKeepAwake(false);
        _app.Shutdown();
        return false;
    }

    private void RestorePlacement()
    {
        var p = _app.Settings.Data.Window;
        if (p is null || p.Width < 400 || p.Height < 300)
        {
            _window.SetDefaultSize(1280, 820);
            return;
        }
        _window.SetDefaultSize((int)p.Width, (int)p.Height);
        if (p.Maximized) _window.Maximize();
    }

    private void SavePlacement()
    {
        _window.GetDefaultSize(out var width, out var height);
        if (width < 400 || height < 300) return;
        _app.Settings.Data.Window = new WindowPlacement
        {
            Width = width,
            Height = height,
            Maximized = _window.IsMaximized(),
        };
        _app.Settings.Save();
    }

    // ------------------------------------------------------------------ Thread dell'interfaccia

    private static void Ui(Action action) => GLib.Functions.IdleAdd(0, () =>
    {
        try
        {
            action();
        }
        catch (Exception ex)
        {
            Log.Error("Errore nell'interfaccia", ex);
        }
        return false;
    });

    private static Task<T> UiAsync<T>(Func<T> func)
    {
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        GLib.Functions.IdleAdd(0, () =>
        {
            try
            {
                tcs.SetResult(func());
            }
            catch (Exception ex)
            {
                tcs.SetException(ex);
            }
            return false;
        });
        return tcs.Task;
    }
}
