@echo off
rem device-hub helper: runs in the background with pythonw (no console window).
cd /d "%~dp0"
start "" pythonw device_hub_helper.py %*
