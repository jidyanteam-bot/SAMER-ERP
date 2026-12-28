Unicode true
!include MUI2.nsh
!include x64.nsh
!include FileFunc.nsh
Name "SAM ERP"
Var DATA
Var OLD
!define OLDKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SS ERP"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\SAM ERP"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SAM ERP"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDE}"
!define MUI_FINISHPAGE_RUN "$WINDIR\explorer.exe"
!define MUI_FINISHPAGE_RUN_PARAMETERS "$\"$INSTDIR\SAM ERP.exe$\"" ; through explorer so that it does not run as administrator
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Arabic"
!insertmacro MUI_LANGUAGE "English"
LangString LAN ${LANG_ARABIC} "السماح للجوال وأجهزة الشبكة"
LangString LAN ${LANG_ENGLISH} "Allow phones and computers on the network"
VIProductVersion "0.7.0.0"
VIAddVersionKey ProductName "SAM ERP"
VIAddVersionKey FileDescription "SAM ERP Setup"
VIAddVersionKey FileVersion "0.7.0"
VIAddVersionKey LegalCopyright "Apache-2.0"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "SAM ERP: Windows 64-bit required / يتطلب ويندوز 64 بت" /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext all
  ; before 0.4.1 the product was called SS ERP: its data folder stays where it is
  StrCpy $DATA "$APPDATA\SAM ERP"
  ${If} ${FileExists} "$APPDATA\SS ERP\*.*"
    StrCpy $DATA "$APPDATA\SS ERP"
  ${EndIf}
FunctionEnd
Function un.onInit
  SetShellVarContext all
FunctionEnd

Section "SAM ERP"
  SectionIn RO
  ; replace a program installed under the old name; its uninstaller keeps the data
  ReadRegStr $OLD HKLM "${OLDKEY}" DisplayIcon
  ${If} $OLD != ""
    ${GetParent} "$OLD" $OLD
    ${If} ${FileExists} "$OLD\node\node.exe"
      open:
      ClearErrors
      FileOpen $0 "$OLD\node\node.exe" a
      ${If} ${Errors}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "أغلق نافذة SS ERP أولاً ثم أعد المحاولة.$\nClose the SS ERP window, then retry." /SD IDCANCEL IDRETRY open
        Abort
      ${EndIf}
      FileClose $0
    ${EndIf}
    ${If} ${FileExists} "$OLD\uninstall.exe"
      ExecWait '"$OLD\uninstall.exe" /S _?=$OLD'
      Delete "$OLD\uninstall.exe"
      RMDir "$OLD"
    ${EndIf}
  ${EndIf}
  RMDir /r "$INSTDIR\app"
  Delete "$INSTDIR\lan.enabled"
  SetOutPath "$INSTDIR"
  File /r "${SRC}\*.*"
  InitPluginsDir
  File "/oname=$PLUGINSDIR\vc_redist.exe" "${VC}"
  ExecWait '"$PLUGINSDIR\vc_redist.exe" /install /quiet /norestart' $0
  DetailPrint "Visual C++ runtime: $0"
  ; company data is shared by the Windows users of this computer
  CreateDirectory "$DATA"
  nsExec::Exec 'icacls "$DATA" /grant *S-1-5-32-545:(OI)(CI)M'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="SAM ERP"'
  Pop $0
  CreateShortcut "$SMPROGRAMS\SAM ERP.lnk" "$INSTDIR\SAM ERP.exe"
  CreateShortcut "$DESKTOP\SAM ERP.lnk" "$INSTDIR\SAM ERP.exe"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${KEY}" DisplayName "SAM ERP"
  WriteRegStr HKLM "${KEY}" DisplayVersion "0.7.0"
  WriteRegStr HKLM "${KEY}" DisplayIcon "$INSTDIR\SAM ERP.exe"
  WriteRegStr HKLM "${KEY}" UninstallString '"$INSTDIR\uninstall.exe"'
SectionEnd
Section /o "$(LAN)" SecLan
  FileOpen $0 "$INSTDIR\lan.enabled" w
  FileClose $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="SAM ERP" dir=in action=allow protocol=TCP localport=3939 profile=private,domain remoteip=localsubnet'
  Pop $0
SectionEnd
Section "Uninstall"
  ; the company's data in $APPDATA is kept on purpose
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\node"
  RMDir /r "$INSTDIR\pgsql"
  RMDir /r "$INSTDIR\phone"
  Delete "$INSTDIR\launcher.mjs"
  Delete "$INSTDIR\lan.enabled"
  Delete "$INSTDIR\SAM ERP.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\SAM ERP.lnk"
  Delete "$DESKTOP\SAM ERP.lnk"
  nsExec::Exec 'netsh advfirewall firewall delete rule name="SAM ERP"'
  Pop $0
  DeleteRegKey HKLM "${KEY}"
SectionEnd
