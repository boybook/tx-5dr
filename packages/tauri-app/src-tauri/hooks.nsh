; TX-5DR installer hooks for Tauri's NSIS template.
;
; Tauri includes this file near the top of installer.nsi, BEFORE its own
; defines (PRODUCTNAME, MAINBINARYNAME, ...) and helper includes (shell.nsh).
; Functions below are compiled right here, so they may only use NSIS built-ins,
; LogicLib and FileFunc plus the TX5DR_* defines of this file. Template defines
; and shell.nsh macros are used only inside the NSIS_HOOK_* macros, which the
; template expands later, inside its sections.
;
; What this file does, on Windows only:
;   1. Never install the program into the user data directory. Tauri's default
;      for `currentUser` is %LOCALAPPDATA%\TX-5DR, which is also where the
;      server keeps its data (desktop-supervisor appPaths.ts). We install into
;      %LOCALAPPDATA%\Programs\TX-5DR instead, the folder the Electron build
;      (<= 1.0.2) used.
;   2. Remove a previous Electron install (electron-builder NSIS) with its own
;      uninstaller, so it is not left next to the new app as a second entry in
;      "Apps & features" with its own shortcuts.
;   3. Remove the program files of an early 1.0.3 build that was installed into
;      the data directory, with that build's own uninstaller.
;   4. Point existing Start menu, desktop and taskbar shortcuts that targeted
;      an old binary at the new one, and recreate the ones the old uninstaller
;      removed, so the user never starts the old version or loses the entry.
;
; User data is never deleted here: the old uninstallers only delete the files
; they installed, they run with flags that keep app data, and the Electron
; uninstaller (which deletes its whole folder) only runs on a folder that has
; been checked not to be, or hold, a TX-5DR data directory.

!define TX5DR_DIR_NAME "TX-5DR"
; Default install folder, the same one the Electron build used.
!define TX5DR_PROGRAMS_SUBDIR "Programs\${TX5DR_DIR_NAME}"
; electron-builder registry GUID: UUID v5 of appId `com.tx5dr.app` in
; electron-builder's namespace 50e065bc-3134-11e6-9bab-38c9862bdaf3.
!define TX5DR_ELECTRON_GUID "8b403c64-d41e-57eb-86ac-40e682405c1c"
!define TX5DR_ELECTRON_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${TX5DR_ELECTRON_GUID}"
!define TX5DR_ELECTRON_INSTALL_KEY "Software\${TX5DR_ELECTRON_GUID}"
; The Electron build set `executableName: 'tx-5dr'`, which electron-builder
; also uses for the install folder and uninstaller names.
!define TX5DR_ELECTRON_DIR_NAME "tx-5dr"
!define TX5DR_ELECTRON_EXE "tx-5dr.exe"
!define TX5DR_ELECTRON_UNINSTALLER "Uninstall tx-5dr.exe"
; Main binary of the Tauri build (Cargo package name).
!define TX5DR_TAURI_EXE "tx5dr-app.exe"

; 1 when a previous install was removed or moved during this run.
Var TX5DR_Migrated
; 1 when a desktop shortcut existed before any old uninstaller ran.
Var TX5DR_HadDesktopLink
; Electron install folder and the registry root it was found in (HKCU/HKLM).
Var TX5DR_ElectronDir
Var TX5DR_ElectronRoot
; Electron binary path, used to retarget shortcuts; empty when none was found.
Var TX5DR_ElectronExe
Var TX5DR_Tmp
Var TX5DR_Tmp2
Var TX5DR_Index
Var TX5DR_ExitCode
Var TX5DR_Attempt
Var TX5DR_LinkMatch

; ---------------------------------------------------------------------------
; Install folder
; ---------------------------------------------------------------------------

; Moves $INSTDIR out of the TX-5DR data or config folder. Runs before the
; directory page (GUI and passive installs) so the page shows the real folder,
; and again before files are copied, for silent installs and for a folder the
; user picked on the page.
Function TX5DR_ResolveInstallDir
  ; Compare without a trailing backslash, but leave $INSTDIR itself alone.
  StrCpy $TX5DR_Tmp2 $INSTDIR
  StrCpy $TX5DR_Tmp $TX5DR_Tmp2 1 -1
  ${If} $TX5DR_Tmp == "\"
    StrCpy $TX5DR_Tmp2 $TX5DR_Tmp2 -1
  ${EndIf}

  ; LogicLib's == is case-insensitive, as Windows paths are.
  ${If} $TX5DR_Tmp2 == "$LOCALAPPDATA\${TX5DR_DIR_NAME}"
  ${OrIf} $TX5DR_Tmp2 == "$APPDATA\${TX5DR_DIR_NAME}"
    DetailPrint "Install folder $INSTDIR is the TX-5DR data folder, using $LOCALAPPDATA\${TX5DR_PROGRAMS_SUBDIR}"
    StrCpy $INSTDIR "$LOCALAPPDATA\${TX5DR_PROGRAMS_SUBDIR}"
  ${EndIf}
