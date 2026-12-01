@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
if /i "%ROOT:~0,2%"=="C:" (
    echo cookie data and caches must be on a non-system drive. Move the project to D: before starting.
    exit /b 1
)
cd /d "%ROOT%"
if not exist "%ROOT%\.env" copy /y "%ROOT%\.env.example" "%ROOT%\.env" >nul
set "VSUMMARY_DATA=%ROOT%\.vsummary"
set "VSUMMARY_CACHE=%ROOT%\.cache"
set "TEMP=%VSUMMARY_CACHE%\tmp"
set "TMP=%VSUMMARY_CACHE%\tmp"
set "PIP_CACHE_DIR=%VSUMMARY_CACHE%\pip"
set "UV_CACHE_DIR=%VSUMMARY_CACHE%\uv"
set "NPM_CONFIG_CACHE=%VSUMMARY_CACHE%\npm"
set "HF_HOME=%VSUMMARY_DATA%\cache\huggingface"
set "HUGGINGFACE_HUB_CACHE=%VSUMMARY_DATA%\cache\huggingface\hub"
set "HF_HUB_CACHE=%HUGGINGFACE_HUB_CACHE%"
set "HF_ASSETS_CACHE=%HF_HOME%\assets"
set "HUGGINGFACE_ASSETS_CACHE=%HF_ASSETS_CACHE%"
set "HF_TOKEN_PATH=%HF_HOME%\token"
set "HF_XET_CACHE=%VSUMMARY_DATA%\cache\huggingface\xet"
set "HF_HUB_DISABLE_XET=1"
set "HF_HUB_DISABLE_SYMLINKS_WARNING=1"
set "TORCH_HOME=%VSUMMARY_CACHE%\torch"
set "XDG_CACHE_HOME=%VSUMMARY_CACHE%\xdg"
if /i "!CUDA_CACHE_PATH:~0,2!"=="C:" (
    echo CUDA_CACHE_PATH cannot use the system drive: !CUDA_CACHE_PATH!
    exit /b 1
)
if not defined CUDA_CACHE_PATH set "CUDA_CACHE_PATH=%VSUMMARY_CACHE%\cuda"
if /i "!TRITON_CACHE_DIR:~0,2!"=="C:" (
    echo TRITON_CACHE_DIR cannot use the system drive: !TRITON_CACHE_DIR!
    exit /b 1
)
if not defined TRITON_CACHE_DIR set "TRITON_CACHE_DIR=%VSUMMARY_CACHE%\triton"
if /i "!NUMBA_CACHE_DIR:~0,2!"=="C:" (
    echo NUMBA_CACHE_DIR cannot use the system drive: !NUMBA_CACHE_DIR!
    exit /b 1
)
if not defined NUMBA_CACHE_DIR set "NUMBA_CACHE_DIR=%VSUMMARY_CACHE%\numba"
if /i "!MPLCONFIGDIR:~0,2!"=="C:" (
    echo MPLCONFIGDIR cannot use the system drive: !MPLCONFIGDIR!
    exit /b 1
)
if not defined MPLCONFIGDIR set "MPLCONFIGDIR=%VSUMMARY_CACHE%\matplotlib"
set "PYTHONDONTWRITEBYTECODE=1"
set "LITELLM_LOCAL_MODEL_COST_MAP=True"
if not exist "%TEMP%" mkdir "%TEMP%"
if not exist "%PIP_CACHE_DIR%" mkdir "%PIP_CACHE_DIR%"
if not exist "%UV_CACHE_DIR%" mkdir "%UV_CACHE_DIR%"
if not exist "%NPM_CONFIG_CACHE%" mkdir "%NPM_CONFIG_CACHE%"
set "PATH=%ROOT%\runtime;%ROOT%\runtime\Library\bin;%ROOT%\runtime\Scripts;%PATH%"
set "NVIDIA_BIN_ROOT=%ROOT%\runtime\Lib\site-packages\nvidia"
if exist "%NVIDIA_BIN_ROOT%" for /d %%D in ("%NVIDIA_BIN_ROOT%\*") do if exist "%%~fD\bin" set "PATH=%%~fD\bin;!PATH!"
set "PYTHONPATH=%ROOT%\src"

call "%ROOT%\runtime\python.exe" -m backend.api.http.server --host 127.0.0.1 --port 4173 --managed-mysql-home "%ROOT%\runtime\mysql" --managed-data-root "%VSUMMARY_DATA%" --open-browser
if errorlevel 1 pause

