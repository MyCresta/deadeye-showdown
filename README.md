# DEADEYE SHOWDOWN

A Wild West quickdraw game with local MediaPipe arm and hand tracking.

**Play Live:** https://mycresta.github.io/deadeye-showdown/

## Features
- Arm Aim starts with one reticle. Face the camera and point with your wrist. Use Calibrate Aim from your playing position and recalibrate when you change distance.
- The camera estimates reach over the first eight samples, then holds it fixed. If you change distance without calibration, lower your aiming hand out of view for half a second and raise it again. For fine aim, use Calibrate Aim and point comfortably across both targets.
- Deadeye Hold is the default. Keep the crosshair on a live target for a third of a second. Hold over Play or Rematch to start from across the room.
- In Raise Hand, aim with one hand first. Keep your other wrist visible at chest height, lift above your shoulder to shoot once, then lower to reset. For close-up Finger-Gun, move the free hand from the lower third to the upper half of the camera view. Raise Hand uses a single reticle.
- Options include Dual Wield and a microphone trigger for quiet rooms. The microphone responds to sharp sounds and can pick up unrelated noise.
- **Two Wild West Modes:**
  - **Quickdraw Duel:** 1v1 and Twin Desperados showdowns with millisecond reaction timers.
  - **Saloon Shootout:** Two-story *Deadeye Saloon* gang waves, innocent townsfolk, and bonus whiskey bottles.

## Local Development
```bash
npm install
npm run dev
```
