import test from 'node:test';
import assert from 'node:assert/strict';
import { advise, askText } from '../advice.js';
import { addDays, checkTarget, pace, checkRecord } from '../logic.js';

const goal = (id, o = {}) => ({ id, name: id, type: 'Goal', certainty: 'Confirmed', status: 'Active', triggers: [], start: '', log: [{ date: '2027-01-01', status: o.status ?? 'Active' }], ...o });
const habit = (o = {}) => ({ id: 'h', goalId: 'g', name: 'Train', freq: 'daily', days: [], count: 1, fallback: '', start: '2027-01-01', end: '', certainty: 'Confirmed', ...o });
const did = (...dates) => dates.map((date, i) => ({ id: 'e' + date + i, kind: 'habit', refId: 'h', goalId: 'g', date, photos: [] }));
const vo = { id: 't', goalId: 'g', name: 'Jobs', unit: 'jobs', amount: 50, start: '2027-01-01', end: '2027-06-30', certainty: 'Proposed', history: [], plan: { '2027-01': 4, '2027-02': 6, '2027-03': 8, '2027-04': 9, '2027-05': 11, '2027-06': 12 } };
const add = (date, amount) => ({ id: date, kind: 'target', refId: 't', goalId: 'g', date, amount, photos: [] });
const world = o => ({ goals: [goal('g')], habits: [], targets: [], tasks: [], entries: [], decisions: [], journal: [], reviews: [], settings: [{ id: 'main', hours: 28 }], ...o });
const kinds = (o, d) => advise(world(o), d).map(x => x.kind);
const apply = (w, x, id) => { const n = structuredClone(w); for (const { store, put } of x.options.find(o => o.id === id).puts) n[store] = n[store].map(v => (v.id === put.id ? put : v)); return n; };

