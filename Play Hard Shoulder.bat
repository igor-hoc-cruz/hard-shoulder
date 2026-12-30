@echo off
rem Hard Shoulder launcher: serves this folder on this PC only and opens the game in the default browser.
rem Close this window when you finish playing: that stops the server.
cd /d "%~dp0"
where python >nul 2>nul || (echo Python was not found, and the game needs it to start. & pause & exit /b 1)
start "" "http://127.0.0.1:5742/"
echo Hard Shoulder is running at http://127.0.0.1:5742/  (close this window to stop it)
rem A longer connection queue than Python's default of 5: a browser asks for all the scripts at once, and a refused one breaks the game.
python -c "import http.server as h, socketserver as s; s.TCPServer.request_queue_size = 128; h.test(HandlerClass=h.SimpleHTTPRequestHandler, ServerClass=h.ThreadingHTTPServer, port=5742, bind='127.0.0.1')" >nul 2>nul
