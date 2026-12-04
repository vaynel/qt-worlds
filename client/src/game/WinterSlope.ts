import { SLOPE, ridePose, type Direction, type SlopeAction, type SlopeGear, type SlopeRide } from '../../../shared/protocol';
import { SlopeRuns } from '../../../shared/slopeRuns';
import type { PlayerController } from '../entities/PlayerController';
import type { NetClient } from '../net/NetClient';
import type { CameraRig } from '../systems/CameraRig';
import type { MoveIntent } from '../systems/Input';
import { button, el, Modal } from '../ui/dom';
import '../ui/WinterSlope.css';

const equipment = { sled: '썰매', skis: '스키', board: '스노보드' } as const;
const axis = (value: number): Direction => value > .2 ? 1 : value < -.2 ? -1 : 0;

export class WinterSlope {
  private readonly modal = new Modal('slope-overlay', '겨울 슬로프');
  private readonly body = el('div', 'slope-body');
  private rides: SlopeRide[] = [];
  private readonly riders = new Map<string, SlopeRide>();
  private frameTime = 0;
  private menuKey = '';
  private readonly solo: SlopeRuns | null;
  private clockOffset = 0;
  private direction: Direction = 0;
  private pace: Direction = 0;

  constructor(private readonly player: PlayerController, private readonly rig: CameraRig, private readonly net: NetClient | null) {
    this.solo = net ? null : new SlopeRuns();
    this.modal.root.dataset.slope = '';
    const head = el('header', 'book-top');
    head.append(el('h2', 'book-title', '겨울 슬로프'), button('닫기', 'ghost', () => this.modal.close()));
    this.modal.sheet.classList.add('slope-sheet');
    this.modal.sheet.append(head, this.body);
    net?.on({ slopeState: (rides, now) => this.receive(rides, now) });
  }

  private get me() { return this.net?.id ?? 'local'; }
  get mine() { return this.riders.get(this.me) ?? null; }

  private receive(rides: SlopeRide[], now: number) {
    const previous = this.mine;
    this.clockOffset = now - performance.now();
    this.rides = rides;
    this.riders.clear();
    for (const ride of rides) {
      this.riders.set(ride.driver, ride);
      if (ride.passenger) this.riders.set(ride.passenger, ride);
    }
    const mine = this.mine;
    if (!mine && previous) {
      const last = ridePose(previous, now, previous.passenger === this.me);
      this.player.teleport(last.x, last.z);
      this.player.avatar.setRideGear(undefined);
      this.direction = 0;
      this.pace = 0;
    }
    if (mine && mine.startedAt !== null && (!previous || previous.startedAt === null)) {
      this.rig.yaw = Math.PI;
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
    if (action.op === 'return') { this.player.teleport(SLOPE.start.x, SLOPE.start.z); return; }
    const now = Date.now();
    this.solo!.act(this.me, '나', p, action, now);
    this.receive([...this.solo!.rides.values()].map(r => ({ ...r })), now);
  }

  get label() {
    if (this.mine) return this.mine.startedAt === null ? '겨울 슬로프' : '내리기';
    const p = this.player.position;
    if (Math.hypot(p.x - SLOPE.start.x, p.z - SLOPE.start.z) <= SLOPE.reach) return '겨울 슬로프';
    if (Math.hypot(p.x - SLOPE.end.x, p.z - SLOPE.end.z) <= SLOPE.width + 2) return '다시 타기';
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
    const key = JSON.stringify([this.net?.online, mine?.driver, mine?.passenger, mine?.gear, openSleds.map(r => [r.driver, r.name])]);
    if (this.menuKey === key) return;
    this.menuKey = key;
    this.body.replaceChildren();
    if (this.net && !this.net.online) {
      this.body.append(el('p', '', '월드에 다시 연결하고 있어요.'));
      return;
    }
    if (mine) {
      const driver = mine.driver === this.me;
      this.body.append(el('p', '', driver
        ? mine.gear === 'sled' ? mine.passenger ? '친구가 뒷자리에 앉았어요.' : '혼자 출발하거나 뒷자리에 탈 친구를 기다려요.' : '준비되면 출발하세요.'
        : mine.name + ' 님과 함께 출발을 기다려요.'));
      if (driver) this.body.append(
        el('p', '', '방향키나 조이스틱으로 좌우로 돌고, 위로 가속하고 아래로 감속해요.'),
        button('출발하기', 'primary', () => this.send({ op: 'start' })),
      );
      this.body.append(button('내리기', 'ghost', () => this.send({ op: 'leave' })));
      return;
    }
    this.body.append(el('p', '', '타고 내려갈 장비를 골라 주세요.'));
    const rack = el('div', 'slope-rack');
    for (const gear of Object.keys(equipment) as SlopeGear[]) {
      const choice = button(equipment[gear], 'ghost', () => this.send({ op: 'equip', gear }));
      choice.dataset.gear = gear;
      rack.append(choice);
    }
    this.body.append(rack);
    for (const r of openSleds) {
      this.body.append(button(r.name + ' 님 썰매 뒷자리 타기', 'primary', () => this.send({ op: 'join', driver: r.driver })));
    }
  }

  // Riding avatars, including a remote companion, are one rigid assembly.
  // Sampling both seats at this frame's time keeps them on the same sled.
  poseFor(id: string) {
    const ride = this.riders.get(id);
    if (!ride) return null;
    const rear = id === ride.passenger;
    return { ...ridePose(ride, this.frameTime, rear), gear: rear ? 'passenger' as const : ride.gear };
  }

  private steer(direction: Direction, pace: Direction) {
    if (this.direction === direction && this.pace === pace) return;
    this.direction = direction;
    this.pace = pace;
    this.send({ op: 'steer', direction, pace });
  }

  releaseControls() { this.steer(0, 0); }

  update(dt: number, elapsed: number, move: MoveIntent): boolean {
    if (this.net && !this.net.online && this.rides.length) this.receive([], performance.now() + this.clockOffset);
    const now = this.frameTime = performance.now() + this.clockOffset;
    const ride = this.mine;
    if (!ride) return false;
    const passenger = this.me === ride.passenger;
    const pose = ridePose(ride, now, passenger);
    this.player.rideAt(pose.x, pose.z, pose.yaw, passenger ? 'passenger' : ride.gear, dt, elapsed);
    if (this.solo?.finish(now)) this.receive([], now);
    else if (!passenger && ride.startedAt !== null) {
      // The piste runs along Z. Orbiting to the other side reverses screen-right's X component.
      const screenRight = Math.cos(this.rig.yaw) < 0 ? -1 : 1;
      this.steer(axis(move.x * screenRight), axis(move.y));
    }
    return true;
  }

  dispose() { this.modal.close(); }
}
