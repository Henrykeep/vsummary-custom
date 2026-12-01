@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
pushd "%ROOT%" || exit /b 1
set "ROOT=%CD%"
if /i "%ROOT:~0,2%"=="C:" (
    echo cookie updates must run from a non-system drive.
    popd
    exit /b 1
)

set "VSUMMARY_DATA=%ROOT%\.vsummary"
set "VSUMMARY_CACHE=%ROOT%\.cache"
set "TEMP=%VSUMMARY_CACHE%\tmp"
set "TMP=%TEMP%"
set "PIP_CACHE_DIR=%VSUMMARY_CACHE%\pip"
set "UV_CACHE_DIR=%VSUMMARY_CACHE%\uv"
set "NPM_CONFIG_CACHE=%VSUMMARY_CACHE%\npm"
set "HF_HOME=%VSUMMARY_DATA%\cache\huggingface"
set "HF_HUB_CACHE=%HF_HOME%\hub"
set "HUGGINGFACE_HUB_CACHE=%HF_HUB_CACHE%"
set "HF_ASSETS_CACHE=%HF_HOME%\assets"
set "HUGGINGFACE_ASSETS_CACHE=%HF_ASSETS_CACHE%"
set "HF_XET_CACHE=%HF_HOME%\xet"
set "HF_TOKEN_PATH=%HF_HOME%\token"
set "TORCH_HOME=%VSUMMARY_CACHE%\torch"
set "XDG_CACHE_HOME=%VSUMMARY_CACHE%\xdg"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist "%TEMP%" mkdir "%TEMP%"

set "PYTHON=%ROOT%\runtime\python.exe"
if not exist "%PYTHON%" set "PYTHON=python"

"%PYTHON%" "%ROOT%\updater\update.py" --root "%ROOT%" %*
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="3" (
    call "%ROOT%\updater\apply-pending-delta.bat"
    set "EXIT_CODE=%ERRORLEVEL%"
)
if not "%EXIT_CODE%"=="0" pause
popd
exit /b %EXIT_CODE%
