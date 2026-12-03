import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SlopeRuns } from '../dist/shared/slopeRuns.js';
import { SLOPE, SLOPE_SECONDS, parseClientMessage, ridePose } from '../dist/shared/protocol.js';

test('one rear seat, a shared downhill path and a bounded steering offset', () => {
  const slopes = new SlopeRuns();
  const act = (id, action, now = 100, position = SLOPE.start) => slopes.act(id, id, position, action, now);
  assert.equal(act('a', { op: 'equip', gear: 'sled' }, 100, { x: 0, z: 0 }), false);
  assert.ok(act('a', { op: 'equip', gear: 'sled' }));
  assert.ok(act('b', { op: 'join', driver: 'a' }));
  assert.equal(act('c', { op: 'join', driver: 'a' }), false);
  assert.equal(act('b', { op: 'start' }), false);
  assert.ok(act('a', { op: 'start' }));
  assert.equal(act('b', { op: 'steer', direction: -1 }), false);
  assert.ok(act('a', { op: 'steer', direction: 1 }, 200));
  const ride = slopes.forRider('b');
  const before = ridePose(ride, 100), middle = ridePose(ride, 5100), rear = ridePose(ride, 5100, true);
  assert.ok(middle.z > before.z && middle.y < before.y);
  assert.ok(Math.abs(Math.hypot(rear.x - middle.x, rear.z - middle.z) - 1.04) < .001);
  assert.ok(act('a', { op: 'steer', direction: 0 }, 5100));
  assert.equal(ride.offset, 4.5);
  assert.equal(slopes.finish(100 + SLOPE_SECONDS.sled * 1000 - 1), false);
  assert.equal(slopes.finish(100 + SLOPE_SECONDS.sled * 1000), true);
  assert.equal(slopes.forRider('a'), undefined);
  assert.equal(slopes.forRider('b'), undefined);
});

test('a passenger may dismount without ending the driver’s ride; disconnect frees a pending sled', () => {
  const slopes = new SlopeRuns();
  const act = (id, action) => slopes.act(id, id, SLOPE.start, action, 50);
  assert.ok(act('a', { op: 'equip', gear: 'sled' }));
  assert.ok(act('b', { op: 'join', driver: 'a' }));
  assert.ok(slopes.leave('b'));
  assert.equal(slopes.forRider('a').passenger, null);
  assert.ok(act('c', { op: 'join', driver: 'a' }));
  assert.ok(slopes.leave('a'));
  assert.equal(slopes.rides.size, 0);
  assert.ok(act('c', { op: 'equip', gear: 'board' }));
  assert.equal(act('a', { op: 'join', driver: 'c' }), false);
  assert.ok(act('a', { op: 'equip', gear: 'skis' }));
  assert.equal(slopes.rides.size, 2);
  for (const bad of [{ op: 'steer', direction: 42 }, { op: 'equip', gear: 'chair' }, { op: 'join', driver: '' }])
    assert.equal(parseClientMessage(JSON.stringify({ t: 'slope', ...bad })), null);
});
