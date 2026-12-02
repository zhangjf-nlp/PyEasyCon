@echo off
setlocal DisableDelayedExpansion
title EasyCon Web Console

cd /d "%~dp0"

set ROOT_DIR=%~dp0
if "%ROOT_DIR:~-1%"=="\" set ROOT_DIR=%ROOT_DIR:~0,-1%
set PYTHON_EXE=%ROOT_DIR%\Python312\python.exe

if not exist "%PYTHON_EXE%" (
    echo ========================================
    echo   Python not found. Please run setup.bat first.
    echo ========================================
    pause
    exit /b 1
)

set "PATH=%ROOT_DIR%\Python312\Scripts;%ROOT_DIR%\Python312;%PATH%"

rem Optional arguments are forwarded to run_web_gui.py, for example:
rem   --port 8766    use another port
rem   --no-browser   do not open the browser automatically
rem   --device 1     use another capture device
"%PYTHON_EXE%" -u "%ROOT_DIR%\run_web_gui.py" %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo The web console exited. Check the messages above.
    pause
)
exit /b %EXIT_CODE%
