// Runs the app at phone size with made-up goals. Usage: node tests/app.test.mjs [goals-file]
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const root = new URL('../', import.meta.url), shots = new URL('shots/', import.meta.url).pathname;
await mkdir(shots, { recursive: true });
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', webmanifest: 'application/manifest+json' };
const server = createServer(async (q, r) => {
  const p = new URL(q.url, 'http://x').pathname.replace(/^\/app\//, '') || 'index.html';
  try { const b = await readFile(new URL(p, root)); r.writeHead(200, { 'content-type': types[p.split('.').pop()] ?? 'text/plain' }); r.end(b); } catch { r.writeHead(404); r.end(); }
}).listen(0);
const url = `http://localhost:${server.address().port}/app/`;
const browser = await chromium.launch();
const context = await browser.newContext({ ...devices['Pixel 7'], acceptDownloads: true, colorScheme: 'light' });
const page = await context.newPage(), errors = [];
page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push(m.text()));
page.on('dialog', d => d.accept());
page.setDefaultTimeout(5000);
const at = d => page.clock.setFixedTime(new Date(d + 'T10:00:00'));
const go = async h => { await page.evaluate(x => { location.hash = x; }, h); await page.waitForTimeout(80); };
const btn = (n, exact = true) => page.getByRole('button', { name: n, exact });
const see = async t => { try { await page.waitForFunction(x => document.querySelector('main').innerText.includes(x), t, { timeout: 2000 }); } catch { throw new Error(`Screen should show: ${t}\n---\n${await page.locator('main').innerText()}`); } };
const submit = async () => { await page.locator('dialog').getByRole('button', { name: 'Save', exact: true }).click(); };
const saved = () => page.locator('dialog').waitFor({ state: 'hidden' });
const stored = () => page.evaluate(async () => JSON.stringify(await (await import('./db.js')).load()));
const step = async (n, f) => { await f(); console.log('ok  ', n); };

