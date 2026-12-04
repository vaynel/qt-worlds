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
  for (const bad of [{ op: 'steer', direction: 42 }, { op: 'steer', direction: 1, pace: 2 },
    { op: 'equip', gear: 'chair' }, { op: 'join', driver: '' }])
    assert.equal(parseClientMessage(JSON.stringify({ t: 'slope', ...bad })), null);
});

test('accelerating, coasting and braking change distance and arrival time for all three mounts', () => {
  for (const gear of Object.keys(SLOPE_SECONDS)) {
    const runs = new SlopeRuns();
    const duration = SLOPE_SECONDS[gear] * 1000;
    const act = (id, action, now = 0) => runs.act(id, id, SLOPE.start, action, now);
    for (const id of ['fast', 'coast', 'slow']) {
      act(id, { op: 'equip', gear });
      act(id, { op: 'start' });
    }
    const changeAt = duration / 4;
    const releaseAt = duration / 2;
    const cruise = ridePose(runs.forRider('coast'), changeAt);
    for (const [id, pace] of [['fast', 1], ['slow', -1]]) {
      assert.ok(act(id, { op: 'steer', direction: 0, pace }, changeAt));
      assert.equal(ridePose(runs.forRider(id), changeAt).z, cruise.z);
    }
    const coast = ridePose(runs.forRider('coast'), releaseAt);
    for (const [id, pace] of [['fast', 1], ['slow', -1]]) {
      const ride = runs.forRider(id);
      const z = ridePose(ride, releaseAt).z;
      assert.ok((z - coast.z) * pace > 1, gear + ' pace changes ground covered');
      assert.ok(act(id, { op: 'steer', direction: 0, pace: 0 }, releaseAt));
      assert.equal(ridePose(ride, releaseAt).z, z, 'releasing keeps position continuous');
    }
    runs.finish(duration - 1);
    assert.equal(runs.forRider('fast'), undefined);
    assert.ok(runs.forRider('coast'));
    runs.finish(duration);
    assert.equal(runs.forRider('coast'), undefined);
    assert.ok(runs.forRider('slow'));
    runs.finish(duration * 2);
    assert.equal(runs.forRider('slow'), undefined);
  }
});

test('steering into a bend turns both the rider and their shared sled', () => {
  for (const [direction, fraction] of [[1, .45], [-1, .12]]) {
    const runs = new SlopeRuns();
    const act = (id, action, now = 0) => runs.act(id, id, SLOPE.start, action, now);
    act('driver', { op: 'equip', gear: 'sled' });
    act('passenger', { op: 'join', driver: 'driver' });
    act('driver', { op: 'start' });
    const now = SLOPE_SECONDS.sled * 1000 * fraction;
    const ride = runs.forRider('driver');
    const start = ridePose(ride, now);
    assert.ok(start.yaw * direction < 0, 'the unsteered trail bends against the input');
    assert.equal(act('passenger', { op: 'steer', direction, pace: 1 }, now), false);
    assert.ok(act('driver', { op: 'steer', direction, pace: 0 }, now));
    const before = ridePose(ride, now + 500), after = ridePose(ride, now + 650);
    assert.ok((after.x - before.x) * direction > 0, 'lateral movement follows the turn');
    assert.ok(after.yaw * direction > 0, 'mount faces toward the turn');
    const rear = ridePose(runs.forRider('passenger'), now + 650, true);
    assert.ok(Math.abs((after.x - rear.x) - 1.04 * Math.sin(after.yaw)) < .001);
    assert.ok(Math.abs((after.z - rear.z) - 1.04 * Math.cos(after.yaw)) < .001);
  }
});
