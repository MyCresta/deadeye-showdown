# DEADEYE SHOWDOWN

A Wild West finger-gun quickdraw shooter inspired by NES *Wild Gunman*, powered by local **MediaPipe HandLandmarker** dual-wield tracking and an ultra-fast Web Audio microphone **`"PEW!"`** trigger.

**Play Live:** https://mycresta.github.io/deadeye-showdown/

## Features
- **Dual-Wield Finger-Gun Tracking:** Hold up 1 or 2 hands to aim independent left/right crosshairs locally at 60 FPS.
- **Low-Latency `"PEW!"` Mic Trigger:** Web Audio percussive transient detector fires in <25ms when you yell `"PEW!"` or `"BANG!"`, plus optional thumb-hammer drop and Mouse/Spacebar fallback.
- **Two Wild West Modes:**
  - **Quickdraw Duel:** 1v1 and Twin Desperados showdowns with millisecond reaction timers.
  - **Saloon Shootout:** Two-story *Deadeye Saloon* gang waves, innocent townsfolk, and bonus whiskey bottles.

## Local Development
```bash
npm install
npm run dev
```
