@echo off
rem NavelStar portable launcher (Windows). Keep this file ASCII only (no Chinese: code pages would garble it).
rem Runs in this console window, in the foreground: closing the window quits NavelStar.
rem Books, settings (with the AI key) and logs all live in the data folder next to this file.
rem
rem The program lives in versions\<version>\ and versions\current names the one to run. Exit code 75 from the
rem launcher means "switched versions (upgraded or rolled back): read current again and start once more".
rem Everything below is one parenthesized block ending in "exit /b": cmd reads the whole block before running it,
rem so an upgrade can replace this file while it is running (cmd otherwise re-reads a .bat line by line).
rem
rem First real start of a new version (versions\trying exists): mark versions\trying.started, then run it; once it
rem answers, the new version removes versions\trying. If it exits without removing it, or trying.started is already
rem there (the last try was cut short), run the previous version (first line of versions\trying) with --rollback.
rem
rem The folder of this file goes into NS_HOME while delayed expansion is still off: with it on, a "!" in the folder
rem path would be eaten wherever %~dp0 is expanded. Values that come out of !NS_HOME! are not scanned again.
setlocal EnableExtensions DisableDelayedExpansion
set "NS_HOME=%~dp0"
setlocal EnableDelayedExpansion
(
  title NavelStar
  set "NS_CODE=1"
  set "NS_DONE="
  for /l %%R in (1,1,10) do if not defined NS_DONE (
    set "NS_V="
    if exist "!NS_HOME!versions\current" set /p NS_V=<"!NS_HOME!versions\current"
    if defined NS_V if not exist "!NS_HOME!versions\!NS_V!\runtime\python\python.exe" set "NS_V="
    if not defined NS_V (
      pushd "!NS_HOME!versions" 2>nul && (
        for /f "delims=" %%D in ('dir /b /ad /o-n 2^>nul') do if not defined NS_V if exist "%%D\runtime\python\python.exe" if exist "%%D\MANIFEST.json" set "NS_V=%%D"
        popd
      )
    )
    if not defined NS_V (
      echo Cannot find a usable version in the versions folder. Please unzip the whole package first.
      pause
      set "NS_CODE=1"
      set "NS_DONE=1"
    ) else (
      set "NS_RUN=!NS_V!"
      set "NS_ARGS="
      set "NS_TRY="
      if exist "!NS_HOME!versions\trying" (
        set "NS_FROM="
        set /p NS_FROM=<"!NS_HOME!versions\trying"
        if exist "!NS_HOME!versions\trying.started" (
          set "NS_RUN=!NS_FROM!"
          set "NS_ARGS=--rollback"
        ) else (
          type nul > "!NS_HOME!versions\trying.started"
          set "NS_TRY=1"
        )
      )
      "!NS_HOME!versions\!NS_RUN!\runtime\python\python.exe" -m backend.launcher --home "!NS_HOME!." !NS_ARGS!
      set "NS_CODE=!errorlevel!"
      if defined NS_TRY if not "!NS_CODE!"=="75" if exist "!NS_HOME!versions\trying" (
        "!NS_HOME!versions\!NS_FROM!\runtime\python\python.exe" -m backend.launcher --home "!NS_HOME!." --rollback
        set "NS_CODE=!errorlevel!"
      )
      if not "!NS_CODE!"=="75" set "NS_DONE=1"
    )
  )
  if not defined NS_DONE echo NavelStar switched versions too many times in a row; stopping. Logs are in the data\logs folder.
  exit /b !NS_CODE!
)
