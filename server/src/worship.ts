import { TERMS_VERSION, WORSHIP_MAX_SECONDS, worshipVideoId, type WorshipState, type WorshipTrack } from '../../shared/protocol.js';
import type { DB } from './db.js';
import { HttpError, RateLimiter } from './http.js';

const DEFAULT_TRACKS: WorshipTrack[] = [
  { id: 0, videoId: 'zNfnWXIK-AE', title: '나는 보기 원하네 | 한밤의 프레이즈 X GIFTED', durationSec: 370 },
  { id: 0, videoId: 'RORNdYLe7LI', title: '나를 세상의 빛으로 Room Live Worship', durationSec: 285 },
  { id: 0, videoId: '2hpCeV0_tO4', title: '주 예수 내 산 소망 | Living Hope | OPEN WORSHIP | Solus Christus : 예수 그리스도', durationSec: 531 },
];
const CYCLE_MS = DEFAULT_TRACKS.reduce((sum, track) => sum + track.durationSec * 1000, 0);
// A request queued on the previous release keeps its promised start after this song.
const PREVIOUS_DEFAULT: WorshipTrack = {
  id: 0, videoId: 'FKl_HuAfr7I', title: '나를 향한 주의 사랑 · 어노인팅', durationSec: 343,
};
const MAX_WAITING = 12;
const RETAIN_MS = 86_400_000;
type Row = WorshipTrack & { userId: number; startedAt: number | null };
type PlaylistClock = { cycleStartedAt: number; pausedAt: number | null };

function defaultAt(cycleStartedAt: number, now: number): WorshipState['current'] {
  if (now < cycleStartedAt) return { ...PREVIOUS_DEFAULT, startedAt: cycleStartedAt - PREVIOUS_DEFAULT.durationSec * 1000 };
  const offset = (now - cycleStartedAt) % CYCLE_MS;
  let start = now - offset;
  for (const track of DEFAULT_TRACKS) {
    const end = start + track.durationSec * 1000;
    if (now < end) return { ...track, startedAt: start };
    start = end;
  }
  throw new Error('Invalid worship playlist duration');
}

export async function worshipTitle(videoId: string): Promise<string> {
  const endpoint = new URL('https://www.youtube.com/oembed');
  endpoint.searchParams.set('url', 'https://www.youtube.com/watch?v=' + videoId);
  endpoint.searchParams.set('format', 'json');
  try {
    const response = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(5500) });
    if (!response.ok) {
      await response.body?.cancel();
      if ([400, 401, 403, 404].includes(response.status))
        throw new HttpError(422, 'video_unavailable', '다른 사이트에서 재생할 수 있는 공개 영상을 골라 주세요.');
      throw new Error('metadata unavailable');
    }
    if (!response.body) throw new Error('missing metadata');
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.length;
      if (bytes > 16_384) throw new Error('metadata too large');
      parts.push(chunk);
    }
    const raw = JSON.parse(Buffer.concat(parts).toString());
    if (typeof raw.title !== 'string' || !raw.title.trim()) throw new Error('missing title');
    return raw.title.trim().slice(0, 200);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, 'video_lookup_failed', '영상 정보를 가져오지 못했어요. 잠시 뒤 다시 신청해 주세요.');
  }
}

export class WorshipService {
  private readonly lookups = new Map<number, { key: string; completion: Promise<WorshipState> }>();
  private readonly lookupLimit = new RateLimiter(20, 3_600_000);

  constructor(private readonly db: DB, private readonly title = worshipTitle, private readonly clock = Date.now) {}

