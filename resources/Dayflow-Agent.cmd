@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0Dayflow.exe" "%~dp0resources\agent\task-cli.cjs" %*
exit /b %errorlevel%
