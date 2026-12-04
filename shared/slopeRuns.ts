import { SLOPE, SLOPE_SECONDS, rideElapsed, ridePath, type SlopeAction, type SlopeRide } from './slope.js';

/** Ephemeral seating, like campfire logs. Keys are connection IDs, never account IDs. */
export class SlopeRuns {
  readonly rides = new Map<string, SlopeRide>();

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
    if (action.op === 'leave') return this.leave(id);
    if (action.op === 'steer') {
      if (!ride || ride.driver !== id || ride.startedAt === null) return false;
      const pace = action.pace ?? 0;
      if (ride.direction === action.direction && ride.pace === pace) return false;
      const path = ridePath(ride, now);
      ride.offset = path.offset;
      ride.elapsedMs = path.elapsedMs;
      ride.tangent = path.tangent;
      ride.steeredAt = now;
      ride.direction = action.direction;
      ride.pace = pace;
      return true;
    }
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
    this.rides.set(id, { driver: id, name, passenger: null, gear: action.gear, startedAt: null, steeredAt: now, offset, direction: 0, elapsedMs: 0, pace: 0 });
    return true;
  }

  finish(now: number) {
    let changed = false;
    for (const r of this.rides.values()) {
      if (r.startedAt !== null && rideElapsed(r, now) >= SLOPE_SECONDS[r.gear] * 1000) {
        this.rides.delete(r.driver);
        changed = true;
      }
    }
    return changed;
  }
}
