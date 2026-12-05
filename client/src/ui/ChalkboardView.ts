import { CHALKBOARD as B, CHALKBOARD_BYTES, CHALK_MAX_POINTS, CHALK_MAX_TRAVEL, applyChalkStroke, chalkSteps,
  type ChalkPoint, type ChalkState, type ChalkStroke, type ChalkTool } from '../../../shared/chalkboard';
import { api, ApiError } from '../net/api';
import { uuid4 } from '../game/Shop';
import { button, el, koreanDate, Modal } from './dom';
import './Chalkboard.css';

type Entry = ChalkStroke & { day: string; requestId: string };

export class ChalkboardView {
  readonly canvas = el('canvas');
  private readonly modal = new Modal('chalkboard-overlay', '오늘의 칠판 방명록');
  private readonly date = el('span', 'chalkboard-note');
  private readonly message = el('p', 'chalkboard-note');
  private readonly chalk = button('분필', 'ghost', () => this.select('chalk'));
  private readonly eraser = button('지우개', 'ghost', () => this.select('eraser'));
  private readonly login = button('로그인하고 그리기', 'ghost', () => this.needLogin());
  private readonly ctx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private base = new Uint8Array(CHALKBOARD_BYTES);
  private day = '';
  private version = -1;
  private pending: Entry[] = [];
  private pointer: number | null = null;
  private active: Entry | null = null;
  private travel = 0;
  private tool: ChalkTool = 'chalk';
  private sending = false;
  private reading = false;
  private nextPoll = 0;
  private frame = 0;
  private disposed = false;

