import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SlopeRuns } from '../dist/shared/slopeRuns.js';
import { SLOPE, SLOPE_SECONDS, parseClientMessage, ridePose } from '../dist/shared/protocol.js';
import { SLOPE_COURSES, courseCenter, courseHeight, courseLocal, dismountPose, slopeCenter, steerRide } from '../dist/shared/slope.js';

test('driver and passenger leave the flagged course together and can ride again', () => {
  const slopes = new SlopeRuns();
  const act = (id, action, now = 100, position = SLOPE.start) => slopes.act(id, id, position, action, now);
  assert.equal(act('a', { op: 'equip', gear: 'sled' }, 100, { x: 0, z: 0 }), false);
  assert.ok(act('a', { op: 'equip', gear: 'sled' }));
  assert.ok(act('b', { op: 'join', driver: 'a' }));
  assert.equal(act('c', { op: 'join', driver: 'a' }), false);
  assert.equal(act('b', { op: 'start' }), false);
  assert.ok(act('a', { op: 'start' }));
  assert.equal(act('b', { op: 'steer', direction: -1 }), false);
  const ride = slopes.forRider('b');
  const start = ridePose(ride, 100);
  assert.equal(start.yaw, 0);
  assert.equal(SLOPE.end.z - SLOPE.start.z, 180);
  let outcomes = [];
  for (let now = 100; !outcomes.length && now < 60100; now += 100) {
    const p = ridePose(ride, now), rear = ridePose(ride, now, true);
    assert.equal(p.x, start.x, 'without input the driver stays on a straight heading');
    assert.ok(Math.abs(Math.hypot(p.x - rear.x, p.z - rear.z) - 1.04) < .001);
    outcomes = slopes.advance(now);
    if (!outcomes.length) assert.ok(Math.abs(p.x - slopeCenter(p.z)) <= SLOPE.width);
  }
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].reason, 'offCourse');
  const exit = ridePose(ride, outcomes[0].at);
  assert.ok(exit.z < SLOPE.end.z, 'a passive descent must miss a bend before the runout');
  assert.ok(Math.abs(exit.x - slopeCenter(exit.z)) >= SLOPE.width - .01);
  assert.equal(outcomes[0].ride.passenger, 'b');
  assert.equal(slopes.forRider('a'), undefined);
  assert.equal(slopes.forRider('b'), undefined);
  assert.deepEqual(slopes.advance(60100), []);
  assert.ok(act('b', { op: 'equip', gear: 'sled' }, 60100));
  assert.ok(act('a', { op: 'join', driver: 'b' }, 60100));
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
    { op: 'steer', direction: 1, inputSeq: -1 }, { op: 'steer', direction: 1, inputSeq: 1.5 },
    { op: 'equip', gear: 'chair' }, { op: 'equip', gear: 'skis', course: 'unknown' }, { op: 'join', driver: '' }])
    assert.equal(parseClientMessage(JSON.stringify({ t: 'slope', ...bad })), null);
});

test('each party boards at the common station and departs on its driver’s selected course', () => {
  const runs = new SlopeRuns();
  const act = (id, action, now = 0) => runs.act(id, id, SLOPE.start, action, now);
  for (const id of ['bethlehem', 'library']) {
    assert.ok(act(id, { op: 'equip', gear: 'sled', course: id }));
    assert.ok(act(id + '-rear', { op: 'join', driver: id }));
    const ride = runs.forRider(id + '-rear');
    assert.equal(ride.course, id);
    assert.equal(ride, runs.forRider(id));
    const parked = ridePose(ride, 0);
    assert.ok(Math.hypot(parked.x - SLOPE.start.x, parked.z - SLOPE.start.z) < 4);
  }
  assert.ok(act('bethlehem', { op: 'start' }));
  assert.equal(runs.forRider('library-rear').startedAt, null);
  assert.ok(act('library', { op: 'start' }));
  for (const id of ['bethlehem', 'library']) {
    const crest = SLOPE_COURSES[id].start;
    const ride = runs.forRider(id);
    for (const rear of [false, true]) {
      const p = ridePose(ride, 0, rear);
      assert.ok(Math.hypot(p.x - crest.x, p.z - crest.z) < 4);
    }
  }
  const exits = runs.advance(20000);
  assert.equal(exits.length, 2);
  for (const exit of exits) {
    assert.equal(exit.reason, 'offCourse');
    for (const rear of [false, true]) {
      const p = dismountPose(exit, rear);
      assert.ok(Math.hypot(p.x - SLOPE.start.x, p.z - SLOPE.start.z) <= SLOPE.reach);
    }
  }
});

