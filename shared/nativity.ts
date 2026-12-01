/**
 * 성탄 이야기 (the nativity story in biblical order) by the KST calendar, shared
 * by the client (which scene the world shows), the server (scene push notices,
 * the daily word's nativity reading plan, the scripture cards) and the tests.
 *
 * Everything is a pure function of the instant: no server state is needed for
 * the scene, so every client shows the same thing at the same time.
 *
 * Window: from the 1st Sunday of Advent (the Sunday on or before Dec 24, minus
 * three weeks: Nov 27 – Dec 3) through Jan 6 (주현절). Week 4 always contains
 * Dec 24 (it is 1 to 7 days long).
 */

export const NATIVITY_DAY_MS = 86_400_000;
const KST_MS = 9 * 3600_000;
/** Christmas Eve "evening" (the birth) starts at this KST hour. */
export const NATIVITY_EVE_HOUR = 18;

/** Days since the epoch of a calendar date (the same scale as kstDayNumber). */
export const natDayNum = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / NATIVITY_DAY_MS);

/** Day number of the 1st Sunday of Advent of `year`. */
export function adventStartDay(year: number): number {
  const dec24 = natDayNum(year, 12, 24);
  const weekday = new Date(dec24 * NATIVITY_DAY_MS).getUTCDay(); // 0 = Sunday
  return dec24 - weekday - 21;
}

export type NativityScene = 'annunciation' | 'visitation' | 'journey' | 'noroom' | 'birth' | 'shepherds' | 'magi' | 'epiphany';
export const NATIVITY_SCENES: readonly NativityScene[] = ['annunciation', 'visitation', 'journey', 'noroom', 'birth', 'shepherds', 'magi', 'epiphany'];

export interface NativityClock {
  /** The year whose Advent this season began in (Jan 1–6 belong to the previous year). */
  year: number;
  /** KST day number of the instant. */
  day: number;
  /** KST minutes since midnight (fractional, for smooth motion). */
  minutes: number;
  /** Day numbers: 1st Sunday of Advent, Dec 24, Dec 25, Jan 6. */
  first: number;
  eve: number;
  christmas: number;
  epiphany: number;
  scene: NativityScene;
  /** Day index inside the scene's span (0 = the scene's first day). */
  sceneDay: number;
  /** Days in the scene's span (week 4 is 1..7 days; Dec 26–Jan 5 is 11). */
  sceneDays: number;
}

/** The scene at an instant, or null outside the window (before Advent, from Jan 7). */
export function nativityClock(ms: number): NativityClock | null {
  const k = ms + KST_MS;
  const day = Math.floor(k / NATIVITY_DAY_MS);
  const minutes = (k - day * NATIVITY_DAY_MS) / 60_000;
  const d = new Date(day * NATIVITY_DAY_MS);
  const y = d.getUTCFullYear();
  const year = d.getUTCMonth() === 0 ? y - 1 : y;
  const first = adventStartDay(year);
  const eve = natDayNum(year, 12, 24);
  const christmas = eve + 1;
  const epiphany = natDayNum(year + 1, 1, 6);
  if (day < first || day > epiphany) return null;
  const base = { year, day, minutes, first, eve, christmas, epiphany };
  const at = (scene: NativityScene, start: number, days: number): NativityClock => ({ ...base, scene, sceneDay: day - start, sceneDays: days });
  if (day < first + 7) return at('annunciation', first, 7);
  if (day < first + 14) return at('visitation', first + 7, 7);
  if (day < first + 21) return at('journey', first + 14, 7);
  if (day < eve || (day === eve && minutes < NATIVITY_EVE_HOUR * 60)) return at('noroom', first + 21, eve - first - 20);
  if (day === eve) return at('birth', eve, 1);
  if (day === christmas) return at('shepherds', christmas, 1);
  if (day < epiphany) return at('magi', christmas + 1, epiphany - christmas - 1);
  return at('epiphany', epiphany, 1);
}

export const nativitySceneAt = (ms: number): NativityScene | null => nativityClock(ms)?.scene ?? null;

