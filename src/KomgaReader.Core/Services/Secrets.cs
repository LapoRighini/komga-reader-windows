using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;

namespace KomgaReader.Services;

/// <summary>
/// Protezione delle password e API key salvate.
/// Windows: DPAPI (legata all'utente Windows). Linux: portachiavi di sistema (Secret Service, cioè GNOME Keyring
/// o KWallet) tramite secret-tool; se non c'è, cifratura AES-GCM con una chiave casuale salvata in un file
/// leggibile solo dall'utente (~/.local/share/komga-reader/secret.key).
/// Nelle impostazioni resta: il testo cifrato (DPAPI, "aes:…") oppure un riferimento al portachiavi ("keyring:…").
/// </summary>
public static class Secrets
{
    private const string KeyringPrefix = "keyring:";
    private const string AesPrefix = "aes:";

    public static string Protect(string plain)
    {
        if (OperatingSystem.IsWindows()) return Dpapi.Protect(plain);
        var id = Guid.NewGuid().ToString("N");
        if (SecretTool.Store(id, plain)) return KeyringPrefix + id;
        return AesPrefix + KeyFile.Encrypt(plain);
    }

    public static string? Unprotect(string? stored)
    {
        if (string.IsNullOrEmpty(stored)) return null;
        if (stored.StartsWith(KeyringPrefix, StringComparison.Ordinal)) return SecretTool.Lookup(stored[KeyringPrefix.Length..]);
        if (stored.StartsWith(AesPrefix, StringComparison.Ordinal)) return KeyFile.Decrypt(stored[AesPrefix.Length..]);
        return OperatingSystem.IsWindows() ? Dpapi.Unprotect(stored) : null;
    }

    /// <summary>Cancella dal portachiavi la credenziale non più usata.</summary>
    public static void Forget(string? stored)
    {
        if (stored is not null && stored.StartsWith(KeyringPrefix, StringComparison.Ordinal)) SecretTool.Clear(stored[KeyringPrefix.Length..]);
    }

    /// <summary>secret-tool (pacchetto libsecret-tools su Debian, libsecret su Arch).</summary>
    private static class SecretTool
    {
        private const string App = "komga-reader";

        public static bool Store(string id, string secret) =>
            Run(["store", "--label=Komga Reader", "application", App, "secret", id], secret, out _) == 0;

        public static string? Lookup(string id)
        {
            var code = Run(["lookup", "application", App, "secret", id], null, out var output);
            if (code != 0) Log.Error("Credenziale non trovata nel portachiavi (secret-tool " + code + ")");
            return code == 0 ? output : null;
        }

        public static void Clear(string id) => Run(["clear", "application", App, "secret", id], null, out _);

        private static int Run(string[] args, string? input, out string output)
        {
            output = "";
            try
            {
                var psi = new ProcessStartInfo("secret-tool")
                {
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                };
                foreach (var a in args) psi.ArgumentList.Add(a);
                using var p = Process.Start(psi);
                if (p is null) return -1;
                if (input is not null) p.StandardInput.Write(input);
                p.StandardInput.Close();
                var stdout = p.StandardOutput.ReadToEndAsync();
                _ = p.StandardError.ReadToEndAsync();
                if (!p.WaitForExit(20000))
                {
                    try { p.Kill(); } catch { /* già chiuso */ }
                    return -1;
                }
                output = stdout.Result;
                return p.ExitCode;
            }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
            {
                return -1;   // secret-tool non installato
            }
        }
    }

    /// <summary>Ripiego senza portachiavi: AES-GCM con chiave casuale in un file accessibile solo all'utente.</summary>
    private static class KeyFile
    {
        private static string FilePath => Path.Combine(Paths.LocalDataDir, "secret.key");

        private static byte[] Key()
        {
            if (File.Exists(FilePath))
            {
                var existing = File.ReadAllBytes(FilePath);
                if (existing.Length == 32) return existing;
            }
            Directory.CreateDirectory(Paths.LocalDataDir);
            var key = RandomNumberGenerator.GetBytes(32);
            var opts = new FileStreamOptions { Mode = FileMode.Create, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) opts.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var fs = new FileStream(FilePath, opts)) fs.Write(key);
            return key;
        }

