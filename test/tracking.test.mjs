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

test('changing shoulder or palm width cannot rescale a stationary sight mid-aim', async (t) => {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { HandTracker } = await vite.ssrLoadModule('/src/handTracker.ts');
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
    assert.ok(Math.abs(reacquired[0] - rest[0]) > 0.02);
  }
});
