; Windows installer for AyMusic (Inno Setup 6.3 or later).
; Build the unpacked app first:  npx electron-builder -w dir --x64 --arm64
; Then:  ISCC /DArch=x64 /DMyAppVersion=1.2.3 build\installer.iss
; /DSigned turns on the signed uninstaller (used by CI when SignPath is set up).

#define MyAppName "AyMusic"
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#define MyAppPublisher "Aketsuky"
#define MyAppURL "http://aketsuky.com/"
#define MyAppExeName "aymusic.exe"

#ifndef Arch
  #define Arch "x64"
#endif
#if Arch == "arm64"
  #define Unpacked "win-arm64-unpacked"
  #define AllowedArch "arm64"
#else
  #define Unpacked "win-unpacked"
  #define AllowedArch "x64compatible"
#endif

[Setup]
; NOTE: The value of AppId uniquely identifies this application. Do not use the same AppId value in installers for other applications.
AppId={{EEDA66C6-CEBB-4350-A303-61BF72C893CE}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={autopf}\{#MyAppName}
DisableProgramGroupPage=yes
; Remove the following line to run in administrative install mode (install for all users.)
PrivilegesRequired=lowest
ArchitecturesAllowed={#AllowedArch}
ArchitecturesInstallIn64BitMode={#AllowedArch}
; Relative paths start from this file's folder
OutputDir=..\dist
OutputBaseFilename=AyMusicInstall-{#Arch}
SetupIconFile=..\res\favicon.ico
Compression=lzma
SolidCompression=yes
WizardStyle=modern
#ifdef Signed
SignedUninstaller=yes
SignedUninstallerDir=..\dist\uninst-{#Arch}
#endif

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
AddTask = Additional tasks

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AddTask}"; Flags: checkedonce

[Files]
Source: "..\dist\{#Unpacked}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall
