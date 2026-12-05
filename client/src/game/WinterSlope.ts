import { SLOPE, SLOPE_COURSES, SLOPE_INPUT_WINDOW_MS, canReturnToSlopeStation, dismountPose, rideCourse, ridePose, slopeSeat, steerRide,
  type Direction, type SlopeAction, type SlopeCourse, type SlopeCourseId, type SlopeEnd, type SlopeGear, type SlopeRide, type TurnStrength } from '../../../shared/protocol';
import { SlopeRuns } from '../../../shared/slopeRuns';
import type { PlayerController } from '../entities/PlayerController';
import type { NetClient } from '../net/NetClient';
import type { CameraRig } from '../systems/CameraRig';
import type { MoveIntent } from '../systems/Input';
import { button, el, Modal } from '../ui/dom';
import '../ui/WinterSlope.css';

const equipment = { sled: '썰매', skis: '스키', board: '스노보드' } as const;
const axis = (value: number): Direction => value > .12 ? 1 : value < -.12 ? -1 : 0;

export class WinterSlope {
  private readonly modal = new Modal('slope-overlay', '겨울 슬로프');
  private readonly body = el('div', 'slope-body');
  private rides: SlopeRide[] = [];
  private readonly riders = new Map<string, SlopeRide>();
  private frameTime = 0;
  private menuKey = '';
  private preparing?: Promise<unknown>;
  private selectedCourse: SlopeCourseId = 'winter';
  private lastDismount?: { x: number; z: number };
  private readonly solo: SlopeRuns | null;
  private clockOffset = 0;
  private direction: Direction = 0;
  private pace: Direction = 0;
  private strength: TurnStrength = 1;
  private predicted: (SlopeRide & { inputSeq: number }) | null = null;
  private readonly corrections = new Map<string, { x: number; z: number; yaw: number; at: number; duration: number }>();

  constructor(private readonly player: PlayerController, private readonly rig: CameraRig, private readonly net: NetClient | null,
    private readonly onReturn: () => void, private readonly prepareCourse?: (course: SlopeCourse) => Promise<unknown>) {
    this.solo = net ? null : new SlopeRuns();
    this.modal.root.dataset.slope = '';
    const head = el('header', 'book-top');
    head.append(el('h2', 'book-title', '겨울 슬로프'), button('닫기', 'ghost', () => this.modal.close()));
    this.modal.sheet.classList.add('slope-sheet');
    this.modal.sheet.append(head, this.body);
    net?.on({ slopeState: (rides, now, ends) => this.receive(rides, now, ends) });
  }

  private get me() { return this.net?.id ?? 'local'; }
  get mine() { return this.riders.get(this.me) ?? null; }

