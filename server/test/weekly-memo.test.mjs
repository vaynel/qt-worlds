import assert from 'node:assert/strict';
import test from 'node:test';
import { Api } from '../dist/server/src/api.js';
import { Sessions } from '../dist/server/src/auth.js';
import { openDb } from '../dist/server/src/db.js';
import { LibraryService } from '../dist/server/src/library.js';
import { LANTERN_DAYS, WordBookService } from '../dist/server/src/services.js';

const mondayMidnight = Date.parse('2027-01-04T00:00:00+09:00');

function setup(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO users (id, google_sub, nickname, created_at) VALUES (1, 'aa', '하나', 0), (2, 'bb', '두나', 0)");
  const library = new LibraryService(db);
  library.now = () => mondayMidnight;
  const book = new WordBookService(db, { forDate: date => ({ date, ref: '시 23:1' }) }, true);
  function note(user, date, meditation) {
    return book.addMeditation(user, { date, place: '말씀', meditation, feeling: '느낌', application: '적용' });
  }
  function share(user, time, { group = null, anonymous = false } = {}) {
    return Number(db.prepare(`
      INSERT INTO lanterns (user_id, group_id, slot, date, ref, verse, translation, meditation, feeling, application, created_at, anonymous)
      VALUES (?, ?, 0, '2026-12-01', '시 23:1', '', '', '', '', '', ?, ?)
    `).run(user, group, time, Number(anonymous)).lastInsertRowid);
  }
  function story(user, date, title) {
    return Number(db.prepare(`
      INSERT INTO stories (user_id, kind, shelf, title, parts, visibility, kst_date, created_at, updated_at)
      VALUES (?, 'diary', 'diary', ?, '[]', 'private', ?, 0, 0)
    `).run(user, title, date).lastInsertRowid);
  }
  return { db, library, book, note, share, story };
}

test('KST Sunday and Monday fall into different weekly memos across New Year', t => {
  const { library, note, share, story } = setup(t);
  const old = note(1, '2026-12-15', '옛 묵상');
  note(2, '2026-12-25', '다른 주');
  const sunday = share(1, mondayMidnight - 1);
  const monday = share(1, mondayMidnight, { anonymous: true });
  const sundayStory = story(1, '2026-12-31', '나의 연말');

  library.now = () => mondayMidnight;
  const thisWeek = library.weeklyMemo(1, null);
  assert.deepEqual(thisWeek, {
    weekStart: '2027-01-04', weekEnd: '2027-01-10', currentWeek: '2027-01-04',
    previousWeek: '2026-12-28', nextWeek: null, days: [{
      date: '2027-01-04', meditations: [], stories: [],
      lanterns: [{ id: monday, ref: '시 23:1', visibility: 'public', anonymous: true }],
    }],
  });
  const lastWeek = library.weeklyMemo(1, thisWeek.previousWeek);
  assert.deepEqual(lastWeek.days.map(day => day.date), ['2026-12-31', '2027-01-03']);
  assert.deepEqual(lastWeek.days[0].stories, [{ id: sundayStory, kind: 'diary', title: '나의 연말' }]);
  assert.equal(lastWeek.days[1].lanterns[0].id, sunday);
  assert.equal(lastWeek.nextWeek, thisWeek.weekStart);
  assert.equal(lastWeek.previousWeek, '2026-12-14');
  const earliest = library.weeklyMemo(1, lastWeek.previousWeek);
  assert.equal(earliest.previousWeek, null);
  assert.equal(earliest.nextWeek, lastWeek.weekStart);
  assert.deepEqual(earliest.days[0].meditations, [{ id: old.id, ref: '시 23:1', meditation: '옛 묵상', feeling: '느낌', application: '적용' }]);
  library.now = () => mondayMidnight - 1;
  assert.equal(library.weeklyMemo(1, null).weekStart, '2026-12-28');
  for (const invalid of ['', '2026-02-30', '2026-12-31', '2027-01-04', 'bad']) {
    assert.throws(() => library.weeklyMemo(1, invalid), { status: 400 });
  }
});

