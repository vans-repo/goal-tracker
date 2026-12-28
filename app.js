import * as L from './logic.js';
import * as DB from './db.js';
import * as A from './advice.js';

const $ = s => document.querySelector(s);
const phone = window.Phone; // set only inside the Android app
const main = $('#main'), dialog = $('#dialog'), toastEl = $('#toast');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const join = (list, fn) => list.map(fn).join('');
const uid = () => crypto.randomUUID();
let data, drawnOn, shownDay = null, form = null, toastTimer, urls = [], dialogUrls = [];

const today = () => L.localToday();
const day = () => shownDay ?? today();
const settings = () => data.settings[0];
const values = () => settings().values ?? L.VALUES;
const goalOf = x => data.goals.find(g => g.id === x.goalId);
const find = (store, id) => data[store].find(x => x.id === id);
const byName = (a, b) => a.name.localeCompare(b.name);
const showDate = (d, o = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) =>
  new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
const monthName = m => showDate(m + '-01', { month: 'short', year: 'numeric' });
const num = n => (Math.round(n * 100) / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 });
const amount = (t, n) => (t.money ? `${n < 0 ? '-' : ''}${t.unit}${num(Math.abs(n))}` : num(n));
const withUnit = (t, n) => (t.money ? amount(t, n) : `${num(n)} ${t.unit}`.trim());
const tag = c => (c && c !== 'Confirmed' ? `<span class="tag">${esc(c)}</span>` : '');
const bar = (v, max, label) => `<progress value="${Math.max(0, Math.min(v, max))}" max="${max || 1}" aria-label="${esc(label)}"></progress>`;

function toast(message, label, action) {
  clearTimeout(toastTimer);
  toastEl.innerHTML = `<span>${esc(message)}</span>${label ? `<button>${esc(label)}</button>` : ''}`;
  if (label) toastEl.querySelector('button').onclick = () => { toastEl.hidden = true; action(); };
  toastEl.hidden = false;
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, label ? 7000 : 4000);
}

// Saves first and only then updates the screen, so a failed save never looks saved.
async function save(changes) {
  try { await DB.commit(changes); } catch (e) {
    console.error(e);
    toast(e?.name === 'QuotaExceededError' ? 'Not saved. Your phone is out of storage.' : 'Not saved. Close the app, open it and try again.');
    return false;
  }
  for (const c of changes) {
    if (c.store === 'photos') continue;
    const list = data[c.store], i = list.findIndex(x => x.id === (c.put?.id ?? c.del));
    if (c.put) i < 0 ? list.push(c.put) : (list[i] = c.put); else if (i >= 0) list.splice(i, 1);
  }
  render();
  return true;
}
const put = (store, value) => ({ store, put: value });
const decide = (goalId, o) => put('decisions', { id: uid(), date: today(), goalId, key: '', kind: 'edit', noticed: '', choice: 'Changed', changes: [], reason: '', ...o });
// Keeps a goal's story: lists what an edit changed, or nothing if it changed nothing that matters.
const editNote = (goalId, before, pairs) => {
  const changes = before ? pairs.filter(([, a, b]) => String(a ?? '') !== String(b ?? '')).map(([label, a, b]) => `${label}: ${a || 'none'} to ${b || 'none'}`) : [];
  return changes.length ? [decide(goalId, { changes })] : [];
};
const removeEntry = e => [{ store: 'entries', del: e.id }, ...e.photos.map(del => ({ store: 'photos', del }))];

// ---------- Screens ----------

const photosHtml = ids => (ids.length ? `<div class="photos">${join(ids, id => `<button data-act="photo" data-id="${esc(id)}" aria-label="Open photo"><img data-photo="${esc(id)}" alt=""></button>`)}</div>` : '');

function habitRow(h, d) {
  const [a, b] = L.period(L.habitPeriod(h), d);
  const mine = data.entries.filter(e => e.kind === 'habit' && e.refId === h.id && e.date >= a && e.date <= b);
  const now = mine.filter(e => e.date === d), quota = L.habitPeriod(h) !== 'day';
  const met = quota ? mine.length >= h.count : now.length > 0;
  const info = [goalOf(h).name, quota && `${mine.length} of ${h.count} this ${h.freq}`, now.some(e => e.fallback) ? `Did: ${h.fallback || 'fallback'}` : h.fallback && `Or: ${h.fallback}`].filter(Boolean).join(' · ');
  return { met, quota, html: `<div class="row ${met ? 'done' : ''}">
    <button class="tick" data-act="tick" data-id="${esc(h.id)}" aria-pressed="${now.length > 0}" aria-label="${esc(h.name)}"><i></i></button>
    <span class="grow"><span class="name">${esc(h.name)}</span><small>${esc(info)}</small></span>
    ${!now.length && h.fallback ? `<button data-act="fallback" data-id="${esc(h.id)}">Fallback</button>` : ''}
    ${now.length && quota && !met ? `<button data-act="again" data-id="${esc(h.id)}" aria-label="Add another ${esc(h.name)}">+1</button>` : ''}</div>` };
}

const taskRow = (t, edit) => `<div class="row ${t.done ? 'done' : ''}">
  <button class="tick" data-act="task" data-id="${esc(t.id)}" aria-pressed="${!!t.done}" aria-label="${esc(t.name)}"><i></i></button>
  <button class="grow" data-act="edit" data-store="tasks" data-id="${esc(t.id)}"><span class="name">${esc(t.name)}</span> ${t.milestone ? '<span class="tag">Milestone</span>' : ''}
  <small>${edit ? '' : esc(goalOf(t).name) + (t.due || t.done ? ' · ' : '')}${t.done ? `Done ${showDate(t.done)}` : t.due ? `<span class="${t.due < today() ? 'warn' : ''}">${t.due < today() ? 'Overdue, was due' : 'Due'} ${showDate(t.due)}</span>` : ''}</small></button></div>`;

function targetNote(t, p) {
  if (p.state === 'reached') return `Reached: ${withUnit(t, p.total)}`;
  if (p.state === 'ended') return `Ended ${withUnit(t, t.amount - p.total)} short`;
  if (p.state === 'upcoming') return `Starts ${showDate(t.start)}`;
  return p.behind > 0 ? `${withUnit(t, p.behind)} behind plan, spread over the months left` : p.behind < 0 ? `${withUnit(t, -p.behind)} ahead of plan` : 'On plan';
}

function targetRow(t, d, monthly) {
  const p = L.pace(t, data.entries, d), c = monthly && p.current;
  const line = c ? `${amount(t, c.actual)} of ${withUnit(t, c.due)} this month` : `${amount(t, p.total)} of ${withUnit(t, t.amount)} by ${showDate(t.end)}`;
  return `<div class="row"><a class="grow" href="#target/${esc(t.id)}"><span>${esc(t.name)}</span> ${monthly ? '' : tag(t.certainty)}
    <small>${monthly ? esc(goalOf(t).name) + ' · ' : ''}${esc(line)}</small>${bar(c ? c.actual : p.total, c ? c.due : t.amount, line)}</a>
    <button data-act="add" data-id="${esc(t.id)}" aria-label="Add to ${esc(t.name)}">${t.money ? 'Add' : '+1'}</button></div>`;
}

const adviceCard = x => `<div class="card"><h3>${esc(x.goal.name)}</h3><p>${esc(readable(x.text))}</p>${x.goal.purpose || x.goal.outcome ? `<p class="soft">Why it matters: ${esc(x.goal.purpose || x.goal.outcome)}</p>` : ''}
  <div class="actions"><a class="btn" href="#advice/${esc(x.goal.id)}">Look at your options</a></div></div>`;
const readable = text => text.replace(/\b\d{4}-\d\d-\d\d\b/g, d => (L.isDate(d) ? showDate(d, { day: 'numeric', month: 'short', year: 'numeric' }) : d));