        public static string Encrypt(string plain)
        {
            var nonce = RandomNumberGenerator.GetBytes(12);
            var data = Encoding.UTF8.GetBytes(plain);
            var cipher = new byte[data.Length];
            var tag = new byte[16];
            using (var aes = new AesGcm(Key(), 16)) aes.Encrypt(nonce, data, cipher, tag);
            return Convert.ToBase64String([.. nonce, .. tag, .. cipher]);
        }

        public static string? Decrypt(string b64)
        {
            try
            {
                var raw = Convert.FromBase64String(b64);
                var plain = new byte[raw.Length - 28];
                using (var aes = new AesGcm(Key(), 16)) aes.Decrypt(raw[..12], raw[28..], raw[12..28], plain);
                return Encoding.UTF8.GetString(plain);
            }
            catch (Exception ex)
            {
                Log.Error("Impossibile decifrare le credenziali salvate", ex);
                return null;
            }
        }
    }
}

/// <summary>Cifratura delle credenziali con DPAPI di Windows (ambito utente corrente).</summary>
[SupportedOSPlatform("windows")]
internal static class Dpapi
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("KomgaReader.v1");

    public static string Protect(string plain)
    {
        var data = Encoding.UTF8.GetBytes(plain);
        return Convert.ToBase64String(Transform(data, protect: true));
    }

    public static string? Unprotect(string? protectedBase64)
    {
        if (string.IsNullOrEmpty(protectedBase64)) return null;
        try
        {
            var data = Convert.FromBase64String(protectedBase64);
            return Encoding.UTF8.GetString(Transform(data, protect: false));
        }
        catch (Exception ex)
        {
            Log.Error("Impossibile decifrare le credenziali salvate", ex);
            return null;
        }
    }

    private static byte[] Transform(byte[] input, bool protect)
    {
        var inBlob = new DataBlob();
        var entropyBlob = new DataBlob();
        var outBlob = new DataBlob();
        var inHandle = GCHandle.Alloc(input, GCHandleType.Pinned);
        var entHandle = GCHandle.Alloc(Entropy, GCHandleType.Pinned);
        try
        {
            inBlob.cbData = input.Length;
            inBlob.pbData = inHandle.AddrOfPinnedObject();
            entropyBlob.cbData = Entropy.Length;
            entropyBlob.pbData = entHandle.AddrOfPinnedObject();
            const int CRYPTPROTECT_UI_FORBIDDEN = 0x1;
            var ok = protect
                ? CryptProtectData(ref inBlob, "KomgaReader", ref entropyBlob, IntPtr.Zero, IntPtr.Zero, CRYPTPROTECT_UI_FORBIDDEN, ref outBlob)
                : CryptUnprotectData(ref inBlob, IntPtr.Zero, ref entropyBlob, IntPtr.Zero, IntPtr.Zero, CRYPTPROTECT_UI_FORBIDDEN, ref outBlob);
            if (!ok) throw new InvalidOperationException("DPAPI error " + Marshal.GetLastWin32Error());
            var result = new byte[outBlob.cbData];
            Marshal.Copy(outBlob.pbData, result, 0, outBlob.cbData);
            return result;
        }
        finally
        {
            inHandle.Free();
            entHandle.Free();
            if (outBlob.pbData != IntPtr.Zero) LocalFree(outBlob.pbData);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int cbData;
        public IntPtr pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptProtectData(ref DataBlob pDataIn, string? szDataDescr, ref DataBlob pOptionalEntropy,
        IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags, ref DataBlob pDataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptUnprotectData(ref DataBlob pDataIn, IntPtr ppszDataDescr, ref DataBlob pOptionalEntropy,
        IntPtr pvReserved, IntPtr pPromptStruct, int dwFlags, ref DataBlob pDataOut);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);
}