  private receive(rides: SlopeRide[], now: number, ends: SlopeEnd[] = []) {
    const previous = this.mine;
    const received = performance.now();
    // During a descent the monotonic browser clock drives all seats. A late
    // packet, even for an unrelated sled, must never wind their clocks back.
    if (!this.rides.some(r => r.startedAt !== null)) {
      const offset = now - received;
      this.clockOffset = this.rides.length ? Math.max(this.clockOffset, offset) : offset;
    }
    const sampleAt = received + this.clockOffset;
    for (const ride of rides) {
      const old = this.riders.get(ride.driver);
      if (!old || old.startedAt === null || old.startedAt !== ride.startedAt) {
        this.corrections.delete(ride.driver);
        continue;
      }
      const pending = ride.driver === this.me && this.predicted;
      if (pending && (ride.inputSeq ?? 0) < pending.inputSeq) continue;
      if (!pending && old.steeredAt === ride.steeredAt && old.direction === ride.direction &&
        old.pace === ride.pace && old.inputSeq === ride.inputSeq && old.strength === ride.strength) continue;
      const before = this.displayedSeat(old, sampleAt);
      if (pending) this.predicted = null;
      const after = ridePose(ride, sampleAt);
      const x = before.x - after.x, z = before.z - after.z, yaw = before.yaw - after.yaw;
      // Larger discrepancies take longer to settle. Even under braking the
      // forward component of the correction stays slower than the descent.
      const { forward } = rideCourse(ride);
      const along = x * forward.x + z * forward.z;
      const duration = Math.max(160, 1000 * Math.max(0, along), 300 * Math.hypot(x, z), 400 * Math.abs(yaw));
      this.corrections.set(ride.driver, { x, z, yaw, at: sampleAt, duration });
    }
    this.rides = rides;
    this.riders.clear();
    for (const ride of rides) {
      this.riders.set(ride.driver, ride);
      if (ride.passenger) this.riders.set(ride.passenger, ride);
    }
    for (const id of this.corrections.keys()) {
      if (!this.riders.has(id)) this.corrections.delete(id);
    }
    const mine = this.mine;
    if (mine) this.lastDismount = undefined;
    if (!mine || mine.startedAt !== null) this.preparing = undefined;
    else if (this.prepareCourse && mine.course && mine.course !== 'winter' &&
      (previous?.driver !== mine.driver || previous?.course !== mine.course)) {
      // A guest joining the rear seat prepares the driver's actual destination.
      const preparation = this.preparing = this.prepareCourse(rideCourse(mine));
      const ready = () => {
        if (this.preparing !== preparation) return;
        this.preparing = undefined;
        if (this.modal.isOpen) this.render();
      };
      void preparation.then(ready, ready);
    }
    if (!mine || mine.driver !== this.me || mine.startedAt !== previous?.startedAt) this.predicted = null;
    if (!mine && previous) {
      const end = ends.find(e => e.ride.driver === this.me || e.ride.passenger === this.me);
      const passenger = previous.passenger === this.me;
      const last = end ? dismountPose(end, passenger) : ridePose(previous, now, passenger);
      if (!end && previous.startedAt !== null && rideCourse(previous).id !== 'winter' && (!this.net || this.net.online)) {
        this.lastDismount = { x: last.x, z: last.z };
      }
      this.player.yaw = last.yaw;
      this.player.teleport(last.x, last.z);
      this.player.avatar.setRideGear(undefined);
      this.direction = 0;
      this.pace = 0;
      this.strength = 1;
      if (end?.reason === 'offCourse') {
        this.rig.snap(this.player.position);
        this.net?.sendState({ ...SLOPE.start, y: this.player.position.y, yaw: last.yaw, speed: 0 });
        this.onReturn();
      }
    }
    if (mine && mine.startedAt !== null && (!previous || previous.startedAt === null)) {
      const course = rideCourse(mine);
      this.rig.yaw = course.yaw + Math.PI;
      if (course.id !== 'winter') {
        const pose = ridePose(mine, Math.max(sampleAt, now), mine.passenger === this.me);
        this.player.teleport(pose.x, pose.z);
        this.rig.snap(this.player.position);
      }
      this.modal.close();
    }
    if (this.modal.isOpen) this.render();
  }

  private send(action: SlopeAction) {
    const p = this.player.position;
    if (this.net) {
      if (action.op === 'equip' || action.op === 'join' || action.op === 'return') {
        this.net.sendState({ x: p.x, y: p.y, z: p.z, yaw: this.player.yaw, speed: this.player.speed });
      }
      this.net.slope(action);
      return;
    }
    if (action.op === 'return') {
      if (this.mine || !canReturnToSlopeStation(p.x, p.z, this.lastDismount)) return;
      this.lastDismount = undefined;
      this.player.teleport(SLOPE.start.x, SLOPE.start.z);
      this.rig.snap(this.player.position);
      return;
    }
    const now = Date.now();
    this.solo!.act(this.me, '나', p, action, now);
    const ends = this.solo!.advance(now);
    this.receive([...this.solo!.rides.values()].map(r => ({ ...r })), now, ends);
  }

  get label() {
    if (this.mine) return this.mine.startedAt === null ? '겨울 슬로프' : '내리기';
    const p = this.player.position;
    if (Math.hypot(p.x - SLOPE.start.x, p.z - SLOPE.start.z) <= SLOPE.reach) return '겨울 슬로프';
    if (canReturnToSlopeStation(p.x, p.z, this.lastDismount)) return '다시 타기';
    return null;
  }

