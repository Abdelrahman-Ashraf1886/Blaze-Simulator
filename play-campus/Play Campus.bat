@echo off
rem Joins and unpacks the campus game once, then starts it. Unreal is not needed.
setlocal
title Alamein campus
cd /d "%~dp0"
set "SYS=%SystemRoot%\System32"
if not exist parts.txt goto notextracted
if not exist game\ready.txt goto unpack
"%SYS%\fc.exe" /b parts.txt game\ready.txt >nul 2>&1 && goto play

:unpack
echo Preparing the campus. This happens only once and takes about a minute.
for /f "tokens=1,2" %%a in (parts.txt) do (
  if not exist "%%b" (echo Missing: %%b & goto broken)
  echo Checking %%b
  "%SYS%\certutil.exe" -hashfile "%%b" SHA256 | "%SYS%\findstr.exe" /i /c:"%%a" >nul || (echo Damaged: %%b & goto broken)
)
if not exist game mkdir game
for %%n in (game world) do (
  echo Unpacking %%n
  copy /b "%%n.zip.0*" "%%n.zip" >nul || goto nospace
  "%SYS%\tar.exe" -xf "%%n.zip" -C game || (del "%%n.zip" & goto nospace)
  del "%%n.zip"
)
copy /y parts.txt game\ready.txt >nul

:play
echo Starting the campus. The first start can take a minute.
start "" "game\CampusFly.exe" %*
exit /b 0

:notextracted
echo Please extract the whole downloaded ZIP first, then start this file again.
pause
exit /b 1
:broken
echo The download is not complete. Please download it again.
pause
exit /b 1
:nospace
echo Could not unpack. Please free at least 2 GB on this drive and try again.
pause
exit /b 1
