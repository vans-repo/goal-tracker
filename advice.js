import { VALUES, isActive, activeOn, addDays, habitDue, habitPeriod, habitStats, monthsBetween, pace, period, revise, summarize } from './logic.js';

const QUIET_DAYS = 14;
const fmt = n => String(Math.round(n * 100) / 100);
const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;
const amount = (t, n) => (t.money ? `${t.unit}${Math.round(n * 100) / 100}` : `${fmt(n)} ${t.unit}`.trim());
const oneOf = (list, id) => list.find(x => x.id === id);
export const often = h => ({ daily: 'every day', days: 'on chosen days' }[h.freq] ?? `${plural(h.count, 'time')} a ${h.freq}`);

// The day the goal's current active spell began.
function activeSince(goal, d) {
  let s = '';
  for (const x of goal.log) if (x.date <= d) s = isActive(x.status) ? s || x.date : '';
  return s || goal.log[0].date;
}

const valueRank = (goal, order) => (goal.values ?? []).map(v => order.indexOf(v)).sort((a, b) => a - b);
// Most important first: your priority numbers, then the values each goal serves.
const compare = order => (a, b) => {
  if ((a.priority || 0) !== (b.priority || 0)) return (a.priority || Infinity) < (b.priority || Infinity) ? -1 : 1;
  const x = valueRank(a, order), y = valueRank(b, order);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] ?? Infinity) < (y[i] ?? Infinity) ? -1 : 1;
  return 0;
};

function fullPeriods(type, since, d, max) {
  const out = [];
  for (let [a] = period(type, d); out.length < max;) {
    const p = period(type, addDays(a, -1));
    if (p[0] < since) break;
    out.push(p); a = p[0];
  }
  return out; // newest first
}

function easierHabit(h, goal, entries, since, d) {
  const quota = habitPeriod(h) !== 'day', unit = h.freq === 'month' ? 'month' : 'week';
  const now = quota ? h.count : h.freq === 'days' ? h.days.length : 7;
  const spans = fullPeriods(unit, since, d, 4);
  const did = spans.map(([a, b]) => habitStats(h, goal, entries, a, b, d).done);
  const average = did.reduce((a, b) => a + b, 0) / did.length;
  // Too little history says nothing about what is realistic, so start by halving.
  const n = spans.length < 2 ? Math.ceil(now / 2) : Math.max(1, Math.round(average));
  const options = [], change = (id, label, next) => options.push({ id, label, choice: 'Make it easier', change: `${h.name}: ${often(h)} to ${often(next)}`, puts: [{ store: 'habits', put: revise(h, next, d) }] });
  if (n < now || h.freq === 'days') change('less', `Aim for ${plural(Math.min(n, now), 'time')} a ${unit}${quota ? '' : ', on any day'}${spans.length < 2 ? '' : ` (you average ${fmt(Math.round(average * 10) / 10)})`}`, { freq: unit, days: [], count: Math.min(n, now) });
  else if (h.freq === 'week') change('less', 'Aim for 2 times a month', { freq: 'month', count: 2 });
  if (!h.fallback) options.push({ id: 'fallback', label: 'Add a smaller version for hard days', choice: 'Make it easier', input: 'What would still count?',
    withInput: text => ({ change: `${h.name}: fallback added, ${text}`, puts: [{ store: 'habits', put: revise(h, { fallback: text }, d) }] }) });
  return options;
}

function habitIssue(h, goal, entries, d) {
  const since = [h.start, h.changed ?? '', activeSince(goal, d)].sort().at(-1);
  if (since > d || (h.end && h.end < d)) return null;
  const mine = entries.filter(e => e.kind === 'habit' && e.refId === h.id), days = new Set(mine.map(e => e.date)), type = habitPeriod(h);
  const issue = (kind, text) => ({ key: h.id, kind, text, options: easierHabit(h, goal, entries, since, d) });
  if (type === 'day') {
    let n = 0;
    if (!days.has(d)) for (let x = addDays(d, -1); x >= since && !days.has(x); x = addDays(x, -1)) if (habitDue(h, x)) n++;
    if (n >= 3) return issue('streak', `${h.name}: missed ${n} times in a row.`);
  } else {
    const got = ([a, b]) => mine.filter(e => e.date >= a && e.date <= b).length;
    const spans = fullPeriods(type, since, d, 60), good = spans.findIndex(p => got(p) >= h.count), n = good < 0 ? spans.length : good;
    if (n >= 2 && got(period(type, d)) < h.count) return issue('short', `${h.name}: short of ${often(h)} for ${n} ${type}s in a row. The last two had ${got(spans[1])} and ${got(spans[0])}.`);
  }
  const weeks = fullPeriods('week', since, d, 4);
  if (type !== 'month' && weeks.length === 4) {
    const s = habitStats(h, goal, entries, weeks[3][0], weeks[0][1], d), hit = s.expected - s.missed;
    if (s.expected && hit / s.expected < 0.5) return issue('uneven', `${h.name}: done ${hit} of ${s.expected} times over the last 4 weeks.`);
  }
  return null;
}

