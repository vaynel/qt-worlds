import { WORSHIP_SITE, type WorshipState } from '../../../shared/protocol';
import { api } from '../net/api';
import { button, el, Modal } from '../ui/dom';
import { WorshipQueue, type WorshipHooks, type ListeningMode } from '../ui/WorshipQueue';
import type { TheaterProjection } from '../world/theaterProjection';
import { loadWorshipPlayer, worshipIframe, type WorshipVideo } from './WorshipYouTube';
import '../ui/Worship.css';

interface Visit { distance: number; screen: TheaterProjection | null; volume: number }

const CONSENT = 'worlds.worship.youtube.v1';
const DISABLED = 'worlds.worship.disabled';
const AWAY: Visit = { distance: Infinity, screen: null, volume: 0 };

export class WorshipScreen {
  private readonly root = el('section', 'worship-projector');
  private readonly display = el('div', 'worship-display');
  private readonly controls = el('div', 'worship-controls');
  private readonly listen = button('찬양 듣기', 'worship-listen', () => this.startListening());
  private readonly privacy = el('a', '', '개인정보 처리방침');
  private readonly message = el('span');
  private readonly queue: WorshipQueue;
  private visit = AWAY;
  private active = false;
  private disabled = false;
  private pausedForView = false;
  private releaseTimer = 0;
  private awaitingPlay = false;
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
  private displayMode = '';
  private transform = '';

  constructor(private readonly hooks: WorshipHooks) {
    try {
      this.consent = localStorage.getItem(CONSENT) === '1';
      this.disabled = localStorage.getItem(DISABLED) === '1';
    } catch { /* private storage */ }
    this.privacy.href = '/privacy';
    this.privacy.target = '_blank';
    this.privacy.rel = 'noopener';
    this.controls.append(this.message, this.privacy, this.listen);
    this.root.setAttribute('aria-label', '모닥불 옆 찬양 상영터');
    this.root.append(this.display, this.controls);
    this.root.addEventListener('pointerdown', e => e.stopPropagation());
    this.root.addEventListener('keydown', e => e.stopPropagation());
    this.root.hidden = true;
    document.getElementById('world-canvas')!.after(this.root);
    this.queue = new WorshipQueue(hooks, state => this.accept(state), (enabled) => {
      if (enabled) {
        this.queue.close();
        this.startListening();
      } else {
        this.setDisabled(true);
        this.hide();
        this.queue.setListening(this.mode());
      }
    });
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
    const board = this.queue.isOpen;
    if (Modal.anyOpen && !board) return;
    const mode = this.mode();
    this.draw(mode);
    if (board && mode !== 'on' && mode !== 'blocked') {
      this.root.hidden = true;
      return;
    }
    const screen = board ? this.queue.projection : visit.screen;
    if (!screen || screen.visibleFraction <= 0) {
      this.suspend();
      return;
    }

    // Reparenting an iframe reloads its browsing context. Position this same
    // element over the board's reserved slot, then return it to the projection cloth.
    if (this.root.style.width !== screen.surfaceWidth + 'px') this.root.style.width = screen.surfaceWidth + 'px';
    if (this.root.style.height !== screen.surfaceHeight + 'px') this.root.style.height = screen.surfaceHeight + 'px';
    if (this.transform !== screen.transform) {
      this.root.style.transform = screen.transform;
      this.transform = screen.transform;
    }
    const canStart = screen.visibleFraction >= 0.5;
    const hasVideo = this.player || this.loading;
    this.root.hidden = (mode === 'on' || mode === 'blocked') && !canStart && !hasVideo;
    if (mode !== 'on' && mode !== 'blocked') return;
    if (this.pausedForView) {
      if (!canStart) return;
      window.clearTimeout(this.releaseTimer);
      this.pausedForView = false;
    }
    if (this.state && !hasVideo && canStart) void this.createPlayer();
    if (this.ready) {
      this.setVolume();
      if (this.awaitingPlay && canStart) {
        this.awaitingPlay = false;
        this.player?.playVideo();
      }
    }
  }

  get showingVideo() { return !this.root.hidden && !this.display.hidden && !!this.player; }

  openQueue() {
    if (!this.active) return;
    this.queue.setListening(this.mode());
    this.queue.open(this.state, this.root);
    if (this.fetchError) this.queue.error(this.fetchError);
    if (!this.fetching) void this.refresh();
  }

  private readonly visibility = () => {
    this.root.classList.toggle('worship-on-board', this.queue.isOpen);
    if (document.hidden || (Modal.anyOpen && !this.queue.isOpen)) this.hide();
    else this.update(this.visit);
  };

  private mode(): ListeningMode {
    if (!this.consent && !this.hooks.signedIn()) return 'consent';
    if (this.disabled) return 'off';
    if (this.failed || this.fetchError) return 'failed';
    return this.blocked ? 'blocked' : 'on';
  }

  private draw(mode: ListeningMode) {
    if (this.displayMode === mode) return;
    this.displayMode = mode;
    const video = mode === 'on' || mode === 'blocked';
    this.display.hidden = !video;
    this.controls.hidden = video;
    this.privacy.hidden = mode !== 'consent';
    this.message.hidden = mode === 'off';
    this.message.textContent = mode === 'consent' ? 'YouTube에 연결해 함께 들어요.' :
      this.fetchError || '영상을 불러오지 못했어요.';
    this.listen.textContent = mode === 'consent' ? '동의하고 찬양 듣기' : mode === 'failed' ? '다시 시도' : '찬양 듣기';
    this.queue.setListening(mode);
  }

  private setDisabled(value: boolean) {
    this.disabled = value;
    try {
      if (value) localStorage.setItem(DISABLED, '1');
      else localStorage.removeItem(DISABLED);
    } catch { /* use the current session */ }
  }

  private startListening() {
    if (!this.consent && !this.hooks.signedIn()) {
      this.consent = true;
      try { localStorage.setItem(CONSENT, '1'); } catch { /* consent stays in this visit */ }
    }
    this.setDisabled(false);
    if (this.failed) this.hide();
    this.failed = this.blocked = false;
    if (this.fetchError) { this.fetchError = ''; this.nextPoll = 0; }
    this.update(this.visit);
    if (this.ready && !this.root.hidden) this.player?.playVideo();
  }

  private suspend() {
    this.root.hidden = true;
    if (this.pausedForView || (!this.loading && !this.player)) return;
    this.pausedForView = true;
    if (this.ready) this.player?.pauseVideo();
    this.awaitingPlay = true;
    // Keep the same buffered frame through a short camera turn at the edge.
    // Playback has already paused; fully leaving the area releases it at once.
    this.releaseTimer = window.setTimeout(() => this.hide(), 450);
  }

  private async refresh() {
    const visitId = this.visitId;
    const atStart = this.state;
    this.fetching = true;
    this.nextPoll = performance.now() + 5000;
    try {
      const state = await api<WorshipState>('GET', '/api/worship');
      // A queue action can finish while this poll is in flight, even at
      // the same server millisecond. Keep the state from that action.
      if (this.active && this.visitId === visitId && this.state === atStart) this.accept(state);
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
    const key = state.current.id + '/' + state.current.videoId + '/' + state.current.startedAt;
    const changed = this.trackKey !== key;
    this.state = state;
    this.fetchError = '';
    this.atSnapshot = performance.now();
    this.queue.render(state);
    this.nextPoll = this.atSnapshot + Math.max(500, Math.min(5000, state.current.durationSec * 1000 - (state.now - state.current.startedAt)));
    this.trackKey = key;
    if (changed) {
      this.failed = this.blocked = false;
      if (this.ready) {
        if (this.pausedForView || (!this.queue.isOpen && (this.visit.screen?.visibleFraction ?? 0) < 0.5)) this.hide();
        else this.player!.loadVideoById({ videoId: state.current.videoId, startSeconds: this.offset() });
      }
    } else if (this.ready && !this.pausedForView && this.player?.getPlayerState() === 1 && Math.abs(this.player.getCurrentTime() - this.offset()) > 4) {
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
      if (id !== this.playerId || !this.state || this.pausedForView) return;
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
          if (trackKey !== this.trackKey) {
            this.hide();
            return;
          }
          // The official frame opens at the shared start offset. Begin only
          // while enough of its projected surface is actually on screen.
          this.awaitingPlay = true;
          this.update(this.visit);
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
    window.clearTimeout(this.releaseTimer);
    this.pausedForView = this.awaitingPlay = false;
    this.playerId++;
    this.player?.destroy();
    this.player = null;
    this.display.replaceChildren();
    this.volume = -1;
    this.ready = this.loading = false;
  }

  private leave() {
    this.active = false;
    this.visitId++;
    this.fetching = this.failed = this.blocked = false;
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
