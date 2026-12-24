export const STATUSES = ['Active', 'In progress', 'Waiting on dependency', 'Planned', 'Paused', 'Deferred', 'Not yet defined', 'Completed', 'Cancelled'];
export const CERTAINTY = ['Confirmed', 'Proposed', 'Unresolved'];
export const TYPES = ['Goal', 'Project', 'Skill'];
export const FREQS = ['daily', 'days', 'week', 'month'];
export const REVIEW_TYPES = ['week', 'month', 'quarter', 'year'];
export const VALUES = ['Health', 'Impact', 'Influence', 'Freedom', 'Wealth'];
export const isActive = status => status === 'Active' || status === 'In progress';

// Dates are YYYY-MM-DD strings; arithmetic is done in UTC so clock changes cannot shift a day.
const ms = d => Date.parse(d + 'T00:00:00Z');
const iso = t => new Date(t).toISOString().slice(0, 10);
const first = (y, m) => iso(Date.UTC(y, m, 1));
export const addDays = (d, n) => iso(ms(d) + n * 864e5);
export const weekday = d => (new Date(ms(d)).getUTCDay() + 6) % 7; // 0 = Monday
export const localToday = (n = new Date()) =>
  `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
export const isDate = d => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(ms(d)) && iso(ms(d)) === d;

export function period(type, d) {
  if (type === 'day') return [d, d];
  if (type === 'week') { const from = addDays(d, -weekday(d)); return [from, addDays(from, 6)]; }
  const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1;
  const size = { month: 1, quarter: 3, year: 12 }[type], start = m - (m % size);
  return [first(y, start), addDays(first(y, start + size), -1)];
}

export function monthsBetween(a, b) {
  const out = [];
  for (let d = a.slice(0, 7) + '-01'; d <= b; d = addDays(period('month', d)[1], 1)) out.push(d.slice(0, 7));
  return out;
}

export function activeOn(goal, d) {
  const before = goal.log.filter(x => x.date <= d);
  return isActive((before.at(-1) ?? goal.log[0]).status);
}

export const habitPeriod = h => (h.freq === 'week' || h.freq === 'month' ? h.freq : 'day');
const running = (h, d) => h.start <= d && (!h.end || d <= h.end);
export const habitDue = (h, d) => running(h, d) && (h.freq !== 'days' || h.days.includes(weekday(d)));

const within = (entries, from, to) => entries.filter(e => e.date >= from && e.date <= to);

// Changes a habit's schedule from day d on, keeping the old one so earlier weeks are still judged by it.
export const revise = (h, next, d) => ({ ...h, ...next, changed: d,
  past: h.changed === d ? h.past ?? [] : [...(h.past ?? []), { until: d, freq: h.freq, days: h.days, count: h.count }] });
const scheduleOn = (h, d) => { const old = h.past?.find(p => d < p.until); return old ? { ...h, ...old } : h; };

export function habitStats(h, goal, entries, from, to, today) {
  const mine = entries.filter(e => e.kind === 'habit' && e.refId === h.id);
  let expected = 0, missed = 0, done = 0, fallback = 0;
  // A week or month belongs to the review its last day falls in, so none is counted twice.
  for (let d = from; d <= to;) {
    const type = habitPeriod(scheduleOn(h, d)), [a, b] = period(type, d);
    if (b > to) break;
    // A week changed part-way is judged by its newer number. If the kind of schedule changed, the part-week is not judged.
    const v = scheduleOn(h, b), start = d === from ? a : d, whole = start === a && habitPeriod(v) === type;
    const got = within(mine, start, b);
    const n = type === 'day' ? Math.min(1, got.length) : got.length;
    done += n;
    fallback += got.filter(e => e.fallback).length;
    const counts = type === 'day'
      ? b <= today && habitDue(v, a) && activeOn(goal, a)
      : whole && running(v, a) && running(v, b) && activeOn(goal, a);
    if (counts) {
      const need = type === 'day' ? 1 : v.count;
      expected += need;
      // While a review period is still running, today and unfinished weeks are not missed yet.
      if (b < today || to <= today) missed += Math.max(0, need - n);
    }
    d = addDays(b, 1);
  }
  return { expected, done, missed, fallback };
}

const sum = list => list.reduce((a, b) => a + b, 0);
const EPS = 1e-6;

export function basePlan(t) {
  const months = monthsBetween(t.start, t.end);
  const set = months.filter(m => t.plan?.[m] != null);
  const share = (t.amount - sum(set.map(m => t.plan[m]))) / (months.length - set.length);
  return months.map(month => ({ month, plan: t.plan?.[month] ?? share }));
}

export function pace(t, entries, d) {
  const mine = entries.filter(e => e.kind === 'target' && e.refId === t.id);
  const total = sum(mine.map(e => e.amount));
  const cur = d.slice(0, 7);
  const months = basePlan(t).map(m => ({ ...m, due: m.plan, actual: sum(mine.filter(e => e.date.startsWith(m.month)).map(e => e.amount)) }));
  const left = months.filter(m => m.month >= cur);
  const planned = sum(months.filter(m => m.month < cur).map(m => m.plan));
  const behind = planned - sum(mine.filter(e => e.date.slice(0, 7) < cur).map(e => e.amount));
  if (behind > EPS) for (const m of left) m.due += behind / left.length;
  const state = total >= t.amount - EPS ? 'reached' : d > t.end ? 'ended' : d < t.start ? 'upcoming' : 'running';
  return { total, months, behind: Math.abs(behind) < EPS ? 0 : behind, state, current: months.find(m => m.month === cur) ?? null };
}

export function checkTarget(t) {
  if (!(Number.isFinite(t.amount) && t.amount > 0)) return 'The target must be a number above zero.';
  if (!isDate(t.start) || !isDate(t.end)) return 'Set a start and end date.';
  if (t.end < t.start) return 'The end date is before the start date.';
  if (t.plan) {
    const months = monthsBetween(t.start, t.end);
    const set = months.filter(m => t.plan[m] != null).map(m => t.plan[m]);
    if (set.some(n => !(Number.isFinite(n) && n >= 0))) return 'Monthly amounts must be zero or more.';
    const s = sum(set);
    if (s > t.amount + EPS || (set.length === months.length && Math.abs(s - t.amount) > EPS))
      return `The months add up to ${+s.toFixed(2)}, but the target is ${t.amount}. Change a month, or leave some blank to share out the rest.`;
  }
  return '';
}

const text = v => typeof v === 'string' && v.trim() !== '';
const optDate = v => v == null || v === '' || isDate(v);
const CHECKS = {
  goals: v => text(v.name) && TYPES.includes(v.type) && CERTAINTY.includes(v.certainty) && STATUSES.includes(v.status) && optDate(v.start) && optDate(v.end)
    && (v.hours == null || (Number.isFinite(v.hours) && v.hours >= 0))
    && Array.isArray(v.log) && v.log.length > 0 && v.log.every(x => isDate(x?.date) && STATUSES.includes(x.status))
    && (v.values == null || (Array.isArray(v.values) && v.values.every(x => VALUES.includes(x))))
    && Array.isArray(v.triggers) && v.triggers.every(x => text(x?.text)),
  habits: v => text(v.name) && text(v.goalId) && FREQS.includes(v.freq) && CERTAINTY.includes(v.certainty) && isDate(v.start) && optDate(v.end) && optDate(v.changed)
    && Array.isArray(v.days) && v.days.every(n => n >= 0 && n <= 6) && Number.isInteger(v.count) && v.count > 0
    && (v.past == null || (Array.isArray(v.past) && v.past.every(p => isDate(p?.until) && FREQS.includes(p.freq) && Array.isArray(p.days) && Number.isInteger(p.count) && p.count > 0))),
  targets: v => text(v.name) && text(v.goalId) && CERTAINTY.includes(v.certainty) && checkTarget(v) === ''
    && Array.isArray(v.history) && v.history.every(x => isDate(x?.date) && Number.isFinite(x.amount) && isDate(x.end)),
  tasks: v => text(v.name) && text(v.goalId) && optDate(v.due) && optDate(v.done),
  entries: v => ['habit', 'target', 'note'].includes(v.kind) && text(v.goalId) && isDate(v.date) && Array.isArray(v.photos)
    && (v.kind === 'note' || text(v.refId)) && (v.kind !== 'target' || Number.isFinite(v.amount)),
  reviews: v => REVIEW_TYPES.includes(v.type) && isDate(v.from) && isDate(v.to) && isDate(v.date)
    && !!v.answers && typeof v.answers === 'object' && Array.isArray(v.summary) && v.summary.every(g => text(g?.name) && ['habits', 'targets', 'done', 'missed', 'changes'].every(k => Array.isArray(g[k]))),
  settings: v => v.id === 'main' && isDate(v.firstDate) && Number.isFinite(v.hours) && optDate(v.lastBackup)
    && (v.values == null || (Array.isArray(v.values) && v.values.length === VALUES.length && VALUES.every(x => v.values.includes(x)))),
  decisions: v => text(v.goalId) && isDate(v.date) && ['key', 'kind', 'noticed', 'reason'].every(k => typeof v[k] === 'string') && text(v.choice) && Array.isArray(v.changes) && v.changes.every(x => typeof x === 'string'),
  journal: v => isDate(v.date) && v.id === v.date && text(v.text),
  photos: v => typeof v.data === 'string' && /^image\/(jpeg|png|webp)$/.test(v.type),
};
export const checkRecord = (store, v) => Object.hasOwn(CHECKS, store) && !!v && text(v.id) && CHECKS[store](v);

export const reviewId = (type, from) => `${type}:${from}`;

// A review is due from the last day of its period until it is saved.
export function dueReviews(d, reviews, firstDate) {
  return REVIEW_TYPES.flatMap(type => {
    let [from, to] = period(type, d);
    if (to !== d) [from, to] = period(type, addDays(from, -1));
    return from >= firstDate && !reviews.some(r => r.id === reviewId(type, from) && r.date >= to) ? [{ type, from, to }] : [];
  });
}

export function summarize(data, from, to, today) {
  const asOf = today < to ? today : to;
  return data.goals.map(goal => {
    const mine = list => list.filter(x => x.goalId === goal.id);
    const upTo = data.entries.filter(e => e.date <= to);
    const habits = mine(data.habits).map(h => ({ name: h.name, ...habitStats(h, goal, data.entries, from, to, today) })).filter(h => h.expected || h.done);
    const activeAtAll = activeOn(goal, asOf) || activeOn(goal, from) || goal.log.some(x => x.date >= from && x.date <= to && isActive(x.status));
    const targets = mine(data.targets).map(t => {
      const p = pace(t, upTo, asOf);
      return { name: t.name, unit: t.unit, money: !!t.money, amount: t.amount, total: p.total, state: p.state, behind: p.behind,
        added: sum(within(data.entries, from, to).filter(e => e.kind === 'target' && e.refId === t.id).map(e => e.amount)) };
    }).filter((t, i) => t.added || (activeAtAll && mine(data.targets)[i].start <= to && mine(data.targets)[i].end >= from));
    const tasks = mine(data.tasks);
    const done = tasks.filter(t => t.done && t.done >= from && t.done <= to).map(t => t.name);
    const missed = activeAtAll ? tasks.filter(t => t.due && t.due <= to && t.due < today && (!t.done || t.done > to)).map(t => t.name) : [];
    const notes = within(mine(data.entries), from, to).filter(e => e.kind === 'note').length;
    const changes = within(mine(data.decisions), from, to).map(x => [x.choice, ...x.changes, x.reason && `Reason: ${x.reason}`].filter(Boolean).join('. '));
    return { name: goal.name, habits, targets, done, missed, notes, changes };
  }).filter(g => g.habits.length || g.targets.length || g.done.length || g.missed.length || g.notes || g.changes.length);
}