  /** Walk elapsed tracks from their scheduled start, including time while the server was asleep. */
  private snapshot(userId: number | null, now: number): WorshipState {
    const rows = this.db.prepare(
      'SELECT id, video_id AS videoId, title, duration_sec AS durationSec, user_id AS userId, started_at AS startedAt FROM worship_requests WHERE finished_at IS NULL ORDER BY id',
    ).all() as Row[];
    const track = (row: Row): WorshipTrack => ({
      id: row.id, videoId: row.videoId, title: row.title, durationSec: row.durationSec, ...(row.userId === userId ? { mine: true } : {}),
    });
    const scheduled = rows[0]?.startedAt === null
      ? this.db.prepare('SELECT starts_at FROM worship_queue_start WHERE id = 1').get() as { starts_at: number } | undefined
      : undefined;
    let start = rows[0]?.startedAt ?? scheduled?.starts_at ?? now;
    let clock = this.db.prepare('SELECT cycle_started_at AS cycleStartedAt, paused_at AS pausedAt FROM worship_playlist_clock WHERE id = 1').get() as PlaylistClock | undefined;
    if (!clock) {
      // Fresh installs start with track one. An existing request queue runs to
      // completion before that first song; its playback and deadlines survive the upgrade.
      clock = { cycleStartedAt: start, pausedAt: null };
      this.db.prepare('INSERT INTO worship_playlist_clock(id, cycle_started_at) VALUES (1, ?)').run(start);
    }
    if (scheduled && now < start) return { now, current: defaultAt(clock.cycleStartedAt, now), queue: rows.map(track) };
    if (scheduled) this.db.prepare('DELETE FROM worship_queue_start WHERE id = 1').run();
    if (rows.length && clock.pausedAt === null) {
      clock.pausedAt = start;
      this.db.prepare('UPDATE worship_playlist_clock SET paused_at = ? WHERE id = 1').run(start);
    }
    for (const [index, row] of rows.entries()) {
      start = row.startedAt ?? start;
      const end = start + row.durationSec * 1000;
      if (end <= now) {
        this.db.prepare('UPDATE worship_requests SET started_at = ?, finished_at = ? WHERE id = ?').run(start, end, row.id);
        start = end;
        continue;
      }
      if (row.startedAt === null) this.db.prepare('UPDATE worship_requests SET started_at = ? WHERE id = ?').run(start, row.id);
      return { now, current: { ...track(row), startedAt: start }, queue: rows.slice(index + 1).map(track) };
    }
    if (clock.pausedAt !== null) {
      // Resume at the exact end of the requests, even if the next listener
      // arrives several songs later. A skip or withdrawal ends playback at now.
      clock.cycleStartedAt += start - clock.pausedAt;
      this.db.prepare('UPDATE worship_playlist_clock SET cycle_started_at = ?, paused_at = NULL WHERE id = 1').run(clock.cycleStartedAt);
    }
    return { now, current: defaultAt(clock.cycleStartedAt, now), queue: [] };
  }

  state(userId: number | null): WorshipState {
    return this.db.transaction(() => this.snapshot(userId, this.clock()))();
  }

  private checkQueue(state: WorshipState, videoId: string): void {
    if ((state.current.id !== 0 && state.current.videoId === videoId) || state.queue.some(t => t.videoId === videoId))
      throw new HttpError(409, 'duplicate_video', '이미 재생 중이거나 대기 중인 찬양이에요.');
    if (state.queue.some(t => t.mine)) throw new HttpError(409, 'already_waiting', '신청한 찬양이 대기 중이에요.');
    if (state.queue.length >= MAX_WAITING) throw new HttpError(409, 'queue_full', '신청 목록이 가득 찼어요.');
  }