FunctionEnd

!ifdef MUI_CUSTOMFUNCTION_GUIINIT
  !error "hooks.nsh: MUI_CUSTOMFUNCTION_GUIINIT is already defined"
!endif
!define MUI_CUSTOMFUNCTION_GUIINIT TX5DR_OnGuiInit

; Called by MUI's .onGUIInit, after Tauri's .onInit picked $INSTDIR
; (default or previous install location) and before any page is shown.
Function TX5DR_OnGuiInit
  Call TX5DR_ResolveInstallDir
FunctionEnd

; ---------------------------------------------------------------------------
; Electron (<= 1.0.2) install
; ---------------------------------------------------------------------------

; Sets $TX5DR_ElectronRoot and $TX5DR_ElectronDir, both empty when there is
; no Electron install. Registry view: Tauri's SetContext already selected the
; 64-bit view on 64-bit Windows, the one electron-builder used for x64 builds.
Function TX5DR_FindElectronInstall
  StrCpy $TX5DR_ElectronRoot ""
  StrCpy $TX5DR_ElectronDir ""
  StrCpy $TX5DR_ElectronExe ""

  ReadRegStr $TX5DR_Tmp HKCU "${TX5DR_ELECTRON_UNINSTALL_KEY}" "UninstallString"
  ${If} $TX5DR_Tmp != ""
    StrCpy $TX5DR_ElectronRoot "HKCU"
    ReadRegStr $TX5DR_ElectronDir HKCU "${TX5DR_ELECTRON_INSTALL_KEY}" "InstallLocation"
  ${Else}
    ReadRegStr $TX5DR_Tmp HKLM "${TX5DR_ELECTRON_UNINSTALL_KEY}" "UninstallString"
    ${If} $TX5DR_Tmp != ""
      StrCpy $TX5DR_ElectronRoot "HKLM"
      ReadRegStr $TX5DR_ElectronDir HKLM "${TX5DR_ELECTRON_INSTALL_KEY}" "InstallLocation"
    ${EndIf}
  ${EndIf}

  ${If} $TX5DR_ElectronRoot == ""
    Return
  ${EndIf}

  ; InstallLocation is always written by electron-builder; fall back to the
  ; folder of the uninstaller in `"<dir>\Uninstall tx-5dr.exe" /currentuser`.
  ${If} $TX5DR_ElectronDir == ""
    StrCpy $TX5DR_Tmp2 $TX5DR_Tmp 1
    ${If} $TX5DR_Tmp2 == '"'
      StrCpy $TX5DR_Tmp $TX5DR_Tmp "" 1
      StrCpy $TX5DR_Index 0
      ${Do}
        StrCpy $TX5DR_Tmp2 $TX5DR_Tmp 1 $TX5DR_Index
        ${If} $TX5DR_Tmp2 == '"'
        ${OrIf} $TX5DR_Tmp2 == ""
          ${ExitDo}
        ${EndIf}
        IntOp $TX5DR_Index $TX5DR_Index + 1
      ${Loop}
      StrCpy $TX5DR_Tmp $TX5DR_Tmp $TX5DR_Index
      ${GetParent} $TX5DR_Tmp $TX5DR_ElectronDir
    ${EndIf}
  ${EndIf}

  StrCpy $TX5DR_Tmp $TX5DR_ElectronDir 1 -1
  ${If} $TX5DR_Tmp == "\"
    StrCpy $TX5DR_ElectronDir $TX5DR_ElectronDir -1
  ${EndIf}
  ${If} $TX5DR_ElectronDir != ""
    StrCpy $TX5DR_ElectronExe "$TX5DR_ElectronDir\${TX5DR_ELECTRON_EXE}"
  ${EndIf}
FunctionEnd

