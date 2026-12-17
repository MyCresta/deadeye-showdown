import assert from 'node:assert/strict';
import test from 'node:test';
import { GestureTrigger } from '../src/gestureTrigger.ts';

function session(fingerMode = false) {
  const trigger = new GestureTrigger();
  let time = 0;
  function sample(y = 0.5, thumbRatio = 1, x = 0.4) {
    time += 33;
    return trigger.update({ time, rawX: x, rawY: y, x, y, thumbRatio }, 0.18, fingerMode);
  }
  function hold() {
    for (let i = 0; i < 10; i++) assert.equal(sample(), null);
    assert.equal(trigger.progress, 1);
  }
  return { trigger, sample, hold };
}

test('holding, aiming higher and single-frame spikes do not shoot', () => {
  const { sample, hold } = session();
  hold();
  assert.equal(sample(0.39), null);
  assert.equal(sample(), null);
  for (let i = 0; i < 20; i++) assert.equal(sample(0.37), null);
  assert.equal(sample(), null);
});

test('one up-and-back flick fires once at the original aim', () => {
  const { sample, hold } = session();
  hold();
  assert.equal(sample(0.4), null);
  assert.equal(sample(0.39), null);
  assert.deepEqual(sample(0.49), { kind: 'flick', fireX: 0.4, fireY: 0.5 });
  for (const y of [0.4, 0.39, 0.5]) assert.equal(sample(y), null);
});

test('a dropout between the flick and return cancels the gesture', () => {
  const { trigger, sample, hold } = session();
  hold();
  sample(0.39);
  sample(0.38);
  trigger.reset();
  assert.equal(sample(), null);
  assert.equal(trigger.progress, 0);
});

test('a thumb drop needs two samples and only works in finger mode', () => {
  for (const enabled of [false, true]) {
    const { sample, hold } = session(enabled);
    hold();
    assert.equal(sample(0.5, 0.4), null);
    assert.equal(sample(), null);
    assert.equal(sample(0.5, 0.4), null);
    const shot = sample(0.5, 0.4);
    assert.equal(shot?.kind, enabled ? 'thumb' : undefined);
  }
});
