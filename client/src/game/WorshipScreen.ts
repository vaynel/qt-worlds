import { WORSHIP_SITE, type WorshipState } from '../../../shared/protocol';
import { api } from '../net/api';
import { button, el, Modal } from '../ui/dom';
import { WorshipQueue, type WorshipHooks } from '../ui/WorshipQueue';
import { loadWorshipPlayer, worshipIframe, type WorshipVideo } from './WorshipYouTube';
import '../ui/Worship.css';

interface Projection { left: number; top: number; width: number; height: number }
interface Visit { distance: number; screen: Projection | null; volume: number }

const CONSENT = 'worlds.worship.youtube.v1';
const AWAY: Visit = { distance: Infinity, screen: null, volume: 0 };

export class WorshipScreen {
  private readonly root = el('section', 'worship-projector');
  private readonly display = el('div', 'worship-display');
  private readonly controls = el('div', 'worship-controls');
  private readonly listen = button('찬양 듣기', 'worship-listen', () => this.startListening());
  private readonly closeButton = button('닫기', 'worship-dismiss', () => this.dismiss());
  private readonly privacy = el('a', '', '개인정보 처리방침');
  private readonly message = el('span');
  private readonly queue: WorshipQueue;
  private visit = AWAY;
  private active = false;
  private dismissed = false;
  private consent = false;
  private state: WorshipState | null = null;
  private atSnapshot = 0;
  private nextPoll = 0;
  private fetching = false;
  private fetchError = '';
  private visitId = 0;
  private playerId = 0;
  private player: WorshipVideo | null = null;
  private ready = false;
  private readyTimeout = 0;
  private loading = false;
  private blocked = false;
  private failed = false;
  private trackKey = '';
  private volume = -1;
  private placement = '';
  private readonly obstacles = [...document.querySelectorAll('.place-card, .hud-right, #chat, #action-btn, #stick-base, #camera-btn, #prompt')];
  private occupied: DOMRect[] = [];
  private measureAt = 0;
  private dock: Projection | null = null;
  private dockFor = '';
  private displayMode = '';

  constructor(private readonly hooks: WorshipHooks) {
    try { this.consent = localStorage.getItem(CONSENT) === '1'; } catch { /* private storage */ }
    this.privacy.href = '/privacy';
    this.privacy.target = '_blank';
    this.privacy.rel = 'noopener';
    this.controls.append(this.message, this.privacy, this.listen, this.closeButton);
    this.root.setAttribute('aria-label', '모닥불 옆 찬양 상영터');
    this.root.append(this.display, this.controls);
    this.root.addEventListener('pointerdown', e => e.stopPropagation());
    this.root.addEventListener('keydown', e => e.stopPropagation());
    this.root.hidden = true;
    document.getElementById('app')!.append(this.root);
    this.queue = new WorshipQueue(hooks, state => this.accept(state));
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('worlds-modal', this.visibility);
  }

  update(visit: Visit) {
    this.visit = visit;
    const nearby = visit.distance < WORSHIP_SITE.radius && !document.hidden;
    if (!nearby) {
      if (this.active) this.leave();
      return;
    }
    this.active = true;
    if (!this.fetching && performance.now() >= this.nextPoll) void this.refresh();
    if (Modal.anyOpen || this.dismissed) {
      if (!this.root.hidden) this.hide();
      return;
    }
    this.draw();
    if (!this.place(visit.screen)) {
      // At short keyboard heights there may be no visible 200 × 200 area.
      if (!this.root.hidden) this.hide();
      return;
    }
    this.root.hidden = false;
    if (this.allowed() && this.state && !this.loading && !this.player && !this.failed) void this.createPlayer();
    if (this.ready) this.setVolume();
  }

  get showingVideo() { return !this.root.hidden && !this.display.hidden; }

  openQueue() {
    if (!this.active) return;
    this.dismissed = false;
    this.queue.open(this.state);
    if (this.fetchError) this.queue.error(this.fetchError);
    if (!this.fetching) void this.refresh();
  }

  private readonly visibility = () => {
    if (document.hidden || Modal.anyOpen) this.hide();
    else this.update(this.visit);
  };

