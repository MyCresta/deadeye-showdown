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
