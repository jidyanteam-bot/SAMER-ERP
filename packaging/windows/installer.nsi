Unicode true
!include MUI2.nsh
!include x64.nsh
Name "SS ERP"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\SS ERP"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SS ERP"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_RUN "$WINDIR\explorer.exe"
!define MUI_FINISHPAGE_RUN_PARAMETERS "$\"$INSTDIR\SS ERP.exe$\"" ; through explorer so that it does not run as administrator
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Arabic"
!insertmacro MUI_LANGUAGE "English"
VIProductVersion "0.2.0.0"
VIAddVersionKey ProductName "SS ERP"
VIAddVersionKey FileDescription "SS ERP Setup"
VIAddVersionKey FileVersion "0.2.0"
VIAddVersionKey LegalCopyright "Apache-2.0"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "SS ERP: Windows 64-bit required / يتطلب ويندوز 64 بت" /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext all
FunctionEnd
Function un.onInit
  SetShellVarContext all
FunctionEnd

Section "SS ERP"
  SectionIn RO
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\lan.enabled"
  SetOutPath "$INSTDIR"
  File /r "${SRC}\*.*"
  InitPluginsDir
  File "/oname=$PLUGINSDIR\vc_redist.exe" "${VC}"
  ExecWait '"$PLUGINSDIR\vc_redist.exe" /install /quiet /norestart' $0
  DetailPrint "Visual C++ runtime: $0"
  ; company data is shared by the Windows users of this computer
  CreateDirectory "$APPDATA\SS ERP"
  nsExec::Exec 'icacls "$APPDATA\SS ERP" /grant *S-1-5-32-545:(OI)(CI)M'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="SS ERP"'
  Pop $0
  CreateShortcut "$SMPROGRAMS\SS ERP.lnk" "$INSTDIR\SS ERP.exe"
  CreateShortcut "$DESKTOP\SS ERP.lnk" "$INSTDIR\SS ERP.exe"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${KEY}" DisplayName "SS ERP"
  WriteRegStr HKLM "${KEY}" DisplayVersion "0.2.0"
  WriteRegStr HKLM "${KEY}" DisplayIcon "$INSTDIR\SS ERP.exe"
  WriteRegStr HKLM "${KEY}" UninstallString '"$INSTDIR\uninstall.exe"'
SectionEnd
Section /o "السماح للجوال وأجهزة الشبكة (Phones / LAN)" LAN
  FileOpen $0 "$INSTDIR\lan.enabled" w
  FileClose $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="SS ERP" dir=in action=allow protocol=TCP localport=3939 profile=private,domain remoteip=localsubnet'
  Pop $0
SectionEnd
Section "Uninstall"
  ; $APPDATA\SS ERP (the company's data) is kept on purpose
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\node"
  RMDir /r "$INSTDIR\pgsql"
  Delete "$INSTDIR\launcher.mjs"
  Delete "$INSTDIR\lan.enabled"
  Delete "$INSTDIR\SS ERP.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\SS ERP.lnk"
  Delete "$DESKTOP\SS ERP.lnk"
  nsExec::Exec 'netsh advfirewall firewall delete rule name="SS ERP"'
  Pop $0
  DeleteRegKey HKLM "${KEY}"
SectionEnd
