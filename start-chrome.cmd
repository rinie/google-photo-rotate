@echo off
rem Starts a normal Chrome with its own profile and a local debug port; the scripts attach to it.
rem Log in once in this window and leave it open while the scripts run.
start "" "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="%~dp0chrome-profile" https://photos.google.com/