// ---------------------------------------------------------------- scene notices

/** Fixed text only (no user text, no ids). */
export const NATIVITY_NOTICES: Record<NativityScene, { title: string; body: string }> = {
  annunciation: { title: '👼 천사 가브리엘이 마리아를 찾아왔어요', body: '나사렛의 작은 집에서 성탄 이야기가 시작돼요.' },
  visitation: { title: '💭 요셉이 꿈에서 천사를 만났어요', body: '낮에는 마리아가 엘리사벳을 찾아가요.' },
  journey: { title: '🫏 마리아와 요셉이 베들레헴으로 길을 떠났어요', body: '나사렛에서 베들레헴까지, 날마다 조금씩 걸어가요.' },
  noroom: { title: '🏚️ 베들레헴 여관에 방이 없었어요', body: '마리아와 요셉은 마구간으로 가요.' },
  birth: { title: '👶 오늘 밤, 구주가 나셨어요', body: '베들레헴 마구간과 목자들의 들판에 가 보세요.' },
  shepherds: { title: '🐑 목자들이 아기 예수께 경배해요', body: '목자들이 양 떼와 함께 마구간을 찾아왔어요.' },
  magi: { title: '🐫 동방박사들이 별을 따라 길을 떠났어요', body: '동쪽 끝에서 베들레헴까지, 밤마다 별을 따라와요.' },
  epiphany: { title: '🎁 동방박사들이 아기 예수께 경배했어요', body: '황금과 유향과 몰약을 드렸어요. 오늘은 주현절이에요.' },
};

/** When a scene's notice goes out (KST): 08:00 on the scene's first day, the birth at 19:00 on Dec 24; until 22:00 (birth 23:00). */
export const NATIVITY_NOTICE_HOUR = 8;
export const NATIVITY_BIRTH_NOTICE_HOUR = 19;

export function nativityNoticeWindow(scene: NativityScene, year: number): { at: number; until: number } {
  const first = adventStartDay(year);
  const eve = natDayNum(year, 12, 24);
  const startDay: Record<NativityScene, number> = {
    annunciation: first,
    visitation: first + 7,
    journey: first + 14,
    noroom: first + 21,
    birth: eve,
    shepherds: eve + 1,
    magi: eve + 2,
    epiphany: natDayNum(year + 1, 1, 6),
  };
  const day = startDay[scene] * NATIVITY_DAY_MS - KST_MS;
  const birth = scene === 'birth';
  return { at: day + (birth ? NATIVITY_BIRTH_NOTICE_HOUR : NATIVITY_NOTICE_HOUR) * 3600_000, until: day + (birth ? 23 : 22) * 3600_000 };
}

/** The scene notice due at this instant (inside its window), with its idempotency key, or null. */
export function nativityNoticeDue(ms: number): { scene: NativityScene; key: string } | null {
  const c = nativityClock(ms);
  if (!c) return null;
  // On Dec 24 the week-4 notice (morning) and the birth notice (evening) can share the day; the birth wins once due.
  const candidates: NativityScene[] = c.scene === 'noroom' || c.scene === 'birth' ? ['birth', 'noroom'] : [c.scene];
  for (const scene of candidates) {
    const w = nativityNoticeWindow(scene, c.year);
    if (ms >= w.at && ms < w.until) return { scene, key: `${c.year}-${scene}` };
  }
  return null;
}

// ---------------------------------------------------------------- scripture cards

export type NativityCardId = 'annunciation' | 'dream' | 'visitation' | 'journey' | 'noroom' | 'birth' | 'angels' | 'shepherds' | 'magi' | 'epiphany';
export const NATIVITY_CARD_IDS: readonly NativityCardId[] = ['annunciation', 'dream', 'visitation', 'journey', 'noroom', 'birth', 'angels', 'shepherds', 'magi', 'epiphany'];

export interface NativityCardDef {
  emoji: string;
  title: string;
  /** The whole story's reference (shown under the verses). */
  passage: string;
  /** The verses shown (each "책이름 장:절" or "책이름 장:절-절", ≤ 4 verses). */
  refs: readonly string[];
}