function todayScreen() {
  const d = day(), isToday = d === today(), advice = isToday ? A.advise(data, d) : [];
  const active = x => L.activeOn(goalOf(x), d);
  const habits = data.habits.filter(h => active(h) && L.habitDue(h, d)).map(h => habitRow(h, d)).sort((a, b) => a.met - b.met || a.quota - b.quota);
  const tasks = data.tasks.filter(t => t.done === d || (active(t) && !t.done && t.due && t.due <= d)).sort((a, b) => !!a.done - !!b.done || (a.due || '').localeCompare(b.due || ''));
  const targets = data.targets.filter(t => active(t) && t.start <= d && d <= t.end);
  const later = data.tasks.filter(t => active(t) && !t.done && (!t.due || t.due > d)).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
  const next = data.habits.filter(h => active(h) && h.start > d).map(h => h.start).sort()[0];
  const section = (title, body) => (body ? `<h2>${title}</h2><div class="list">${body}</div>` : '');
  return `<header><h1>${isToday ? 'Today' : showDate(d, { weekday: 'long' })}</h1><a class="btn" href="#settings">Settings</a></header>
    <div class="days"><button data-act="day" data-by="-1" aria-label="Previous day">‹</button><span>${showDate(d)}</span>
    <button data-act="day" data-by="1" aria-label="Next day" ${isToday ? 'disabled' : ''}>›</button></div>
    ${isToday ? join(L.dueReviews(d, data.reviews, settings().firstDate), r => `<a class="btn main-btn" href="#review/${r.type}/${r.from}">${reviewTitle(r)} is ready</a> `) : ''}
    ${advice.length ? `<h2>Worth a look</h2>${join(advice.slice(0, 3), adviceCard)}${advice.length > 3 ? `<p class="soft">${advice.length - 3} more in your weekly review.</p>` : ''}` : ''}
    ${section('Habits', join(habits, h => h.html))}${section('Tasks', join(tasks, t => taskRow(t)))}${section('Targets', join(targets, t => targetRow(t, d, true)))}
    ${section('Journal', journalRow(d))}
    ${habits.length || tasks.length || targets.length ? '' : `<p class="card">Nothing due${isToday ? ' today' : ' on this day'}.${next ? ` Your habits start on ${showDate(next)}.` : ''}</p>`}
    ${later.length ? `<details data-key="later"><summary>Later tasks (${later.length})</summary><div class="list">${join(later, t => taskRow(t))}</div></details>` : ''}`;
}

const journalRow = d => `<a class="row" href="#journal/${d}"><span class="grow">${esc(find('journal', d)?.text.split('\n')[0].slice(0, 90) || (localStorage.getItem(draftKey('journal:' + d)) ? 'Finish your draft' : 'Write your thoughts'))}<small>${showDate(d)}</small></span></a>`;

function journalScreen(d) {
  if (!d) {
    const list = [...data.journal].sort((a, b) => b.date.localeCompare(a.date)).map(j => j.date);
    return `<header><a class="btn" href="#today">‹ Today</a></header><h1>Journal</h1>
      <div class="actions"><a class="btn main-btn" href="#journal/${today()}">Write about today</a></div>${list.length ? `<div class="list">${join(list, journalRow)}</div>` : '<p class="soft">Nothing written yet.</p>'}`;
  }
  if (!L.isDate(d) || d > today()) return missing;
  const key = 'journal:' + d, draft = JSON.parse(localStorage.getItem(draftKey(key)) || 'null');
  return `<header><a class="btn" href="#today">‹ Today</a><a class="btn" href="#journal">All entries</a></header><h1>Journal</h1>
    <form data-journal="${d}" data-draft="${key}"><label><span>${showDate(d)}</span><textarea class="tall" name="text">${esc(draft?.text ?? find('journal', d)?.text)}</textarea></label>
    <button class="main-btn">Save</button></form>`;
}

let area = '';
function goalsScreen() {
  const areas = [...new Set(data.goals.map(g => g.area).filter(Boolean))].sort();
  if (!areas.includes(area)) area = '';
  const hours = data.goals.filter(g => L.isActive(g.status)).reduce((n, g) => n + (g.hours || 0), 0);
  const unset = data.goals.filter(g => L.isActive(g.status) && g.hours == null).length;
  const shown = data.goals.filter(g => !area || g.area === area);
  return `<header><h1>Goals</h1><button data-act="new" data-store="goals">Add goal</button></header>
    <p class="${hours > settings().hours ? 'warn' : 'soft'}">Active goals need ${num(hours)} of your ${num(settings().hours)} hours a week.${unset ? ` ${unset} active ${unset === 1 ? 'goal has' : 'goals have'} no hours set.` : ''}</p>
    ${areas.length > 1 ? `<label><span>Area</span><select data-act="area"><option value="">All areas</option>${join(areas, a => `<option ${a === area ? 'selected' : ''}>${esc(a)}</option>`)}</select></label>` : ''}
    ${join(L.STATUSES, s => {
      const list = shown.filter(g => g.status === s).sort((a, b) => (a.priority || 99) - (b.priority || 99) || byName(a, b));
      return list.length ? `<h2>${s}</h2><div class="list">${join(list, g => `<a class="row" href="#goal/${esc(g.id)}"><span class="grow">${esc(g.name)} ${tag(g.certainty)}<small>${esc([g.type, g.area, ready(g) && 'Ready to activate'].filter(Boolean).join(' · '))}</small></span></a>`)}</div>` : '';
    }) || '<p class="card">No goals yet. Add your first one above.</p>'}`;
}

const ready = g => !L.isActive(g.status) && !['Completed', 'Cancelled'].includes(g.status) && g.triggers.length > 0 && g.triggers.every(t => t.done);
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const habitText = h => ({ daily: 'Every day', days: h.days.map(n => WEEKDAYS[n]).join(', ') }[h.freq] ?? `${h.count} time${h.count === 1 ? '' : 's'} a ${h.freq}`)
  + (h.start > today() ? `, from ${showDate(h.start)}` : '') + (h.end ? `, until ${showDate(h.end)}` : '');

function goalScreen(id) {
  const g = find('goals', id);
  if (!g) return missing;
  const mine = s => data[s].filter(x => x.goalId === id);
  const head = (title, store) => `<h2>${title}<button data-act="new" data-store="${store}" data-goal="${esc(id)}" aria-label="Add to ${title}">Add</button></h2>`;
  const facts = [['Purpose', g.purpose], ['Desired outcome', g.outcome], ['Dates', [g.start && showDate(g.start), g.end && showDate(g.end)].filter(Boolean).join(' to ')], ['Serves', g.values?.join(', ')], ['Priority', g.priority], ['Hours a week', g.hours], ['Money needed', g.money],
    ['Depends on', g.dependencies], ['Notes', g.notes]].filter(f => f[1] != null && f[1] !== '');
  const habits = mine('habits'), targets = mine('targets'), tasks = mine('tasks').sort((a, b) => !!a.done - !!b.done || (a.due || '9').localeCompare(b.due || '9'));
  const notes = mine('entries').filter(e => e.kind === 'note').sort((a, b) => b.date.localeCompare(a.date));
  const story = mine('decisions').reverse().sort((a, b) => b.date.localeCompare(a.date)), issue = A.advise(data, today()).find(x => x.goal.id === id);
  return `<header><a class="btn" href="#goals">‹ Goals</a><button data-act="edit" data-store="goals" data-id="${esc(id)}">Edit goal</button></header>
    <h1>${esc(g.name)}</h1><p><span class="tag">${esc(g.status)}</span> <span class="tag">${esc(g.type)}</span> ${tag(g.certainty)} ${g.protected ? '<span class="tag">Protected</span>' : ''}</p>
    ${issue ? adviceCard(issue) : ''}
    ${ready(g) ? '<div class="card">Every condition is met, so this goal is ready.<div class="actions"><button class="main-btn" data-act="activate" data-id="' + esc(id) + '">Make it active</button></div></div>' : ''}
    ${g.constraints ? `<div class="card"><h3>Constraints</h3><p class="pre">${esc(g.constraints)}</p></div>` : ''}
    ${facts.length ? `<details data-key="about"><summary>About this goal</summary><dl class="card">${join(facts, f => `<dt>${f[0]}</dt><dd>${esc(f[1])}</dd>`)}</dl></details>` : ''}
    ${g.triggers.length ? `<h2>Activate when</h2><div class="card">${join(g.triggers, (t, i) => `<label class="check"><input type="checkbox" data-act="trigger" data-id="${esc(id)}" data-i="${i}" ${t.done ? 'checked' : ''}><span>${esc(t.text)}</span></label>`)}</div>` : ''}
    ${head('Habits', 'habits')}${habits.length ? `<div class="list">${join(habits, h => `<button class="row" data-act="edit" data-store="habits" data-id="${esc(h.id)}">${esc(h.name)} ${tag(h.certainty)}<small>${esc(habitText(h))}</small></button>`)}</div>` : '<p class="soft">No habits.</p>'}
    ${head('Targets', 'targets')}${targets.length ? `<div class="list">${join(targets, t => targetRow(t, today()))}</div>` : '<p class="soft">No targets.</p>'}
    ${head('Tasks', 'tasks')}${tasks.length ? `<div class="list">${join(tasks, t => taskRow(t, true))}</div>` : '<p class="soft">No tasks.</p>'}
    ${head('Notes', 'notes')}${notes.length ? `<div class="list">${join(notes, entryRow)}</div>` : '<p class="soft">No notes. Use these for things a number cannot show, such as how a skill is coming on.</p>'}
    <h2>Story so far</h2>${story.length ? `<div class="list">${join(story, storyRow)}</div>` : '<p class="soft">Changes to this goal, and your reasons, will show here.</p>'}
    <div class="actions"><a class="btn" href="#ask/${esc(id)}">Ask Claude about this goal</a></div>`;
}

