import { CHALKBOARD as B, CHALKBOARD_BYTES, CHALK_MAX_POINTS, CHALK_MAX_TRAVEL, applyChalkStroke, chalkSteps,
  type ChalkPoint, type ChalkState, type ChalkStroke, type ChalkTool } from '../../../shared/chalkboard';
import { api, ApiError } from '../net/api';
import { uuid4 } from '../game/Shop';
import { button, el, koreanDate, Modal } from './dom';
import './Chalkboard.css';

type Entry = ChalkStroke & { day: string; requestId: string };
const detailWidth = Math.round(B.width / 3);
const detailHeight = Math.round(B.height / 3);

export class ChalkboardView {
  // The plaza texture always shows the whole board. Only the sheet changes its view.
  readonly canvas = el('canvas');
  private readonly editor = el('canvas');
  private readonly modal = new Modal('chalkboard-overlay', '오늘의 칠판 방명록');
  private readonly date = el('span', 'chalkboard-note');
  private readonly hint = el('p', 'chalkboard-note');
  private readonly message = el('p', 'chalkboard-note');
  private readonly overview = button('칠판 전체', 'ghost', () => this.showArea(null));
  private readonly chalk = button('분필', 'ghost', () => this.select('chalk'));
  private readonly eraser = button('지우개', 'ghost', () => this.select('eraser'));
  private readonly login = button('로그인하고 그리기', 'ghost', () => this.needLogin());
  private readonly ctx: CanvasRenderingContext2D;
  private readonly editorCtx: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private base = new Uint8Array(CHALKBOARD_BYTES);
  private day = '';
  private version = -1;
  private pending: Entry[] = [];
  private pointer: number | null = null;
  private origin: ChalkPoint | null = null;
  private active: Entry | null = null;
  private travel = 0;
  private tool: ChalkTool = 'chalk';
  private sending = false;
  private reading = false;
  private nextPoll = 0;
  private frame = 0;
  private disposed = false;

  constructor(private readonly canWrite: () => boolean, private readonly needLogin: () => void, private readonly changed: () => void) {
    this.canvas.width = this.editor.width = B.width;
    this.canvas.height = this.editor.height = B.height;
    this.editor.setAttribute('aria-label', '손으로 그리는 공동 칠판');
    this.editorCtx = this.editor.getContext('2d')!;
    this.editorCtx.imageSmoothingEnabled = false;
    this.ctx = this.canvas.getContext('2d')!;
    this.image = this.ctx.createImageData(B.width, B.height);
    this.modal.sheet.classList.add('chalkboard-sheet');
    const header = el('header', 'book-top');
    header.append(el('h2', 'book-title', '오늘의 칠판 방명록'), button('닫기', 'ghost', () => this.modal.close()));
    this.message.setAttribute('role', 'status');
    const tools = el('div', 'chalkboard-tools');
    tools.append(this.overview, this.chalk, this.eraser, this.login, this.date);
    this.modal.sheet.append(header, this.editor, tools, this.hint, this.message);
    this.editor.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || !this.day || this.pointer !== null) return;
      event.preventDefault();
      const point = this.point(event);
      if (!this.origin) {
        this.showArea([
          Math.max(0, Math.min(B.width - detailWidth, point[0] - Math.floor(detailWidth / 2))),
          Math.max(0, Math.min(B.height - detailHeight, point[1] - Math.floor(detailHeight / 2))),
        ]);
        return;
      }
      if (!this.canWrite()) return;
      this.pointer = event.pointerId;
      this.editor.setPointerCapture(this.pointer);
      this.active = this.newStroke(point);
      this.travel = 0;
      this.paintSoon();
    });
    this.editor.addEventListener('pointermove', event => {
      if (event.pointerId !== this.pointer || !this.active) return;
      this.extend(this.point(event));
    });
    this.editor.addEventListener('pointerup', event => {
      if (event.pointerId !== this.pointer || !this.active) return;
      this.extend(this.point(event));
      this.finish();
    });
    this.editor.addEventListener('lostpointercapture', event => {
      if (event.pointerId === this.pointer) this.finish();
    });
    this.paint();
  }

  private newStroke(point: ChalkPoint): Entry {
    return { tool: this.tool, tip: 'fine', points: [point], day: this.day, requestId: uuid4() };
  }

  private point(event: PointerEvent): ChalkPoint {
    const box = this.editor.getBoundingClientRect();
    const pixel = (v: number, size: number, total: number) => Math.max(0, Math.min(total - 1, Math.floor(v * total / size)));
    const [x, y] = this.origin ?? [0, 0];
    return [
      x + pixel(event.clientX - box.left - this.editor.clientLeft, this.editor.clientWidth, this.origin ? detailWidth : B.width),
      y + pixel(event.clientY - box.top - this.editor.clientTop, this.editor.clientHeight, this.origin ? detailHeight : B.height),
    ];
  }

  private showArea(origin: ChalkPoint | null) {
    this.finish();
    this.origin = origin;
    this.select('chalk');
    const writing = this.canWrite();
    this.overview.hidden = !origin;
    this.chalk.hidden = this.eraser.hidden = !origin || !writing;
    this.login.hidden = writing;
    this.editor.classList.toggle('chalkboard-overview', !origin);
    this.hint.textContent = origin
      ? (writing ? '3배 확대 · 여기에 글을 남겨 보세요. 서로의 글도 지울 수 있어요.' : '3배 확대 · 다른 자리를 보려면 칠판 전체를 눌러 주세요.')
      : '칠판에서 원하는 자리를 눌러 확대하세요. 한국 시간 자정에 새 칠판이 열려요.';
    this.paintEditor();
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
    this.showArea(null);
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
    if (this.modal.isOpen) this.paintEditor();
    this.changed();
  }

  private paintEditor() {
    if (this.origin) {
      this.editorCtx.drawImage(this.canvas, ...this.origin, detailWidth, detailHeight, 0, 0, B.width, B.height);
    } else {
      this.editorCtx.drawImage(this.canvas, 0, 0);
    }
  }

  dispose() {
    this.disposed = true;
    this.modal.close();
    cancelAnimationFrame(this.frame);
  }
}
