import { checkRecord, localToday } from './logic.js';

export const STORES = ['goals', 'habits', 'targets', 'tasks', 'entries', 'reviews', 'settings', 'journal', 'decisions'];
const VERSION = 3; // 2 added the journal, 3 added decisions; earlier files still load
const done = tx => new Promise((ok, fail) => {
  tx.oncomplete = () => ok();
  tx.onabort = tx.onerror = () => fail(tx.error ?? new Error('Storage failed'));
});
const result = req => new Promise((ok, fail) => { req.onsuccess = () => ok(req.result); req.onerror = () => fail(req.error); });

let opening;
const open = () => opening ??= new Promise((ok, fail) => {
  const req = indexedDB.open('goal-tracker', VERSION);
  req.onupgradeneeded = () => { for (const s of [...STORES, 'photos']) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'id' }); };
  req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); opening = null; }; ok(req.result); };
  req.onerror = () => { opening = null; fail(req.error); };
});

export async function load() {
  const tx = (await open()).transaction(STORES);
  const lists = await Promise.all(STORES.map(s => result(tx.objectStore(s).getAll())));
  return Object.fromEntries(STORES.map((s, i) => [s, lists[i]]));
}

// changes: [{ store, put: record } | { store, del: id }], all saved or none.
export async function commit(changes) {
  const tx = (await open()).transaction([...new Set(changes.map(c => c.store))], 'readwrite');
  const finished = done(tx);
  for (const c of changes) c.put ? tx.objectStore(c.store).put(c.put) : tx.objectStore(c.store).delete(c.del);
  await finished;
}

export const getPhoto = async id => result((await open()).transaction('photos').objectStore('photos').get(id));
const photoIds = async () => result((await open()).transaction('photos').objectStore('photos').getAllKeys());

const toBase64 = blob => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => fail(r.error);
  r.readAsDataURL(blob);
});
const fromBase64 = (data, type) => new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type });

// One JSON record per line, so photos never have to be in memory all at once.
export async function makeBackup() {
  const data = await load(), parts = [];
  let count = 0;
  const line = o => JSON.stringify(o) + '\n';
  parts.push(line({ app: 'goal-tracker', version: VERSION, date: localToday() }));
  for (const store of STORES) for (const value of data[store]) { parts.push(line({ store, value })); count++; }
  for (const id of new Set(data.entries.flatMap(e => e.photos))) {
    const p = await getPhoto(id);
    if (!p) continue;
    parts.push(new Blob([line({ store: 'photos', value: { id, type: p.blob.type, data: await toBase64(p.blob) } })]));
    count++;
  }
  parts.push(line({ end: count }));
  return new Blob(parts, { type: 'text/plain' });
}

async function* lines(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { value, done: over } = await reader.read();
    if (over) break;
    const parts = (rest + value).split('\n');
    rest = parts.pop();
    yield* parts;
  }
  if (rest.trim()) yield rest;
}

// Reads and checks the whole file without touching saved data. Throws if anything is wrong.
export async function readBackup(file) {
  if (!file.size) throw new Error('The file is empty. Download it again, or paste the text instead.');
  const data = Object.fromEntries(STORES.map(s => [s, []])), photos = new Set(), seen = new Set();
  let head, end, count = 0, n = 0;
  const bad = () => new Error(`This is not a complete goal tracker file. The problem is at line ${n}. Nothing was changed.`);
  try {
    for await (const l of lines(file)) {
      n++;
      if (!l.trim()) continue;
      const o = JSON.parse(l);
      if (!head) { if (o.app !== 'goal-tracker' || !(o.version >= 1 && o.version <= VERSION)) throw bad(); head = o; continue; }
      if (end !== undefined) throw bad();
      if ('end' in o) { end = o.end; continue; }
      const key = `${o.store}/${o.value?.id}`;
      if (!checkRecord(o.store, o.value) || seen.has(key)) throw bad();
      seen.add(key); count++;
      if (o.store === 'photos') { atob(o.value.data); photos.add(o.value.id); } else data[o.store].push(o.value);
    }
  } catch (e) {
    if (e.name === 'NotReadableError' || e.name === 'NotFoundError') throw new Error('Chrome could not open that file. Save it to Downloads first, or paste the text instead.');
    throw bad();
  }
  const has = (store, id) => seen.has(`${store}/${id}`);
  const linked = [...data.habits, ...data.targets, ...data.tasks, ...data.entries, ...data.decisions].every(x => has('goals', x.goalId))
    && data.entries.every(e => (e.kind === 'note' || has(e.kind + 's', e.refId)) && e.photos.every(p => photos.has(p)));
  if (!head || end !== count || !linked || data.settings.length !== 1) throw bad();
  return { date: head.date, data, photos };
}

export async function restore(file, { data, photos }) {
  const old = new Set(await photoIds()), added = [];
  try {
    if (photos.size) for await (const l of lines(file)) {
      if (!l.trim()) continue;
      const o = JSON.parse(l);
      // Photos never change after saving, so an id already here is the same picture.
      if (o.store !== 'photos' || old.has(o.value.id)) continue;
      await commit([{ store: 'photos', put: { id: o.value.id, blob: fromBase64(o.value.data, o.value.type) } }]);
      added.push(o.value.id);
    }
    const tx = (await open()).transaction([...STORES, 'photos'], 'readwrite');
    const finished = done(tx);
    for (const s of STORES) { tx.objectStore(s).clear(); for (const v of data[s]) tx.objectStore(s).put(v); }
    for (const id of old) if (!photos.has(id)) tx.objectStore('photos').delete(id);
    await finished;
  } catch (e) {
    if (added.length) await commit(added.map(del => ({ store: 'photos', del }))).catch(() => {});
    throw e;
  }
}
