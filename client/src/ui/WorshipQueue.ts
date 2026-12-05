import { WORSHIP_MAX_SECONDS, worshipVideoId, type WorshipSkipTarget, type WorshipState } from '../../../shared/protocol';
import { loadWorshipPlayer, worshipIframe, type WorshipVideo } from '../game/WorshipYouTube';
import { uuid4 } from '../game/Shop';
import { api } from '../net/api';
import { button, el, Modal } from './dom';

export interface WorshipHooks {
  signedIn: () => boolean;
  isAdmin: () => boolean;
  needLogin: () => void;
  toast: (message: string) => void;
}

export type ListeningMode = 'on' | 'off' | 'consent' | 'blocked' | 'failed';

export class WorshipQueue {
  private readonly modal = new Modal('worship-overlay', '찬양 신청판');
  private readonly screenSlot = el('div', 'worship-board-screen');
  private readonly currentHeading = el('h3', 'worship-current-heading', '지금 상영 중');
  private readonly current = el('p', 'worship-current');
  private readonly list = el('ol', 'worship-tracks');
  private readonly input = el('input', 'worship-url');
  private readonly notice = el('p', 'groups-status');
  private readonly form = el('form', 'worship-form');
  private readonly send = el('button', 'primary', '신청하기');
  private readonly playback = button('내 기기에서 상영 끄기', 'ghost worship-board-listen', () =>
    this.setPlayback(this.listening !== 'on'));
  private readonly disclosure = el('div', 'worship-disclosure');
  private listening: ListeningMode = 'on';
  private readonly skip = button('이 곡 건너뛰기 (모두에게 적용)', 'ghost', () => this.skipCurrent());
  private request: { url: string; requestId: string; durationSec: number } | null = null;
  private readonly preview = el('div', 'worship-preview');
  private previewPlayer: WorshipVideo | null = null;
  private previewId = '';
  private durationSec = 0;
  private checkTimer = 0;
  private readyTimeout = 0;
  private previewVersion = 0;
  private readonly visibility = () => { if (document.hidden) this.clearPreview(); };
  private state: WorshipState | null = null;
  private busy = false;
  private listKey = '';