  private place(screen: Projection | null) {
    const viewport = window.visualViewport;
    const width = viewport?.width ?? innerWidth;
    const height = viewport?.height ?? innerHeight;
    const top = viewport?.offsetTop ?? 0;
    const gap = 6;
    const chrome = 40;
    const messageOnly = this.display.hidden;
    const now = performance.now();
    if (now >= this.measureAt) {
      this.measureAt = now + 150;
      this.dockFor = '';
      this.occupied = this.obstacles.flatMap(e => e.getClientRects().length ? [e.getBoundingClientRect()] : []);
    }
    const fits = (left: number, y: number, w: number, h: number) =>
      left >= gap && y >= top + gap && left + w <= width - gap && y + h <= top + height - gap &&
      this.occupied.every(r => left + w + gap <= r.left || left >= r.right + gap || y + h + gap <= r.top || y >= r.bottom + gap);

    let rect = screen;
    if (!rect || messageOnly || rect.width < 200 || rect.height < 200 || !fits(rect.left, rect.top, rect.width, rect.height + chrome)) {
      const w = messageOnly ? Math.min(288, width - 2 * gap) : width > 800 ? 302 : 200;
      const h = messageOnly ? 108 : 200 + chrome;
      const mode = messageOnly ? 'notice' : 'player';
      if (this.dockFor === mode) rect = this.dock;
      else {
        const idealX = screen ? Math.min(width - w - gap, Math.max(gap, screen.left + (screen.width - w) / 2)) : width - w - gap;
        const idealY = screen ? Math.max(top + gap, screen.top + (screen.height - h) / 2) : top + 70;
        // Edges of the visible controls bound every available slot, including the
        // space under an unfolded portrait chat and beside a landscape chat.
        const xs = [idealX, width - w - gap, gap];
        const ys = [idealY, top + gap, top + height - h - gap];
        for (const r of this.occupied) {
          xs.push(r.right + gap, r.left - w - gap);
          ys.push(r.bottom + gap, r.top - h - gap);
        }
        let best = Infinity;
        rect = null;
        for (const y of ys) for (const x of xs) {
          const score = Math.abs(x - idealX) + Math.abs(y - idealY);
          if (score >= best || !fits(x, y, w, h)) continue;
          rect = { left: x, top: y, width: w, height: 200 };
          best = score;
        }
        this.dock = rect;
        this.dockFor = mode;
      }
      if (!rect) return false;
    }
    const placement = [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(' ');
    if (this.placement !== placement) {
      this.placement = placement;
      this.root.style.left = Math.round(rect.left) + 'px';
      this.root.style.top = Math.round(rect.top) + 'px';
      this.root.style.width = Math.round(rect.width) + 'px';
      this.root.style.setProperty('--worship-height', Math.round(rect.height) + 'px');
    }
    return true;
  }

  private allowed() { return this.consent || this.hooks.signedIn(); }

  private draw() {
    const prompt = !this.allowed();
    const error = this.failed || !!this.fetchError;
    const mode = prompt ? 'consent' : error ? 'failed' : this.blocked ? 'blocked' : 'playing';
    if (this.displayMode === mode) return;
    this.displayMode = mode;
    this.display.hidden = prompt || error;
    this.message.textContent = prompt ? '가까이 오면 YouTube에 연결해 찬양을 재생해요.' :
      error ? (this.fetchError || '지금 이 영상을 재생할 수 없어요.') : '';
    this.message.hidden = !prompt && !error;
    this.privacy.hidden = !prompt;
    this.listen.hidden = !(prompt || error || this.blocked);
    this.listen.textContent = prompt ? '동의하고 듣기' : error ? '다시 시도' : '찬양 듣기';
    this.root.dataset.playing = String(!this.display.hidden);
  }

  private startListening() {
    if (!this.allowed()) {
      this.consent = true;
      try { localStorage.setItem(CONSENT, '1'); } catch { /* consent stays in this visit */ }
    }
    if (this.failed) this.hide();
    this.failed = this.blocked = false;
    if (this.fetchError) { this.fetchError = ''; this.nextPoll = 0; }
    this.update(this.visit);
    if (this.ready) this.player?.playVideo();
  }

  private dismiss() {
    this.dismissed = true;
    this.hide();
  }

  private async refresh() {
    const visitId = this.visitId;
    this.fetching = true;
    this.nextPoll = performance.now() + 5000;
    try {
      const state = await api<WorshipState>('GET', '/api/worship');
      if (this.active && this.visitId === visitId) this.accept(state);
    } catch (err) {
      if (this.active && !this.state && this.visitId === visitId) {
        this.fetchError = err instanceof Error ? err.message : '상영 정보를 불러오지 못했어요.';
        this.queue.error(this.fetchError);
      }
    } finally {
      if (this.visitId === visitId) this.fetching = false;
    }
  }

  private accept(state: WorshipState) {
    if (!this.active || (this.state && state.now < this.state.now)) return;
    const key = state.current.id + '/' + state.current.startedAt;
    const changed = this.trackKey !== key;
    this.state = state;
    this.fetchError = '';
    this.atSnapshot = performance.now();
    this.queue.render(state);
    this.nextPoll = this.atSnapshot + Math.max(500, Math.min(5000, state.current.durationSec * 1000 - (state.now - state.current.startedAt)));
    this.trackKey = key;
    if (changed) {
      this.failed = this.blocked = false;
      if (this.ready) this.player!.loadVideoById({ videoId: state.current.videoId, startSeconds: this.offset() });
    } else if (this.ready && this.player?.getPlayerState() === 1 && Math.abs(this.player.getCurrentTime() - this.offset()) > 4) {
      this.player.seekTo(this.offset(), true);
    }
  }

  private offset() {
    if (!this.state) return 0;
    const { current, now } = this.state;
    return Math.min(Math.max(0, current.durationSec - 1), Math.max(0, (now - current.startedAt + performance.now() - this.atSnapshot) / 1000));
  }

  private setVolume() {
    const { radius, fullVolumeRadius } = WORSHIP_SITE;
    const gain = Math.min(1, Math.max(0, (radius - this.visit.distance) / (radius - fullVolumeRadius)));
    const volume = Math.round(100 * this.visit.volume * gain);
    if (!this.player || volume === this.volume) return;
    if (volume === 0) this.player.mute();
    else if (this.volume === 0) this.player.unMute();
    this.player.setVolume(volume);
    this.volume = volume;
  }

  private async createPlayer() {
    const id = ++this.playerId;
    this.loading = true;
    try {
      const Player = await loadWorshipPlayer();
      if (id !== this.playerId || !this.state) return;
      const trackKey = this.trackKey;
      const frame = worshipIframe(this.state.current.videoId, this.offset());
      this.display.replaceChildren(frame);
      const failed = () => {
        if (id !== this.playerId) return;
        this.hide();
        this.failed = true;
      };
      this.readyTimeout = window.setTimeout(failed, 15000);
      this.player = new Player(frame, { events: {
        onReady: ({ target }) => {
          if (id !== this.playerId || !this.state) return;
          window.clearTimeout(this.readyTimeout);
          this.player = target;
          this.ready = true;
          this.setVolume();
          if (trackKey !== this.trackKey) target.loadVideoById({ videoId: this.state.current.videoId, startSeconds: this.offset() });
          // The iframe already opens at the shared offset. Seeking again before
          // PLAYING can interrupt YouTube's first buffered segment.
          else target.playVideo();
        },
        onStateChange: ({ data }) => {
          if (id !== this.playerId) return;
          if (data === 1) this.blocked = false;
          if (data === 0 && !this.fetching) void this.refresh();
        },
        onAutoplayBlocked: () => { if (id === this.playerId) this.blocked = true; },
        onError: failed,
      } });
    } catch {
      if (id === this.playerId) this.failed = true;
    } finally {
      if (id === this.playerId) this.loading = false;
    }
  }

  private hide() {
    this.root.hidden = true;
    window.clearTimeout(this.readyTimeout);
    this.playerId++;
    this.player?.destroy();
    this.player = null;
    this.display.replaceChildren();
    this.volume = -1;
    this.ready = this.loading = this.blocked = false;
  }

  private leave() {
    this.active = false;
    this.visitId++;
    this.fetching = this.dismissed = this.failed = false;
    this.state = null;
    this.fetchError = '';
    this.nextPoll = 0;
    this.trackKey = '';
    this.queue.close();
    this.hide();
  }

  dispose() {
    document.removeEventListener('visibilitychange', this.visibility);
    window.removeEventListener('worlds-modal', this.visibility);
    this.visit = AWAY;
    this.leave();
    this.root.remove();
  }
}