  async add(userId: number, body: Record<string, unknown>, authorize: () => void = () => {}): Promise<WorshipState> {
    const videoId = worshipVideoId(body.url);
    if (!videoId) throw new HttpError(400, 'invalid_video', '유튜브 영상 링크를 확인해 주세요.');
    const requestId = body.requestId;
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) throw new HttpError(400, 'invalid_request', '신청 번호를 확인해 주세요.');
    // The first-party player supplies the suggested length for non-catalogue videos. Bound its slot on the server.
    const known = DEFAULT_TRACKS.find(track => track.videoId === videoId);
    const seconds = known?.durationSec ?? body.durationSec;
    if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1 || seconds > WORSHIP_MAX_SECONDS)
      throw new HttpError(400, 'invalid_duration', '15분 이하의 녹화된 찬양 영상을 골라 주세요.');

    authorize();
    const previous = this.db.prepare('SELECT video_id AS videoId FROM worship_requests WHERE user_id = ? AND request_id = ?').get(userId, requestId) as { videoId: string } | undefined;
    if (previous) {
      if (previous.videoId !== videoId) throw new HttpError(409, 'request_conflict', '이 신청 번호는 이미 사용했어요.');
      return this.state(userId);
    }
    const key = requestId + ':' + videoId;
    const inflight = this.lookups.get(userId);
    if (inflight?.key === key) return inflight.completion;
    if (inflight || this.lookups.size >= 12 || !this.lookupLimit.hit(String(userId))) throw new HttpError(429, 'rate_limited', '잠시 뒤 다시 신청해 주세요.');
    this.checkQueue(this.state(userId), videoId);
    const submit = async () => {
      const title = known?.title ?? await this.title(videoId);
      return this.db.transaction(() => {
        const now = this.clock();
        // Recheck the same session after the remote lookup, before committing its request.
        authorize();
        if (!this.db.prepare('SELECT 1 FROM users WHERE id = ? AND terms_version = ? AND terms_agreed_at IS NOT NULL AND nickname IS NOT NULL').get(userId, TERMS_VERSION))
          throw new HttpError(403, 'needs_consent', '로그인과 약관 동의를 확인해 주세요.');
        const state = this.snapshot(userId, now);
        this.checkQueue(state, videoId);
        if (state.current.id === 0 && !state.queue.length) {
          const startsAt = state.current.startedAt + state.current.durationSec * 1000;
          this.db.prepare('INSERT OR REPLACE INTO worship_queue_start(id, starts_at) VALUES (1, ?)').run(startsAt);
        }
        this.db.prepare('INSERT INTO worship_requests(user_id,request_id,video_id,title,duration_sec,created_at) VALUES (?,?,?,?,?,?)')
          .run(userId, requestId, videoId, title, seconds, now);
        return this.snapshot(userId, now);
      })();
    };
    const completion = submit();
    this.lookups.set(userId, { key, completion });
    try {
      return await completion;
    } finally {
      this.lookups.delete(userId);
    }
  }

  cancel(userId: number, id: number): WorshipState {
    return this.db.transaction(() => {
      const now = this.clock();
      const state = this.snapshot(userId, now);
      if (state.current.id === id && state.current.mine) throw new HttpError(409, 'already_playing', '이미 상영이 시작됐어요.');
      this.db.prepare('UPDATE worship_requests SET finished_at = ? WHERE id = ? AND user_id = ? AND started_at IS NULL AND finished_at IS NULL').run(now, id, userId);
      return this.snapshot(userId, now);
    })();
  }

  skip(userId: number, body: Record<string, unknown>, isAdmin = false): WorshipState {
    // Older admin clients identify a request by its unique row ID and start time.
    const needsVideoId = body.id === 0 || body.videoId !== undefined;
    if (!Number.isSafeInteger(body.id) || !Number.isSafeInteger(body.startedAt) ||
        (needsVideoId && (typeof body.videoId !== 'string' || worshipVideoId(body.videoId) !== body.videoId)))
      throw new HttpError(400, 'invalid_track', '현재 상영 중인 찬양을 확인해 주세요.');
    return this.db.transaction(() => {
      const now = this.clock();
      const state = this.snapshot(userId, now);
      const { current } = state;
      if (current.id !== body.id || current.startedAt !== body.startedAt ||
          (needsVideoId && current.videoId !== body.videoId)) return state;
      if (current.id === 0) {
        // Skip the rest of this default in the shared clock. If requests are
        // waiting, snapshot starts them now and pauses at the next default.
        const remaining = current.startedAt + current.durationSec * 1000 - now;
        this.db.prepare('UPDATE worship_playlist_clock SET cycle_started_at = cycle_started_at - ? WHERE id = 1').run(remaining);
        this.db.prepare('DELETE FROM worship_queue_start WHERE id = 1').run();
      } else {
        if (!current.mine && !isAdmin) throw new HttpError(403, 'not_owner', '신청한 사람과 운영자만 이 곡을 넘길 수 있어요.');
        this.db.prepare('UPDATE worship_requests SET finished_at = ? WHERE id = ?').run(now, current.id);
      }
      return this.snapshot(userId, now);
    })();
  }

  sweep(): void {
    this.state(null);
    this.db.prepare('DELETE FROM worship_requests WHERE finished_at <= ?').run(this.clock() - RETAIN_MS);
  }
}
