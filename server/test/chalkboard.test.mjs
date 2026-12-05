import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../dist/server/src/db.js';
import { ChalkboardService } from '../dist/server/src/chalkboard.js';
import { CHALKBOARD, CHALKBOARD_BYTES } from '../dist/shared/chalkboard.js';

function setup(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const clock = { now: Date.parse('2026-12-01T14:59:59Z') }; // 23:59:59 in Korea
  const service = () => new ChalkboardService(db, () => clock.now);
  const board = service();
  const day = board.read().day;
  const stroke = (id, points, tool = 'chalk') => ({ day, requestId: 'stroke_' + id, tool, points });
  return { board, service, clock, stroke, db, day };
}
function lit(state, x, y) {
  const bits = Buffer.from(state.pixels, 'base64');
  const i = y * CHALKBOARD.width + x;
  return Boolean(bits[i >> 3] & (1 << (i & 7)));
}

test('two writers share one surface; a crossing eraser preserves both ends and a duplicate cannot redraw the erased pixels', t => {
  const { board, service, stroke, day } = setup(t);
  const line = stroke('line', [[0, 30], [100, 30]]);
  board.write(1, line);
  board.write(2, stroke('other', [[200, 40]]));
  const erased = board.write(2, stroke('rub', [[50, 0], [50, 60]], 'eraser'));
  assert.deepEqual([lit(erased, 10, 30), lit(erased, 50, 30), lit(erased, 90, 30), lit(erased, 200, 40)], [true, false, true, true]);
  assert.deepEqual(board.write(1, line), erased);
  assert.deepEqual(service().read(), erased);
  assert.deepEqual(board.read(day, '3'), { day, version: 3 });
  assert.deepEqual(Object.keys(erased).sort(), ['day', 'pixels', 'version']);
});

test('midnight clears the board and delayed writes or retries from yesterday cannot mark the new slate', t => {
  const { board, clock, db, stroke } = setup(t);
  const old = stroke('dot', [[0, 0]]);
  const first = board.write(1, old);
  assert.equal(lit(first, 0, 0), true);
  clock.now += 1000;
  const fresh = board.read(first.day, String(first.version));
  assert.equal(fresh.day, '2026-12-02');
  assert.equal(fresh.version, 0);
  assert.deepEqual(Buffer.from(fresh.pixels, 'base64'), Buffer.alloc(CHALKBOARD_BYTES));
  assert.throws(() => board.write(1, old), { code: 'chalk_day' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chalk_receipts').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chalkboards').get().n, 0);
  assert.equal(board.write(1, { ...old, day: fresh.day }).version, 1);
});

test('a saved 512×256 slate keeps its coordinates and receipts when drawing in the new rows', t => {
  const { board, db, day, stroke, service } = setup(t);
  const original = stroke('old-line', [[60, 200], [120, 200]]);
  const drawn = board.write(1, original);
  const previousBytes = 512 * 256 / 8;
  const oldPixels = Buffer.from(drawn.pixels, 'base64').subarray(0, previousBytes);
  db.prepare('UPDATE chalkboards SET pixels=? WHERE day=?').run(oldPixels, day);
  const expanded = service().read();
  assert.equal(expanded.version, drawn.version);
  assert.equal(Buffer.from(expanded.pixels, 'base64').length, CHALKBOARD_BYTES);
  assert.ok(lit(expanded, 90, 200));
  assert.equal(lit(expanded, 90, 350), false);
  const bottom = board.write(2, stroke('new-line', [[90, 350], [120, 350]]));
  assert.ok(lit(bottom, 90, 200) && lit(bottom, 90, 350));
  const erased = board.write(2, stroke('erase-old', [[90, 200]], 'eraser'));
  assert.deepEqual(board.write(1, original), erased);
  assert.ok(!lit(erased, 90, 200) && lit(erased, 60, 200) && lit(erased, 90, 350));
});

test('rejects out-of-bounds, oversized and unstamped input without changing the shared slate', t => {
  const { board, stroke } = setup(t);
  for (const points of [[], [[-1, 0]], [[0, CHALKBOARD.height]], [[CHALKBOARD.width, 255]], [[2.4, 0]], [[null, 0]],
    Array(129).fill([0, 0]), [[0, 0], [511, 0], [0, 0], [511, 0]]]) {
    assert.throws(() => board.write(1, stroke('bad', points)), { code: 'chalk_stroke' });
  }
  assert.throws(() => board.write(1, { ...stroke('bad', [[0, 0]]), requestId: '' }), { code: 'chalk_stroke' });
  assert.throws(() => board.write(1, stroke('bad', [[0, 0]], 'clear')), { code: 'chalk_stroke' });
  assert.equal(board.read().version, 0);
});
