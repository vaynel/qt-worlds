import type { LanternDetail, WeeklyMemo, WeeklyMemoDay } from '../../../shared/protocol';
import { api, ApiError } from '../net/api';
import { button, el, koreanDate } from './dom';

const dateLabel = new Intl.DateTimeFormat('ko-KR', {
  year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
});

function appendFields(target: HTMLElement, note: Pick<LanternDetail, 'meditation' | 'feeling' | 'application'>) {
  for (const [label, text] of [['묵상', note.meditation], ['느낀 점', note.feeling], ['적용', note.application]]) {
    if (!text) continue;
    const field = el('div', 'book-field');
    field.append(el('span', 'book-field-label', label), el('p', 'book-field-text', text));
    target.append(field);
  }
}

/** A lantern can be withdrawn after the weekly list loads. Check access each time it opens. */
function lanternReader(id: number): HTMLDetailsElement {
  const details = el('details', 'lib-week-lantern');
  const content = el('div', 'lib-week-lantern-text');
  content.setAttribute('aria-live', 'polite');
  details.append(el('summary', '', '등불 글 읽기'), content);
  let revision = 0;
  details.addEventListener('toggle', async () => {
    const request = ++revision;
    content.replaceChildren();
    if (!details.open) return;
    content.textContent = '등불을 불러오는 중이에요…';
    try {
      const lantern = await api<LanternDetail>('GET', `/api/lanterns/${id}`);
      if (request !== revision || !details.open || !details.isConnected) return;
      content.replaceChildren();
      appendFields(content, lantern);
    } catch (err) {
      if (request !== revision || !details.open || !details.isConnected) return;
      content.textContent = err instanceof ApiError && (err.status === 403 || err.status === 404)
        ? '지금은 읽을 수 없는 등불이에요.'
        : '등불을 불러오지 못했어요. 닫았다 다시 열어 주세요.';
    }
  });
  return details;
}

function daySection(day: WeeklyMemoDay, openStory: (id: number) => void): HTMLElement {
  const section = el('section', 'book-page lib-week-day');
  section.dataset.date = day.date;
  section.append(el('h4', 'book-date', koreanDate(day.date)));

  for (const note of day.meditations) {
    const item = el('article', 'book-note lib-week-entry');
    item.dataset.kind = 'meditation';
    item.append(el('h5', 'lib-book-title', note.ref ? `나의 묵상 · ${note.ref}` : '나의 묵상'));
    appendFields(item, note);
    section.append(item);
  }

  for (const lantern of day.lanterns) {
    const item = el('article', 'book-note lib-week-entry');
    item.dataset.kind = 'lantern';
    const audience = lantern.visibility === 'public' ? '모두에게' : '모임에';
    const sharing = lantern.anonymous ? `${audience} 익명으로 나눴어요.` : `${audience} 나눴어요.`;
    item.append(el('h5', 'lib-book-title', `나눈 등불 · ${lantern.ref}`), el('p', 'settings-note', sharing), lanternReader(lantern.id));
    section.append(item);
  }

  for (const story of day.stories) {
    const item = button('', 'lib-book lib-week-entry', () => openStory(story.id));
    item.dataset.kind = story.kind === 'diary' ? 'diary' : 'story';
    const text = el('span', 'lib-book-text');
    text.append(el('span', 'lib-book-meta', story.kind === 'diary' ? '내 일기' : '내 하나님 이야기'), el('span', 'lib-book-title', story.title));
    item.append(el('span', `lib-spine kind-${story.kind}`), text);
    section.append(item);
  }
  return section;
}

export async function renderWeeklyMemo(
  body: HTMLElement,
  week: string | undefined,
  navigate: (week?: string) => void,
  openStory: (id: number) => void,
) {
  const panel = el('section', 'lib-week');
  panel.id = 'lib-week';
  panel.setAttribute('aria-label', '한 주 돌아보기');
  const status = el('p', 'settings-note', '한 주의 기록을 불러오는 중이에요…');
  status.setAttribute('role', 'status');
  panel.append(status);
  body.append(panel);

  let memo: WeeklyMemo;
  try {
    memo = await api<WeeklyMemo>('GET', '/api/library/weekly-memo' + (week ? `?week=${encodeURIComponent(week)}` : ''));
  } catch (err) {
    if (!panel.isConnected) return;
    status.textContent = err instanceof ApiError ? err.message : '기록을 불러오지 못했어요.';
    panel.append(button('다시 불러오기', 'ghost', () => navigate(week)));
    if (week) panel.append(button('이번 주로', 'ghost', () => navigate()));
    return;
  }
  if (!panel.isConnected) return;

  const start = dateLabel.format(new Date(memo.weekStart));
  const end = dateLabel.format(new Date(memo.weekEnd));
  const title = el('h3', 'lib-story-title', `${start} – ${end}`);
  title.id = 'lib-week-range';
  const nav = el('nav', 'lib-actions');
  nav.setAttribute('aria-label', '주 선택');
  const previous = button('‹ 이전 주', 'ghost', () => { if (memo.previousWeek) navigate(memo.previousWeek); });
  previous.id = 'lib-week-prev';
  previous.disabled = !memo.previousWeek;
  const current = button('이번 주', 'ghost', () => navigate());
  current.id = 'lib-week-current';
  current.disabled = memo.weekStart === memo.currentWeek;
  const next = button('다음 주 ›', 'ghost', () => { if (memo.nextWeek) navigate(memo.nextWeek); });
  next.id = 'lib-week-next';
  next.disabled = !memo.nextWeek;
  nav.append(previous, current, next);
  panel.replaceChildren(title, el('p', 'settings-note', '한국 시간 기준 · 나만 보는 기록'), nav);
  panel.append(el('p', 'settings-note', '묵상은 작성한 주에 다시 읽을 수 있어요. 나눈 등불은 게시 기간 동안 여기에 보여요.'));
  if (!memo.days.length) {
    const empty = el('p', 'book-none', '이 주에는 남긴 묵상이나 등불, 이야기, 일기가 없어요.');
    empty.id = 'lib-week-empty';
    panel.append(empty);
  }
  for (const day of memo.days) panel.append(daySection(day, openStory));
}
