import assert from 'node:assert/strict';
import test from 'node:test';
import { AimFilter, RaiseTrigger } from '../src/aim.ts';
import { targetAt } from '../src/westernStage.ts';

test('hold ignores waiting and innocent targets, including in overlapping hit areas', () => {
  const target = { x: 0.5, y: 0.5, radiusX: 0.1, radiusY: 0.1, kind: 'outlaw', state: 'fire_ready' };
  const waiting = { ...target, state: 'waiting' };
  const innocent = { ...target, kind: 'innocent', x: 0.55 };
  assert.equal(targetAt([waiting, innocent], 0.55, 0.5, true), null);
  assert.equal(targetAt([innocent, target], 0.55, 0.5, true), target);
  assert.equal(targetAt([innocent, target], 0.55, 0.5, false), innocent);
  assert.equal(targetAt([target], 0.61, 0.61, true), null);
});

test('still aim suppresses jitter and an isolated jump without losing a real sweep', () => {
  for (const fps of [15, 30, 60]) {
    const aim = new AimFilter();
    const frame = (x) => {
      aim.sample(x, 0.5, 1 / fps, false);
      for (let i = 0; i < 60 / fps; i++) aim.advance(1 / 60);
    };
    for (let i = 0; i < fps; i++) {
      frame(i % 2 ? 0.51 : 0.49);
      assert.ok(Math.abs(aim.x - 0.5) < 0.004);
    }
    frame(0.9);
    assert.ok(aim.x < 0.51);
    for (let i = 0; i < Math.ceil(fps * 0.16); i++) frame(0.8);
    assert.ok(aim.x > 0.775);
  }
});

test('raising fires once per low-to-high cycle, never on a spike or after loss', () => {
  const trigger = new RaiseTrigger();
  let shots = 0, t = 0;
  function keep(height, samples) {
    for (let i = 0; i < samples; i++) shots += Number(trigger.update(height, t += 33));
  }
  keep(0.5, 10);
  keep(-0.5, 6);
  keep(0.1, 1);
  keep(-0.5, 5);
  assert.equal(shots, 0);
  keep(0.6, 40);
  assert.equal(shots, 1);
  keep(-0.5, 8);
  t += 300;
  keep(0.8, 8);
  assert.equal(shots, 1);
  keep(-0.5, 6);
  keep(0.5, 6);
  assert.equal(shots, 2);
});

test('holding steady with noisy coordinates and small corrections at three camera rates', () => {
  for (const fps of [15, 30, 60]) {
    const aim = new AimFilter();
    const update = (x, y) => {
      aim.sample(x, y, 1 / fps, false);
      for (let j = 0; j < 60 / fps; j++) aim.advance(1 / 60);
    };
    let seed = 1199;
    const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) - 0.5;
    let sum = 0;
    for (let i = 0; i < fps * 10; i++) {
      const x = 0.5 + 0.009 * Math.sin(i / fps * 8) + 0.026 * (noise() + noise());
      update(x + (i % 41 === 11 ? 0.065 : 0), 0.5 + 0.03 * (noise() + noise()));
      sum += (aim.x - 0.5) ** 2;
    }
    const rmsPixels = 1280 * Math.sqrt(sum / (fps * 10));
    assert.ok(rmsPixels < (fps === 15 ? 7 : 4), `${fps} fps: ${rmsPixels}px`);
    for (let i = 0; i < fps; i++) update(0.52, 0.5);
    assert.ok(Math.abs(aim.x - 0.52) < 0.005);
    for (let i = 0; i < fps; i++) {
      update(0.52 + i * 0.4 / fps, i % 2 ? 0.51 : 0.49);
      assert.ok(Math.abs(aim.y - 0.5) < 0.005);
    }
    assert.ok(aim.x > 0.84);
  }
});

