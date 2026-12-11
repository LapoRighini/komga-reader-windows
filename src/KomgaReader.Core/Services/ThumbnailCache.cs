using System.Security.Cryptography;
using System.Text;

namespace KomgaReader.Services;

/// <summary>Cache su disco delle copertine e delle miniature, per avere griglie istantanee.</summary>
public sealed class ThumbnailCache
{
    private static readonly TimeSpan VersionedTtl = TimeSpan.FromDays(60);
    private static readonly TimeSpan DefaultTtl = TimeSpan.FromDays(3);
    private readonly string _root = Path.Combine(Paths.CacheDir, "thumbs");

    private string FileFor(string profileId, string pathAndQuery)
    {
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(pathAndQuery)))[..40];
        return Path.Combine(_root, profileId, hash[..2], hash + ".bin");
    }

    public async Task<(byte[] Data, string ContentType)?> TryGetAsync(string profileId, string pathAndQuery)
    {
        try
        {
            var file = FileFor(profileId, pathAndQuery);
            var info = new FileInfo(file);
            if (!info.Exists) return null;
            var ttl = pathAndQuery.Contains("v=") ? VersionedTtl : DefaultTtl;
            if (DateTime.UtcNow - info.LastWriteTimeUtc > ttl) return null;
            var raw = await File.ReadAllBytesAsync(file);
            int len = raw[0];
            var type = Encoding.ASCII.GetString(raw, 1, len);
            return (raw[(1 + len)..], type);
        }
        catch
        {
            return null;
        }
    }

    public async Task PutAsync(string profileId, string pathAndQuery, string contentType, byte[] data)
    {
        try
        {
            var file = FileFor(profileId, pathAndQuery);
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            var typeBytes = Encoding.ASCII.GetBytes(contentType.Length > 200 ? contentType[..200] : contentType);
            var tmp = file + "." + Guid.NewGuid().ToString("N")[..6] + ".tmp";
            await using (var fs = File.Create(tmp))
            {
                fs.WriteByte((byte)typeBytes.Length);
                await fs.WriteAsync(typeBytes);
                await fs.WriteAsync(data);
            }
            File.Move(tmp, file, overwrite: true);
        }
        catch (Exception ex)
        {
            Log.Error("Scrittura cache miniature fallita", ex);
        }
    }

    public long SizeBytes()
    {
        try
        {
            return Directory.Exists(_root)
                ? new DirectoryInfo(_root).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length)
                : 0;
        }
        catch
        {
            return 0;
        }
    }

    public long Clear()
    {
        var size = SizeBytes();
        try
        {
            if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true);
        }
        catch (Exception ex)
        {
            Log.Error("Pulizia cache fallita", ex);
        }
        return size;
    }

    /// <summary>Mantiene la cache sotto il limite eliminando i file meno recenti.</summary>
    public void Trim(long maxBytes = 600L * 1024 * 1024)
    {
        try
        {
            if (!Directory.Exists(_root)) return;
            var files = new DirectoryInfo(_root).EnumerateFiles("*", SearchOption.AllDirectories)
                .OrderByDescending(f => f.LastWriteTimeUtc).ToList();
            long total = 0;
            foreach (var f in files)
            {
                total += f.Length;
                if (total > maxBytes) f.Delete();
            }
        }
        catch (Exception ex)
        {
            Log.Error("Riduzione cache fallita", ex);
        }
    }
}
