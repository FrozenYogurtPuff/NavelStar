@echo off
rem NavelStar portable launcher (Windows). Keep this file ASCII only (no Chinese: code pages would garble it).
rem Runs in this console window, in the foreground: closing the window quits NavelStar.
rem Books, settings (with the AI key) and logs all live in the data folder next to this file.
title NavelStar
if not exist "%~dp0runtime\python\python.exe" (
  echo Cannot find runtime\python\python.exe next to this file. Please unzip the whole package first.
  pause
  exit /b 1
)
"%~dp0runtime\python\python.exe" -m backend.launcher --home "%~dp0."
