; Installer di Komga Reader per Windows (Inno Setup 6.7 o successivo).
; Si compila con tools\build-setup.ps1, che passa la versione e l'exe da installare:
;   ISCC /DAppVersion=1.5.0 /DSourceExe=C:\...\KomgaReader.exe /OC:\...\dist KomgaReader.iss
;
; Installa per l'utente corrente, senza permessi di amministratore, in %LOCALAPPDATA%\Programs\Komga Reader:
; così l'app può aggiornarsi da sola. Il file "package-kind" (contenuto "setup") dice all'app di aggiornarsi
; scaricando e avviando il nuovo KomgaReader-Setup.exe, con questi parametri:
;   /SILENT /SUPPRESSMSGBOXES /NORESTART /WAITPID=<pid dell'app> /RELAUNCH=1
; /WAITPID fa attendere la chiusura dell'app; /RELAUNCH=1 la riapre a installazione finita.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceExe
  #define SourceExe "..\..\dist\KomgaReader.exe"
#endif
#define Repo "https://github.com/Solaire97/komga-reader-windows"

[Setup]
AppId={{0B6BDCEB-DB0F-422D-8326-FBD1FC6C002E}
AppName=Komga Reader
AppVersion={#AppVersion}
AppVerName=Komga Reader {#AppVersion}
AppPublisher=Komga Reader
AppPublisherURL={#Repo}
AppSupportURL={#Repo}/issues
AppUpdatesURL={#Repo}/releases
VersionInfoVersion={#AppVersion}
VersionInfoProductName=Komga Reader
VersionInfoDescription=Komga Reader Setup
DefaultDirName={autopf}\Komga Reader
DisableDirPage=auto
DisableProgramGroupPage=yes
DisableWelcomePage=no
DisableReadyPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputBaseFilename=KomgaReader-Setup
SetupIconFile=..\..\src\KomgaReader\Assets\app.ico
UninstallDisplayIcon={app}\KomgaReader.exe
UninstallDisplayName=Komga Reader
WizardStyle=modern dynamic windows11
WizardImageFile=wizard-large-100.png,wizard-large-125.png,wizard-large-150.png,wizard-large-200.png
WizardSmallImageFile=wizard-small-100.png,wizard-small-125.png,wizard-small-150.png,wizard-small-200.png
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
ShowLanguageDialog=no

[Languages]
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
it.WebView2Missing=Komga Reader usa Microsoft Edge WebView2 Runtime, che non risulta installato su questo PC.%n%nVuoi aprire la pagina di Microsoft da cui scaricarlo?
en.WebView2Missing=Komga Reader needs the Microsoft Edge WebView2 Runtime, which does not seem to be installed on this PC.%n%nOpen the Microsoft page to download it?
it.RemoveData=Vuoi eliminare anche le impostazioni, i server salvati (con le credenziali) e la cache delle copertine?%n%nRispondi No se pensi di reinstallare Komga Reader.
en.RemoveData=Also delete the settings, the saved servers (with their credentials) and the cover cache?%n%nAnswer No if you plan to install Komga Reader again.

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; DestName: "KomgaReader.exe"; Flags: ignoreversion
Source: "package-kind"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Komga Reader"; Filename: "{app}\KomgaReader.exe"
; Negli aggiornamenti automatici (silenziosi) non ricrea l'icona sul desktop se l'utente l'ha tolta.
Name: "{autodesktop}\Komga Reader"; Filename: "{app}\KomgaReader.exe"; Tasks: desktopicon; Check: not WizardSilent

[Run]
Filename: "{app}\KomgaReader.exe"; Description: "{cm:LaunchProgram,Komga Reader}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\KomgaReader.exe"; Flags: nowait; Check: Relaunch

[Code]
const
  SYNCHRONIZE = $00100000;
  WebView2Key = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function OpenProcess(dwDesiredAccess: Longword; bInheritHandle: Bool; dwProcessId: Longword): Longword;
external 'OpenProcess@kernel32.dll stdcall';
function WaitForSingleObject(hHandle: Longword; dwMilliseconds: Longword): Longword;
external 'WaitForSingleObject@kernel32.dll stdcall';
function CloseHandle(hObject: Longword): Bool;
external 'CloseHandle@kernel32.dll stdcall';

// Aggiornamento dall'app: aspetta che la versione in uso si chiuda (salva l'avanzamento di lettura e poi esce).
function InitializeSetup: Boolean;
var
  Pid, Handle: Longword;
begin
  Pid := StrToIntDef(ExpandConstant('{param:WAITPID|0}'), 0);
  if Pid > 0 then
  begin
    Handle := OpenProcess(SYNCHRONIZE, False, Pid);
    if Handle <> 0 then
    begin
      WaitForSingleObject(Handle, 30000);
      CloseHandle(Handle);
    end;
  end;
  Result := True;
end;

function Relaunch: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:RELAUNCH|0}') = '1');
end;

function HasVersion(RootKey: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(RootKey, WebView2Key, 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0');
end;

function WebView2Installed: Boolean;
begin
  Result := HasVersion(HKLM32) or HasVersion(HKLM64) or HasVersion(HKCU);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ErrorCode: Integer;
begin
  if (CurStep = ssPostInstall) and not WizardSilent and not WebView2Installed then
    if SuppressibleMsgBox(CustomMessage('WebView2Missing'), mbConfirmation, MB_YESNO, IDNO) = IDYES then
      ShellExecAsOriginalUser('open', 'https://developer.microsoft.com/microsoft-edge/webview2/', '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
end;

// Disinstallazione: i dati dell'utente restano, a meno che non chieda di eliminarli.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent then
    if MsgBox(CustomMessage('RemoveData'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
    begin
      DelTree(ExpandConstant('{userappdata}\KomgaReader'), True, True, True);
      DelTree(ExpandConstant('{localappdata}\KomgaReader'), True, True, True);
    end;
end;
