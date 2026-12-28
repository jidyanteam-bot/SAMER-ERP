; "SAM ERP.exe": runs launcher.mjs without a console window
Unicode true
Name "SAM ERP"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
SilentInstall silent
VIProductVersion "0.7.0.0"
VIAddVersionKey ProductName "SAM ERP"
VIAddVersionKey FileDescription "SAM ERP"
VIAddVersionKey FileVersion "0.7.0"
VIAddVersionKey LegalCopyright "Apache-2.0"
Section
  SetOutPath "$EXEDIR"
  nsExec::Exec '"$EXEDIR\node\node.exe" "$EXEDIR\launcher.mjs"'
  Pop $0
SectionEnd