const storyRow = x => `<div class="row"><div class="grow"><small>${showDate(x.date)}</small>${esc(x.choice)}${join(x.changes, c => `<div class="pre">${esc(readable(c))}</div>`)}${x.noticed ? `<small>Noticed: ${esc(readable(x.noticed))}</small>` : ''}${x.reason ? `<div class="pre soft">Why: ${esc(x.reason)}</div>` : ''}</div></div>`;

const COMMON = [{ id: 'focus', label: 'Change the focus: edit the goal, its habits or milestones', choice: 'Change the focus' }, { id: 'pause', label: 'Pause it and keep its history', choice: 'Pause it', status: 'Paused' },
  { id: 'cancel', label: 'It is no longer needed', choice: 'No longer needed', status: 'Cancelled' }, { id: 'keep', label: 'Keep it as it is, and ask again in 2 weeks if needed', choice: 'Keep it as it is' }];
const issueFor = id => A.advise(data, today()).find(x => x.goal.id === id);

function adviceScreen(id) {
  const g = find('goals', id), x = g && issueFor(id);
  if (!x) return `<h1>Nothing to decide</h1><p>This has been dealt with. <a href="#today">Back to Today</a></p>`;
  return `<header><a class="btn" href="#today">‹ Today</a><a class="btn" href="#ask/${esc(id)}">Ask Claude</a></header><h1>${esc(g.name)}</h1><p>${esc(readable(x.text))}</p>
    <dl class="card">${join([['Purpose', g.purpose], ['Outcome', g.outcome], ['Constraints', g.constraints]].filter(f => f[1]), f => `<dt>${f[0]}</dt><dd>${esc(f[1])}</dd>`) || '<dt>Purpose</dt><dd>Not written yet. Adding it to the goal makes these decisions easier.</dd>'}</dl>
    <form data-advice="${esc(id)}" data-key="${esc(x.key)}"><fieldset><legend>What do you want to do?</legend>${join([...x.options, ...COMMON], o => `<label class="check"><input type="radio" name="choice" value="${o.id}" required><span>${esc(readable(o.label))}</span></label>${o.input ? `<label class="extra"><span>${esc(o.input)}</span><input name="extra" placeholder="Such as 10 minutes"></label>` : ''}`)}</fieldset>
    <label><span>What changed? (optional)</span><textarea name="reason"></textarea></label><p class="error" role="alert"></p><button class="main-btn">Confirm</button></form>`;
}

async function confirmAdvice(el) {
  const id = el.dataset.advice, g = find('goals', id), x = issueFor(id), error = el.querySelector('.error');
  error.textContent = '';
  if (!x || x.key !== el.dataset.key) { render(); return toast('This has changed. Look at the options again.'); }
  let o = [...x.options, ...COMMON].find(i => i.id === el.choice.value);
  if (o.input) {
    const typed = el.extra.value.trim();
    if (!typed) { error.textContent = 'Write the smaller version first.'; return el.extra.focus(); }
    o = { ...o, ...o.withInput(typed) };
  }
  const puts = o.status ? statusPuts(g, o.status) : o.puts ?? [], change = o.status ? `Status: ${g.status} to ${o.status}` : o.change;
  const note = decide(id, { key: x.key, kind: x.kind, noticed: x.text, choice: o.choice, changes: change ? [change] : [], reason: el.reason.value.trim() });
  if (!await save([...puts, note])) return;
  location.hash = o.id === 'focus' ? '#goal/' + id : '#today';
  toast(o.id === 'focus' ? 'Saved. Now edit the goal, its habits or its milestones.' : 'Decision saved.');
}

let ask = { question: '', weeks: 0 };
function askScreen(id) {
  if (id && !find('goals', id)) return missing;
  return `<header><a class="btn" href="${id ? '#goal/' + esc(id) : '#review'}">‹ Back</a></header><h1>Ask Claude</h1><p class="soft">Nothing leaves your phone until you share or copy it. Photos and receipts are never included.</p>
    <form data-ask><label><span>About</span><select name="goalId"><option value="">All my goals</option>${join([...data.goals].sort(byName), g => `<option value="${esc(g.id)}" ${g.id === id ? 'selected' : ''}>${esc(g.name)}</option>`)}</select></label>
    <label><span>Your question</span><textarea name="question" placeholder="What should I change, and why?">${esc(ask.question)}</textarea></label>
    <label><span>Journal entries</span><select name="weeks">${join([[0, 'Leave them out'], [2, 'Include the last 2 weeks'], [4, 'Include the last 4 weeks']], ([v, l]) => `<option value="${v}" ${v === ask.weeks ? 'selected' : ''}>${l}</option>`)}</select></label>
    <label><span>Exactly what will be shared</span><textarea class="tall" name="preview" readonly></textarea></label>
    <div class="actions">${phone || navigator.share ? '<button type="button" class="main-btn" data-act="share">Share to Claude</button>' : ''}<button type="button" data-act="copy">Copy text</button></div></form>`;
}
function syncAsk() {
  const f = main.querySelector('form[data-ask]');
  if (!f) return;
  ask = { question: f.question.value, weeks: +f.weeks.value };
  f.preview.value = A.askText(data, today(), { goalId: f.goalId.value, ...ask });
}

function entryRow(e) {
  const t = e.kind === 'target' && find('targets', e.refId);
  return `<div class="row"><div class="grow"><small>${showDate(e.date)}${e.rating ? ` · ${e.rating} out of 5` : ''}</small>${t ? esc(withUnit(t, e.amount)) : ''}${e.text ? `<div class="pre">${esc(e.text)}</div>` : ''}${photosHtml(e.photos)}</div>
    <button data-act="edit" data-store="entries" data-id="${esc(e.id)}" aria-label="Edit entry from ${showDate(e.date)}">Edit</button></div>`;
}

