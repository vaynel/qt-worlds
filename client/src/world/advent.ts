import { kstDateOf, kstDayNumber, kstTimeOf } from '../../../shared/protocol';

/**
 * The Advent–Christmas season by the KST calendar (computed per year, never
 * hard-coded): Advent from the 1st Sunday of Advent (the 4th Sunday before
 * Dec 25) to Dec 24; Christmas from the evening of Dec 24 (18:00) through
 * Dec 25; the afterglow from Dec 26 to Jan 6 (Epiphany). Outside: nothing.
 */
export type AdventPhase = 'none' | 'advent' | 'christmas' | 'afterglow';

export interface AdventInfo {
  phase: AdventPhase;
  /** Week of Advent 1..4 (0 outside Advent). */
  week: number;
  /** Lit wreath candles: Advent = the week, then all four plus the Christ candle (5). */
  candles: number;
  /** Tree star topper: 0 hidden, ~0.35 soft (Advent), 1 bright (Christmas), 0.6 afterglow. */
  topper: number;
  /** Star of Bethlehem brightness by date (before night and cloud): ramps through Advent, peaks at Christmas. */
  star: number;
  /** Christmas Eve evening (Dec 24, from 18:00): the peak moment. */
  eve: boolean;
  /** Epiphany (Jan 6): the star the Magi followed shines again. */
  epiphany: boolean;
}

const DAY = 86_400_000;
/** Christmas Eve "evening" starts at this KST hour. */
export const EVE_HOUR = 18;
const WEEK_NAMES = ['첫째', '둘째', '셋째', '넷째'];

/** Day number (days since the epoch) of a calendar date, the same scale as kstDayNumber. */
const dayNum = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / DAY);

/** Day number of the 1st Sunday of Advent: the Sunday on or before Dec 24, minus three weeks (Nov 27 – Dec 3). */
export function firstAdventSunday(year: number): number {
  const dec24 = dayNum(year, 12, 24);
  const weekday = new Date(dec24 * DAY).getUTCDay(); // 0 = Sunday
  return dec24 - weekday - 21;
}

/** "2026-11-29" for a day number (tests, debug). */
export const dateOfDay = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

export function adventOf(ms: number): AdventInfo {
  const date = kstDateOf(ms);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const dom = Number(date.slice(8, 10));
  const hour = Number(kstTimeOf(ms).slice(0, 2));
  const today = kstDayNumber(ms);
  const out: AdventInfo = { phase: 'none', week: 0, candles: 0, topper: 0, star: 0, eve: false, epiphany: false };

  if (month === 1 && dom <= 6) {
    out.phase = 'afterglow';
    out.epiphany = dom === 6;
  } else if (month === 12 && dom >= 26) {
    out.phase = 'afterglow';
  } else if (month === 12 && (dom === 25 || (dom === 24 && hour >= EVE_HOUR))) {
    out.phase = 'christmas';
    out.eve = dom === 24;
  } else {
    const first = firstAdventSunday(year);
    const eve = dayNum(year, 12, 24);
    if (today >= first && today <= eve) {
      out.phase = 'advent';
      out.week = Math.min(4, Math.floor((today - first) / 7) + 1);
      out.candles = out.week;
      out.topper = 0.35;
      // Faint on the first Sunday, growing every day toward Christmas Eve.
      const span = Math.max(1, eve - first);
      out.star = 0.3 + 0.5 * ((today - first) / span);
    }
  }
  if (out.phase === 'christmas') {
    out.candles = 5;
    out.topper = 1;
    out.star = 1;
  } else if (out.phase === 'afterglow') {
    out.candles = 5;
    out.topper = 0.6;
    out.star = out.epiphany ? 0.85 : 0.55;
  }
  return out;
}

/** The wreath's floating label (title · subtitle). */
export function adventLabel(a: AdventInfo): { title: string; subtitle: string } {
  if (a.phase === 'advent') return { title: `대림절 ${WEEK_NAMES[a.week - 1]} 주`, subtitle: '성탄을 기다려요' };
  if (a.phase === 'christmas') return a.eve ? { title: '성탄 전야', subtitle: '빛으로 오신 예수님' } : { title: '성탄절', subtitle: '기쁘다 구주 오셨네' };
  if (a.phase === 'afterglow') return a.epiphany ? { title: '주현절', subtitle: '별을 따라 온 동방박사' } : { title: '성탄 절기', subtitle: '주현절까지 빛이 머물러요' };
  return { title: '', subtitle: '' };
}
