# DEADEYE SHOWDOWN

A Wild West quickdraw game with local MediaPipe arm and hand tracking.

**Play Live:** https://mycresta.github.io/deadeye-showdown/

## Features
- **Fingertip** is the default. Face the camera, extend your index finger and move your hand to steer. The sight follows the tip while knuckle motion helps distinguish deliberate movements from small twitches. The aiming range stays fixed even if your palm rotates or leaves the frame.
- Choose **Arm Aim** across the room. Raise an arm to aim with your wrist. This mode estimates reach from your shoulders over the first eight samples. To measure it again, lower your arm for half a second and raise it.
- Use **Calibrate Aim** to fit either mode to a comfortable range. Move your whole hand between the two markers and hold at each one. The modes save their calibration separately. Recalibrate if you change your distance from the camera.
- Deadeye Hold is the default. Keep the crosshair on a live target for a third of a second. Hold over Play or Rematch to start from across the room.
- In Raise Hand, aim with one hand first. Keep your other wrist visible at chest height, lift above your shoulder to shoot once, then lower to reset. For Fingertip, move the free hand from the lower third to the upper half of the camera view. Raise Hand uses a single reticle.
- Options include Dual Wield and a microphone trigger for quiet rooms. The microphone responds to sharp sounds and can pick up unrelated noise.
- **Two Wild West Modes:**
  - **Quickdraw Duel:** 1v1 and Twin Desperados showdowns with millisecond reaction timers.
  - **Saloon Shootout:** Two-story *Deadeye Saloon* gang waves, innocent townsfolk, and bonus whiskey bottles.

## Local Development
```bash
npm install
npm run dev
```
