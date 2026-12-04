import { SLOPE, SLOPE_INPUT_WINDOW_MS, rideFinishAt, ridePath, steerRide, type SlopeAction, type SlopeEnd, type SlopeRide } from './slope.js';

/** Ephemeral seating, like campfire logs. Keys are connection IDs, never account IDs. */
export class SlopeRuns {
  readonly rides = new Map<string, SlopeRide>();
  private readonly checkedAt = new WeakMap<SlopeRide, number>();
  private ended: SlopeEnd[] = [];

  forRider(id: string) {
    return this.rides.get(id) ?? [...this.rides.values()].find(r => r.passenger === id);
  }

  leave(id: string) {
    const ride = this.forRider(id);
    if (!ride) return false;
    if (ride.driver === id) this.rides.delete(id);
    else ride.passenger = null;
    return true;
  }

  act(id: string, name: string, position: { x: number; z: number }, action: Exclude<SlopeAction, { op: 'return' }>, now: number) {
    const ride = this.forRider(id);
    if (action.op === 'steer') {
      if (!ride || ride.driver !== id || ride.startedAt === null) return false;
      const pace = action.pace ?? 0;
      const strength = action.strength ?? 1;
      if (action.inputSeq !== undefined && action.inputSeq <= (ride.inputSeq ?? 0)) return false;
      // Ordered socket messages can arrive in the same tick. Preserve the
      // spacing of recent key edges without letting a client rewind a run.
      const at = Math.max(ride.steeredAt, now - SLOPE_INPUT_WINDOW_MS, Math.min(now, action.inputAt ?? now));
      if (this.resolve(ride, at)) return false;
      if (action.inputSeq !== undefined) ride.inputSeq = action.inputSeq;
      if (ride.direction === action.direction && ride.pace === pace && (ride.strength ?? 1) === strength) return action.inputSeq !== undefined;
      steerRide(ride, action.direction, pace, at, strength);
      return true;
    }
    if (ride && this.resolve(ride, now)) return false;
    if (action.op === 'leave') return this.leave(id);
    if (action.op === 'start') {
      if (!ride || ride.driver !== id || ride.startedAt !== null) return false;
      ride.startedAt = ride.steeredAt = now;
      return true;
    }
    if (ride || Math.hypot(position.x - SLOPE.start.x, position.z - SLOPE.start.z) > SLOPE.reach) return false;
    if (action.op === 'join') {
      const tandem = this.rides.get(action.driver);
      if (!tandem || tandem.gear !== 'sled' || tandem.passenger || tandem.startedAt !== null) return false;
      tandem.passenger = id;
      return true;
    }
    if (action.op !== 'equip') return false;
    const offset = { sled: -2.4, skis: 0, board: 2.4 }[action.gear];
    this.rides.set(id, { driver: id, name, passenger: null, gear: action.gear, course: action.course ?? 'winter', startedAt: null, steeredAt: now, offset, direction: 0, elapsedMs: 0, pace: 0, inputSeq: 0 });
    return true;
  }

  private resolve(ride: SlopeRide, now: number) {
    if (ride.startedAt === null) return false;
    const finishAt = rideFinishAt(ride);
    const until = Math.min(now, finishAt);
    // Check the intervening path too: a backgrounded solo game can resume
    // past several bends, and a straight line can leave and re-enter the piste.
    let at = this.checkedAt.get(ride) ?? ride.startedAt;
    while (at < until) {
      // At full boost skis can cover over two metres in 50 ms. Keep each
      // boundary check within about 0.8 m even at the fastest part of the run.
      at = Math.min(at + 1000 / 60, until);
      if (ridePath(ride, at).offCourse) {
        this.ended.push({ ride, at, reason: 'offCourse' });
        this.rides.delete(ride.driver);
        return true;
      }
    }
    this.checkedAt.set(ride, until);
    if (now < finishAt) return false;
    this.ended.push({ ride, at: finishAt, reason: 'finished' });
    this.rides.delete(ride.driver);
    return true;
  }

  advance(now: number): SlopeEnd[] {
    for (const ride of this.rides.values()) this.resolve(ride, now);
    const events = this.ended;
    this.ended = [];
    return events;
  }
}