test('whole-hand corrections respond without a second camera sample or perpendicular drift', () => {
  for (const fps of [15, 30, 60]) {
    const aim = new AimFilter();
    const frame = (x, y, knuckleX, first = false) => {
      aim.sample(x, y, 1 / fps, first, 0.018, 0.021, { x: knuckleX, y: 0.64 });
      for (let i = 0; i < 60 / fps; i++) aim.advance(1 / 60);
    };
    frame(0.5, 0.5, 0.46, true);
    frame(0.86, 0.5, 0.46); // one bad fingertip, knuckles stayed still
    assert.equal(aim.x, 0.5);
    frame(0.52, 0.51, 0.48);
    assert.ok(aim.x >= 0.516 && aim.x <= 0.52);
    for (let i = 1; i <= fps; i++) {
      const x = 0.52 - i * 0.4 / fps;
      frame(x, i % 2 ? 0.51 : 0.49, x - 0.04);
      assert.ok(Math.abs(aim.y - 0.5) < 0.005);
      assert.ok(Math.abs(aim.x - x) < 0.023, `${fps} fps at ${i}: ${aim.x} vs ${x}`);
    }
    frame(0.25, 0.55, 0.21, true);
    assert.equal(aim.x, 0.25);
    assert.equal(aim.y, 0.55);
  }
});

test('a steady extended hand stays steady despite fingertip and knuckle noise', () => {
  for (const fps of [15, 30, 60]) {
    const aim = new AimFilter();
    aim.sample(0.5, 0.5, 1 / fps, true, 0.018, 0.021, { x: 0.43, y: 0.6 });
    let seed = 1199;
    const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) - 0.5;
    let sum = 0;
    for (let i = 0; i < fps * 10; i++) {
      const hand = 0.5 + 0.009 * Math.sin(i / fps * 8);
      const x = hand + 0.026 * (noise() + noise()) + (i % 41 === 11 ? 0.065 : 0);
      const y = 0.5 + 0.03 * (noise() + noise());
      const knuckles = { x: hand - 0.07 + 0.007 * (noise() + noise()), y: 0.6 };
      aim.sample(x, y, 1 / fps, false, 0.018, 0.021, knuckles);
      for (let j = 0; j < 60 / fps; j++) aim.advance(1 / 60);
      sum += (aim.x - 0.5) ** 2;
    }
    assert.ok(1280 * Math.sqrt(sum / (fps * 10)) < 3.5);
  }
});

let HandTracker;
test.before(async () => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  test.after(() => vite.close());
  ({ HandTracker } = await vite.ssrLoadModule('/src/handTracker.ts'));
});

test('switching to Arm Aim during startup loads the selected model', async () => {
  const tracker = new HandTracker();
  tracker.state.cameraActive = true;
  const loaded = [];
  tracker.loadModel = async () => {
    const engine = tracker.getEngine();
    await Promise.resolve();
    loaded.push(engine);
    if (engine === 'pose-arm') tracker.poseLandmarker = {};
    else tracker.handLandmarker = {};
  };
  await Promise.all([tracker.ensureModelLoaded(), tracker.setEngine('pose-arm')]);
  assert.deepEqual(loaded, ['finger-gun', 'pose-arm']);
  assert.equal(tracker.getEngine(), 'pose-arm');
});

test('only Arm Aim remeasures reach on reacquisition', async () => {
  for (const mode of ['pose-arm', 'finger-gun']) {
    const tracker = new HandTracker();
    await tracker.setEngine(mode);
    tracker.videoEl = { videoWidth: 960, videoHeight: 540 };
    const points = Array.from({ length: 33 }, () => ({ x: 0.42, y: 0.54, visibility: 1 }));
    points[15].y = 0.92;
    points[16].y = 0.46;
    const frame = (i, factor) => {
      if (mode === 'pose-arm') {
        points[11].x = 0.50 + factor * 0.1;
        points[12].x = 0.50 - factor * 0.1;
        tracker.processPoseFrame(points, 1 / 30, i * 33);
      } else {
        points[0].y = 0.54 + factor * 0.24;
        tracker.processHandFrame([points], [[{ categoryName: 'Left' }]], 1 / 30, i * 33);
      }
      const slot = tracker.slots[0];
      assert.equal(slot.lastSeenMs, i * 33);
      slot.aim.advance(1 / 30);
      return [slot.aim.x, slot.aim.y];
    };
    for (let i = 1; i < 10; i++) frame(i, 1);
    const rest = frame(10, 1);
    for (let i = 11; i <= 50; i++) assert.deepEqual(frame(i, 0.7), rest);
    const reacquired = frame(75, 0.7);
    if (mode === 'pose-arm') assert.ok(Math.abs(reacquired[0] - rest[0]) > 0.02);
    else assert.deepEqual(reacquired, rest);
  }
});