test('a daily habit speaks up at 3 misses, not 2, and today is not a miss', () => {
  assert.deepEqual(kinds({ habits: [habit()] }, '2027-01-03'), []);
  assert.deepEqual(kinds({ habits: [habit()] }, '2027-01-04'), ['streak']);
  assert.deepEqual(kinds({ habits: [habit()], entries: did('2027-01-04') }, '2027-01-04'), []);
  assert.deepEqual(kinds({ habits: [habit({ freq: 'days', days: [0] })] }, '2027-01-18'), []);
  assert.deepEqual(kinds({ habits: [habit({ freq: 'days', days: [0] })] }, '2027-01-19'), ['streak']);
});
test('a weekly habit speaks up after 2 full short weeks', () => {
  const h = habit({ freq: 'week', count: 4 });
  assert.deepEqual(kinds({ habits: [h] }, '2027-01-17'), []);
  const [x] = advise(world({ habits: [h], entries: did('2027-01-05', '2027-01-12') }), '2027-01-18');
  assert.equal(x.kind, 'short'); assert.match(x.text, /1 and 1/);
  assert.match(x.options[0].label, /1 time a week \(you average 1\)/);
  assert.deepEqual(kinds({ habits: [h], entries: did('2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14') }, '2027-01-18'), []);
});
test('under half over 4 weeks counts as uneven', () => {
  const days = n => Array.from({ length: 28 }, (_, i) => i).filter(i => i % 4 === 3 || (n && i % 4 === 1)).map(i => addDays('2027-01-04', i));
  assert.deepEqual(kinds({ habits: [habit()], entries: did(...days(0)) }, '2027-02-01'), ['uneven']);
  assert.deepEqual(kinds({ habits: [habit()], entries: did(...days(1)) }, '2027-02-01'), []);
});
test('an accepted change starts the count again', () => {
  const w = world({ habits: [habit({ freq: 'week', count: 4 })] }), [x] = advise(w, '2027-01-18'), n = apply(w, x, 'less');
  assert.equal(n.habits[0].count, 1); assert.ok(checkRecord('habits', n.habits[0]));
  assert.deepEqual(advise(n, '2027-01-19').map(i => i.kind), []);
  const f = x.options.find(o => o.id === 'fallback').withInput('Ten minutes');
  assert.equal(f.puts[0].put.fallback, 'Ten minutes');
});
test('a target speaks up at 25% above plan', () => {
  assert.deepEqual(kinds({ targets: [vo], entries: [add('2027-02-20', 8)] }, '2027-03-01'), []);
  assert.deepEqual(kinds({ targets: [vo], entries: [add('2027-02-20', 3)] }, '2027-03-01'), []);   // 9.75 / 8
  assert.deepEqual(kinds({ targets: [vo], entries: [add('2027-02-20', 2)] }, '2027-03-01'), ['drift']); // 10 / 8
});
test('easier targets are valid, realistic and put you back on plan', () => {
  const w = world({ targets: [vo], entries: [add('2026-12-20', 1), add('2027-02-20', 1)] }), [x] = advise(w, '2027-03-05');
  for (const id of ['less', 'later']) {
    if (!x.options.some(o => o.id === id)) continue;
    const n = apply(w, x, id), t = n.targets[0];
    assert.equal(checkTarget(t), ''); assert.ok(checkRecord('targets', t)); assert.equal(pace(t, n.entries, '2027-03-05').behind, 0); assert.equal(t.history.length, 1);
  }
  assert.equal(apply(w, x, 'less').targets[0].amount, 6);
  const y = advise(world({ targets: [vo], entries: [add('2027-02-20', 2)] }), '2027-03-05')[0];
  assert.ok(!y.options.some(o => o.id === 'later' && /2099/.test(o.label)));
});
test('a later date matches the current rate', () => {
  const w = world({ targets: [{ ...vo, amount: 30, plan: null }], entries: [add('2027-02-20', 4)] }), [x] = advise(w, '2027-03-05');
  const t = apply(w, x, 'later').targets[0];
  assert.equal(t.end, '2028-03-31'); // 26 left at 2 a month is 13 months from March
});
test('an ended target can be extended or accepted for good', () => {
  const w = world({ targets: [vo], entries: [add('2027-06-20', 40)] }), [x] = advise(w, '2027-07-02');
  assert.equal(x.kind, 'ended'); assert.equal(checkTarget(apply(w, x, 'later').targets[0]), '');
  assert.deepEqual(advise(apply(w, x, 'accept'), '2027-07-03'), []);
});
test('quiet goals, stuck tasks and long waits', () => {
  assert.deepEqual(kinds({}, '2027-01-21'), []); assert.deepEqual(kinds({}, '2027-01-22'), ['quiet']);
  const tasks = [{ id: 'k', goalId: 'g', name: 'Call', due: '2027-01-02', done: null }];
  assert.deepEqual(kinds({ tasks }, '2027-01-15'), []); assert.deepEqual(kinds({ tasks }, '2027-01-16'), ['stuck']);
  const goals = [goal('g', { status: 'Waiting on dependency' })];
  assert.deepEqual(kinds({ goals }, '2027-01-30'), []); assert.deepEqual(kinds({ goals }, '2027-01-31'), ['wait']);
  assert.deepEqual(kinds({ goals: [goal('g', { status: 'Paused' })], habits: [habit()], tasks }, '2027-06-01'), []);
});
test('time before a goal was activated is ignored', () => {
  const g = goal('g', { log: [{ date: '2027-01-01', status: 'Planned' }, { date: '2027-06-01', status: 'Active' }] });
  assert.deepEqual(kinds({ goals: [g], habits: [habit()] }, '2027-06-03'), []);
  assert.deepEqual(kinds({ goals: [g], habits: [habit()] }, '2027-06-04'), ['streak']);
});
test('a decision keeps an issue quiet for 2 weeks', () => {
  const o = { habits: [habit()], decisions: [{ goalId: 'g', key: 'h', date: '2027-01-04' }] };
  assert.deepEqual(kinds(o, '2027-01-17'), []); assert.deepEqual(kinds(o, '2027-01-18'), ['streak']);
});
test('overload eases off the least important unprotected goal', () => {
  const goals = [goal('fit', { hours: 10, protected: true }), goal('ink', { hours: 10, values: ['Impact'] }), goal('van', { hours: 10, values: ['Freedom', 'Wealth'] })], settings = [{ id: 'main', hours: 28 }];
  const pick = gs => advise(world({ goals: gs, settings }), '2027-01-05')[0];
  assert.equal(pick(goals).goal.id, 'van'); assert.match(pick(goals).options[0].label, /10 to 8 hours/);
  assert.equal(pick(goals.map(g => (g.id === 'van' ? { ...g, priority: 1 } : g))).goal.id, 'ink');
  assert.equal(pick(goals.map(g => (g.id === 'ink' ? { ...g, hours: 8 } : g))), undefined);
});
test('one issue per goal, protected goals first', () => {
  const w = world({ goals: [goal('g'), goal('p', { protected: true })], habits: [habit(), habit({ id: 'h2' }), habit({ id: 'h3', goalId: 'p' })] });
  assert.deepEqual(advise(w, '2027-01-10').map(x => x.goal.id), ['p', 'g']);
});
test('shared text leaves the journal out unless asked', () => {
  const w = world({ goals: [goal('g', { purpose: 'Because' }), goal('x', { purpose: 'Other' })], habits: [habit()], journal: [{ id: '2027-01-09', date: '2027-01-09', text: 'SECRET' }, { id: '2026-12-01', date: '2026-12-01', text: 'OLD' }],
    decisions: [{ goalId: 'g', key: '', kind: 'edit', date: '2027-01-02', choice: 'Pause it', changes: [], reason: 'Exams' }] });
  const t = askText(w, '2027-01-10', { goalId: 'g', question: 'Why?' });
  assert.ok(!t.includes('SECRET') && !t.includes('Other')); for (const s of ['Because', 'Why?', 'Exams', 'missed 9 times']) assert.ok(t.includes(s), s);
  const j = askText(w, '2027-01-10', { weeks: 2 }); assert.ok(j.includes('SECRET') && !j.includes('OLD') && j.includes('Other'));
});