; Sets $TX5DR_Tmp to 1 when $TX5DR_ElectronDir may be handed to the Electron
; uninstaller, which deletes that whole folder (`RMDir /r`), else to 0.
; electron-builder let users pick the folder and only appended `tx-5dr` when
; the picked path did not already contain it, so the folder could in theory
; be a TX-5DR data folder, or anything else.
Function TX5DR_CheckElectronDir
  StrCpy $TX5DR_Tmp 0

  ${If} $TX5DR_ElectronDir == ""
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$TX5DR_ElectronDir\${TX5DR_ELECTRON_UNINSTALLER}"
    Return
  ${EndIf}
  ; Must be a folder named after the app, as electron-builder created it.
  ${GetFileName} $TX5DR_ElectronDir $TX5DR_Tmp2
  ${If} $TX5DR_Tmp2 != "${TX5DR_ELECTRON_DIR_NAME}"
    Return
  ${EndIf}
  ; Must not be one of the TX-5DR data folders (same name, case-insensitive).
  ${If} $TX5DR_ElectronDir == "$LOCALAPPDATA\${TX5DR_DIR_NAME}"
  ${OrIf} $TX5DR_ElectronDir == "$APPDATA\${TX5DR_DIR_NAME}"
    Return
  ${EndIf}
  ; Must not hold anything the server, plugins or webviews write.
  ${If} ${FileExists} "$TX5DR_ElectronDir\logbook\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\plugin-data\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\plugins\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\logs\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\cache\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\diagnostics\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\frames-logs\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\webview-profiles\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\EBWebView\*.*"
  ${OrIf} ${FileExists} "$TX5DR_ElectronDir\config.json"
    Return
  ${EndIf}

  StrCpy $TX5DR_Tmp 1
FunctionEnd

; Sets $TX5DR_Tmp to 1 when the Electron install is still registered.
Function TX5DR_IsElectronRegistered
  ${If} $TX5DR_ElectronRoot == "HKCU"
    ReadRegStr $TX5DR_Tmp2 HKCU "${TX5DR_ELECTRON_UNINSTALL_KEY}" "UninstallString"
  ${Else}
    ReadRegStr $TX5DR_Tmp2 HKLM "${TX5DR_ELECTRON_UNINSTALL_KEY}" "UninstallString"
  ${EndIf}
  ${If} $TX5DR_Tmp2 == ""
    StrCpy $TX5DR_Tmp 0
  ${Else}
    StrCpy $TX5DR_Tmp 1
  ${EndIf}
FunctionEnd

