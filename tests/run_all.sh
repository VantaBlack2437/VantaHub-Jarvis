#!/usr/bin/env bash
# Run every test: Python (weather + caption timing) and Node (dashboard API).
# Needs:  pip install httpx    and   Node 18+
set -e
cd "$(dirname "$0")/.."
python3 -m unittest discover -s tests -v
node --test tests/dashboard.test.js
