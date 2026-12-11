using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace KomgaReader.Services;

public sealed class ServerProfile
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string Name { get; set; } = "";
    public string Url { get; set; } = "";
    /// <summary>"basic" (email + password) oppure "apikey".</summary>
    public string AuthType { get; set; } = "basic";
    public string? Username { get; set; }
    /// <summary>Password o API key protetta (Windows: DPAPI; Linux: portachiavi di sistema). Vedi <see cref="Secrets"/>.</summary>
    public string? Secret { get; set; }
    public bool Insecure { get; set; }
    public DateTime? LastUsed { get; set; }
    /// <summary>Indirizzo di Komf (metadati automatici) collegato a questo server, se c'è.</summary>
    public string? KomfUrl { get; set; }
}

public sealed class WindowPlacement
{
    public double Left { get; set; }
    public double Top { get; set; }
    public double Width { get; set; }
    public double Height { get; set; }
    public bool Maximized { get; set; }
}

public sealed class AppSettings
{
    public List<ServerProfile> Profiles { get; set; } = new();
    public string? ActiveProfileId { get; set; }
    /// <summary>Preferenze dell'interfaccia, gestite interamente dal lato web.</summary>
    public JsonObject? Ui { get; set; }
    public WindowPlacement? Window { get; set; }
}

public sealed class SettingsStore
{
    public static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
    };

    private readonly string _file = Path.Combine(Paths.AppDataDir, "settings.json");

    public AppSettings Data { get; private set; } = new();

    public void Load()
    {
        try
        {
            if (File.Exists(_file))
            {
                Data = JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(_file), JsonOptions) ?? new AppSettings();
            }
        }
        catch (Exception ex)
        {
            Log.Error("Impossibile leggere le impostazioni, uso i valori predefiniti", ex);
            Data = new AppSettings();
        }
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Paths.AppDataDir);
            var tmp = _file + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(Data, JsonOptions));
            File.Move(tmp, _file, overwrite: true);
        }
        catch (Exception ex)
        {
            Log.Error("Impossibile salvare le impostazioni", ex);
        }
    }

    public ServerProfile? Find(string? id) => id is null ? null : Data.Profiles.FirstOrDefault(p => p.Id == id);
}