  constructor(
    private readonly hooks: WorshipHooks,
    private readonly received: (state: WorshipState) => void,
    private readonly setPlayback: (enabled: boolean) => void,
  ) {
    this.modal.root.dataset.worshipQueue = '';
    this.skip.dataset.worshipSkip = '';
    const privacy = el('a', '', '개인정보 처리방침');
    privacy.href = '/privacy';
    privacy.target = '_blank';
    privacy.rel = 'noopener';
    this.disclosure.append('듣기를 선택하면 YouTube에 연결해요. ', privacy);
    this.modal.sheet.className = 'sheet worship-sheet';
    const head = el('header', 'book-top');
    head.append(el('h2', 'book-title', '찬양 신청판'), button('닫기', 'ghost', () => this.close()));
    this.input.type = 'text';
    this.input.inputMode = 'url';
    this.input.maxLength = 2048;
    this.input.autocomplete = 'off';
    this.input.placeholder = 'YouTube 영상 링크';
    this.input.setAttribute('aria-label', '신청할 찬양의 YouTube 링크');
    this.input.required = true;
    this.input.addEventListener('input', () => {
      this.clearPreview();
      this.request = null;
      this.notice.textContent = '';
    });
    this.send.type = 'submit';
    this.form.append(this.input, this.send);
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!this.hooks.signedIn()) return this.hooks.needLogin();
      const url = this.input.value.trim();
      if (!url || this.busy) return;
      const videoId = worshipVideoId(url);
      if (!videoId) {
        this.notice.textContent = 'YouTube 동영상 링크를 확인해 주세요.';
        return;
      }
      if (videoId !== this.previewId || !this.durationSec) {
        if (videoId !== this.previewId) void this.previewVideo(videoId);
        return;
      }
      if (this.request?.url !== url) {
        this.request = { url, durationSec: this.durationSec, requestId: uuid4() };
      }
      void this.change('POST', '/api/worship/queue', this.request, '찬양을 신청했어요.', true);
    });
    this.notice.setAttribute('role', 'status');
    const body = el('div', 'worship-queue-body');
    body.append(this.currentHeading, this.current, this.skip, this.disclosure, this.playback, el('h3', '', '다음 찬양'), this.list, this.form, this.preview, this.notice);
    body.append(el('small', '', '곡 신청 중에도 찬양이 이어져요. 제안 by JK'));
    this.modal.sheet.append(head, this.screenSlot, body);
  }

  open(state: WorshipState | null, projector: HTMLElement) {
    this.notice.textContent = '';
    this.input.hidden = !this.hooks.signedIn();
    this.input.disabled = this.input.hidden;
    this.send.textContent = this.hooks.signedIn() ? '영상 확인' : '로그인하고 찬양 신청하기';
    this.render(state);
    document.addEventListener('visibilitychange', this.visibility);
    projector.id = 'worship-projector';
    this.modal.root.setAttribute('aria-owns', projector.id);
    this.modal.open(() => {
      this.modal.root.removeAttribute('aria-owns');
      projector.removeAttribute('id');
      document.removeEventListener('visibilitychange', this.visibility);
      this.clearPreview();
    });
  }

  setListening(mode: ListeningMode) {
    this.listening = mode;
    this.screenSlot.hidden = mode !== 'on' && mode !== 'blocked';
    this.disclosure.hidden = mode !== 'consent';
    this.playback.textContent = {
      consent: '동의하고 찬양 듣기', on: '내 기기에서 상영 끄기', off: '내 기기에서 상영 켜기',
      blocked: '찬양 재생하기', failed: '영상 다시 시도',
    }[mode];
  }

  close() { this.modal.close(); }

  get isOpen() { return this.modal.isOpen; }

  get projection() {
    const { left, top, width, height } = this.screenSlot.getBoundingClientRect();
    if (!width || !height) return null;
    return { surfaceWidth: width, surfaceHeight: height, transform: `translate(${left}px, ${top}px)`, visibleFraction: 1 };
  }

  error(message: string) {
    if (!this.state) this.current.textContent = message;
  }

  private clearPreview() {
    this.previewVersion++;
    window.clearInterval(this.checkTimer);
    window.clearTimeout(this.readyTimeout);
    this.previewPlayer?.destroy();
    this.previewPlayer = null;
    this.preview.replaceChildren();
    this.previewId = '';
    this.durationSec = 0;
    if (this.hooks.signedIn()) this.send.textContent = '영상 확인';
    this.send.disabled = this.busy;
  }

  private async previewVideo(id: string) {
    this.clearPreview();
    const version = this.previewVersion;
    this.previewId = id;
    this.send.disabled = true;
    this.notice.textContent = 'YouTube에서 영상을 확인하고 있어요…';
    const failed = () => {
      if (version !== this.previewVersion) return;
      this.clearPreview();
      this.notice.textContent = '이 영상은 상영할 수 없어요. 다른 찬양을 골라 주세요.';
    };
    try {
      const Player = await loadWorshipPlayer();
      if (version !== this.previewVersion) return;
      const frame = worshipIframe(id, 0);
      frame.title = '신청할 찬양 영상 확인';
      this.preview.append(frame);
      const readDuration = (player: WorshipVideo) => {
        if (version !== this.previewVersion) return;
        const duration = Math.ceil(player.getDuration());
        if (!duration || !Number.isFinite(duration)) return;
        window.clearInterval(this.checkTimer);
        if (duration < 1 || duration > WORSHIP_MAX_SECONDS) {
          this.clearPreview();
          this.notice.textContent = Math.floor(WORSHIP_MAX_SECONDS / 60) + '분 이내의 찬양을 골라 주세요.';
          return;
        }
        // Only its length is needed. Release this muted preview as soon as it is known.
        this.previewVersion++;
        player.destroy();
        this.previewPlayer = null;
        this.preview.replaceChildren();
        this.durationSec = duration;
        this.send.disabled = false;
        this.send.textContent = '신청하기';
        this.notice.textContent = '영상을 확인했어요. 신청하면 모두가 함께 볼 수 있어요.';
      };
      this.readyTimeout = window.setTimeout(failed, 15000);
      this.previewPlayer = new Player(frame, { events: {
        onReady: ({target}) => {
          if (version !== this.previewVersion) return;
          window.clearTimeout(this.readyTimeout);
          target.mute();
          this.notice.textContent = '재생을 눌러 영상 길이를 확인해 주세요.';
          this.checkTimer = window.setInterval(() => readDuration(target), 350);
          readDuration(target);
        },
        onError: failed,
        onAutoplayBlocked: () => {},
        onStateChange: () => {},
      } });
    } catch { failed(); }
  }

  render(state: WorshipState | null) {
    this.state = state;
    const track = state?.current;
    const source = track?.id === 0 ? '기본 찬양' : track?.mine ? '내 신청곡' : '신청곡';
    this.currentHeading.textContent = track ? `지금 상영 중 · ${source}` : '지금 상영 중';
    this.current.textContent = track?.title ?? '상영 정보를 불러오는 중…';
    this.skip.hidden = !track || !this.canSkip(track);
    const key = JSON.stringify(state?.queue ?? null);
    if (key === this.listKey) return;
    this.listKey = key;
    this.list.replaceChildren();
    if (!state) return;
    if (!state.queue.length) this.list.append(el('li', 'worship-empty', '기다리는 신청곡이 없어요.'));
    for (const track of state.queue) {
      const row = el('li');
      row.append(el('span', '', track.title));
      if (track.mine) row.append(button('취소', 'ghost', () =>
        void this.change('DELETE', '/api/worship/queue/' + track.id, undefined, '신청을 취소했어요.')));
      this.list.append(row);
    }
  }

  private canSkip(track: WorshipState['current']) {
    return this.hooks.signedIn() && (track.id === 0 || !!track.mine || this.hooks.isAdmin());
  }

  private skipCurrent() {
    const track = this.state?.current;
    if (!track || !this.canSkip(track)) return;
    const target: WorshipSkipTarget = { id: track.id, videoId: track.videoId, startedAt: track.startedAt };
    void this.change('POST', '/api/worship/skip', target, '다음 찬양으로 넘어갔어요.');
  }

  private async change(method: string, path: string, body: unknown, success: string, submitted = false) {
    if (this.busy) return;
    this.busy = this.send.disabled = this.skip.disabled = true;
    this.notice.textContent = submitted ? '영상을 확인하고 있어요…' : '';
    try {
      const state = await api<WorshipState>(method, path, body);
      if (submitted) {
        this.request = null;
        this.input.value = '';
        this.clearPreview();
      }
      this.received(state);
      this.notice.textContent = success;
    } catch (err) {
      this.notice.textContent = err instanceof Error ? err.message : '잠시 후 다시 시도해 주세요.';
    } finally {
      this.busy = this.send.disabled = this.skip.disabled = false;
    }
  }
}
