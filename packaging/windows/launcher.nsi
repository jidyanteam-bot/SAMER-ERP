; "SAMER ERP.exe": runs launcher.mjs without a console window
Unicode true
Name "SAMER ERP"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
SilentInstall silent
VIProductVersion "0.8.1.0"
VIAddVersionKey ProductName "SAMER ERP"
VIAddVersionKey FileDescription "SAMER ERP"
VIAddVersionKey FileVersion "0.8.1"
VIAddVersionKey LegalCopyright "Apache-2.0"
Section
  SetOutPath "$EXEDIR"
  nsExec::Exec '"$EXEDIR\node\node.exe" "$EXEDIR\launcher.mjs"'
  Pop $0
SectionEnd