function targetScreen(id) {
  const t = find('targets', id);
  if (!t) return missing;
  const p = L.pace(t, data.entries, today()), cur = today().slice(0, 7);
  const list = data.entries.filter(e => e.kind === 'target' && e.refId === id).sort((a, b) => b.date.localeCompare(a.date));
  return `<header><a class="btn" href="#goal/${esc(t.goalId)}">‹ ${esc(goalOf(t).name)}</a><button data-act="edit" data-store="targets" data-id="${esc(id)}">${p.state === 'ended' ? 'Adjust target' : 'Edit target'}</button></header>
    <h1>${esc(t.name)}</h1><p>${esc(amount(t, p.total))} of ${esc(withUnit(t, t.amount))} by ${showDate(t.end)} ${tag(t.certainty)}</p>${bar(p.total, t.amount, 'Total progress')}
    <p class="${p.state === 'ended' || p.behind > 0 && p.state === 'running' ? 'warn' : 'soft'}">${esc(targetNote(t, p))}</p>
    <div class="actions"><button class="main-btn" data-act="addform" data-id="${esc(id)}">Add progress</button></div>
    <h2>Month by month</h2><div class="card"><table><thead><tr><th scope="col">Month</th><th scope="col">Plan</th><th scope="col">Needed</th><th scope="col">Actual</th></tr></thead><tbody>
    ${join(p.months, m => `<tr class="${m.month === cur ? 'now' : ''}"><td>${monthName(m.month)}</td><td>${esc(amount(t, m.plan))}</td><td>${m.month < cur ? '' : esc(amount(t, m.due))}</td><td>${m.month > cur && !m.actual ? '' : esc(amount(t, m.actual))}</td></tr>`)}</tbody></table></div>
    <h2>Entries</h2>${list.length ? `<div class="list">${join(list, entryRow)}</div>` : '<p class="soft">Nothing logged yet.</p>'}
    ${t.history.length ? `<h2>Earlier versions</h2><div class="card">${join(t.history, h => `<p>Until ${showDate(h.date)}: ${esc(withUnit(t, h.amount))} by ${showDate(h.end)}</p>`)}</div>` : ''}`;
}

