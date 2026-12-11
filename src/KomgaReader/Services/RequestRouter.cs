using System.Text;
using Microsoft.Web.WebView2.Core;

namespace KomgaReader.Services;

/// <summary>
/// Collega WebView2 al proxy comune: tutte le richieste della pagina sull'origine virtuale https://reader.invalid
/// (interfaccia, /api/* verso Komga, /komf/api/* verso Komf) passano da <see cref="Proxy"/>.
/// </summary>
public sealed class RequestRouter
{
    public const string Host = "reader.invalid";
    public const string Origin = "https://" + Host;

    private readonly Proxy _proxy;
    private CoreWebView2Environment? _env;

    public RequestRouter(Proxy proxy)
    {
        _proxy = proxy;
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
            var method = e.Request.Method;
            // Il corpo e le intestazioni vanno letti subito, prima di qualsiasi await sul thread dell'interfaccia.
            byte[]? body = null;
            if (!method.Equals("GET", StringComparison.OrdinalIgnoreCase) && !method.Equals("HEAD", StringComparison.OrdinalIgnoreCase)
                && e.Request.Content is not null)
            {
                using var ms = new MemoryStream();
                e.Request.Content.CopyTo(ms);
                body = ms.ToArray();
            }
            var headers = e.Request.Headers.Select(h => new KeyValuePair<string, string>(h.Key, h.Value)).ToList();

            var r = await _proxy.HandleAsync(method, uri.PathAndQuery, headers, body);
            var head = new StringBuilder();
            foreach (var h in r.Headers) head.Append(h.Key).Append(": ").Append(h.Value).Append("\r\n");
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(r.Body), r.Status, r.Reason, head.ToString().TrimEnd());
        }
        catch (Exception ex)
        {
            Log.Error("Errore nella richiesta " + e.Request.Uri, ex);
            e.Response = _env!.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes("{\"error\":\"proxy\"}")), 502, "Bad Gateway",
                "Content-Type: application/json; charset=utf-8\r\nCache-Control: no-store");
        }
        finally
        {
            deferral.Complete();
        }
    }
}