; Runs the Electron build's own uninstaller the way electron-builder itself
; does on upgrade: silently, waiting for it (`_?=`), keeping app data
; (`--updated`, `/KEEP_APP_DATA`) and keeping shortcuts when it supports it,
; which we then retarget to the new binary.
Function TX5DR_RemoveElectronInstall
  Call TX5DR_FindElectronInstall
  ${If} $TX5DR_ElectronRoot == ""
    Return
  ${EndIf}
  DetailPrint "Found TX-5DR (Electron) in $TX5DR_ElectronDir ($TX5DR_ElectronRoot)"

  ; Neither the uninstaller nor the app is left (e.g. an interrupted uninstall):
  ; the registration is stale. Drop it (registry only, no files) so it does not
  ; linger in "Apps & features".
  ${IfNot} ${FileExists} "$TX5DR_ElectronDir\${TX5DR_ELECTRON_UNINSTALLER}"
  ${AndIfNot} ${FileExists} "$TX5DR_ElectronExe"
    ${If} $TX5DR_ElectronRoot == "HKCU"
      DetailPrint "Removing stale TX-5DR (Electron) registration"
      DeleteRegKey HKCU "${TX5DR_ELECTRON_UNINSTALL_KEY}"
      DeleteRegKey HKCU "${TX5DR_ELECTRON_INSTALL_KEY}"
      StrCpy $TX5DR_Migrated 1
    ${EndIf}
    Return
  ${EndIf}

  Call TX5DR_CheckElectronDir
  ${If} $TX5DR_Tmp != 1
    DetailPrint "Not removing the Electron install automatically: $TX5DR_ElectronDir is not a plain program folder"
    MessageBox MB_OK|MB_ICONEXCLAMATION "旧版 TX-5DR 安装在“$TX5DR_ElectronDir”，安装程序无法确认可以安全地自动卸载它。新版安装后会使用原来的数据。你可以稍后在“设置 → 应用”中手动卸载旧版。$\r$\n$\r$\nThe old TX-5DR in “$TX5DR_ElectronDir” cannot be removed automatically. The new version keeps using your data. You can uninstall the old version later in Settings → Apps." /SD IDOK
    Return
  ${EndIf}

  ${If} $TX5DR_ElectronRoot == "HKCU"
    StrCpy $TX5DR_Tmp2 "/currentuser"
    ReadRegStr $TX5DR_Tmp HKCU "${TX5DR_ELECTRON_INSTALL_KEY}" "KeepShortcuts"
  ${Else}
    StrCpy $TX5DR_Tmp2 "/allusers"
    ReadRegStr $TX5DR_Tmp HKLM "${TX5DR_ELECTRON_INSTALL_KEY}" "KeepShortcuts"
  ${EndIf}
  ${If} $TX5DR_Tmp == "true"
    StrCpy $TX5DR_Tmp2 "$TX5DR_Tmp2 --keep-shortcuts"
  ${EndIf}
  ; Always pass --updated: the uninstaller then never deletes app data.
  StrCpy $TX5DR_Tmp2 "$TX5DR_Tmp2 --updated"

  ; Run a copy so the uninstaller can delete its own file in the folder.
  InitPluginsDir
  ClearErrors
  CopyFiles /SILENT "$TX5DR_ElectronDir\${TX5DR_ELECTRON_UNINSTALLER}" "$PLUGINSDIR\tx5dr-electron-uninstaller.exe"

  StrCpy $TX5DR_Attempt 0
  ${Do}
    IntOp $TX5DR_Attempt $TX5DR_Attempt + 1
    StrCpy $TX5DR_ExitCode ""
    ClearErrors
    ExecWait '"$PLUGINSDIR\tx5dr-electron-uninstaller.exe" /S /KEEP_APP_DATA $TX5DR_Tmp2 _?=$TX5DR_ElectronDir' $TX5DR_ExitCode
    ${If} ${Errors}
      ; Running from the temp folder may be blocked by policy, run in place.
      ClearErrors
      ExecWait '"$TX5DR_ElectronDir\${TX5DR_ELECTRON_UNINSTALLER}" /S /KEEP_APP_DATA $TX5DR_Tmp2 _?=$TX5DR_ElectronDir' $TX5DR_ExitCode
    ${EndIf}
    DetailPrint "Electron uninstaller attempt $TX5DR_Attempt exit code: $TX5DR_ExitCode"
    ${If} $TX5DR_ExitCode == 0
    ${OrIf} $TX5DR_Attempt >= 3
      ${ExitDo}
    ${EndIf}
    ; A file may still be locked by a process that is shutting down.
    Sleep 1500
  ${Loop}
  Delete "$PLUGINSDIR\tx5dr-electron-uninstaller.exe"

  Call TX5DR_IsElectronRegistered
  ${If} $TX5DR_Tmp = 0
  ${AndIfNot} ${FileExists} "$TX5DR_ElectronExe"
    DetailPrint "Removed TX-5DR (Electron)"
    StrCpy $TX5DR_Migrated 1
    ; `_?=` leaves the uninstaller in place when it ran from there.
    Delete "$TX5DR_ElectronDir\${TX5DR_ELECTRON_UNINSTALLER}"
    ${If} $TX5DR_ElectronDir != $INSTDIR
      RMDir "$TX5DR_ElectronDir"
    ${EndIf}
    Return
  ${EndIf}

  ${If} $TX5DR_ElectronDir == $INSTDIR
  ${AndIf} $TX5DR_ElectronRoot == "HKCU"
    ; The new app goes into this very folder. Running the Electron uninstaller
    ; later would delete the whole folder, the new app included, so drop its
    ; registration. Its leftover files are overwritten or harmless.
    DetailPrint "Electron uninstaller failed, unregistering it so it cannot remove the new install"
    DeleteRegKey HKCU "${TX5DR_ELECTRON_UNINSTALL_KEY}"
    DeleteRegKey HKCU "${TX5DR_ELECTRON_INSTALL_KEY}"
    Delete "$TX5DR_ElectronDir\${TX5DR_ELECTRON_UNINSTALLER}"
    Delete "$TX5DR_ElectronExe"
    StrCpy $TX5DR_Migrated 1
    Return
  ${EndIf}

  ; Different folder: safe to leave for the user to uninstall later.
  DetailPrint "Electron uninstaller failed, leaving $TX5DR_ElectronDir in place"
  MessageBox MB_OK|MB_ICONEXCLAMATION "无法自动卸载旧版 TX-5DR（位于“$TX5DR_ElectronDir”）。新版安装后会使用原来的数据。请稍后在“设置 → 应用”中手动卸载旧版。$\r$\n$\r$\nThe old TX-5DR in “$TX5DR_ElectronDir” could not be removed automatically. The new version keeps using your data. Please uninstall the old version later in Settings → Apps." /SD IDOK