const TYPE_NAMES = { week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', year: 'Annual' };
const range = r => `${showDate(r.from, { day: 'numeric', month: 'short' })} to ${showDate(r.to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
const reviewTitle = r => `${TYPE_NAMES[r.type]} review`;
const reviewRow = r => `<a class="row" href="#review/${r.type}/${r.from}"><span class="grow">${reviewTitle(r)}<small>${range(r)}</small></span></a>`;

function reviewList() {
  const due = L.dueReviews(today(), data.reviews, settings().firstDate);
  const now = L.REVIEW_TYPES.map(type => { const [from, to] = L.period(type, today()); return { type, from, to }; }).filter(r => !due.some(x => x.type === r.type && x.from === r.from));
  const saved = [...data.reviews].sort((a, b) => b.to.localeCompare(a.to));
  return `<header><h1>Review</h1></header>${due.length ? `<h2>Ready to do</h2><div class="list">${join(due, reviewRow)}</div>` : ''}
    <h2>So far</h2><div class="list">${join(now, reviewRow)}</div>${saved.length ? `<h2>Saved</h2><div class="list">${join(saved, reviewRow)}</div>` : ''}
    <div class="actions"><a class="btn" href="#ask">Ask Claude about your goals</a></div>`;
}

const QUESTIONS = { why: 'Why did progress change?', blocked: 'What is blocked?', change: 'What needs to change?', carry: 'What should carry forward?' };
const stillMatters = () => data.goals.filter(g => L.isActive(g.status) || ['Paused', 'Waiting on dependency'].includes(g.status)).sort(byName);
const MATTERS = {
  'More than before': g => ({ priority: Math.max(1, (g.priority || 2) - 1) }),
  'The same': () => null,
  'Less than before': g => ({ priority: (g.priority || Math.max(0, ...data.goals.map(x => x.priority || 0))) + 1 }),
  'No longer': () => ({ status: 'Cancelled' }),
};
// Offers the changes a quarterly answer implies; each one can be unticked.
function offerChanges(answers, before = {}) {
  const list = stillMatters().map(g => ({ g, answer: answers['matter:' + g.id], next: answers['matter:' + g.id] !== before['matter:' + g.id] && MATTERS[answers['matter:' + g.id]]?.(g) })).filter(x => x.next);
  const what = ({ g, next }) => (next.status ? `Status: ${g.status} to ${next.status}` : `Priority: ${g.priority || 'none'} to ${next.priority}`);
  if (!list.length) return false;
  openForm({ title: 'Update these goals?', value: Object.fromEntries(list.map(x => [x.g.id, true])), fields: [...list.map(x => ({ name: x.g.id, label: esc(`${x.g.name}. ${what(x)}`), type: 'check' })), { name: 'reason', label: 'What changed?', type: 'textarea' }],
    save: v => list.filter(x => v[x.g.id]).flatMap(x => [...(x.next.status ? statusPuts(x.g, x.next.status) : [put('goals', { ...x.g, ...x.next })]), decide(x.g.id, { kind: 'quarter', choice: `Matters: ${x.answer.toLowerCase()}`, changes: [what(x)], reason: v.reason })]) });
  return true;
}
const draftKey = id => 'goal-tracker-draft:' + id;
// Once saved after its period ends, a review keeps its figures unless you ask to update them.
const frozen = saved => saved && saved.date >= saved.to;
const figures = (r, saved) => (frozen(saved) ? saved.summary : L.summarize(data, r.from, r.to, today()));

function reviewScreen(type, from) {
  if (!L.REVIEW_TYPES.includes(type) || !L.isDate(from) || L.period(type, from)[0] !== from) return missing;
  const r = { type, from, to: L.period(type, from)[1] }, id = L.reviewId(type, from), saved = find('reviews', id);
  const last = find('reviews', L.reviewId(type, L.period(type, L.addDays(from, -1))[0]));
  const answers = JSON.parse(localStorage.getItem(draftKey(id)) || 'null') ?? saved?.answers ?? {};
  const list = (title, items, warn) => (items.length ? `<p class="${warn ? 'warn' : 'soft'}">${title}</p><ul>${join(items, i => `<li>${esc(i)}</li>`)}</ul>` : '');
  const summary = figures(r, saved), current = today() >= from && today() <= L.addDays(r.to, 7), advice = type === 'week' && current ? A.advise(data, today()) : [];
  const asked = type === 'quarter' && current ? stillMatters() : [];
  return `<header><a class="btn" href="#review">‹ Reviews</a></header><h1>${reviewTitle(r)}</h1><p class="soft">${range(r)}</p>
    ${last?.answers.carry ? `<div class="card"><h3>Carried from last time</h3><p class="pre">${esc(last.answers.carry)}</p></div>` : ''}
    ${join(summary, g => `<section class="card"><h3>${esc(g.name)}</h3>
      ${list('Completed', [...g.habits.filter(h => h.done).map(h => `${h.name}: ${h.done}${h.expected ? ` of ${h.expected}` : ''}${h.fallback ? ` (${h.fallback} fallback)` : ''}`), ...g.targets.filter(t => t.added).map(t => `${t.name}: ${withUnit(t, t.added)}, now ${amount(t, t.total)} of ${withUnit(t, t.amount)}`), ...g.done, ...(g.notes ? [`${g.notes} note${g.notes === 1 ? '' : 's'}`] : [])])}
      ${list('Missed or behind', [...g.habits.filter(h => h.missed).map(h => `${h.name}: missed ${h.missed}`), ...g.targets.filter(t => t.state === 'ended' || (t.state === 'running' && t.behind > 0)).map(t => `${t.name}: ${t.state === 'ended' ? `ended ${withUnit(t, t.amount - t.total)} short` : `${withUnit(t, t.behind)} behind at the start of the month`}`), ...g.missed], true)}
      ${list('Changed', g.changes)}
      ${g.habits.some(h => h.done || h.missed) || g.targets.some(t => t.added || t.behind > 0) || g.done.length || g.missed.length || g.notes || g.changes.length ? '' : '<p class="soft">Nothing logged yet.</p>'}</section>`) || '<p class="card">Nothing recorded for this period.</p>'}
    ${frozen(saved) ? `<p class="soft">Figures as of ${showDate(saved.date)}.</p><button data-act="refigure" data-id="${id}">Update figures</button>` : ''}
    ${advice.length ? `<h2>Worth a look</h2>${join(advice, adviceCard)}` : ''}
    <form data-review="${id}" data-draft="${id}">${asked.length ? `<h2>Does this still matter?</h2>${join(asked, g => `<label><span>${esc(g.name)}</span><select name="matter:${esc(g.id)}">${join(['', ...Object.keys(MATTERS)], m => `<option value="${m}" ${answers['matter:' + g.id] === m ? 'selected' : ''}>${m || 'Not answered'}</option>`)}</select></label>`)}` : ''}${join(Object.entries(QUESTIONS), ([k, q]) => `<label><span>${q}</span><textarea name="${k}">${esc(answers[k])}</textarea></label>`)}
    <button class="main-btn">${saved ? 'Save changes' : 'Save review'}</button></form>`;
}

function remindersHtml() {
  const r = JSON.parse(phone.reminders());
  return `<h2>Reminders</h2><div class="card">${r.allowed ? '' : '<p class="warn">Notifications are off for this app, so reminders cannot show.</p><div class="actions"><button class="main-btn" data-act="notifications">Turn them on</button></div>'}
    ${join([['weekly', 'Weekly review, on Sundays'], ['daily', 'Daily check-in']], ([k, label]) => `<div data-kind="${k}"><label class="check"><input type="checkbox" data-act="reminder" ${r[k].on ? 'checked' : ''}><span>${label}</span></label><label><span>Time</span><input type="time" data-act="reminder" value="${r[k].time}"></label></div>`)}
    <button data-act="testreminder">Send a test reminder</button></div>`;
}
let protectedStorage = null;
const settingsScreen = () => `<header><a class="btn" href="#today">‹ Today</a></header><h1>Settings</h1>
  <h2>Backup</h2><div class="card"><p>${settings().lastBackup ? `Last backup made ${showDate(settings().lastBackup)}.` : 'No backup yet.'}</p>
  <p class="soft">${phone ? 'Choose a place off this phone, such as Google Drive.' : 'The file goes to your Downloads. Copy it somewhere off this phone, such as Google Drive.'} It is not encrypted, so keep it private.</p>
  <div class="actions"><button class="main-btn" data-act="backup">Make a backup</button><input id="restore" class="sr" type="file" data-act="restore"><label class="btn" for="restore">Restore a file</label><button data-act="paste">Paste a file's text</button></div>
  <p class="soft">${phone ? 'Your goals live inside this app. Uninstalling it or clearing its storage deletes them.' : protectedStorage ? 'Chrome is protecting this app\'s storage.' : 'Chrome has not promised to keep this app\'s storage, so back up often.'}</p></div>
  ${phone ? remindersHtml() : ''}
  <h2>Hours</h2><form class="card" data-hours><label><span>Hours available each week</span><input name="hours" type="number" min="0" max="168" step="any" required value="${settings().hours}"></label><button>Save hours</button></form>
  <h2>What matters most</h2><p class="soft">When you have taken on too much, goals serving the lower ones are suggested for easing off first. Protected goals never are.</p>
  <div class="list">${join(values(), (v, i) => `<div class="row"><span class="grow">${i + 1}. ${v}</span><button data-act="rank" data-id="${v}" data-by="-1" aria-label="Move ${v} up" ${i ? '' : 'disabled'}>↑</button><button data-act="rank" data-id="${v}" data-by="1" aria-label="Move ${v} down" ${i < values().length - 1 ? '' : 'disabled'}>↓</button></div>`)}</div>`;

const welcome = `<h1>Your goals, offline</h1><p>Everything you add stays on this phone.</p>
  <div class="card"><p>If you have a goals file or a backup, load it now.</p><div class="actions"><input id="restore" class="sr" type="file" data-act="restore"><label class="btn main-btn" for="restore">Load a file</label><button data-act="paste">Paste the text</button><button data-act="empty">Start empty</button></div></div>`;
const missing = '<h1>Not found</h1><p>This has been deleted. <a href="#goals">See your goals</a></p>';

function render() {
  drawnOn = today();
  const [page = 'today', a, b] = location.hash.slice(1).split('/');
  const focus = document.activeElement?.dataset ?? {}, open = [...main.querySelectorAll('details[open]')].map(x => x.dataset.key);
  $('nav').hidden = !settings();
  main.innerHTML = !settings() ? welcome : ({ goals: goalsScreen, goal: () => goalScreen(a), target: () => targetScreen(a), journal: () => journalScreen(a), advice: () => adviceScreen(a), ask: () => askScreen(a), review: () => (a ? reviewScreen(a, b) : reviewList()), settings: settingsScreen }[page] ?? todayScreen)();
  for (const x of main.querySelectorAll('details')) x.open = open.includes(x.dataset.key);
  const tab = { goal: 'goals', target: 'goals', goals: 'goals', review: 'review', ask: a ? 'goals' : 'review', settings: '' }[page] ?? 'today';
  for (const l of document.querySelectorAll('nav a')) l.hash === '#' + tab ? l.setAttribute('aria-current', 'page') : l.removeAttribute('aria-current');
  if (focus.act) [...main.querySelectorAll('[data-act]')].find(x => x.dataset.act === focus.act && x.dataset.id === focus.id && x.dataset.by === focus.by)?.focus({ preventScroll: true });
  syncAsk();
  urls.forEach(URL.revokeObjectURL); urls = [];
  showPhotos(main);
}

async function showPhotos(root) {
  for (const img of root.querySelectorAll('img[data-photo]')) {
    const p = await DB.getPhoto(img.dataset.photo).catch(() => null);
    if (!p || !img.isConnected) continue;
    const url = URL.createObjectURL(p.blob);
    (root === main ? urls : dialogUrls).push(url);
    img.src = url;
  }
}

// ---------- Forms ----------

const opts = list => list.map(v => (Array.isArray(v) ? v : [v, v]));
function fieldHtml(f, v) {
  const attrs = `name="${f.name}" ${f.required ? 'required' : ''}`;
  if (f.type === 'check') return `<label class="check"><input type="checkbox" name="${f.name}" ${v ? 'checked' : ''}><span>${f.label}</span></label>`;
  if (f.type === 'checks') return `<fieldset data-field="${f.name}"><legend>${f.label}</legend><div class="weekdays">${join(opts(f.options), ([k, l]) => `<label class="check"><input type="checkbox" name="${f.name}" value="${esc(k)}" ${v?.includes(k) ? 'checked' : ''}><span>${esc(l)}</span></label>`)}</div></fieldset>`;
  if (f.type === 'plan') return `<details class="field"><summary>Plan each month (optional)</summary><p class="soft">Blank months share what is left evenly.</p><div class="months" data-plan></div></details>`;
  if (f.type === 'photos') return `<div class="field">${v?.length ? `<fieldset><legend>Photos to keep</legend>${join(v, id => `<label class="check"><input type="checkbox" name="keep" value="${esc(id)}" checked><span class="photos"><img data-photo="${esc(id)}" alt="Saved photo" width="64" height="64"></span></label>`)}</fieldset>` : ''}<label><span>${f.label}</span><input type="file" name="files" accept="image/*" multiple></label></div>`;
  const input = f.type === 'select' ? `<select ${attrs}>${join(opts(f.options), ([k, l]) => `<option value="${esc(k)}" ${String(k) === String(v ?? '') ? 'selected' : ''}>${esc(l)}</option>`)}</select>`
    : f.type === 'textarea' ? `<textarea ${attrs}>${esc(v)}</textarea>`
    : `<input ${attrs} type="${f.type ?? 'text'}" value="${esc(v)}" ${f.type === 'number' ? `step="${f.step ?? 'any'}" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''}` : ''} ${f.type === 'date' ? 'min="2000-01-01" max="2099-12-31"' : ''}>`;
  return `<label data-field="${f.name}"><span>${f.label}${f.required ? '' : ' (optional)'}</span>${input}</label>`;
}

function openDialog(title, body) {
  dialog.innerHTML = `<h2 id="dialog-title">${esc(title)}</h2>${body}`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  showPhotos(dialog);
}

function openForm(f) {
  form = f;
  openDialog(f.title, `<form data-form novalidate>${join(f.fields, x => fieldHtml(x, f.value[x.name]))}<p class="error" role="alert"></p>
    <div class="actions"><button class="main-btn">Save</button><button type="button" data-act="close">Cancel</button>${f.remove ? '<button type="button" class="danger" data-act="remove">Delete</button>' : ''}</div></form>`);
  syncForm();
}

// Shows only the fields that apply to the choices made so far.
function syncForm() {
  const el = dialog.querySelector('form');
  if (!el || !form) return;
  if (el.freq) {
    el.querySelector('[data-field=days]').hidden = el.freq.value !== 'days';
    el.querySelector('[data-field=count]').hidden = !['week', 'month'].includes(el.freq.value);
  }
  const box = el.querySelector('[data-plan]');
  if (box) {
    const typed = Object.fromEntries([...box.querySelectorAll('input')].map(i => [i.dataset.month, i.value]));
    const ok = L.isDate(el.start.value) && L.isDate(el.end.value) && el.start.value <= el.end.value;
    box.innerHTML = ok ? join(L.monthsBetween(el.start.value, el.end.value), m => `<label><span>${monthName(m)}</span><input type="number" step="any" min="0" data-month="${m}" value="${esc(typed[m] ?? form.value.plan?.[m])}"></label>`) : '<p>Set the dates first.</p>';
  }
}

function readForm(el) {
  const out = {};
  for (const f of form.fields) {
    const i = el[f.name];
    if (f.type === 'checks') out[f.name] = [...el.querySelectorAll(`[name="${f.name}"]:checked`)].map(x => x.value);
    else if (f.type === 'check') out[f.name] = i.checked;
    else if (f.type === 'photos') { out.keep = [...el.querySelectorAll('[name=keep]:checked')].map(x => x.value); out.files = [...el.files.files]; }
    else if (f.type === 'plan') {
      const set = [...el.querySelectorAll('[data-month]')].filter(x => x.value !== '').map(x => [x.dataset.month, +x.value]);
      out.plan = set.length ? Object.fromEntries(set) : null;
    } else out[f.name] = f.type === 'number' ? (i.value === '' ? null : +i.value) : i.value.trim();
    const wrong = !i?.closest?.('[hidden]') && ((f.required && (out[f.name] === '' || out[f.name] == null)) || i?.validity?.valid === false);
    if (wrong) { i.focus(); throw new Error(`Check "${f.label}".`); }
  }
  return out;
}

async function shrink(file) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error(`"${file.name}" could not be read as a photo. Try a screenshot of it.`); }
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // transparent screenshots would turn black
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
  const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.82));
  if (!blob) throw new Error(`"${file.name}" could not be saved. Try a smaller photo.`);
  return blob;
}

const goalField = () => ({ name: 'goalId', label: 'Goal', type: 'select', required: true, options: [...data.goals].sort((a, b) => L.isActive(b.status) - L.isActive(a.status) || byName(a, b)).map(g => [g.id, g.name]) });
const certainty = { name: 'certainty', label: 'How settled is this?', type: 'select', required: true, options: L.CERTAINTY };
const name = { name: 'name', label: 'Name', required: true };

const editors = {
  goals(g) {
    const text = (n, label) => ({ name: n, label, type: 'textarea' });
    openForm({ title: g ? 'Edit goal' : 'New goal', value: g ? { ...g, triggers: g.triggers.map(t => t.text).join('\n') } : { type: 'Goal', status: 'Planned', certainty: 'Confirmed' },
      fields: [name, { name: 'status', label: 'Status', type: 'select', required: true, options: L.STATUSES }, { name: 'type', label: 'Type', type: 'select', required: true, options: L.TYPES }, certainty,
        { name: 'area', label: 'Area, such as Business or Fitness' }, { name: 'values', label: 'Values it serves', type: 'checks', options: values() }, { name: 'protected', label: 'Protected: never suggest cutting this', type: 'check' }, text('purpose', 'Purpose'), text('outcome', 'Desired outcome'), { name: 'start', label: 'Start date', type: 'date' }, { name: 'end', label: 'Target date', type: 'date' },
        { name: 'priority', label: 'Priority, 1 is highest', type: 'number', min: 1, step: 1 }, { name: 'hours', label: 'Hours a week', type: 'number', min: 0, max: 168 }, { name: 'money', label: 'Money needed' },
        text('constraints', 'Constraints'), text('dependencies', 'Depends on'), text('triggers', 'Activate when, one condition per line'), text('notes', 'Notes')],
      save(v) {
        if (v.start && v.end && v.end < v.start) throw new Error('The target date is before the start date.');
        const log = g?.log ?? [];
        const triggers = v.triggers.split('\n').map(s => s.trim()).filter(Boolean).map(text => ({ text, done: !!g?.triggers.find(t => t.text === text)?.done }));
        const id = g?.id ?? uid();
        return [put('goals', { ...g, ...v, id, triggers, log: g?.status === v.status ? log : [...log, { date: today(), status: v.status }] }),
          ...editNote(id, g, [['Purpose', g?.purpose, v.purpose], ['Desired outcome', g?.outcome, v.outcome], ['Status', g?.status, v.status], ['Priority', g?.priority, v.priority], ['Target date', g?.end, v.end], ['Values', g?.values?.join(', '), v.values.join(', ')], ['Protected', g?.protected ? 'yes' : 'no', v.protected ? 'yes' : 'no']])];
      },
      remove: g && (() => {
        const kids = ['habits', 'targets', 'tasks'].flatMap(s => data[s].filter(x => x.goalId === g.id).map(x => ({ store: s, del: x.id })));
        return ['Delete this goal and everything logged under it? To keep its history, set the status to Cancelled instead.', [{ store: 'goals', del: g.id }, ...kids, ...data.decisions.filter(x => x.goalId === g.id).map(x => ({ store: 'decisions', del: x.id })), ...data.entries.filter(e => e.goalId === g.id).flatMap(removeEntry)], '#goals'];
      }) });
  },
  habits(h, goalId) {
    openForm({ title: h ? 'Edit habit' : 'New habit', value: h ?? { goalId, freq: 'daily', count: 1, start: today(), certainty: 'Confirmed' },
      fields: [name, goalField(), { name: 'freq', label: 'How often', type: 'select', required: true, options: [['daily', 'Every day'], ['days', 'On chosen days'], ['week', 'A number of times a week'], ['month', 'A number of times a month']] },
        { name: 'days', label: 'Days', type: 'checks', options: WEEKDAYS.map((n, i) => [i, n]) }, { name: 'count', label: 'How many times', type: 'number', min: 1, max: 100, step: 1, required: true }, { name: 'fallback', label: 'Fallback for hard days' },
        { name: 'start', label: 'Start date', type: 'date', required: true }, { name: 'end', label: 'Stop after', type: 'date' }, certainty],
      save(v) {
        if (v.freq === 'days' && !v.days.length) throw new Error('Choose at least one day.');
        if (v.end && v.end < v.start) throw new Error('The stop date is before the start date.');
        if (!(v.count >= 1)) v.count = 1;
        v.days = v.days.map(Number);
        const id = h?.id ?? uid(), note = editNote(v.goalId, h, [[h?.name, h && habitText(h), habitText(v)], [`${h?.name}, fallback`, h?.fallback, v.fallback]]);
        return [put('habits', note.length ? L.revise(h, v, today()) : { ...h, ...v, id }), ...note, ...moved(id, h, v)];
      },
      remove: h && (() => ['Delete this habit and its history? To keep the history, set a "Stop after" date instead.', [{ store: 'habits', del: h.id }, ...data.entries.filter(e => e.refId === h.id).flatMap(removeEntry)]]) });
  },
  targets(t, goalId) {
    openForm({ title: t ? 'Edit target' : 'New target', value: t ?? { goalId, start: today(), certainty: 'Confirmed' },
      fields: [name, goalField(), { name: 'amount', label: 'Target amount', type: 'number', required: true }, { name: 'unit', label: 'Unit, such as jobs, km or ₦' }, { name: 'money', label: 'This is money', type: 'check' },
        { name: 'start', label: 'Start date', type: 'date', required: true }, { name: 'end', label: 'End date', type: 'date', required: true }, { name: 'plan', label: 'Monthly plan', type: 'plan' }, certainty],
      save(v) {
        const problem = L.checkTarget(v);
        if (problem) throw new Error(problem);
        const id = t?.id ?? uid(), history = t?.history ?? [], changed = t && (t.amount !== v.amount || t.end !== v.end);
        return [put('targets', { ...t, ...v, id, accepted: false, history: changed ? [...history, { date: today(), amount: t.amount, end: t.end, plan: t.plan }] : history }),
          ...editNote(v.goalId, t, [[t?.name, t && `${withUnit(t, t.amount)} by ${t.end}`, `${withUnit(v, v.amount)} by ${v.end}`]]), ...moved(id, t, v)];
      },
      remove: t && (() => ['Delete this target and everything logged against it?', [{ store: 'targets', del: t.id }, ...data.entries.filter(e => e.refId === t.id).flatMap(removeEntry)], `#goal/${t.goalId}`]) });
  },
  tasks(t, goalId) {
    openForm({ title: t ? 'Edit task' : 'New task', value: t ?? { goalId }, fields: [name, goalField(), { name: 'due', label: 'Due date', type: 'date' }, { name: 'milestone', label: 'This is a milestone', type: 'check' }],
      save: v => [put('tasks', { done: null, ...t, ...v, id: t?.id ?? uid() })],
      remove: t && (() => ['Delete this task?', [{ store: 'tasks', del: t.id }]]) });
  },
  notes: (_, goalId) => editors.entries(null, { kind: 'note', goalId }),
  entries(e, start) {
    const kind = e?.kind ?? start.kind, value = e ?? { date: day(), photos: [], ...start };
    const targets = [...data.targets].sort((a, b) => L.isActive(goalOf(b).status) - L.isActive(goalOf(a).status) || byName(a, b));
    openForm({ title: e ? 'Edit entry' : kind === 'note' ? 'New note' : 'Add progress', value,
      fields: [...(kind === 'note' ? [goalField()] : [{ name: 'refId', label: 'Target', type: 'select', required: true, options: targets.map(t => [t.id, `${t.name} (${goalOf(t).name})`]) }, { name: 'amount', label: 'Amount', type: 'number', required: true }]),
        { name: 'date', label: 'Date', type: 'date', required: true }, { name: 'text', label: 'Note', type: 'textarea' },
        ...(kind === 'note' ? [{ name: 'rating', label: 'How is it going?', type: 'select', options: [['', 'No rating'], [1, '1 out of 5'], [2, '2 out of 5'], [3, '3 out of 5'], [4, '4 out of 5'], [5, '5 out of 5']] }] : []),
        { name: 'photos', label: kind === 'note' ? 'Add photos (optional)' : 'Add receipts or screenshots (optional)', type: 'photos' }],
      async save({ keep, files, ...v }) {
        if (kind === 'target' && !v.amount) throw new Error('Enter an amount. Use a minus sign to take some off.');
        if (kind === 'note' && !v.text && !keep.length && !files.length && !v.rating) throw new Error('Write a note, choose a rating or add a photo.');
        const added = [];
        for (const f of files) added.push({ id: uid(), blob: await shrink(f) });
        const old = e?.photos ?? [];
        return [...added.map(p => put('photos', p)), ...old.filter(id => !keep.includes(id)).map(del => ({ store: 'photos', del })),
          put('entries', { ...e, ...v, id: e?.id ?? uid(), kind, goalId: v.goalId ?? find('targets', v.refId).goalId, photos: [...keep, ...added.map(p => p.id)] })];
      },
      remove: e && (() => ['Delete this entry and its photos?', removeEntry(e)]) });
  },
};
// Entries follow their habit or target when it moves to another goal.
const moved = (id, old, v) => (old && old.goalId !== v.goalId ? data.entries.filter(e => e.refId === id).map(e => put('entries', { ...e, goalId: v.goalId })) : []);