  action() {
    if (this.label === '다시 타기') return this.send({ op: 'return' });
    if (this.label === '내리기') return this.send({ op: 'leave' });
    this.menuKey = '';
    this.render();
    this.modal.open();
  }

  private render() {
    const mine = this.mine;
    const openSleds = this.rides.filter(r => r.gear === 'sled' && !r.passenger && r.startedAt === null);
    const key = JSON.stringify([this.net?.online, mine?.driver, mine?.passenger, mine?.gear, mine?.course, !!this.preparing, openSleds.map(r => [r.driver, r.name, r.course])]);
    if (this.menuKey === key) return;
    this.menuKey = key;
    this.body.replaceChildren();
    if (this.net && !this.net.online) {
      this.body.append(el('p', '', '월드에 다시 연결하고 있어요.'));
      return;
    }
    if (mine) {
      const driver = mine.driver === this.me;
      const course = rideCourse(mine);
      this.body.append(el('p', '', course.id === 'winter' ? course.name + ' · ' + equipment[mine.gear]
        : `출발하면 리프트로 ${course.name} 코스 정상에 올라가요. 도착하면 ${course.name}까지 걸어갈 수 있어요.`));
      this.body.append(el('p', '', driver
        ? mine.gear === 'sled' ? mine.passenger ? '친구가 뒷자리에 앉았어요.' : '혼자 출발하거나 뒷자리에 탈 친구를 기다려요.' : '준비되면 출발하세요.'
        : mine.name + ' 님과 함께 출발을 기다려요.'));
      if (driver) {
        const depart = button(this.preparing ? '코스 준비 중…' : '출발하기', 'primary', () => this.send({ op: 'start' }));
        depart.disabled = !!this.preparing;
        this.body.append(
          el('p', '', '좌우를 살짝 눌러 방향을 잡아요. 손을 떼면 그 방향으로 계속 가요.'),
          el('p', '', '내려갈수록 빨라져요. 위로 누르면 더 빨라지고, 아래로 누르면 속도를 줄여요.'),
          el('p', '', '양쪽 경계선 사이로 내려가세요. 코스를 벗어나면 출발대로 돌아와요.'),
          depart,
        );
      }
      this.body.append(button('내리기', 'ghost', () => this.send({ op: 'leave' })));
      return;
    }
    this.body.append(el('p', '', '어느 코스로 내려갈까요?'));
    const describe = (course: SlopeCourse) => `${course.length}m · ${course.description}`;
    const detail = el('p', '', describe(SLOPE_COURSES[this.selectedCourse]));
    detail.setAttribute('aria-live', 'polite');
    const routes = el('div', 'slope-rack slope-courses');
    routes.setAttribute('role', 'group');
    routes.setAttribute('aria-label', '코스');
    for (const course of Object.values(SLOPE_COURSES)) {
      const choice = button(course.name, 'ghost', () => {
        this.selectedCourse = course.id;
        detail.textContent = describe(course);
        for (const option of routes.querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === choice));
      });
      choice.dataset.course = course.id;
      choice.setAttribute('aria-pressed', String(course.id === this.selectedCourse));
      routes.append(choice);
    }
    this.body.append(routes, detail, el('p', '', '타고 내려갈 장비를 골라 주세요.'));
    const rack = el('div', 'slope-rack');
    for (const gear of Object.keys(equipment) as SlopeGear[]) {
      const choice = button(equipment[gear], 'ghost', () => this.send({ op: 'equip', gear, course: this.selectedCourse }));
      choice.dataset.gear = gear;
      rack.append(choice);
    }
    this.body.append(rack);
    for (const r of openSleds) {
      this.body.append(button(`${rideCourse(r).name} · ${r.name} 님 썰매 뒷자리 타기`, 'primary', () => this.send({ op: 'join', driver: r.driver })));
    }
  }

  // Riding avatars, including a remote companion, are one rigid assembly.
  // Sampling both seats at this frame's time keeps them on the same sled.
  private displayedSeat(ride: SlopeRide, now: number, rear = false) {
    const local = ride.driver === this.me;
    const displayed = local ? this.predicted ?? ride : ride;
    const correction = this.corrections.get(ride.driver);
    if (correction) {
      const t = Math.max(0, now - correction.at) / correction.duration;
      if (t < 1) {
        const weight = (1 - t) * (1 - t) * (1 + 2 * t);
        const center = ridePose(displayed, now);
        return slopeSeat(center.x + weight * correction.x, center.z + weight * correction.z, center.yaw + weight * correction.yaw, rear, rideCourse(ride));
      }
      this.corrections.delete(ride.driver);
    }
    return ridePose(displayed, now, rear);
  }

  poseFor(id: string) {
    const ride = this.riders.get(id);
    if (!ride) return null;
    const rear = id === ride.passenger;
    return { ...this.displayedSeat(ride, this.frameTime, rear), gear: rear ? 'passenger' as const : ride.gear };
  }

  private steer(direction: Direction, pace: Direction, strength: TurnStrength, eventTime: number) {
    if (this.direction === direction && this.pace === pace && this.strength === strength) return;
    this.direction = direction;
    this.pace = pace;
    this.strength = strength;
    const mine = this.mine;
    if (!mine || mine.driver !== this.me || mine.startedAt === null) return;
    const localNow = performance.now();
    const inputAt = Math.max(mine.steeredAt, this.clockOffset + Math.max(localNow - SLOPE_INPUT_WINDOW_MS, Math.min(localNow, eventTime)));
    if (this.net && mine.inputSeq !== undefined) {
      // Keep the latest local path across coalesced server snapshots. Both seats
      // on this screen sample it until the server acknowledges that input.
      const predicted = this.predicted ?? { ...mine, inputSeq: mine.inputSeq };
      const inputSeq = predicted.inputSeq + 1;
      steerRide(predicted, direction, pace, Math.max(inputAt, predicted.steeredAt), strength);
      predicted.inputSeq = inputSeq;
      this.predicted = predicted;
      this.send({ op: 'steer', direction, pace, strength, inputSeq, inputAt });
    } else this.send({ op: 'steer', direction, pace, strength, inputAt });
  }

  releaseControls() { this.steer(0, 0, 1, performance.now()); }

  applyControls(move: MoveIntent, eventTime = performance.now()) {
    const mine = this.mine;
    if (!mine || mine.driver !== this.me || mine.startedAt === null) return;
    const screenRight = Math.cos(this.rig.yaw - rideCourse(mine).yaw) < 0 ? -1 : 1;
    const direction = axis(move.x * screenRight);
    const amount = Math.abs(move.x);
    // Full diagonal keyboard input is 1/√2. Shallow thumb deflections
    // carve more gently without sacrificing keyboard countersteering.
    const strength: TurnStrength = !direction || amount >= .7 ? 1 : amount >= .4 ? .5 : .25;
    this.steer(direction, axis(move.y), strength, eventTime);
  }

  update(dt: number, elapsed: number, move: MoveIntent): boolean {
    if (this.net && !this.net.online && this.rides.length) this.receive([], performance.now() + this.clockOffset);
    const now = this.frameTime = performance.now() + this.clockOffset;
    const ride = this.mine;
    if (!ride) {
      const p = this.player.position;
      if (this.lastDismount && Math.hypot(p.x - SLOPE.start.x, p.z - SLOPE.start.z) <= SLOPE.reach) this.lastDismount = undefined;
      return false;
    }
    const passenger = this.me === ride.passenger;
    const ends = this.solo?.advance(now);
    if (ends?.length) {
      this.receive([], now, ends);
      return true;
    }
    this.applyControls(move);
    if (!this.mine) return true;
    const pose = this.displayedSeat(this.mine, now, passenger);
    this.player.rideAt(pose.x, pose.z, pose.yaw, passenger ? 'passenger' : ride.gear, dt, elapsed);
    return true;
  }

  dispose() { this.modal.close(); }
}