test('snapshots from before course selection retain the original winter run and both seats', () => {
  const original = SLOPE_COURSES.winter;
  assert.deepEqual(original.start, { x: 24, z: 36 });
  assert.deepEqual(original.end, { x: 24, z: 216 });
  assert.equal(original.bend, 16);
  const legacy = { driver: 'a', passenger: 'b', gear: 'sled', startedAt: 100, steeredAt: 100,
    offset: -2.4, elapsedMs: 0, tangent: .2, direction: -1, pace: -1 };
  for (const now of [100, 600, 1200]) {
    for (const rear of [false, true]) {
      assert.deepEqual(ridePose(legacy, now, rear), ridePose({ ...legacy, course: 'winter' }, now, rear));
    }
  }
});

test('the village sweeps around one side while the forest and library require alternating lines', () => {
  const { winter, bethlehem, library } = SLOPE_COURSES;
  for (const [course, corners] of [[bethlehem, 1], [winter, 2], [library, 3]]) {
    // Count bends that actually require a rider to leave a straight line from the crest.
    const sides = [];
    for (let along = 0; along <= course.length; along += 1) {
      const across = courseCenter(course, along);
      if (Math.abs(across) > course.width && sides.at(-1) !== Math.sign(across)) sides.push(Math.sign(across));
    }
    assert.equal(sides.length, corners, course.name + ' has distinct turns outside the straight-ahead lane');
    assert.ok(Math.abs(courseCenter(course, 0)) < .01 && Math.abs(courseCenter(course, course.length)) < .01);
    let lastHeight = course.startHeight;
    for (let along = 1; along <= course.length; along += 1) {
      const height = courseHeight(course, along);
      assert.ok(height <= lastHeight + .001, course.name + ' stays downhill');
      lastHeight = height;
    }
    assert.ok(Math.abs(courseHeight(course, course.length) - course.endHeight) < .01);
  }
  const grade = course => (course.startHeight - course.endHeight) / course.length;
  assert.ok(bethlehem.width > winter.width && winter.width > library.width);
  assert.ok(grade(bethlehem) < grade(winter) && grade(winter) < grade(library));
  // Compare interior stretches, away from the level entrance and runout.
  const pitches = [];
  for (let along = library.length * .1; along < library.length * .85; along += 3) {
    pitches.push((courseHeight(library, along) - courseHeight(library, along + 5)) / 5);
  }
  assert.ok(Math.max(...pitches) - Math.min(...pitches) > .08, 'library shelves feel different from its steep rolls');
});

test('an older turn cannot overwrite the latest release', () => {
  const runs = new SlopeRuns();
  const act = (action, now) => runs.act('rider', 'rider', SLOPE.start, action, now);
  act({ op: 'equip', gear: 'skis' }, 0);
  act({ op: 'start' }, 0);
  assert.ok(act({ op: 'steer', direction: 0, inputSeq: 2 }, 100), 'release is acknowledged even if already neutral');
  assert.equal(act({ op: 'steer', direction: 1, inputSeq: 1 }, 200), false);
  assert.equal(act({ op: 'steer', direction: 1, inputSeq: 2 }, 300), false);
  const ride = runs.forRider('rider');
  assert.equal(ride.inputSeq, 2);
  assert.equal(ridePose(ride, 500).yaw, 0);
});

test('short taps keep their duration when both key edges arrive together', () => {
  const runs = new SlopeRuns();
  const act = (id, action, now) => runs.act(id, id, SLOPE.start, action, now);
  for (const [id, hold] of [['short', 35], ['longer', 90]]) {
    act(id, { op: 'equip', gear: 'skis' }, 0);
    act(id, { op: 'start' }, 0);
    assert.ok(act(id, { op: 'steer', direction: 1, inputSeq: 1, inputAt: 300 - hold }, 300));
    assert.ok(act(id, { op: 'steer', direction: 0, inputSeq: 2, inputAt: 300 }, 300));
  }
  const short = ridePose(runs.forRider('short'), 500), longer = ridePose(runs.forRider('longer'), 500);
  assert.ok(short.yaw > 0 && longer.yaw > short.yaw * 2);
  assert.ok(short.x > SLOPE.start.x && longer.x > short.x);

  act('fine', { op: 'equip', gear: 'skis' }, 0);
  act('fine', { op: 'start' }, 0);
  act('fine', { op: 'steer', direction: 1 }, 100);
  act('fine', { op: 'steer', direction: 0 }, 250);
  const degrees = ridePose(runs.forRider('fine'), 500).yaw * 180 / Math.PI;
  assert.ok(degrees > 7 && degrees < 12, 'a 150ms keypress makes a small correction: ' + degrees.toFixed(1) + ' degrees');
});

test('the flag line itself is safe, and a delayed tick catches a missed bend before the runout', () => {
  const runs = new SlopeRuns();
  runs.act('a', 'a', SLOPE.start, { op: 'equip', gear: 'skis' }, 0);
  runs.act('a', 'a', SLOPE.start, { op: 'start' }, 0);
  const ride = runs.forRider('a');
  for (const side of [-1, 1]) {
    assert.equal(ridePose({ ...ride, offset: side * SLOPE.width }, 0).offCourse, false);
    assert.equal(ridePose({ ...ride, offset: side * (SLOPE.width + .001) }, 0).offCourse, true);
  }
  const duration = SLOPE_SECONDS.skis * 1000;
  assert.equal(ridePose(ride, duration).offCourse, false, 'the straight line re-enters at the finish');
  const [end] = runs.advance(duration + 1000);
  assert.equal(end.reason, 'offCourse');
  assert.ok(end.at < duration);
});

test('a boosted skier who crosses and re-enters the flag line between server ticks returns to the station', () => {
  const runs = new SlopeRuns();
  runs.act('rider', 'rider', SLOPE.start, { op: 'equip', gear: 'skis' }, 0);
  runs.act('rider', 'rider', SLOPE.start, { op: 'start' }, 0);
  const ride = runs.forRider('rider');
  // At 64% of the descent, start 6 mm inside the right edge while turning back toward the course.
  Object.assign(ride, { elapsedMs: .64 * SLOPE_SECONDS.skis * 1000, pace: 1, tangent: -.485, direction: -1 });
  ride.offset = slopeCenter(ridePose(ride, 0).z) - SLOPE.start.x + SLOPE.width - .006;
  assert.equal(ridePose(ride, 0).offCourse, false);
  assert.equal(ridePose(ride, 25).offCourse, true);
  assert.equal(ridePose(ride, 50).offCourse, false);
  const [exit] = runs.advance(50);
  assert.equal(exit?.reason, 'offCourse');
  assert.ok(exit.at > 0 && exit.at < 50);
});

test('accelerating, coasting and braking change distance without discontinuities for every mount', () => {
  for (const gear of Object.keys(SLOPE_SECONDS)) {
    const runs = new SlopeRuns();
    const duration = SLOPE_SECONDS[gear] * 1000;
    const act = (id, action, now = 0) => runs.act(id, id, SLOPE.start, action, now);
    for (const id of ['fast', 'coast', 'slow']) {
      act(id, { op: 'equip', gear });
      act(id, { op: 'start' });
    }
    const changeAt = duration / 36;
    const releaseAt = duration / 18;
    const cruise = ridePose(runs.forRider('coast'), changeAt);
    for (const [id, pace] of [['fast', 1], ['slow', -1]]) {
      assert.ok(act(id, { op: 'steer', direction: 0, pace }, changeAt));
      assert.equal(ridePose(runs.forRider(id), changeAt).z, cruise.z);
    }
    const coast = ridePose(runs.forRider('coast'), releaseAt);
    for (const [id, pace] of [['fast', 1], ['slow', -1]]) {
      const ride = runs.forRider(id);
      const z = ridePose(ride, releaseAt).z;
      assert.ok((z - coast.z) * pace > .1, gear + ' pace changes ground covered');
      assert.ok(act(id, { op: 'steer', direction: 0, pace: 0 }, releaseAt));
      assert.equal(ridePose(ride, releaseAt).z, z, 'releasing keeps position continuous');
    }
  }
});

