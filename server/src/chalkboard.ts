import { createHash } from 'node:crypto';
import { CHALKBOARD, CHALKBOARD_BYTES, CHALK_MAX_POINTS, CHALK_MAX_TRAVEL, chalkSteps, applyChalkStroke, type ChalkPoint, type ChalkState } from '../../shared/chalkboard.js';
import { kstDateOf } from '../../shared/protocol.js';
import type { DB } from './db.js';
import { HttpError, RateLimiter } from './http.js';

interface BoardRow { revision: number; pixels: Buffer }

export class ChalkboardService {
  private readonly writes = new RateLimiter(240, 60_000);
  private cleanDay = '';
  constructor(private readonly db: DB, private readonly now = Date.now) {}

  sweep(day = kstDateOf(this.now())) {
    if (day === this.cleanDay) return;
    this.db.prepare('DELETE FROM chalk_receipts WHERE day <> ?').run(day);
    this.db.prepare('DELETE FROM chalkboards WHERE day <> ?').run(day);
    this.cleanDay = day;
  }

  private row(day: string): BoardRow {
    const row = this.db.prepare('SELECT revision, pixels FROM chalkboards WHERE day = ?').get(day) as BoardRow | undefined;
    if (!row) return { revision: 0, pixels: Buffer.alloc(CHALKBOARD_BYTES) };
    if (row.pixels.length < CHALKBOARD_BYTES) {
      const pixels = Buffer.alloc(CHALKBOARD_BYTES);
      row.pixels.copy(pixels);
      return { revision: row.revision, pixels };
    }
    return row;
  }

  read(knownDay?: string | null, version?: string | null): ChalkState {
    const day = kstDateOf(this.now());
    this.sweep(day);
    const rev = this.db.prepare('SELECT revision FROM chalkboards WHERE day = ?').get(day) as { revision: number } | undefined;
    const current = rev?.revision ?? 0;
    if (knownDay === day && version === String(current)) return { day, version: current };
    return { day, version: current, pixels: this.row(day).pixels.toString('base64') };
  }

  write(userId: number, body: Record<string, unknown>): ChalkState {
    const day = kstDateOf(this.now());
    if (body.day !== day) throw new HttpError(409, 'chalk_day', '날이 바뀌어 새 칠판이 열렸어요.');
    const { tool, points, requestId, tip } = body;
    if ((tool !== 'chalk' && tool !== 'eraser') || (tip !== undefined && tip !== 'fine') ||
        !Array.isArray(points) || !points.length || points.length > CHALK_MAX_POINTS ||
        typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(requestId) ||
        !points.every(p => Array.isArray(p) && p.length === 2 && Number.isInteger(p[0]) && Number.isInteger(p[1]) &&
          p[0] >= 0 && p[0] < CHALKBOARD.width && p[1] >= 0 && p[1] < CHALKBOARD.height))
      throw new HttpError(400, 'chalk_stroke', '칠판에 다시 그려 주세요.');
    const path = points as ChalkPoint[];
    let travel = 0;
    for (let i = 1; i < path.length; i++) travel += chalkSteps(path[i - 1], path[i]);
    if (travel > CHALK_MAX_TRAVEL) throw new HttpError(400, 'chalk_stroke', '나누어 그려 주세요.');
    this.sweep(day);
    const receipt = createHash('sha256').update(userId + '/' + requestId).digest();
    return this.db.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM chalk_receipts WHERE token = ?').get(receipt)) return this.read();
      if (!this.writes.hit(String(userId))) throw new HttpError(429, 'chalk_limit', '잠시 뒤 다시 그려 주세요.');
      const row = this.row(day);
      applyChalkStroke(row.pixels, { points: path, tool, tip });
      const version = row.revision + 1;
      this.db.prepare('INSERT INTO chalkboards(day, revision, pixels) VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET revision=excluded.revision, pixels=excluded.pixels')
        .run(day, version, row.pixels);
      this.db.prepare('INSERT INTO chalk_receipts(day, token) VALUES (?,?)').run(day, receipt);
      return { day, version, pixels: row.pixels.toString('base64') };
    })();
  }
}