FunctionEnd

; ---------------------------------------------------------------------------
; Early 1.0.3 builds installed into the data folder
; ---------------------------------------------------------------------------

; Removes the program files an early 1.0.3 build put into the data folder,
; with that build's uninstaller: it deletes only the files it installed and
; removes folders only when empty (no `RMDir /r`). `/UPDATE` keeps shortcuts
; (retargeted below), the autostart entry and the install-location key; app
; data is only deleted with `/DELETEAPPDATA`, never passed here.
Function TX5DR_RemoveLegacyTauriFiles
  StrCpy $TX5DR_Tmp "$LOCALAPPDATA\${TX5DR_DIR_NAME}"
  ${If} $INSTDIR == $TX5DR_Tmp
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$TX5DR_Tmp\${TX5DR_TAURI_EXE}"
    Return
  ${EndIf}

  DetailPrint "Removing program files of a previous install from $TX5DR_Tmp"
  ${If} ${FileExists} "$TX5DR_Tmp\uninstall.exe"
    ClearErrors
    ExecWait '"$TX5DR_Tmp\uninstall.exe" /S /UPDATE _?=$TX5DR_Tmp' $TX5DR_ExitCode
    DetailPrint "Previous uninstaller exit code: $TX5DR_ExitCode"
    Delete "$TX5DR_Tmp\uninstall.exe"
  ${EndIf}
  ; Whatever happened above, the old binary must not be startable any more.
  Delete "$TX5DR_Tmp\${TX5DR_TAURI_EXE}"
  StrCpy $TX5DR_Migrated 1
FunctionEnd

; ---------------------------------------------------------------------------
; Shortcuts
; ---------------------------------------------------------------------------

; Points LINK at the new binary when it targets a binary of a previous install.
!macro TX5DR_RetargetLink LINK
  ${If} ${FileExists} "${LINK}"
    StrCpy $TX5DR_LinkMatch 0
    ${If} $TX5DR_ElectronExe != ""
      !insertmacro IsShortcutTarget "${LINK}" "$TX5DR_ElectronExe"
      Pop $TX5DR_LinkMatch
    ${EndIf}
    ${If} $TX5DR_LinkMatch <> 1
      !insertmacro IsShortcutTarget "${LINK}" "$LOCALAPPDATA\${TX5DR_DIR_NAME}\${TX5DR_TAURI_EXE}"
      Pop $TX5DR_LinkMatch
    ${EndIf}
    ${If} $TX5DR_LinkMatch = 1
      !insertmacro SetShortcutTarget "${LINK}" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "${LINK}"
      DetailPrint "Updated shortcut ${LINK}"
    ${EndIf}
  ${EndIf}
!macroend

; ---------------------------------------------------------------------------
; Tauri hooks
; ---------------------------------------------------------------------------

!macro NSIS_HOOK_PREINSTALL
  ; Gracefully stop any running TX-5DR shell before replacing files during upgrade.
  DetailPrint "Preparing TX-5DR installation..."
  nsExec::ExecToLog 'taskkill /F /IM ${TX5DR_TAURI_EXE} /T'
  Pop $TX5DR_Tmp
  ; Electron build (tx-5dr.exe); image names are case-insensitive.
  nsExec::ExecToLog 'taskkill /F /IM ${TX5DR_ELECTRON_EXE} /T'
  Pop $TX5DR_Tmp
  Sleep 500

  StrCpy $TX5DR_Migrated 0
  StrCpy $TX5DR_HadDesktopLink 0
  ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    StrCpy $TX5DR_HadDesktopLink 1
  ${EndIf}

  Call TX5DR_ResolveInstallDir
  SetOutPath $INSTDIR

  ; Before any file is copied: the Electron uninstaller empties its folder,
  ; which is normally the one we install into.
  Call TX5DR_RemoveElectronInstall
  Call TX5DR_RemoveLegacyTauriFiles

  SetOutPath $INSTDIR
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro TX5DR_RetargetLink "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !insertmacro TX5DR_RetargetLink "$DESKTOP\${PRODUCTNAME}.lnk"
  !insertmacro TX5DR_RetargetLink "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${PRODUCTNAME}.lnk"

  ; Tauri does not create shortcuts in update mode (/UPDATE, the in-app
  ; updater), so recreate the ones a previous uninstaller removed.
  ${If} $TX5DR_Migrated = 1
  ${AndIf} $NoShortcutMode <> 1
    ${IfNot} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    ${If} $TX5DR_HadDesktopLink = 1
    ${AndIfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend
