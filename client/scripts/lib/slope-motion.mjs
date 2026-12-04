// Sample the real ride presentation on a controlled clock, independent of GPU frame rate.
import { resolve } from 'node:path';
import { build } from 'vite';
import { SlopeRuns } from '../../../server/dist/shared/slopeRuns.js';
import { SLOPE } from '../../../server/dist/shared/slope.js';
import { check, clientDir } from './harness.mjs';

export async function checkSlopeMotion(browser) {
  const bundle = await build({
    root: clientDir, configFile: false, logLevel: 'error',
    build: { write: false, lib: { entry: resolve(clientDir, 'src/game/WinterSlope.ts'), name: 'SlopeModule', formats: ['iife'] } },
  });
  const code = bundle[0].output.find(file => file.type === 'chunk').code;
  const epoch = 100000;
  const runs = new SlopeRuns();
  runs.act('driver', 'driver', SLOPE.start, { op: 'equip', gear: 'sled' }, epoch);
  runs.act('rear', 'rear', SLOPE.start, { op: 'join', driver: 'driver' }, epoch);
  runs.act('driver', 'driver', SLOPE.start, { op: 'start' }, epoch);
  // The server sends in order. Different transport delays cause two packets
  // to reach the browser close together after a long silence.
  const packets = [[0, 0], [270, 250], [850, 400], [900, 800], [1180, 950], [1430, 1370]];
  const snapshots = packets.map(([received, sent]) => {
    if (sent === 400) runs.act('driver', 'driver', SLOPE.start, { op: 'steer', direction: 1, pace: -1, inputSeq: 1 }, epoch + sent);
    if (sent === 800) runs.act('driver', 'driver', SLOPE.start, { op: 'steer', direction: 0, pace: 1, inputSeq: 2 }, epoch + sent);
    return { received, sent: epoch + sent, ride: { ...runs.forRider('driver') } };
  });
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ content: code });
    const { samples, turns } = await page.evaluate(snapshots => {
      let time = 0;
      Object.defineProperty(performance, 'now', { value: () => time });
      function createView(id) {
        let receive;
        const net = { id, online: true, on(handlers) { receive = handlers.slopeState; }, slope() {} };
        const player = { position: { x: 0, z: 0 }, rideAt() {} };
        const slope = new window.SlopeModule.WinterSlope(player, { yaw: Math.PI }, net, () => {});
        return { slope, receive };
      }
      const samples = ['driver', 'rear'].map(id => {
        let previous, previousTime;
        let backward = 0, slowest = Infinity, separationError = 0, packetJump = 0;
        const { slope, receive } = createView(id);
        const sample = () => {
          slope.update(.01, time / 1000, { x: 0, y: 0 });
          const front = slope.poseFor('driver'), rear = slope.poseFor('rear');
          const seat = id === 'driver' ? front : rear;
          if (previous) {
            backward = Math.max(backward, previous.z - seat.z);
            if (time > previousTime) slowest = Math.min(slowest, 1000 * (seat.z - previous.z) / (time - previousTime));
          }
          previous = seat;
          previousTime = time;
          const gap = Math.hypot(front.x - rear.x, front.z - rear.z);
          separationError = Math.max(separationError, Math.abs(gap - 1.04));
          return seat;
        };
        for (time = 0; time <= 2200; time += 10) {
          const packet = snapshots.find(message => message.received === time);
          if (packet) {
            const before = previous && sample();
            receive([packet.ride], packet.sent);
            const after = sample();
            if (before) packetJump = Math.max(packetJump, Math.hypot(after.x - before.x, after.z - before.z));
          } else sample();
        }
        return { id, backward, slowest, separationError, packetJump, x: previous.x, z: previous.z };
      });
      const turns = [.3, .55, 1].map(x => {
        time = 0;
        const { slope, receive } = createView('driver');
        receive([snapshots[0].ride], snapshots[0].sent);
        for (; time <= 200; time += 10) slope.update(.01, time / 1000, { x, y: 0 });
        return Math.abs(slope.poseFor('driver').yaw);
      });
      return { samples, turns };
    }, snapshots);
    for (const sample of samples) {
      check(sample.id + ' keeps travelling downhill across uneven snapshots', sample.backward < .001 && sample.slowest > 0,
        'maximum backward movement ' + sample.backward.toFixed(3) + ' m, minimum forward speed ' + sample.slowest.toFixed(2) + ' m/s');
      check(sample.id + ' remains seated without instant position jumps on receipt', sample.packetJump < .02 && sample.separationError < .001,
        'largest jump ' + sample.packetJump.toFixed(3) + ' m');
    }
    check('driver and passenger views agree on the final sled seat spacing',
      Math.abs(Math.hypot(samples[0].x - samples[1].x, samples[0].z - samples[1].z) - 1.04) < .01);
    check('light, medium and full stick deflections make progressively wider turns over the same time',
      turns[0] > 0 && turns[0] < turns[1] * .75 && turns[1] < turns[2] * .75,
      turns.map(yaw => (yaw * 180 / Math.PI).toFixed(1) + '°').join(', '));
  } finally {
    await page.close();
  }
}
