import assert from 'node:assert/strict';
import test from 'node:test';
import { BENCH_SEATS, DESK_SEATS, LOG_SEATS, MEDITATION_PLACE, parseClientMessage } from '../dist/shared/protocol.js';
import { openDb } from '../dist/server/src/db.js';
import { diaryLines } from '../dist/server/src/diary.js';
import { WordBookService } from '../dist/server/src/services.js';

test('retired locations cannot claim seats or turn private interior coordinates into world coordinates', () => {
  const parse = msg => parseClientMessage(JSON.stringify(msg));
  const state = { t: 'state', x: 3, y: 0, z: 2, yaw: 0, speed: 0 };
  for (const inside of [true, 'room']) assert.equal(parse({ ...state, inside }), null);
  assert.deepEqual(parse(state), state);
  assert.deepEqual(parse({ ...state, inside: 'library' }), { ...state, inside: 'library' });
  assert.equal(parse({ t: 'sit', mat: 1 }), null);
  assert.equal(parse({ t: 'sit', kind: 'mat', seat: 0 }), null);
  for (const [kind, seats] of [['log', LOG_SEATS], ['bench', BENCH_SEATS], ['desk', DESK_SEATS]]) {
    for (const { index } of seats) {
      const sit = { t: 'sit', kind, seat: index };
      assert.deepEqual(parse(sit), sit);
    }
  }
});

test('new reflections are location-neutral, historic imports keep their place and remain private', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO users(id, google_sub, created_at) VALUES (1, 'one', 0), (2, 'two', 0)");
  const date = '2026-12-01';
  const book = new WordBookService(db, { forDate: () => ({ date, ref: '시편 1:1' }) }, true);
  for (const place of [MEDITATION_PLACE, '골방', '기도의 뜰']) {
    const note = book.addMeditation(1, { date, place, meditation: '오늘의 묵상' });
    assert.equal(note.place, MEDITATION_PLACE);
    assert.throws(() => book.get(2, note.id), { status: 404 });
  }
  book.import(1, { pages: [{ date, meditations: [{ id: 'local-1', place: '골방', meditation: '오래된 묵상' }] }] });
  const old = book.list(1).pages[0].meditations.find(m => m.meditation === '오래된 묵상');
  assert.equal(old.place, '골방');
  assert.equal(book.update(1, old.id, { meditation: '고친 옛 글' }).place, '골방');
  assert.deepEqual(book.list(2).pages, []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM lanterns').get().n, 0);

  const lines = diaryLines([
    { type: 'meditation', minute: 1, payload: { place: MEDITATION_PLACE } },
    { type: 'meditation', minute: 2, payload: { place: '골방' } },
  ], [{ kind: 'pray', minute: 0, n: 0 }]);
  assert.equal(lines.find(l => l.key === 'med:0').text, '말씀을 묵상했어요 ✍️');
  assert.match(lines.find(l => l.key === 'med:1').text, /골방에서/);
  assert.match(lines.find(l => l.key === 'pray:0').text, /기도의 뜰에서/);
});