// ---------- Actions ----------

async function backup() {
  toast('Making your backup…');
  try {
    if (phone) {
      const reader = (await DB.makeBackup()).stream().pipeThrough(new TextDecoderStream()).getReader();
      for (let first = true, part; !(part = await reader.read()).done; first = false) if (!phone.addToBackup(part.value, first)) throw new Error('No space for the backup');
      return phone.saveBackup(`goals-${today()}.backup.txt`); // backupDone hears how it went
    }
    const url = URL.createObjectURL(await DB.makeBackup()), a = document.createElement('a');
    a.href = url; a.download = `goals-${today()}.backup.txt`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    if (await save([put('settings', { ...settings(), lastBackup: today() })])) toast('Backup sent to Downloads. Copy it off this phone.');
  } catch (e) { console.error(e); toast('The backup could not be made. Free some space and try again.'); }
}

window.backupDone = async state => {
  if (state === 'saved') { if (await save([put('settings', { ...settings(), lastBackup: today() })])) toast('Backup saved.'); }
  else toast(state === 'failed' ? 'That did not work. Try again, or choose another place.' : 'Backup cancelled.');
};
window.phoneBack = () => { const open = dialog.open; if (open) dialog.close(); return open; };

async function restore(file) {
  let parsed;
  try {
    toast('Checking the file…');
    parsed = await DB.readBackup(file);
    toastEl.hidden = true;
    if (settings() && !confirm(`Replace everything in the app with this file from ${showDate(parsed.date)}? It has ${parsed.data.goals.length} goals and ${parsed.data.entries.length} entries.`)) return;
    await DB.restore(file, parsed);
    for (const k of Object.keys(localStorage)) if (k.startsWith(draftKey(''))) localStorage.removeItem(k);
    data = await DB.load();
    if (dialog.open) dialog.close();
    location.hash = '#today'; render();
    toast(`Loaded ${data.goals.length} goals.`);
  } catch (e) {
    console.error(e);
    toastEl.hidden = true;
    pasteForm(parsed ? `Your phone could not save it (${e.name}). Your earlier data is still here.` : e.message);
  }
}
const pasteForm = (error = '') => openDialog(error ? 'That did not load' : 'Paste your goals', `<form data-paste><p class="error" role="alert">${esc(error)}</p>
  <label><span>Open the goals or backup file, copy all of its text and paste it here</span><textarea name="text" required autocomplete="off" spellcheck="false"></textarea></label>
  <div class="actions"><button class="main-btn">Load</button><button type="button" data-act="close">Cancel</button></div></form>`);