try {
  await at('2027-01-04');
  await page.goto(url);
  await step('starts empty and adds a goal', async () => {
    await btn('Start empty').click(); await go('goals'); await btn('Add goal').click(); await submit();
    assert.match(await page.locator('.error').innerText(), /Name/);
    await page.getByLabel('Name', { exact: true }).fill('Voice <b>work</b>'); await page.getByLabel('Status').selectOption('Active');
    await page.getByLabel('Hours a week').fill('3'); await page.getByLabel('Activate when').fill('One\nTwo'); await submit(); await saved();
    await see('need 3 of your 28'); await page.getByText('Voice <b>work</b>').click();
  });
  await step('adds habits, a target and a task', async () => {
    await btn('Add to Habits').click(); await page.getByLabel('Name', { exact: true }).fill('Drill'); await page.getByLabel('Fallback').fill('One minute'); await submit(); await saved();
    await btn('Add to Habits').click(); await page.getByLabel('Name', { exact: true }).fill('Outreach'); await page.getByLabel('How often').selectOption('week'); await page.getByLabel('How many times').fill('2'); await submit(); await saved();
    await btn('Add to Targets').click(); await page.getByLabel('Name', { exact: true }).fill('Jobs'); await page.getByLabel('Target amount').fill('50'); await page.getByLabel(/^Unit/).fill('jobs'); await page.getByLabel('Start date').fill('2027-01-01'); await page.getByLabel('End date').fill('2027-06-30');
    await page.getByText('Plan each month').click();
    for (const [i, v] of [4, 6, 8, 9, 11, 13].entries()) await page.locator('[data-month]').nth(i).fill(String(v));
    await submit(); assert.match(await page.locator('.error').innerText(), /add up to 51/);
    await page.locator('[data-month]').nth(5).fill('12'); await submit(); await saved();
    await btn('Add to Targets').click(); await page.getByLabel('Name', { exact: true }).fill('Savings'); await page.getByLabel('Target amount').fill('100000'); await page.getByLabel(/^Unit/).fill('₦'); await page.getByLabel('This is money').check(); await page.getByLabel('End date').fill('2027-12-31'); await submit(); await saved();
    await btn('Add to Tasks').click(); await page.getByLabel('Name', { exact: true }).fill('Call school'); await page.getByLabel('Due date').fill('2027-01-04'); await submit(); await saved();
  });
  await step('ticks, fallback, repeat and undo on Today', async () => {
    await go('today'); await btn('Fallback').click(); await see('Did: One minute');
    await btn('Outreach').click(); await btn('Add another Outreach').click(); await see('2 of 2 this week');
    await btn('Outreach').click(); await see('1 of 2 this week');
    await btn('Add to Jobs').click(); await see('1 of 4 jobs this month'); await btn('Undo').click(); await see('0 of 4 jobs this month');
    await btn('Call school').first().click(); await see('Done Mon');
  });
  await step('fills in an earlier day', async () => { await go('today'); await btn('Previous day').click(); await see('Sun'); await btn('Next day').click(); await see('Today'); });
  await step('logs money with a receipt photo', async () => {
    const png = Buffer.from(await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 2400; c.height = 3000; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 2400, 3000); x.fillStyle = '#000'; x.font = '200px sans-serif'; x.fillText('RECEIPT 5,000', 300, 900); return c.toDataURL().split(',')[1]; }), 'base64');
    await btn('Add to Savings').click(); await page.getByLabel('Amount').fill('5000'); await page.locator('[name=files]').setInputFiles({ name: 'r.png', mimeType: 'image/png', buffer: png }); await submit(); await saved();
    await see('₦5,000'); await page.getByText('Savings').click(); await page.locator('main img[data-photo][src]').waitFor(); await btn('Open photo').click();
    assert.equal(await page.locator('img.big[src]').evaluate(async i => { await i.decode(); return i.naturalHeight; }), 1600); await btn('Close').click();
    await btn('Add progress').click(); await page.getByLabel('Amount').fill('1'); await page.locator('[name=files]').setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('nope') }); await submit();
    await page.getByText('could not be read as a photo').waitFor(); await btn('Cancel').click();
  });
  await step('spreads a shortfall', async () => {
    await go('today'); await btn('+ Log').click(); await btn('Progress on a target', false).click(); await page.locator('[name=refId]').selectOption({ label: 'Jobs (Voice <b>work</b>)' });
    await page.getByLabel('Amount').fill('8'); await submit(); await saved(); await at('2027-03-01'); await page.getByText('Jobs', { exact: true }).click();
    await see('2 jobs behind'); for (const n of ['8.5', '9.5', '11.5', '12.5']) await see(n); await at('2027-01-04');
  });
  await step('moves to the new day when left open past midnight', async () => {
    await go('today'); await at('2027-01-10'); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await page.waitForTimeout(100); await see('10 Jan'); await see('Weekly review is ready');
  });
  await step('keeps a half-typed review and saves it', async () => {
    await page.getByRole('link', { name: 'Weekly review is ready' }).click(); await see('missed 6'); await page.getByLabel('What should carry forward?').fill('More outreach'); await page.reload();
    assert.equal(await page.getByLabel('What should carry forward?').inputValue(), 'More outreach'); await btn('Save review').click(); await btn('Not now').click(); await go('today');
    assert.equal(await page.getByText('Weekly review is ready').count(), 0); await go('review/week/2027-01-04'); await see('Figures as of');
  });
  await step('writes, drafts and edits a journal entry', async () => {
    await go('today'); await page.getByText('Write your thoughts').click(); await page.locator('textarea').fill('Tired <i>today</i>\nbut kept going'); await page.reload();
    assert.equal(await page.locator('textarea').inputValue(), 'Tired <i>today</i>\nbut kept going'); await btn('Save').click(); await see('Tired <i>today</i>');
    await btn('Previous day').click(); await page.getByText('Write your thoughts').click(); await see('9 Jan'); await page.locator('textarea').fill('Yesterday'); await btn('Save').click(); await see('Yesterday');
    await go('journal'); await see('Tired'); await see('Yesterday'); await page.getByText('Yesterday').click(); await page.locator('textarea').fill(''); await btn('Save').click(); await see('Write your thoughts');
    await btn('Next day').click(); await see('Tired');
  });
  await step('advises, applies a choice and keeps the story', async () => {
    await go('today'); await see('Drill: missed 5 times in a row'); await page.getByRole('link', { name: 'Look at your options' }).click();
    await page.getByLabel('Add a smaller version').count().then(n => assert.equal(n, 0)); await page.getByLabel(/Aim for 4 times a week/).check(); await page.getByLabel('What changed?').fill('Busy <b>month</b>'); await btn('Confirm').click();
    await see('0 of 4 this week').catch(() => see('1 of 4 this week')); assert.equal(await page.getByText('Drill: missed').count(), 0);
    await go('goals'); await page.getByText('Voice <b>work</b>').click(); await see('Drill: every day to 4 times a week'); await see('Busy <b>month</b>');
  });
  await step('records edits and reorders values', async () => {
    await btn('Edit goal').click(); await page.getByLabel('Purpose').fill('Speak for a living'); await page.getByLabel('Impact').check(); await page.getByLabel('Protected').check(); await submit(); await saved(); await see('Purpose: none to Speak for a living'); await see('Protected');
    await go('settings'); await btn('Move Impact up').click(); await see('1. Impact'); await see('2. Health');
  });
  await step('prepares text for Claude without the journal by default', async () => {
    await go('ask'); const box = page.locator('[name=preview]'); assert.match(await box.inputValue(), /Speak for a living/); assert.ok(!(await box.inputValue()).includes('kept going'));
    await page.locator('[name=question]').fill('Is it time to stop?'); assert.match(await box.inputValue(), /Is it time to stop/); await page.locator('[name=weeks]').selectOption('2'); assert.match(await box.inputValue(), /kept going/);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']); await btn('Copy text').click(); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await box.inputValue());
    await page.locator('[name=weeks]').selectOption('0');
  });
  await step('asks each quarter whether a goal still matters', async () => {
    await at('2027-03-31'); await go('review/quarter/2027-01-01'); await page.locator('[name^=matter]').selectOption('More than before'); await btn('Save review').click(); await page.getByText('Update these goals?').waitFor(); await submit(); await saved();
    await go('goals'); await page.getByText('Voice <b>work</b>').click(); await see('Matters: more than before'); await see('Priority: none to 1'); await at('2027-01-10'); await go('today');
  });
  let file;
  await step('backs up and restores identical data and photos', async () => {
    await go('settings'); const [d] = await Promise.all([page.waitForEvent('download'), btn('Make a backup').click()]); file = await readFile(await d.path()); await page.getByText('Backup sent').waitFor();
    const before = JSON.parse(await stored()); before.settings[0].lastBackup = null;
    await go('goals'); await page.getByText('Voice <b>work</b>').click(); await btn('Edit goal').click(); await btn('Delete').click(); await page.getByText('No goals yet').waitFor();
    assert.equal(await page.evaluate(async () => (await new Promise(ok => { const r = indexedDB.open('goal-tracker'); r.onsuccess = () => { const q = r.result.transaction('photos').objectStore('photos').count(); q.onsuccess = () => ok(q.result); }; }))), 0);
    await go('settings'); await page.locator('#restore').setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: file }); await page.getByText('Loaded 1 goals').waitFor();
    assert.deepEqual(JSON.parse(await stored()), before);
    await page.getByText('Savings').click(); await page.locator('main img[data-photo][src]').waitFor();
  });
  await step('rejects damaged files without changing anything', async () => {
    const before = await stored(), t = file.toString(), ls = t.trim().split('\n');
    for (const bad of [t.slice(0, t.length * 0.6), ls.filter((_, i) => i !== 1).join('\n'), ls.filter(l => !l.includes('"photos","value"')).join('\n'), t.replace('"Active"', '"Nope"'), 'hello', '']) {
      await go('settings'); await page.locator('#restore').setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from(bad) }); await page.getByText(bad ? 'not a complete' : 'file is empty').waitFor(); await btn('Cancel').click();
    }
    assert.equal(await stored(), before);
  });
  await step('loads pasted text, and says what is wrong with it', async () => {
    const before = await stored(), t = file.toString();
    await btn('Paste a file\'s text').click(); await page.locator('dialog textarea').fill(t.slice(0, 3000)); await btn('Load').click(); await page.getByText('The problem is at line').waitFor();
    await page.locator('dialog textarea').fill('\n' + t.replaceAll('\n', '\r\n\n') + '\n\n'); await btn('Load').click(); await page.getByText('Loaded 1 goals').waitFor(); await page.locator('dialog').waitFor({ state: 'hidden' });
    const after = JSON.parse(await stored()), was = JSON.parse(before); was.settings[0].lastBackup = null; assert.deepEqual(after, was);
  });
  await step('a failed save is shown and does not look saved', async () => {
    await go('today'); await page.evaluate(() => { window.realPut = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = () => { throw new Error('test failure'); }; });
    await btn('Drill').click(); await page.getByText('Not saved').waitFor(); assert.equal(await btn('Drill').getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.realPut; }); assert.ok(errors.splice(0).every(e => e.includes('test failure') || e.includes('not a complete') || e.includes('file is empty')));
  });
  await step('opens and saves offline', async () => {
    await page.evaluate(() => navigator.serviceWorker.ready); await page.reload(); await context.setOffline(true); server.closeAllConnections(); await page.reload();
    const ticked = page.locator('[aria-label=Drill][aria-pressed=true]'); await btn('Drill').click(); await ticked.waitFor(); await page.reload(); await ticked.waitFor(); await context.setOffline(false);
  });
  await step('keeps data from the first version and loads its files', async () => {
    const c = await browser.newContext(), p = await c.newPage(); p.on('dialog', d => d.accept()); await p.goto(url + 'README.md');
    await p.evaluate(() => new Promise(ok => { const r = indexedDB.open('goal-tracker', 1); r.onupgradeneeded = () => { for (const s of ['goals', 'habits', 'targets', 'tasks', 'entries', 'reviews', 'settings', 'photos']) r.result.createObjectStore(s, { keyPath: 'id' }); r.transaction.objectStore('settings').put({ id: 'main', firstDate: '2027-01-01', hours: 17, lastBackup: null }); }; r.onsuccess = () => { r.result.close(); ok(); }; }));
    await p.goto(url + '#settings'); assert.equal(await p.locator('[name=hours]').inputValue(), '17');
    const old = file.toString().trim().split('\n').filter(l => !/"store":"(journal|decisions)"/.test(l)); old[0] = old[0].replace('"version":3', '"version":1'); old[old.length - 1] = JSON.stringify({ end: old.length - 2 });
    await p.locator('#restore').setInputFiles({ name: 'v1.txt', mimeType: 'text/plain', buffer: Buffer.from(old.join('\n')) }); await p.getByText('Loaded 1 goals').waitFor(); await c.close();
  });
  await step('works with the Android shell', async () => {
    const c = await browser.newContext({ serviceWorkers: 'block' }), p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); await p.clock.setFixedTime(new Date('2027-01-10T10:00:00'));
    await p.addInitScript(() => { const s = { allowed: false, weekly: { on: true, time: '19:00' }, daily: { on: false, time: '20:00' } }, log = window.calls = { text: '' };
      window.Phone = { reminders: () => JSON.stringify(s), setReminder: (k, on, time) => { s[k] = { on, time }; return true; }, addToBackup: (t, first) => { log.text = first ? t : log.text + t; return true; }, saveBackup: n => { log.name = n; }, share: t => { log.shared = t; }, copy: t => { log.copied = t; }, testReminder: () => { log.test = true; }, notificationSettings: () => { log.settings = true; } }; });
    await p.goto(url); await p.locator('#restore').setInputFiles({ name: 'b.txt', mimeType: 'text/plain', buffer: file }); await p.getByText('Loaded 1 goals').waitFor();
    await p.goto(url + '#settings'); await p.getByText('Notifications are off').waitFor(); const daily = p.locator('[data-kind=daily]'); await daily.getByRole('checkbox').check(); await daily.locator('[type=time]').fill('21:15'); await p.reload(); 
    assert.equal(await p.locator('[data-kind=weekly] [type=time]').inputValue(), '19:00'); await p.getByRole('button', { name: 'Make a backup' }).click(); await p.waitForFunction(() => window.calls.name);
    const got = await p.evaluate(() => window.calls); assert.match(got.name, /^goals-2027-01-10/); assert.equal(got.text.trim().split('\n').length, file.toString().trim().split('\n').length); assert.ok(got.text.includes('₦'));
    await p.getByText('No backup yet').waitFor(); await p.evaluate(() => window.backupDone('cancelled')); await p.getByText('Backup cancelled').waitFor(); await p.evaluate(() => window.backupDone('saved')); await p.getByText('Last backup made').waitFor();
    await p.goto(url + '#ask'); await p.getByRole('button', { name: 'Share to Claude' }).click(); assert.match(await p.evaluate(() => window.calls.shared), /want your advice/);
    await p.getByRole('button', { name: '+ Log' }).click(); assert.equal(await p.evaluate(() => window.phoneBack()), true); assert.equal(await p.evaluate(() => window.phoneBack()), false); await c.close();
  });
  await step('fits narrow phones in light and dark', async () => {
    if (process.argv[2]) { await at('2027-01-04'); await go('settings'); await page.locator('#restore').setInputFiles(process.argv[2]); await page.getByText(/Loaded \d\d goals/).waitFor(); await page.locator('#toast').evaluate(e => { e.hidden = true; }); }
    const id = await page.evaluate(async () => (await (await import('./db.js')).load()).targets.map(t => [t.id, t.goalId])[0]);
    for (const scheme of ['light', 'dark']) for (const [n, h] of [['today', 'today'], ['goals', 'goals'], ['goal', 'goal/' + id[1]], ['target', 'target/' + id[0]], ['review', 'review/week/2027-01-04'], ['settings', 'settings'], ['journal', 'journal/2027-01-04']]) {
      await page.emulateMedia({ colorScheme: scheme }); await go(h);
      await page.setViewportSize({ width: 320, height: 700 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${n} is too wide`);
      await page.setViewportSize({ width: 412, height: 839 }); await page.screenshot({ path: `${shots}${n}-${scheme}.png` });
    }
    await go('today'); await btn('+ Log').click(); await btn('Progress on a target', false).click(); await page.screenshot({ path: `${shots}log-dark.png` });
  });
  assert.deepEqual(errors.filter(e => !e.includes('not a complete')), []);
  console.log('All browser checks passed.');
} catch (e) { await page.screenshot({ path: shots + 'failure.png' }); console.error(e.message, errors); process.exitCode = 1; }
await browser.close(); server.close(); server.closeAllConnections();
