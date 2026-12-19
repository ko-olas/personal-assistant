@echo off
rem Personal schedule assistant - start local server and open the app
cd /d "%~dp0"
if not exist node_modules (
  echo Installing packages for the first run...
  call npm install
)
start "" http://localhost:5173
call npm run dev