const logHabit = (h, fallback) => save([put('entries', { id: uid(), kind: 'habit', refId: h.id, goalId: h.goalId, date: day(), fallback, photos: [] })]);
const statusPuts = (g, status) => [put('goals', { ...g, status, log: [...g.log, { date: today(), status }] })];

const actions = {
  day: el => { const d = L.addDays(day(), +el.dataset.by); shownDay = d >= today() ? null : d; render(); },
  tick: el => {
    const h = find('habits', el.dataset.id), mine = data.entries.filter(e => e.kind === 'habit' && e.refId === h.id && e.date === day());
    return mine.length ? save(removeEntry(mine.at(-1))) : logHabit(h, false);
  },
  again: el => logHabit(find('habits', el.dataset.id), false),
  fallback: el => logHabit(find('habits', el.dataset.id), true),
  task: el => { const t = find('tasks', el.dataset.id); return save([put('tasks', { ...t, done: t.done ? null : day() })]); },
  async add(el) {
    const t = find('targets', el.dataset.id);
    if (t.money) return actions.addform(el);
    const e = { id: uid(), kind: 'target', refId: t.id, goalId: t.goalId, date: location.hash.startsWith('#goal') ? today() : day(), amount: 1, photos: [] };
    if (await save([put('entries', e)])) toast(`Added 1 to ${t.name}.`, 'Undo', () => save(removeEntry(e)));
  },
  addform: el => editors.entries(null, { kind: 'target', refId: el.dataset.id }),
  new: el => editors[el.dataset.store](null, el.dataset.goal),
  edit: el => editors[el.dataset.store](find(el.dataset.store, el.dataset.id)),
  activate: el => { const g = find('goals', el.dataset.id); return save([...statusPuts(g, 'Active'), decide(g.id, { choice: 'Make it active', changes: [`Status: ${g.status} to Active`], reason: 'Every condition was met.' })]); },
  rank: el => { const v = [...values()], i = v.indexOf(el.dataset.id); v.splice(i + +el.dataset.by, 0, ...v.splice(i, 1)); return save([put('settings', { ...settings(), values: v })]); },
  async share() {
    if (phone) return phone.share(main.querySelector('[name=preview]').value);
    try { await navigator.share({ text: main.querySelector('[name=preview]').value }); } catch (e) { if (e.name !== 'AbortError') toast('Sharing did not work. Use Copy text instead.'); }
  },
  async copy() {
    const box = main.querySelector('[name=preview]');
    if (phone) { phone.copy(box.value); return toast('Copied. Paste it into Claude.'); }
    try { await navigator.clipboard.writeText(box.value); toast('Copied. Paste it into Claude.'); } catch { box.focus(); box.select(); toast('Press and hold the selected text to copy it.'); }
  },
  log: () => (data.goals.length ? openDialog('Log something', `<div class="list"><button class="row" data-act="logtarget" ${data.targets.length ? '' : 'disabled'}>Progress on a target<small>A number, or money with a receipt</small></button>
    <button class="row" data-act="new" data-store="notes">Note or photo<small>How something is going</small></button><button class="row" data-act="new" data-store="tasks">Task<small>Something to do</small></button></div><div class="actions"><button data-act="close">Cancel</button></div>`) : toast('Add a goal first.')),
  logtarget: () => editors.entries(null, { kind: 'target' }),
  photo: el => openDialog('Photo', `<img class="big" data-photo="${esc(el.dataset.id)}" alt="Saved photo"><div class="actions"><button data-act="close">Close</button></div>`),
  close: () => dialog.close(),
  async remove() {
    const [question, changes, go] = form.remove();
    if (confirm(question) && await save(changes)) { dialog.close(); if (go) location.hash = go; toast('Deleted.'); }
  },
  refigure: el => { const r = find('reviews', el.dataset.id); return save([put('reviews', { ...r, date: today(), summary: L.summarize(data, r.from, r.to, today()) })]); },
  backup,
  paste: () => pasteForm(),
  testreminder: () => { phone.testReminder(); toast('Look for it in your notifications.'); },
  notifications: () => phone.notificationSettings(),
  empty: () => save([put('settings', { id: 'main', firstDate: today(), hours: 28, lastBackup: null })]),
};
let busy = false;
document.addEventListener('click', async ev => {
  const el = ev.target.closest('button[data-act]');
  if (!el || busy) return;
  busy = true;
  try { await actions[el.dataset.act](el); } finally { busy = false; }
});

