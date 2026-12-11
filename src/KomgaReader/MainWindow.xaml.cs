using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Interop;
using KomgaReader.Services;
using Microsoft.Web.WebView2.Core;

namespace KomgaReader;

public partial class MainWindow : Window, IHostPlatform
{
    private static readonly string Version =
        typeof(MainWindow).Assembly.GetName().Version?.ToString(3) ?? "1.0.0";

    private readonly AppController? _app;
    private readonly string? _devScript = Environment.GetEnvironmentVariable("KOMGA_DEVTEST");
    private readonly bool _devTools = Environment.GetEnvironmentVariable("KOMGA_DEVTOOLS") == "1";

    private RequestRouter? _router;
    private CoreWebView2? _core;
    private bool _fullscreen;
    private WindowState _prevState;
    private WindowStyle _prevStyle;
    private ResizeMode _prevResize;
    private bool _allowClose;
    private bool _devScriptRan;

    private bool DevMode => !string.IsNullOrEmpty(_devScript);

    public MainWindow()
    {
        InitializeComponent();
        _app = new AppController(this, DevMode);
        RestorePlacement();
        SourceInitialized += (_, _) => ApplyDarkTitleBar();
        Loaded += async (_, _) => await InitWebViewAsync();
        Closing += OnClosing;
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

            _router = new RequestRouter(_app!.Proxy);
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
            var result = await _app!.HandleAsync(method, args);
            Post(AppController.Reply(id, result));
        }
        catch (Exception ex)
        {
            if (ex is not ConnectException and not NeedPasswordException) Log.Error("Errore nel metodo " + method, ex);
            Post(AppController.ReplyError(id, ex));
        }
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

    [Flags]
    private enum ExecutionState : uint
    {
        SystemRequired = 0x00000001,
        DisplayRequired = 0x00000002,
        Continuous = 0x80000000,
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    private static extern ExecutionState SetThreadExecutionState(ExecutionState flags);

    // ------------------------------------------------------------------ IHostPlatform

    string IHostPlatform.Version => Version;

    bool IHostPlatform.IsFullscreen => _fullscreen;

    public void PostEvent(string name, object data) => Dispatcher.InvokeAsync(() => Post(AppController.Event(name, data)));

    Task<bool> IHostPlatform.SetFullscreenAsync(bool value) => Dispatcher.InvokeAsync(() =>
    {
        SetFullscreen(value);
        return _fullscreen;
    }).Task;

    Task IHostPlatform.SetTitleAsync(string title) => Dispatcher.InvokeAsync(() => Title = title).Task;

    Task<string?> IHostPlatform.ChooseDownloadPathAsync(string fileName) => Dispatcher.InvokeAsync(() =>
    {
        var dialog = new Microsoft.Win32.SaveFileDialog
        {
            FileName = fileName,
            InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) + "\\Downloads",
            Title = "Salva file",
        };
        var ext = Path.GetExtension(fileName);
        if (!string.IsNullOrEmpty(ext)) dialog.Filter = $"File {ext.TrimStart('.').ToUpperInvariant()}|*{ext}|Tutti i file|*.*";
        return dialog.ShowDialog(this) == true ? dialog.FileName : null;
    }).Task;

    void IHostPlatform.OpenExternal(string url) => OpenExternal(url);

    void IHostPlatform.ShowInFolder(string path) => Process.Start("explorer.exe", $"/select,\"{path}\"");

    Task IHostPlatform.ClearWebCacheAsync() => Dispatcher.InvokeAsync(async () =>
    {
        if (_core is not null) await _core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
    }).Task.Unwrap();

    // Durante la lettura lo schermo non si spegne e il PC non va in sospensione.
    void IHostPlatform.SetKeepAwake(bool on) => Dispatcher.InvokeAsync(() => SetThreadExecutionState(on
        ? ExecutionState.Continuous | ExecutionState.DisplayRequired | ExecutionState.SystemRequired
        : ExecutionState.Continuous));

    void IHostPlatform.RequestClose() => Dispatcher.BeginInvoke(Close);

    void IHostPlatform.Quit() => Dispatcher.BeginInvoke(() =>
    {
        _allowClose = true;
        Close();
    });

    Task IHostPlatform.CaptureAsync(string path) => Dispatcher.InvokeAsync(async () =>
    {
        await using var fs = File.Create(path);
        await _core!.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
    }).Task.Unwrap();

    Task IHostPlatform.ResizeAsync(double width, double height) => Dispatcher.InvokeAsync(() =>
    {
        WindowState = WindowState.Normal;
        Width = width;
        Height = height;
    }).Task;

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
        _app?.Shutdown();
    }

    private void RestorePlacement()
    {
        var p = _app!.Settings.Data.Window;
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
        _app!.Settings.Data.Window = new WindowPlacement
        {
            Left = b.Left,
            Top = b.Top,
            Width = b.Width,
            Height = b.Height,
            Maximized = WindowState == WindowState.Maximized,
        };
        _app.Settings.Save();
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
