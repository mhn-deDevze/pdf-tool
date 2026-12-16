#!/bin/bash
cd "$(dirname "$0")"
if command -v node >/dev/null 2>&1; then node server.js
else echo "Node.js not found - serving the last build with Python instead"; (sleep 1; open http://localhost:5178) & cd public && python3 -m http.server 5178 --bind 127.0.0.1; fi