  constructor(private readonly canWrite: () => boolean, private readonly needLogin: () => void, private readonly changed: () => void) {
    this.canvas.width = B.width;
    this.canvas.height = B.height;
    this.canvas.setAttribute('aria-label', '손으로 그리는 공동 칠판');
    this.ctx = this.canvas.getContext('2d')!;
    this.image = this.ctx.createImageData(B.width, B.height);
    this.modal.sheet.classList.add('chalkboard-sheet');
    const header = el('header', 'book-top');
    header.append(el('h2', 'book-title', '오늘의 칠판 방명록'), button('닫기', 'ghost', () => this.modal.close()));
    this.message.setAttribute('role', 'status');
    const tools = el('div', 'chalkboard-tools');
    tools.append(this.chalk, this.eraser, this.login, this.date);
    this.modal.sheet.append(header, this.canvas, tools,
      el('p', 'chalkboard-note', '서로의 그림도 지울 수 있어요. 한국 시간 자정에 새 칠판이 열려요.'), this.message);
    this.select('chalk');
    this.canvas.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || !this.canWrite() || !this.day || this.pointer !== null) return;
      event.preventDefault();
      this.pointer = event.pointerId;
      this.canvas.setPointerCapture(this.pointer);
      this.active = this.newStroke(this.point(event));
      this.travel = 0;
      this.paintSoon();
    });
    this.canvas.addEventListener('pointermove', event => {
      if (event.pointerId !== this.pointer || !this.active) return;
      this.extend(this.point(event));
    });
    this.canvas.addEventListener('pointerup', event => {
      if (event.pointerId !== this.pointer || !this.active) return;
      this.extend(this.point(event));
      this.finish();
    });
    this.canvas.addEventListener('lostpointercapture', () => this.finish());
    this.paint();
  }

  private newStroke(point: ChalkPoint): Entry {
    return { tool: this.tool, points: [point], day: this.day, requestId: uuid4() };
  }

  private point(event: PointerEvent): ChalkPoint {
    const box = this.canvas.getBoundingClientRect();
    const pixel = (v: number, size: number, total: number) => Math.max(0, Math.min(total - 1, Math.floor(v * total / size)));
    return [pixel(event.clientX - box.left - this.canvas.clientLeft, this.canvas.clientWidth, B.width),
      pixel(event.clientY - box.top - this.canvas.clientTop, this.canvas.clientHeight, B.height)];
  }

  private extend(point: ChalkPoint) {
    const stroke = this.active!;
    const last = stroke.points[stroke.points.length - 1];
    const steps = chalkSteps(last, point);
    if (!steps) return;
    if (stroke.points.length >= CHALK_MAX_POINTS || this.travel + steps > CHALK_MAX_TRAVEL) {
      this.pending.push(stroke);
      this.active = this.newStroke(last);
      this.travel = 0;
      void this.flush();
    }
    this.active!.points.push(point);
    this.travel += steps;
    this.paintSoon();
  }

  private finish() {
    if (this.active) this.pending.push(this.active);
    this.active = null;
    this.pointer = null;
    void this.flush();
  }

  private select(tool: ChalkTool) {
    this.tool = tool;
    this.chalk.setAttribute('aria-pressed', String(tool === 'chalk'));
    this.eraser.setAttribute('aria-pressed', String(tool === 'eraser'));
  }

  open() {
    this.chalk.disabled = this.eraser.disabled = !this.canWrite();
    this.login.hidden = this.canWrite();
    this.modal.open(() => this.finish());
    this.nextPoll = 0;
    this.update(true);
  }

  update(nearby: boolean) {
    if (this.disposed || document.hidden || !nearby || this.reading || performance.now() < this.nextPoll) return;
    this.nextPoll = performance.now() + (this.modal.isOpen ? 900 : 5000);
    this.reading = true;
    void api<ChalkState>('GET', '/api/chalkboard?day=' + this.day + '&version=' + this.version)
      .then(state => this.accept(state))
      .catch(() => { if (!this.day) this.message.textContent = '칠판을 불러오는 중이에요. 잠시만 기다려 주세요.'; })
      .finally(() => { this.reading = false; });
  }

  private accept(state: ChalkState) {
    if (this.disposed || state.pixels === undefined || state.day < this.day ||
        (state.day === this.day && state.version <= this.version)) return;
    if (this.day !== state.day) {
      if (this.day) this.message.textContent = '새날의 칠판이 열렸어요.';
      else this.message.textContent = '';
      this.active = null;
      this.pointer = null;
      this.date.textContent = koreanDate(state.day);
    }
    this.day = state.day;
    this.version = state.version;
    this.base = Uint8Array.from(atob(state.pixels), s => s.charCodeAt(0));
    this.paintSoon();
  }

  private async flush() {
    if (this.sending || this.disposed) return;
    this.sending = true;
    try {
      while (this.pending.length && !this.disposed) {
        const stroke = this.pending[0];
        if (stroke.day === this.day) {
          try {
            let state: ChalkState;
            try {
              state = await api<ChalkState>('POST', '/api/chalkboard', stroke);
            } catch (err) {
              if (!(err instanceof ApiError) || (err.status && err.status < 500)) throw err;
              state = await api<ChalkState>('POST', '/api/chalkboard', stroke);
            }
            this.accept(state);
            this.message.textContent = '';
          } catch (err) {
            this.message.textContent = err instanceof Error ? err.message : '그림을 저장하지 못했어요.';
            this.nextPoll = 0;
          }
        }
        this.pending.shift();
        this.paintSoon();
      }
    } finally {
      this.sending = false;
    }
  }

  private paintSoon() {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.paint(); });
  }

  private paint() {
    const bits = this.base.slice();
    for (const stroke of this.pending) if (stroke.day === this.day) applyChalkStroke(bits, stroke);
    if (this.active) applyChalkStroke(bits, this.active);
    const data = this.image.data;
    for (let i = 0, j = 0; i < B.width * B.height; i++, j += 4) {
      const ink = bits[i >> 3] & (1 << (i & 7));
      data[j] = ink ? 246 : 35;
      data[j + 1] = ink ? 241 : 63;
      data[j + 2] = ink ? 215 : 57;
      data[j + 3] = 255;
    }
    this.ctx.putImageData(this.image, 0, 0);
    this.changed();
  }

  dispose() {
    this.disposed = true;
    this.modal.close();
    cancelAnimationFrame(this.frame);
  }
}