for (const course of Object.values(SLOPE_COURSES)) test(course.id + ' preserves triple speed for every gear and pace', () => {
  // b591a02's neutral durations and distance curve are the reference for this speed change.
  const previousSeconds = { sled: 28.8, skis: 23.4, board: 26.1 };
  const previousDistance = t => course.length * (18 * t + 7 * t ** 2 + 3 * t ** 3) / 28;
  for (const [gear, seconds] of Object.entries(previousSeconds)) {
    assert.ok(Math.abs(3 * SLOPE_SECONDS[gear] - seconds) < 1e-10);
    for (const pace of [-1, 0, 1]) {
      const runs = new SlopeRuns();
      const act = a => runs.act('rider', 'rider', SLOPE.start, a, 0);
      act({ op: 'equip', gear, course: course.id });
      act({ op: 'start' });
      act({ op: 'steer', direction: 0, pace });
      const ride = runs.forRider('rider');
      const previousDuration = seconds * (course.length / 180) / (1 + .4 * pace);
      for (const progress of [.02, .5, .98]) {
        const next = progress + .01;
        const before = ridePose(ride, progress * previousDuration * 1000 / 3);
        const after = ridePose(ride, next * previousDuration * 1000 / 3);
        const from = courseLocal(course, before.x, before.z).along, to = courseLocal(course, after.x, after.z).along;
        assert.ok(Math.abs(from - previousDistance(progress)) < 1e-8);
        const oldSpeed = (previousDistance(next) - previousDistance(progress)) / (.01 * previousDuration);
        const newSpeed = (to - from) / (.01 * previousDuration / 3);
        assert.ok(Math.abs(newSpeed - 3 * oldSpeed) < 1e-8, gear + ' at pace ' + pace + ', progress ' + progress);
      }
    }
  }
});

test('releasing a turn holds its heading, with the passenger still seated behind the driver', () => {
  for (const direction of [-1, 1]) {
    const runs = new SlopeRuns();
    const act = (id, action, now = 0) => runs.act(id, id, SLOPE.start, action, now);
    act('driver', { op: 'equip', gear: 'sled' });
    act('passenger', { op: 'join', driver: 'driver' });
    act('driver', { op: 'start' });
    const ride = runs.forRider('driver');
    const now = SLOPE_SECONDS.sled * 1000 * .1;
    assert.equal(act('passenger', { op: 'steer', direction, pace: 1 }, now), false);
    assert.ok(act('driver', { op: 'steer', direction }, now));
    const released = now + 250;
    const atTurn = ridePose(ride, released);
    assert.ok(atTurn.yaw * direction > 0);
    assert.ok(act('driver', { op: 'steer', direction: 0 }, released));
    const after = ridePose(ride, released + 200);
    assert.ok(Math.abs(after.yaw - atTurn.yaw) < 1e-7);
    assert.ok(Math.abs((after.x - atTurn.x) / (after.z - atTurn.z) - Math.tan(atTurn.yaw)) < 1e-5);
    const rear = ridePose(runs.forRider('passenger'), released + 200, true);
    assert.ok(Math.abs((after.x - rear.x) - 1.04 * Math.sin(after.yaw)) < .001);
    assert.ok(Math.abs((after.z - rear.z) - 1.04 * Math.cos(after.yaw)) < .001);
  }
});

