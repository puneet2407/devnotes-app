---
id: 01M5FXEZ200000000000000001
type: project
name: Trail Monitor
status: active
path: ~/trail-monitor
tags:
  - python
created: '2026-10-21T19:02:00.000Z'
updated: '2026-10-21T19:02:00.000Z'
---
## What it is
Python script that polls a park's trail status page every 60 seconds and alerts me when a closed trail reopens.

## Where it lives
- Code: ~/trail-monitor
- Python venv in ./venv

## How to run
```bash
cd ~/trail-monitor
source venv/bin/activate
python trail_monitor.py
```
Fresh setup: `pip install -r requirements.txt`

## Services and accounts
- Alert email: app password in Keychain as ALERT_SMTP_PASS

## Decisions and gotchas

## Where you left off
Polling works locally. Next: run it as a background job so it survives the MacBook sleeping, and stop duplicate alerts for the same trail.
