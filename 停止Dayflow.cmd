@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Stop Dayflow

where node.exe >nul 2>nul
if errorlevel 1 (
  echo [Dayflow] Node.js was not found in PATH.
  pause
  exit /b 1
)

node scripts\stop-dayflow.mjs
if errorlevel 1 (
  echo.
  echo [Dayflow] Stop failed. Review the message above.
  pause
  exit /b 1
)

exit /b 0
