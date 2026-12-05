import { DATE_RE, kstDateOf, type WeeklyMemo, type WeeklyMemoDay } from '../../shared/protocol.js';
import type { DB } from './db.js';
import { HttpError } from './http.js';
import { LANTERN_DAYS } from './services.js';
import { addDays, mondayOf } from './stats.js';

const DAY_MS = 86_400_000;

export function weeklyMemo(db: DB, userId: number, requestedWeek: string | null, now: number): WeeklyMemo {
  const currentWeek = mondayOf(kstDateOf(now));
  const weekStart = requestedWeek ?? currentWeek;
  const start = Date.parse(`${weekStart}T00:00:00Z`);
  if (!DATE_RE.test(weekStart) || !Number.isFinite(start) || weekStart > currentWeek || mondayOf(weekStart) !== weekStart) {
    throw new HttpError(400, 'bad_week', '한국 시간 기준으로 지난주 또는 이번 주의 월요일을 골라 주세요.');
  }
  const weekEnd = addDays(weekStart, 6);
  const days = new Map<string, WeeklyMemoDay>();
  function day(date: string): WeeklyMemoDay {
    let entry = days.get(date);
    if (!entry) {
      entry = { date, meditations: [], lanterns: [], stories: [] };
      days.set(date, entry);
    }
    return entry;
  }

  const range = { userId, weekStart, weekEnd };
  const meditations = db.prepare(`
    SELECT m.date, m.id, COALESCE(json_extract(p.word_json, '$.ref'), '') AS ref, m.meditation, m.feeling, m.application
    FROM meditations m LEFT JOIN wordbook_pages p ON p.user_id = m.user_id AND p.date = m.date
    WHERE m.user_id = @userId AND m.date BETWEEN @weekStart AND @weekEnd
    ORDER BY m.date, m.created_at, m.id
  `).all(range) as ({ date: string } & WeeklyMemoDay['meditations'][number])[];
  for (const { date, ...note } of meditations) day(date).meditations.push(note);

  const stories = db.prepare(`
    SELECT kst_date AS date, id, kind, title FROM stories
    WHERE user_id = @userId AND kst_date BETWEEN @weekStart AND @weekEnd ORDER BY kst_date, created_at, id
  `).all(range) as ({ date: string } & WeeklyMemoDay['stories'][number])[];
  for (const { date, ...story } of stories) day(date).stories.push(story);

  const adjacent = db.prepare(`
    SELECT MAX(CASE WHEN date < @weekStart THEN date END) AS previous,
           MIN(CASE WHEN date > @weekEnd THEN date END) AS next
    FROM (
      SELECT date FROM meditations WHERE user_id = @userId
      UNION ALL SELECT kst_date FROM stories WHERE user_id = @userId
    )
  `).get(range) as { previous: string | null; next: string | null };
  const weeks = new Set([weekStart, currentWeek]);
  if (adjacent.previous) weeks.add(mondayOf(adjacent.previous));
  if (adjacent.next) weeks.add(mondayOf(adjacent.next));

  // An active lantern belongs to the day it was shared, even if the QT was written earlier.
  const lanterns = db.prepare(`
    SELECT id, ref, created_at, group_id IS NOT NULL AS grouped, anonymous FROM lanterns l
    WHERE user_id = @userId AND removed_at IS NULL AND created_at >= @since
      AND (group_id IS NULL OR EXISTS (SELECT 1 FROM group_members g WHERE g.group_id = l.group_id AND g.user_id = @userId))
    ORDER BY created_at, id
  `).all({ userId, since: now - LANTERN_DAYS * DAY_MS }) as { id: number; ref: string; created_at: number; grouped: number; anonymous: number }[];
  for (const lantern of lanterns) {
    const date = kstDateOf(lantern.created_at);
    if (date >= weekStart && date <= weekEnd) {
      day(date).lanterns.push({ id: lantern.id, ref: lantern.ref, visibility: lantern.grouped ? 'group' : 'public', anonymous: !!lantern.anonymous });
    } else {
      weeks.add(mondayOf(date));
    }
  }

  const sortedWeeks = [...weeks].filter(week => week <= currentWeek).sort();
  const selected = sortedWeeks.indexOf(weekStart);
  return {
    weekStart, weekEnd, currentWeek,
    previousWeek: sortedWeeks[selected - 1] ?? null,
    nextWeek: sortedWeeks[selected + 1] ?? null,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}
