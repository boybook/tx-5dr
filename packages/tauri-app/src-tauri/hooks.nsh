!macro NSIS_HOOK_PREINSTALL
  ; Gracefully stop any running TX-5DR shell before replacing files during upgrade.
  DetailPrint "Preparing TX-5DR installation..."
  nsExec::ExecToLog 'taskkill /F /IM tx5dr-app.exe /T'
  nsExec::ExecToLog 'taskkill /F /IM TX-5DR.exe /T'
  Sleep 500
!macroend
