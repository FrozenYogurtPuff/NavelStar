@echo off
rem NavelStar portable launcher. Keep this file ASCII only (no Chinese: code pages would garble it).
rem pythonw has no console window; backend.launcher opens the app window itself and exits when it closes.
rem Books, settings (with the AI key), logs: all under the data folder next to this file.
start "" "%~dp0runtime\python\pythonw.exe" -m backend.launcher --home "%~dp0."