function hand(x, y, label = 'Left') {
  const points = Array.from({ length: 21 }, () => ({ x: 1 - x, y: y + 0.1 }));
  points[8].y = y;
  points[0].y = y + 0.25;
  return { points, label: [{ categoryName: label }] };
}

test('camera aim follows the same fingertip through hand order changes and loss', () => {
  const tracker = new HandTracker();
  assert.equal(tracker.getEngine(), 'finger-gun');
  const video = { readyState: 4, videoWidth: 960, videoHeight: 540, currentTime: 0 };
  tracker.videoEl = video;
  tracker.state.cameraActive = true;
  let calls = 0;
  let hands = [];
  tracker.handLandmarker = {
    detectForVideo() {
      calls++;
      return { landmarks: hands.map(h => h.points), handedness: hands.map(h => h.label) };
    },
  };
  const frame = (...visible) => {
    hands = visible;
    video.currentTime += 1 / 30;
    return tracker.update(1 / 30, video.currentTime * 1000).reticles;
  };

  const center = hand(0.5, 0.45);
  const other = hand(0.23, 0.65, 'Right');
  const [start] = frame(other, center);
  assert.equal(start.x, 0.5);
  assert.equal(start.y, 0.5);
  tracker.update(1 / 60, 45);
  assert.equal(calls, 1, 'a repeated video frame must not count twice');

  center.points[0].y = 1.05; // wrist leaves the frame
  center.points[6].y += 0.08; // finger bends
  center.points[4].x += 0.1; // thumb moves
  const [steady] = frame(center, other);
  assert.equal(steady.x, start.x);
  assert.equal(steady.y, start.y);
  const [moved] = frame(other, hand(0.6, 0.45));
  assert.ok(moved.x > 0.66);
  assert.deepEqual(frame(other), [], 'losing the pointer must not aim with the free hand');
  assert.deepEqual(frame(), [], 'never pass a stale position to the trigger');
  for (let i = 0; i < 10; i++) frame();
  assert.ok(frame(other)[0].x < 0.04);
});

test('raising the free hand fires once without moving the sight', () => {
  const tracker = new HandTracker();
  tracker.setRaiseEnabled(true);
  let shots = 0;
  const pointer = hand(0.5, 0.45);
  for (let i = 1; i <= 20; i++) {
    const free = hand(0.22, i < 9 ? 0.6 : 0.25, 'Right');
    const hands = i % 2 ? [pointer, free] : [free, pointer];
    tracker.raisedThisFrame = false;
    tracker.processHandFrame(hands.map(h => h.points), hands.map(h => h.label), 1 / 30, i * 33);
    tracker.slots[0].aim.advance(1 / 30);
    assert.equal(tracker.slots[0].aim.x, 0.5);
    assert.equal(tracker.slots[0].aim.y, 0.5);
    shots += Number(tracker.raisedThisFrame);
  }
  assert.equal(shots, 1);
});

test('dual sights follow the hands when camera labels flip', () => {
  const tracker = new HandTracker();
  tracker.setDualWield(true);
  for (let i = 1; i <= 2; i++) {
    const hands = [hand(0.67, 0.45), hand(0.34, 0.45, 'Right')];
    const labels = hands.map(h => h.label);
    tracker.processHandFrame(hands.map(h => h.points), i === 1 ? labels : labels.reverse(), 1 / 30, 33 * i);
    assert.equal(tracker.slots[0].rawX, 0.67);
    assert.ok(tracker.slots[1].rawX < 0.35);
  }
});

test('two-point calibration uses the tip and rejects tiny fingertip ranges', () => {
  const tracker = new HandTracker();
  const first = { rawX: 0.41, rawY: 0.38, screenX: 0.18, screenY: 0.20 };
  const second = { rawX: 0.65, rawY: 0.58, screenX: 0.82, screenY: 0.80 };
  assert.equal(tracker.applyTwoPointCalibration(first, { ...second, rawX: 0.47 }).ok, false);
  assert.equal(tracker.applyTwoPointCalibration(first, second).ok, true);
  for (const [i, point] of [first, second].entries()) {
    const h = hand(point.rawX, point.rawY);
    tracker.processHandFrame([h.points], [h.label], 1 / 30, 1000 * (i + 1));
    assert.ok(Math.abs(tracker.slots[0].aim.x - point.screenX) < 1e-6);
    assert.ok(Math.abs(tracker.slots[0].aim.y - point.screenY) < 1e-6);
  }
});
