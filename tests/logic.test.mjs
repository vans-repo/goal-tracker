import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../logic.js';

const goal = { id: 'g', name: 'G', type: 'Goal', certainty: 'Confirmed', status: 'Active', triggers: [], log: [{ date: '2027-01-01', status: 'Active' }] };
const habit = o => ({ id: 'h', goalId: 'g', name: 'H', freq: 'daily', days: [], count: 1, start: '2027-01-01', end: '', certainty: 'Confirmed', ...o });
const did = (...dates) => dates.map((date, i) => ({ id: 'e' + i, kind: 'habit', refId: 'h', goalId: 'g', date, photos: [] }));
const vo = { id: 't', goalId: 'g', name: 'VO', amount: 50, start: '2027-01-01', end: '2027-06-30', certainty: 'Proposed', history: [],
  plan: { '2027-01': 4, '2027-02': 6, '2027-03': 8, '2027-04': 9, '2027-05': 11, '2027-06': 12 } };
const add = (date, amount) => ({ id: date, kind: 'target', refId: 't', goalId: 'g', date, amount, photos: [] });
const near = (a, b) => assert.ok(a.length === b.length && a.every((n, i) => Math.abs(n - b[i]) < 1e-9), `${a} != ${b}`);

test('periods cross month and year boundaries', () => {
  assert.deepEqual(L.period('week', '2027-01-01'), ['2026-12-28', '2027-01-03']);
  assert.deepEqual(L.period('month', '2028-02-10'), ['2028-02-01', '2028-02-29']);
  assert.deepEqual(L.period('quarter', '2027-12-31'), ['2027-10-01', '2027-12-31']);
  assert.deepEqual(L.period('year', '2027-05-05'), ['2027-01-01', '2027-12-31']);
  assert.deepEqual(L.monthsBetween('2026-12-31', '2027-02-01'), ['2026-12', '2027-01', '2027-02']);
  assert.equal(L.isDate('2027-02-30'), false);
});
test('a shortfall is spread over the months left', () => {
  const p = L.pace(vo, [add('2027-01-10', 3), add('2027-02-10', 5)], '2027-03-01');
  near(p.months.slice(2).map(m => m.due), [8.5, 9.5, 11.5, 12.5]);
  assert.equal(p.behind, 2);
});
test('this month does not change its own target', () => {
  const p = L.pace(vo, [add('2027-01-10', 4), add('2027-02-10', 6), add('2027-03-02', 1)], '2027-03-31');
  assert.equal(p.current.due, 8); assert.equal(p.current.actual, 1);
});
test('being ahead leaves later months alone', () => {
  const p = L.pace(vo, [add('2027-01-10', 15)], '2027-03-01');
  assert.equal(p.behind, -5); near(p.months.slice(2).map(m => m.due), [8, 9, 11, 12]);
});
test('ended, reached and upcoming targets', () => {
  assert.equal(L.pace(vo, [add('2027-01-10', 44)], '2027-07-01').state, 'ended');
  assert.equal(L.pace(vo, [add('2027-01-10', 50)], '2027-07-01').state, 'reached');
  assert.equal(L.pace(vo, [], '2026-12-25').state, 'upcoming');
});
test('no plan splits evenly, blanks share the rest, bad plans are explained', () => {
  near(L.basePlan({ ...vo, plan: null, amount: 60 }).map(m => m.plan), [10, 10, 10, 10, 10, 10]);
  near(L.basePlan({ ...vo, plan: { '2027-01': 10 } }).map(m => m.plan), [10, 8, 8, 8, 8, 8]);
  assert.equal(L.checkTarget(vo), '');
  assert.match(L.checkTarget({ ...vo, amount: 40 }), /add up to 50/);
  assert.match(L.checkTarget({ ...vo, end: '2026-01-01' }), /before/);
});
test('daily and chosen-day habits', () => {
  assert.deepEqual(L.habitStats(habit(), goal, did('2027-01-04', '2027-01-05'), '2027-01-04', '2027-01-10', '2027-01-10'), { expected: 7, done: 2, missed: 5, fallback: 0 });
  assert.equal(L.habitStats(habit({ freq: 'days', days: [0, 4] }), goal, [], '2027-01-04', '2027-01-10', '2027-01-10').missed, 2);
  assert.equal(L.habitStats(habit(), goal, [], '2027-01-04', '2027-01-10', '2027-01-05').expected, 2);
});
test('nothing is missed before the period is over', () => {
  const s = L.habitStats(habit({ freq: 'week', count: 4 }), goal, [], '2027-01-04', '2027-01-10', '2027-01-05');
  assert.deepEqual([s.expected, s.missed], [4, 0]);
  assert.equal(L.habitStats(habit(), goal, [], '2027-01-04', '2027-01-10', '2027-01-05').missed, 1);
});
test('extra in one week does not hide a missed week', () => {
  const s = L.habitStats(habit({ freq: 'week', count: 2 }), goal, did('2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'), '2027-01-04', '2027-01-17', '2027-01-17');
  assert.deepEqual([s.expected, s.done, s.missed], [4, 4, 2]);
});
test('a partial first week is not missed', () => {
  assert.equal(L.habitStats(habit({ freq: 'week', count: 2 }), goal, [], '2026-12-28', '2027-01-03', '2027-01-03').missed, 0);
});
test('weeks are counted once across consecutive months', () => {
  const h = habit({ freq: 'week' }), n = ['2027-01-15', '2027-02-15', '2027-03-15'].map(d => L.habitStats(h, goal, [], ...L.period('month', d), '2027-12-31').expected);
  assert.equal(n[0] + n[1] + n[2], L.habitStats(h, goal, [], '2027-01-01', '2027-03-31', '2027-12-31').expected);
});
test('time before a goal was activated is not missed', () => {
  const g = { ...goal, log: [{ date: '2027-01-01', status: 'Planned' }, { date: '2027-06-28', status: 'Active' }] };
  assert.equal(L.habitStats(habit(), g, [], '2027-04-01', '2027-06-30', '2027-07-01').expected, 3);
});
test('reviews fall due on the last day and clear when saved', () => {
  assert.deepEqual(L.dueReviews('2027-01-09', [], '2027-01-01'), []);
  assert.deepEqual(L.dueReviews('2027-01-10', [], '2027-01-01').map(r => r.type), ['week']);
  assert.deepEqual(L.dueReviews('2027-01-12', [{ id: 'week:2027-01-04', date: '2027-01-10' }], '2027-01-01'), []);
  assert.equal(L.dueReviews('2027-01-12', [{ id: 'week:2027-01-04', date: '2027-01-06' }], '2027-01-01').length, 1);
  assert.deepEqual(L.dueReviews('2027-03-31', [], '2027-01-01').map(r => r.type), ['week', 'month', 'quarter']);
});
test('summary lists work done and missed', () => {
  const tasks = [{ id: 'a', goalId: 'g', name: 'A', due: '2027-01-05', done: '2027-01-06' }, { id: 'b', goalId: 'g', name: 'B', due: '2027-01-05', done: null }];
  const [s] = L.summarize({ goals: [goal], habits: [], targets: [vo], tasks, decisions: [], entries: [add('2027-01-05', 2)] }, '2027-01-04', '2027-01-10', '2027-01-10');
  assert.deepEqual([s.done, s.missed, s.targets[0].added], [['A'], ['B'], 2]);
});
test('record checks reject damaged data', () => {
  assert.equal(L.checkRecord('goals', goal), true);
  assert.equal(L.checkRecord('goals', { ...goal, log: [] }), false);
  assert.equal(L.checkRecord('entries', { ...add('2027-01-05', 2), amount: 'x' }), false);
  assert.equal(L.checkRecord('toString', { id: 'x' }), false);
});
test('changing a schedule does not rewrite earlier weeks', () => {
  const four = habit({ freq: 'week', count: 4 }), two = L.revise(four, { count: 2 }, '2027-01-18');
  assert.deepEqual(L.habitStats(two, goal, did('2027-01-05'), '2027-01-04', '2027-01-24', '2027-01-24'), { expected: 10, done: 1, missed: 9, fallback: 0 });
  assert.ok(L.checkRecord('habits', two)); assert.equal(L.revise(two, { count: 3 }, '2027-01-18').past.length, 1);
  // Daily until Wednesday, then weekly: Monday and Tuesday are judged daily, the part-week is not, the next week is.
  const mixed = L.revise(habit(), { freq: 'week', count: 3 }, '2027-01-06');
  assert.deepEqual(L.habitStats(mixed, goal, did('2027-01-04', '2027-01-07'), '2027-01-04', '2027-01-17', '2027-01-17'), { expected: 5, done: 2, missed: 4, fallback: 0 });
});
