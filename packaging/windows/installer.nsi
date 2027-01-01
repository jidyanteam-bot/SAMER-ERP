Unicode true
!include MUI2.nsh
!include x64.nsh
!include FileFunc.nsh
Name "SAMER ERP"
Var DATA
Var OLD
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\SAMER ERP"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SAMER ERP"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDE}"
!define MUI_FINISHPAGE_RUN "$WINDIR\explorer.exe"
!define MUI_FINISHPAGE_RUN_PARAMETERS "$\"$INSTDIR\SAMER ERP.exe$\"" ; through explorer so that it does not run as administrator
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
VIProductVersion "0.8.5.0"
VIAddVersionKey ProductName "SAMER ERP"
VIAddVersionKey FileDescription "SAMER ERP Setup"
VIAddVersionKey FileVersion "0.8.5"
VIAddVersionKey LegalCopyright "Apache-2.0"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "SAMER ERP: Windows 64-bit required / يتطلب ويندوز 64 بت" /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext all
  ; the product was called SS ERP before 0.4.1 and SAM ERP before 0.7.2: its data folder stays where it is
  StrCpy $DATA "$APPDATA\SAMER ERP"
  ${If} ${FileExists} "$APPDATA\SS ERP\*.*"
    StrCpy $DATA "$APPDATA\SS ERP"
  ${ElseIf} ${FileExists} "$APPDATA\SAM ERP\*.*"
    StrCpy $DATA "$APPDATA\SAM ERP"
  ${EndIf}
FunctionEnd
Function un.onInit
  SetShellVarContext all
FunctionEnd

; replaces a program installed under an old name; its uninstaller keeps the data
!macro REPLACE NAME ID
  ReadRegStr $OLD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}" DisplayIcon
  ${If} $OLD != ""
    ${GetParent} "$OLD" $OLD
    ${If} ${FileExists} "$OLD\node\node.exe"
      open${ID}:
      ClearErrors
      FileOpen $0 "$OLD\node\node.exe" a
      ${If} ${Errors}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "أغلق نافذة ${NAME} أولاً ثم أعد المحاولة.$\nClose the ${NAME} window, then retry." /SD IDCANCEL IDRETRY open${ID}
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
!macroend

Section "SAMER ERP"
  SectionIn RO
  !insertmacro REPLACE "SS ERP" 1
  !insertmacro REPLACE "SAM ERP" 2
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
  nsExec::Exec 'netsh advfirewall firewall delete rule name="SAMER ERP"'
  Pop $0
  CreateShortcut "$SMPROGRAMS\SAMER ERP.lnk" "$INSTDIR\SAMER ERP.exe"
  CreateShortcut "$DESKTOP\SAMER ERP.lnk" "$INSTDIR\SAMER ERP.exe"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${KEY}" DisplayName "SAMER ERP"
  WriteRegStr HKLM "${KEY}" DisplayVersion "0.8.5"
  WriteRegStr HKLM "${KEY}" DisplayIcon "$INSTDIR\SAMER ERP.exe"
  WriteRegStr HKLM "${KEY}" UninstallString '"$INSTDIR\uninstall.exe"'
SectionEnd
Section /o "$(LAN)" SecLan
  FileOpen $0 "$INSTDIR\lan.enabled" w
  FileClose $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="SAMER ERP" dir=in action=allow protocol=TCP localport=3939 profile=private,domain remoteip=localsubnet'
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
  Delete "$INSTDIR\SAMER ERP.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\SAMER ERP.lnk"
  Delete "$DESKTOP\SAMER ERP.lnk"
  nsExec::Exec 'netsh advfirewall firewall delete rule name="SAMER ERP"'
  Pop $0
  DeleteRegKey HKLM "${KEY}"
SectionEnd
