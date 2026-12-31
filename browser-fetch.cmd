@echo off
setlocal
if defined HB_NODE_EXE (
  set "NODE_EXE=%HB_NODE_EXE%"
) else (
  set "NODE_EXE=%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
  if not exist "%NODE_EXE%" set "NODE_EXE=node"
)
"%NODE_EXE%" "%~dp0browser-fetch.cjs" %*
exit /b %ERRORLEVEL%