document.addEventListener('change', ev => {
  const el = ev.target, act = el.dataset.act;
  if (act === 'reminder') {
    const box = el.closest('[data-kind]'), [on, time] = box.querySelectorAll('input');
    if (time.value && phone.setReminder(box.dataset.kind, on.checked, time.value)) toast('Reminder saved.'); else render();
  }
  if (act === 'area') { area = el.value; render(); }
  if (act === 'restore' && el.files[0]) { restore(el.files[0]); el.value = ''; }
  if (act === 'trigger') {
    const g = find('goals', el.dataset.id);
    save([put('goals', { ...g, triggers: g.triggers.map((t, i) => (i === +el.dataset.i ? { ...t, done: el.checked } : t)) })]).then(ok => { if (!ok) render(); });
  }
  if (['freq', 'start', 'end'].includes(el.name) && dialog.contains(el)) syncForm();
});

// Android may close the app while you write, so answers are kept as they are typed.
document.addEventListener('input', ev => {
  if (ev.target.closest('form[data-ask]')) syncAsk();
  const f = ev.target.closest('form[data-draft]');
  if (f) localStorage.setItem(draftKey(f.dataset.draft), JSON.stringify(Object.fromEntries(new FormData(f))));
});

document.addEventListener('submit', async ev => {
  ev.preventDefault();
  const el = ev.target;
  if (busy) return;
  busy = true;
  try {
    if ('form' in el.dataset) {
      const error = el.querySelector('.error');
      error.textContent = '';
      try { if (await save(await form.save(readForm(el)))) { dialog.close(); toast('Saved.'); } else error.textContent = 'Not saved. Your phone may be out of storage.'; }
      catch (e) { error.textContent = e.message; }
    } else if ('hours' in el.dataset) {
      if (await save([put('settings', { ...settings(), hours: +el.hours.value })])) toast('Saved.');
    } else if ('paste' in el.dataset) {
      await restore(new File([el.text.value.trim()], 'pasted.txt'));
    } else if (el.dataset.advice) {
      await confirmAdvice(el);
    } else if (el.dataset.journal) {
      const date = el.dataset.journal, text = el.text.value.trim();
      if (!text && find('journal', date) && !confirm('Delete this journal entry?')) return;
      if (!await save([text ? put('journal', { id: date, date, text }) : { store: 'journal', del: date }])) return;
      localStorage.removeItem(draftKey(el.dataset.draft));
      location.hash = '#today';
      toast(text ? 'Saved.' : 'Nothing written, so no entry was kept.');
    } else if (el.dataset.review) {
      const id = el.dataset.review, [type, from] = id.split(':'), to = L.period(type, from)[1], r = { type, from, to };
      const saved = find('reviews', id);
      const review = { id, ...r, date: frozen(saved) ? saved.date : today(), answers: Object.fromEntries(new FormData(el)), summary: figures(r, saved) };
      if (!await save([put('reviews', review)])) return;
      localStorage.removeItem(draftKey(id));
      const moved = new Promise(ok => window.addEventListener('hashchange', ok, { once: true }));
      location.hash = '#review';
      await moved; // changing page closes open forms, so open the next one afterwards
      if (type === 'quarter' && offerChanges(review.answers, saved?.answers)) return;
      if (type === 'week') openDialog('Review saved', '<p>Make a backup now, so losing your phone does not mean losing your year.</p><div class="actions"><button class="main-btn" data-act="reviewbackup">Make a backup</button><button data-act="close">Not now</button></div>');
      else toast('Review saved.');
    }
  } finally { busy = false; }
});
actions.reviewbackup = () => { dialog.close(); return backup(); };

dialog.addEventListener('close', () => { form = null; dialog.innerHTML = ''; dialogUrls.forEach(URL.revokeObjectURL); dialogUrls = []; });
window.addEventListener('hashchange', () => { if (dialog.open && form) dialog.close(); render(); window.scrollTo(0, 0); main.focus({ preventScroll: true }); });
// Picks up a new day, or changes made in another tab, when the app is reopened.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || dialog.open || main.contains(document.activeElement?.closest('form'))) return;
  try { data = await DB.load(); render(); } catch (e) { console.error(e); }
});
setInterval(() => { if (!document.hidden && !dialog.open && drawnOn !== today() && !main.querySelector('form')) render(); }, 60000);

try {
  data = await DB.load();
  render();
  protectedStorage = await navigator.storage?.persist?.() ?? false;
  if (location.hash === '#settings') render();
} catch (e) {
  console.error(e);
  main.innerHTML = '<h1>Your data could not be opened</h1><p>Close the app and open it again. If this keeps happening, do not clear Chrome\'s data, because your goals are stored there.</p>';
}
if (!phone) navigator.serviceWorker?.register('sw.js').catch(console.error);