test('edits, deletion, group access, takedown and expiry follow the source records immediately', t => {
  const { db, library, book, note, share, story } = setup(t);
  const kept = note(1, '2026-12-15', '처음');
  const deleted = note(1, '2027-01-04', '삭제할 글');
  const diary = story(1, '2027-01-04', '지난 일기');
  const lastActive = share(1, mondayMidnight - LANTERN_DAYS * 86_400_000);
  share(1, mondayMidnight - LANTERN_DAYS * 86_400_000 - 1);
  const removed = share(1, mondayMidnight);
  db.exec("INSERT INTO groups (id, name, code, owner_id, created_at) VALUES (1, '함께', 'ABC', 1, 0)");
  db.exec('INSERT INTO group_members (group_id, user_id, joined_at) VALUES (1, 1, 0)');
  const group = share(1, mondayMidnight, { group: 1 });
  db.prepare('UPDATE lanterns SET removed_at = ? WHERE id = ?').run(mondayMidnight, removed);
  book.update(1, kept.id, { meditation: '고친 글', feeling: '새 느낌', application: '새 적용' });
  book.delete(1, deleted.id);
  library.delete(1, diary);

  const last = library.weeklyMemo(1, '2026-12-28');
  assert.deepEqual(last.days.flatMap(d => d.lanterns.map(l => l.id)), [lastActive]);
  const current = library.weeklyMemo(1, null);
  assert.deepEqual(current.days[0], { date: '2027-01-04', meditations: [], stories: [], lanterns: [{ id: group, ref: '시 23:1', visibility: 'group', anonymous: false }] });
  db.exec('DELETE FROM group_members WHERE group_id = 1 AND user_id = 1');
  library.now = () => mondayMidnight + 1;
  assert.deepEqual(library.weeklyMemo(1, null).days, []);
  const earlier = library.weeklyMemo(1, '2026-12-14');
  assert.deepEqual(earlier.days[0].meditations[0], { id: kept.id, ref: '시 23:1', meditation: '고친 글', feeling: '새 느낌', application: '새 적용' });
  assert.equal(earlier.nextWeek, current.weekStart);
  assert.equal(library.weeklyMemo(1, null).previousWeek, earlier.weekStart);
});

test('weekly memo HTTP route reads only the session account, even with a different account in the query', async t => {
  const { db, library, note, share, story } = setup(t);
  const sessions = new Sessions(db);
  const api = new Api({ sessions, library, stats: { markActive() {} } });
  const cookie = id => sessions.create(id, false, { secure: false }).split(';')[0];
  const first = cookie(1);
  const second = cookie(2);
  note(1, '2027-01-04', '첫 사람 비밀');
  const privateDiary = story(1, '2027-01-04', '첫 사람의 일기');
  share(1, mondayMidnight, { anonymous: true });
  note(2, '2027-01-04', '둘째 사람 비밀');
  async function request(cookie, query) {
    const req = { method: 'GET', url: '/api/library/weekly-memo' + query, socket: {}, headers: { cookie } };
    const res = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(data) { this.body = JSON.parse(data); } };
    assert.equal(await api.handle(req, res), true);
    return res;
  }
  assert.equal((await request('', '?userId=1')).status, 401);
  const mine = await request(first, '?userId=2');
  assert.equal(mine.status, 200);
  assert.equal(mine.headers['cache-control'], 'private, no-store');
  assert.equal(mine.body.days[0].stories[0].id, privateDiary);
  assert.equal(mine.body.days[0].lanterns[0].anonymous, true);
  assert.doesNotMatch(JSON.stringify(mine.body), /둘째 사람|user_?id|nickname/i);
  const other = await request(second, '?userId=1');
  assert.deepEqual(other.body.days[0].stories, []);
  assert.deepEqual(other.body.days[0].lanterns, []);
  assert.equal(other.body.days[0].meditations[0].meditation, '둘째 사람 비밀');
  assert.doesNotMatch(JSON.stringify(other.body), /첫 사람/);
  db.prepare('DELETE FROM users WHERE id = 1').run();
  assert.equal((await request(first, '')).status, 401);
});