export const NATIVITY_CARDS: Record<NativityCardId, NativityCardDef> = {
  annunciation: { emoji: '👼', title: '수태고지', passage: '누가복음 1:26-38', refs: ['누가복음 1:30-31', '누가복음 1:38'] },
  dream: { emoji: '💭', title: '요셉의 꿈', passage: '마태복음 1:18-25', refs: ['마태복음 1:20-21'] },
  visitation: { emoji: '🤝', title: '마리아의 엘리사벳 방문', passage: '누가복음 1:39-56', refs: ['누가복음 1:41-42', '누가복음 1:46-47'] },
  journey: { emoji: '🫏', title: '베들레헴으로 가는 길', passage: '누가복음 2:1-5', refs: ['누가복음 2:4-5'] },
  noroom: { emoji: '🏚️', title: '여관에 방이 없음', passage: '누가복음 2:6-7', refs: ['누가복음 2:6-7'] },
  birth: { emoji: '👶', title: '구주의 탄생', passage: '누가복음 2:7', refs: ['누가복음 2:7'] },
  angels: { emoji: '😇', title: '천사들과 목자들', passage: '누가복음 2:8-14', refs: ['누가복음 2:10-11', '누가복음 2:13-14'] },
  shepherds: { emoji: '🐑', title: '목자들의 경배', passage: '누가복음 2:15-20', refs: ['누가복음 2:15-16', '누가복음 2:20'] },
  magi: { emoji: '🐫', title: '동방박사의 여정', passage: '마태복음 2:1-2, 9-10', refs: ['마태복음 2:1-2', '마태복음 2:9-10'] },
  epiphany: { emoji: '🎁', title: '동방박사의 경배', passage: '마태복음 2:11', refs: ['마태복음 2:11'] },
};

/** GET /api/nativity/scene?id=… : one card with its verse texts (from the Bible file). */
export interface NativityCardText {
  id: NativityCardId;
  emoji: string;
  title: string;
  passage: string;
  verses: { ref: string; text: string }[];
  /** "개역한글판". */
  translation: string;
}

/** The card shown for the scene's main place at an instant (the week-2 night shows Joseph's dream). */
export function nativityCardAt(ms: number): NativityCardId | null {
  const c = nativityClock(ms);
  if (!c) return null;
  if (c.scene === 'visitation') return c.minutes >= 18 * 60 || c.minutes < 6 * 60 ? 'dream' : 'visitation';
  return c.scene;
}

// ---------------------------------------------------------------- daily word plan

/** Segments of data/nativity-plan.json, in story order. week4 is aligned to its end (Dec 24 = the last entry). */
export type NativityPlanSegment = 'week1' | 'week2' | 'week3' | 'week4' | 'christmas' | 'afterglow' | 'epiphany';
export const NATIVITY_PLAN_LENGTHS: Record<NativityPlanSegment, number> = { week1: 7, week2: 7, week3: 7, week4: 7, christmas: 1, afterglow: 11, epiphany: 1 };

/** Which plan entry a KST date ('2026-12-24') reads, or null outside the window. */
export function nativityPlanSlot(date: string): { segment: NativityPlanSegment; index: number } | null {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return null;
  const day = natDayNum(y, m, d);
  const year = m === 1 ? y - 1 : y;
  const first = adventStartDay(year);
  const eve = natDayNum(year, 12, 24);
  const epiphany = natDayNum(year + 1, 1, 6);
  if (day < first || day > epiphany) return null;
  if (day < first + 7) return { segment: 'week1', index: day - first };
  if (day < first + 14) return { segment: 'week2', index: day - first - 7 };
  if (day < first + 21) return { segment: 'week3', index: day - first - 14 };
  if (day <= eve) return { segment: 'week4', index: 6 - (eve - day) };
  if (day === eve + 1) return { segment: 'christmas', index: 0 };
  if (day < epiphany) return { segment: 'afterglow', index: day - eve - 2 };
  return { segment: 'epiphany', index: 0 };
}
