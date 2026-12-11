@echo off
rem Party Games: starts the server (if it isn't running yet) and opens the TV
rem screen full screen with no browser bars (Microsoft Edge kiosk mode).
rem To close the TV screen: press Alt+F4.
cd /d "%~dp0"

netstat -ano | findstr /r /c:":3000 .*LISTENING" >nul
if errorlevel 1 (
  start "Party Games server - close this window to stop the games" cmd /k npm start
  timeout /t 3 /nobreak >nul
)

start "" msedge --kiosk "http://localhost:3000/host" --edge-kiosk-type=fullscreen --no-first-run --autoplay-policy=no-user-gesture-required --user-data-dir="%~dp0.tv-browser"