function targetIssue(t, entries, d) {
  if (t.accepted) return null;
  const p = pace(t, entries, d), cur = d.slice(0, 7), c = p.current;
  if (p.state !== 'running' && p.state !== 'ended') return null;
  const left = p.months.filter(m => m.month >= cur), planned = left.reduce((n, m) => n + m.plan, 0);
  if (p.state === 'running' && !(p.behind > 0 && (c.plan > 0 ? c.due / c.plan : 1 + p.behind / (planned || 1)) >= 1.25 - 1e-9)) return null;
  const past = p.months.filter(m => m.month < cur), before = entries.filter(e => e.kind === 'target' && e.refId === t.id && e.date.slice(0, 7) < cur).reduce((n, e) => n + e.amount, 0);
  const rate = before / Math.max(1, past.length), options = [];
  // Finished months take their real figures, so only what is left gets shared out again.
  const redo = (id, label, goal, end) => {
    const months = monthsBetween(t.start, end), plan = Object.fromEntries(past.map(m => [m.month, Math.max(0, m.actual)]));
    for (const m of months) if (m < cur && plan[m] == null) plan[m] = 0;
    // Progress from before the start month belongs in the first finished month.
    const first = months[0], gap = before - Object.values(plan).reduce((a, b) => a + b, 0);
    if (first < cur && plan[first] + gap >= 0) plan[first] += gap;
    options.push({ id, label, choice: 'Make it easier', change: `${t.name}: ${amount(t, t.amount)} by ${t.end} to ${amount(t, goal)} by ${end}`,
      puts: [{ store: 'targets', put: { ...t, amount: goal, end, plan, history: [...t.history, { date: d, amount: t.amount, end: t.end, plan: t.plan }] } }] });
  };
  if (rate > 0) {
    const reach = Math.round(before + rate * left.length);
    if (p.state === 'running' && reach > p.total && reach < t.amount) redo('less', `Lower it to ${amount(t, reach)}, which your current rate would reach`, reach, t.end);
    const need = Math.ceil((t.amount - before) / rate);
    if (need > 0 && need <= 24) {
      let end = d;
      for (let i = 0; i < need; i++) end = period('month', i ? addDays(end, 1) : d)[1];
      if (end > t.end) redo('later', `Keep ${amount(t, t.amount)} and move the end to ${end}`, t.amount, end);
    }
  }
  if (p.state === 'ended') options.push({ id: 'accept', label: `Accept ${amount(t, p.total)} as the result`, choice: 'Accept the result', change: `${t.name}: closed at ${amount(t, p.total)} of ${amount(t, t.amount)}`, puts: [{ store: 'targets', put: { ...t, accepted: true } }] });
  return { key: t.id, kind: p.state === 'ended' ? 'ended' : 'drift', options,
    text: p.state === 'ended' ? `${t.name}: ended ${amount(t, t.amount - p.total)} short of ${amount(t, t.amount)}.` : `${t.name}: this month now needs ${amount(t, c.due)} instead of ${amount(t, c.plan)}.` };
}

function goalIssues(goal, data, d) {
  const mine = list => list.filter(x => x.goalId === goal.id), out = [];
  if (goal.status === 'Waiting on dependency') {
    const since = goal.log.at(-1).date;
    if (addDays(since, 30) <= d) out.push({ key: 'wait', kind: 'wait', text: `Waiting since ${since}${goal.dependencies ? `: ${goal.dependencies}` : '.'}`,
      options: [{ id: 'start', label: 'The wait is over, so make it active', choice: 'Make it active', status: 'Active' }] });
    return out;
  }
  if (!activeOn(goal, d) || !isActive(goal.status)) return out;
  const targets = mine(data.targets).map(t => targetIssue(t, data.entries, d)).filter(Boolean);
  const habits = mine(data.habits).map(h => habitIssue(h, goal, data.entries, d)).filter(Boolean);
  out.push(...targets.filter(x => x.kind === 'ended'), ...habits.filter(x => x.kind !== 'uneven'), ...targets.filter(x => x.kind === 'drift'), ...habits.filter(x => x.kind === 'uneven'));
  for (const t of mine(data.tasks)) if (!t.done && t.due && addDays(t.due, 14) <= d) out.push({ key: t.id, kind: 'stuck', text: `${t.name}: was due ${t.due}.`,
    options: [{ id: 'later', label: `Move it to ${addDays(d, 14)}`, choice: 'Make it easier', change: `${t.name}: due ${t.due} to ${addDays(d, 14)}`, puts: [{ store: 'tasks', put: { ...t, due: addDays(d, 14) } }] }] });
  const last = [activeSince(goal, d), goal.start || '', ...mine(data.entries).map(e => e.date), ...mine(data.tasks).map(t => t.done || '')].sort().at(-1);
  if (addDays(last, 21) <= d) out.push({ key: 'quiet', kind: 'quiet', text: `Nothing logged or completed since ${last}.`, options: [] });
  return out;
}

