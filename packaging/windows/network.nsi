; "network.exe": started from the program when the user allows phones and other computers on the network. Windows asks for permission first.
Unicode true
Name "SAMER ERP"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel admin
SilentInstall silent
VIProductVersion "0.8.8.0"
VIAddVersionKey ProductName "SAMER ERP"
VIAddVersionKey FileDescription "SAMER ERP: allow phones and computers on the local network"
VIAddVersionKey FileVersion "0.8.8"
VIAddVersionKey LegalCopyright "Apache-2.0"
Section
  nsExec::Exec 'netsh advfirewall firewall delete rule name="SAMER ERP"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="SAMER ERP" dir=in action=allow protocol=TCP localport=3939 profile=private,domain remoteip=localsubnet'
  Pop $0
  FileOpen $0 "$EXEDIR\lan.enabled" w
  FileClose $0
SectionEnd