test('every mount responds to a short press and can reverse a hard turn within a third of a second', () => {
  for (const gear of Object.keys(SLOPE_SECONDS)) {
    for (const pace of [-1, 0, 1]) {
      const runs = new SlopeRuns();
      const act = (action, now = 0) => runs.act('driver', 'driver', SLOPE.start, action, now);
      act({ op: 'equip', gear });
      act({ op: 'start' });
      act({ op: 'steer', direction: 1, pace });
      const ride = runs.forRider('driver');
      assert.ok(ridePose(ride, 200).yaw > .2, gear + ' responds even to a short press');
      const turning = ridePose(ride, 700);
      const checkpoint = { ...ride };
      steerRide(checkpoint, 1, pace, 400);
      const continued = ridePose(checkpoint, 700);
      assert.ok(Math.hypot(continued.x - turning.x, continued.z - turning.z, continued.yaw - turning.yaw) < 1e-8,
        'recording a new position mid-turn preserves the remaining path at the selected pace');
      assert.ok(turning.yaw > .65);
      const oppositePace = pace === 1 ? -1 : 1;
      assert.ok(act({ op: 'steer', direction: -1, pace: oppositePace }, 700));
      const reversed = ridePose(ride, 700);
      assert.ok(Math.hypot(reversed.x - turning.x, reversed.z - turning.z) < .00001);
      assert.ok(Math.abs(reversed.yaw - turning.yaw) < .00001, 'changing direction preserves orientation at the input instant');
      assert.ok(ridePose(ride, 1030).yaw < -.04, 'the opposing press crosses through straight ahead');
      const left = ridePose(ride, 1100);
      assert.ok(act({ op: 'steer', direction: 0, pace: 0 }, 1100));
      const coast = ridePose(ride, 1400);
      assert.ok(Math.abs(coast.yaw - left.yaw) < .00001 && coast.x < left.x);
    }
  }
});

for (const course of Object.values(SLOPE_COURSES)) test(course.id + ' can be steered to its runout on every mount', () => {
  for (const gear of Object.keys(SLOPE_SECONDS)) {
    const runs = new SlopeRuns();
    const act = (action, now = 0) => runs.act('rider', 'rider', SLOPE.start, action, now);
    act({ op: 'equip', gear, course: course.id });
    act({ op: 'start' });
    const ride = runs.forRider('rider');
    const duration = SLOPE_SECONDS[gear] * 1000 * course.length / 180;
    const turns = new Set();
    const speeds = [];
    let previousAlong = 0;
    const sampleSeconds = duration / 20 / 1000;
    for (let frame = 0; frame < 100; frame++) {
      const now = duration * frame / 100;
      assert.deepEqual(runs.advance(now), [], 'the rider stays within the flags');
      const { x, z, yaw } = ridePose(ride, now);
      const { along, across } = courseLocal(course, x, z);
      if (frame > 0 && frame % 5 === 0) {
        speeds.push((along - previousAlong) / sampleSeconds);
        previousAlong = along;
      }
      const lookAhead = 10;
      const difference = (courseCenter(course, along + lookAhead) - across) / lookAhead - Math.tan(yaw - course.yaw);
      const direction = Math.abs(difference) > .05 ? Math.sign(difference) : 0;
      if (direction !== 0) turns.add(direction);
      act({ op: 'steer', direction }, now);
    }
    const finish = ridePose(ride, duration);
    const finishLocal = courseLocal(course, finish.x, finish.z);
    speeds.push((finishLocal.along - previousAlong) / sampleSeconds);
    const first = speeds[0], middle = speeds[Math.floor(speeds.length / 2)], last = speeds.at(-1);
    assert.ok(first > 0 && middle > first * 1.2 && last > first * 2,
      gear + ' neutral downhill metres per second: ' + [first, middle, last].map(v => v.toFixed(2)).join(', '));
    const gains = speeds.slice(1).map((speed, i) => speed - speeds[i]);
    assert.ok(gains[0] > 0 && gains.every((gain, i) => i === 0 || gain > gains[i - 1] + 1e-6),
      gear + ' gains more speed in each successive equal-time interval');
    assert.deepEqual([...turns].sort(), [-1, 1]);
    assert.ok(Math.abs(finishLocal.along - course.length) < .001 && Math.abs(finishLocal.across) <= course.width);
    assert.ok(Math.hypot(finish.x - course.end.x, finish.z - course.end.z) <= course.width);
    assert.deepEqual(runs.advance(duration).map(outcome => outcome.reason), ['finished']);
    assert.deepEqual(runs.advance(duration + 1000), []);
  }
});