function overload(data, order, d) {
  const active = data.goals.filter(g => isActive(g.status)), need = active.reduce((n, g) => n + (g.hours || 0), 0), have = data.settings[0].hours;
  if (need <= have) return [];
  return active.filter(g => !g.protected && g.hours).sort(compare(order)).reverse().map(goal => {
    const to = Math.round((goal.hours - (need - have)) * 100) / 100;
    return { goal, key: 'overload', kind: 'overload', text: `Your active goals need ${fmt(need)} hours a week and you have ${fmt(have)}. This one looks easiest to ease off${goal.values?.length ? `, as it ranks lowest by your priorities and values` : ', as it serves none of your ranked values'}.`,
      options: to > 0 ? [{ id: 'less', label: `Cut it from ${fmt(goal.hours)} to ${plural(to, 'hour')} a week`, choice: 'Make it easier', change: `Hours a week: ${fmt(goal.hours)} to ${fmt(to)}`, puts: [{ store: 'goals', put: { ...goal, hours: to } }] }] : [] };
  }).slice(0, 1);
}

// At most one issue per goal, most important first.
export function advise(data, d) {
  const order = data.settings[0].values ?? VALUES;
  const quiet = (goal, key) => data.decisions.some(x => x.goalId === goal.id && x.key === key && d < addDays(x.date, QUIET_DAYS));
  const found = data.goals.map(goal => ({ goal, ...goalIssues(goal, data, d).find(i => !quiet(goal, i.key)) })).filter(x => x.key)
    .sort((a, b) => !!b.goal.protected - !!a.goal.protected || compare(order)(a.goal, b.goal));
  const over = overload(data, order, d).filter(x => !quiet(x.goal, x.key));
  return [...over, ...found.filter(x => !over.some(o => o.goal.id === x.goal.id))];
}

// The text shared with Claude. Journal entries go in only when weeks is above zero.
export function askText(data, d, { goalId = '', question = '', weeks = 0 }) {
  const goals = goalId ? [oneOf(data.goals, goalId)] : data.goals.filter(g => isActive(g.status) || ['Waiting on dependency', 'Paused'].includes(g.status));
  const ids = new Set(goals.map(g => g.id)), names = new Map(goals.map(g => [g.id, g.name])), from = addDays(d, -27), lines = [];
  const issues = advise(data, d).filter(x => ids.has(x.goal.id));
  lines.push('I track my goals in my own app and want your advice. Weigh the purpose behind each goal, not just the numbers. Be honest if a goal should shrink, change, pause or stop, and suggest specific changes I can make.', '',
    `My question: ${question.trim() || 'What should I change, and why?'}`, '', `Today: ${d}`, `What matters to me, in order: ${(data.settings[0].values ?? VALUES).join(', ')}`, `Hours I have each week: ${fmt(data.settings[0].hours)}`);
  for (const g of goals) {
    const one = { ...data, goals: [g] }, [s] = summarize(one, from, d, d);
    lines.push('', `## ${g.name} (${g.status}${g.protected ? ', protected' : ''})`);
    for (const [label, v] of [['Purpose', g.purpose], ['Desired outcome', g.outcome], ['Constraints', g.constraints], ['Depends on', g.dependencies], ['Target date', g.end], ['Hours a week', g.hours], ['Serves', g.values?.join(', ')]]) if (v) lines.push(`${label}: ${v}`);
    if (s) {
      lines.push('Last 4 weeks:');
      for (const h of s.habits) lines.push(`- ${h.name}: ${h.done} done${h.expected ? `, ${h.expected} planned` : ''}${h.missed ? `, ${h.missed} missed` : ''}${h.fallback ? `, ${h.fallback} as the fallback` : ''}`);
      for (const t of s.targets) lines.push(`- ${t.name}: ${amount(t, t.total)} of ${amount(t, t.amount)}, ${amount(t, t.added)} of it in these weeks${t.behind > 0 && t.state === 'running' ? `, ${amount(t, t.behind)} behind plan` : ''}`);
      if (s.done.length) lines.push(`- Completed: ${s.done.join('; ')}`);
      if (s.missed.length) lines.push(`- Overdue: ${s.missed.join('; ')}`);
    } else lines.push('Last 4 weeks: nothing logged.');
    for (const i of issues) if (i.goal.id === g.id) lines.push(`The app noticed: ${i.text}`);
  }
  const past = data.decisions.filter(x => ids.has(x.goalId) && x.date > addDays(d, -91) && x.date <= d).sort((a, b) => a.date.localeCompare(b.date));
  if (past.length) lines.push('', '## Decisions in the last 3 months', ...past.map(x => `- ${x.date}, ${names.get(x.goalId)}: ${decisionText(x)}${x.reason ? ` My reason: ${x.reason}` : ''}`));
  const pages = weeks ? data.journal.filter(j => j.date > addDays(d, -7 * weeks) && j.date <= d).sort((a, b) => a.date.localeCompare(b.date)) : [];
  if (pages.length) lines.push('', '## From my journal', ...pages.map(j => `${j.date}: ${j.text}`));
  return lines.join('\n');
}
export const decisionText = x => `${x.choice}${x.changes.length ? `. ${x.changes.join('; ')}` : ''}.`;
