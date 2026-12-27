{
const $ = id => document.getElementById(id);
const LEN = 75, KEY = 'soft75', GOAL_ML = 3785, DONE_ML = 3780, OLD_ML = 2950;
// The goal is a gallon, 128 fl oz. Eight 16 oz taps come to 3,784 ml, so that counts. OLD_ML: the first version's 100 oz goal.
const framed = self !== top;
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

/* ---------- days: whole numbers since 1970, so time zones and clock changes can't shift them ---------- */
const toNum = (y, m, d) => Date.UTC(y, m - 1, d) / 864e5;
const now = () => { const d = new Date(); return toNum(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
const iso = n => new Date(n * 864e5).toISOString().slice(0, 10);
const fromIso = s => /^\d{4}-\d\d-\d\d$/.test(s) ? toNum(...s.split('-').map(Number)) : null;
const label = n => new Intl.DateTimeFormat(undefined, {weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC'}).format(n * 864e5);

/* ---------- saved data ---------- */
const blank = () => ({move: 0, food: 0, read: 0, water: 0, before: 0, met: 0, note: '', photos: []});  // move: 1 workout, 2 recovery
const isId = s => typeof s === 'string' && /^[\w-]{8,64}$/.test(s);
const num = (v, max) => Number.isFinite(v) ? Math.min(Math.max(Math.round(v), 0), max) : 0;
function cleanRound(r, old) {
  if (!r || !Number.isInteger(r.start)) return null;
  const days = {};
  for (const [k, d] of Object.entries(r.days || {})) if (/^\d+$/.test(k) && d) days[k] = {
    move: num(d.move, 2), food: num(d.food, 1), read: num(d.read, 1), water: num(d.water, 1e4), before: num(d.before, 1e4),
    met: old ? +(+k < now() && d.water >= OLD_ML) : num(d.met, 1),   // earlier days that met the old goal stay done
    note: String(d.note || ''), photos: (Array.isArray(d.photos) ? d.photos : []).filter(isId)};
  return {start: r.start, days};
}
const cleanBook = b => b && typeof b.title === 'string' && b.title.trim() ? {title: b.title.slice(0, 200), from: num(b.from, 1e6), to: num(b.to, 1e6)} : null;
const MIN_G = 2e4, MAX_G = 6e5;                       // 20 to 600 kg
const cleanWeights = w => Object.fromEntries(Object.entries(w && typeof w === 'object' ? w : {}).filter(([k, g]) => /^\d+$/.test(k) && Number.isFinite(g) && g >= MIN_G && g <= MAX_G));
const COLORS = ['blue', 'green', 'mono'];
const clean = s => ({v: 2, t: num(s.t, 1e15), round: cleanRound(s.round, !(s.v >= 2)), past: (Array.isArray(s.past) ? s.past : []).map(r => cleanRound(r, !(s.v >= 2))).filter(Boolean),
  unit: s.unit === 'l' ? 'l' : 'oz', color: COLORS.includes(s.color) ? s.color : 'blue',
  book: cleanBook(s.book), books: (Array.isArray(s.books) ? s.books : []).map(cleanBook).filter(Boolean),
  weights: cleanWeights(s.weights), wunit: s.wunit === 'kg' ? 'kg' : 'lb'});
let S = {v: 2, t: 0, round: null, past: [], unit: 'oz', color: 'blue', book: null, books: [],  // books and weights belong to no round, so starting over keeps them
  weights: {}, wunit: 'lb'};                           // day number: grams
let trouble = '';
function load() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); if (raw) S = clean(JSON.parse(raw)); }
  catch { trouble = "Your saved progress couldn't be read."; try { if (raw) localStorage.setItem(KEY + '-unreadable-' + Date.now(), raw); } catch {} }
}
function save() {
  S.t = Math.max(Date.now(), S.t + 1);
  mirror();
  try { localStorage.setItem(KEY, JSON.stringify(S)); return true; }
  catch { toast("Your last change couldn't be saved. The phone may be out of space."); return false; }
}
/* A second copy goes in the picture database. On opening, whichever copy is newer wins. */
function mirror() {
  const copy = JSON.stringify(S);
  tx('readwrite', s => s.put(copy, 'state')).catch(() => {});
}
async function checkMirror() {
  try {
    const raw = await tx('readonly', s => s.get('state')), m = raw && clean(JSON.parse(raw));
    if (m && m.t > S.t) { S = m; localStorage.setItem(KEY, raw); trouble = ''; sel = cur(); render(); }
    else if (S.t && (!m || m.t < S.t)) mirror();
  } catch {}
  if (trouble) toast(trouble);
}
load();

let today = now(), sel = 0, view = 'today';
const todayIdx = () => S.round ? today - S.round.start : 0;
const cur = () => Math.min(Math.max(todayIdx(), 0), LEN - 1);
const log = (i, r = S.round) => r?.days[r.start + i] || blank();
const HABITS = ['move', 'food', 'water', 'read'];
const did = (d, h) => h === 'water' ? !!d.met || d.water >= DONE_ML : !!d[h];
const count = d => HABITS.filter(h => did(d, h)).length;
const full = d => count(d) === 4;
sel = cur();

function edit(fn, i = sel) {
  if (!S.round || i < 0 || i >= LEN || i > todayIdx()) return;
  const d = {...log(i)};
  fn(d);
  S.round.days[S.round.start + i] = d;
  save();
}

/* ---------- pictures: kept in IndexedDB ---------- */
let dbP;
const db = () => dbP ||= new Promise((ok, no) => {
  const q = indexedDB.open('soft75', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('pics');
  q.onsuccess = () => { q.result.onclose = q.result.onversionchange = () => { q.result.close(); dbP = null; }; ok(q.result); };
  q.onerror = () => { dbP = null; no(q.error); };
});
const tx = async (mode, fn) => {
  const t = (await db()).transaction('pics', mode, {durability: 'strict'}), r = fn(t.objectStore('pics'));
  return new Promise((ok, no) => { t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); });
};
const urls = new Map();
async function picUrl(id, size) {
  const k = id + size;
  if (!urls.has(k)) {
    const p = await tx('readonly', s => s.get(id));
    if (!p) return '';
    if (!urls.has(k)) urls.set(k, URL.createObjectURL(new Blob([p[size]], {type: 'image/jpeg'})));
  }
  return urls.get(k);
}
const drop = id => { for (const s of ['big', 'small']) { URL.revokeObjectURL(urls.get(id + s)); urls.delete(id + s); } };
async function shrink(img, side) {
  const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .85));
  c.width = c.height = 0;                              // hands the memory back on iPhones
  if (!b) throw Error('no picture');
  return b.arrayBuffer();
}
async function addPics(input, i) {
  const files = [...input.files], day = S.round.start + i;
  input.value = '';
  for (const f of files) {
    const u = URL.createObjectURL(f);
    try {
      const img = new Image(); img.src = u; await img.decode();
      const id = crypto.randomUUID(), pic = {big: await shrink(img, 1800), small: await shrink(img, 500)};
      await tx('readwrite', s => s.put(pic, id));
      let kept = false;
      if (S.round) edit(d => { d.photos = [...d.photos, id]; kept = true; }, day - S.round.start);
      if (!kept) await tx('readwrite', s => s.delete(id));
    } catch { toast("That picture couldn't be saved."); }
    URL.revokeObjectURL(u);
  }
  render();
}
const shots = (r, i, d = log(i, r)) => d.photos.map(id => shot(id, 'Day ' + (i + 1))).join('');
const shot = (id, t) => `<button class="shot" data-pic="${id}" data-t="${t}"><img alt="Picture from ${t.toLowerCase()}">${t}</button>`;
const fill = box => box.querySelectorAll('[data-pic]').forEach(async b => { try { const u = await picUrl(b.dataset.pic, 'small'); if (u) b.firstChild.src = u; } catch {} });

/* ---------- drawing ---------- */
const icon = p => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const I = {
  move: icon('<path d="M3 9v6M6.5 6v12M17.500 6v12M21 9v6M6.500 12h11"/>'),
  food: icon('<path d="M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 21V3c-3 2-4 5-4 9h4"/>'),
  water: icon('<path d="M12 3c4 5 6.500 8 6.500 11.500a6.500 6.500 0 0 1-13 0C5.500 11 8 8 12 3z"/>'),
  read: icon('<path d="M12 6c-2-1.500-5-2-9-2v14c4 0 7 .5 9 2 2-1.500 5-2 9-2V4c-4 0-7 .5-9 2zM12 6v14"/>')};
const yes = '<svg class="i y" viewBox="0 0 24 24" style="stroke-width:3.200" aria-hidden="true"><path d="M5 12.500l4.500 4.500L19 7.500"/></svg>';
for (const h of HABITS) $('h-' + h).innerHTML = `<span class="tick">${I[h].replace('"i"', '"i n"')}${yes}</span><span><span></span><small></small></span>`;
$('rules').innerHTML = [['move', 'Work out for 45 minutes, with one active recovery day a week'], ['food', 'Eat well, and drink alcohol only on social occasions'],
  ['water', 'Drink a gallon (128 oz) of water'], ['read', 'Read 10 pages of any book']].map(([h, t]) => `<li><span>${I[h]}</span>${t}</li>`).join('');
const pt = a => { a *= Math.PI / 180; return `${82 + 74 * Math.cos(a)} ${82 + 74 * Math.sin(a)}`; };
$('arcs').innerHTML = [0, 1, 2, 3].map(k => { const d = `M${pt(k * 90 - 84)}A74 74 0 0 1 ${pt(k * 90 - 6)}`; return `<path d="${d}" style="opacity:.35"/><path class="a" pathLength="100" d="${d}"/>`; }).join('');
const TABS = [['today', 'Today', '<circle cx="12" cy="12" r="4.500"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.300 1.300M17.700 17.700L19 19M5 19l1.300-1.300M17.700 6.300L19 5"/>'],
  ['progress', 'Progress', '<path d="M5 20v-6M12 20V4M19 20v-10"/>'], ['pictures', 'Pictures', '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M4 17l5-5 4 4 3-3 4 4"/>'],
  ['settings', 'Settings', '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.500"/><circle cx="8" cy="17" r="2.500"/>']];
$('bar').firstChild.innerHTML = TABS.map(([v, t, p]) => `<button data-v="${v}">${icon(p)}${t}</button>`).join('');

const UNIT = {l: {step: [250, 500], name: ['250 ml', '500 ml'], goalName: '3.8 L', show: m => +(m / 1000).toFixed(2) + ' L'},
  oz: {step: [237, 473], name: ['8 oz', '16 oz'], goalName: '128 oz', show: m => Math.round(m / 29.5735) + ' oz'}};
const text = (id, t) => { if ($(id).textContent !== t) $(id).textContent = t; };
function row(h, title, detail, on) {
  const b = $('h-' + h), t = b.lastChild;
  b.setAttribute('aria-pressed', on);
  t.firstChild.textContent = title; t.lastChild.textContent = detail;
}

function drawToday() {
  const d = log(sel), ti = todayIdx(), begun = ti >= 0, u = UNIT[S.unit], left = 4 - count(d);
  $('hero').classList.toggle('full', full(d));
  $('num').firstChild.textContent = sel + 1;
  $('sun').style.transform = `translateY(${-70 * sel / (LEN - 1)}px)`;
  document.querySelectorAll('#arcs .a').forEach((p, k) => {
    const h = HABITS[k], f = did(d, h) ? 1 : h === 'water' ? d.water / GOAL_ML : 0;
    p.style.strokeDasharray = `${f * 100} 300`; p.style.opacity = f ? 1 : 0;
  });
  text('dayName', begun && sel === ti ? 'Today' : 'Day ' + (sel + 1));
  text('dayDate', label(S.round.start + sel));
  $('prev').disabled = sel === 0; $('next').disabled = sel >= cur();
  text('status', !begun ? 'Starts ' + label(S.round.start) : left ? left + ' to go' : sel === LEN - 1 ? "That's all 75" : `Day ${sel + 1} done`);
  $('waiting').hidden = begun; $('habits').hidden = !begun;
  if (!begun) return;
  $('over').hidden = !(ti >= LEN || ti === LEN - 1 && full(log(ti)));
  if (!$('over').hidden) text('overText', `${stats().full} of those were full days. To go again, choose Start over in Settings.`);
  const y = sel === ti && sel > 0 ? 4 - count(log(sel - 1)) : 0;
  $('nudge').hidden = !y; text('nudge', `Yesterday has ${y} left to tick off ›`);
  const rest = d.move === 2;
  row('move', rest ? 'Active recovery' : '45 minute workout', rest ? 'A walk or a stretch counts' : '1 recovery a week', !!d.move);
  $('rest').setAttribute('aria-pressed', rest);
  row('food', 'Eat well', 'Alcohol only on social occasions', !!d.food);
  row('water', `Drink ${u.goalName} of water`, u.show(d.water) + ' so far', did(d, 'water'));
  row('read', 'Read 10 pages', 'Any book you like', !!d.read);
  drawBook();
  drawWeigh();
  text('w0', 'Undo ' + u.name[0]); $('w0').disabled = !d.water; text('w1', '+ ' + u.name[0]); text('w2', '+ ' + u.name[1]);
  if ($('note').value !== d.note) $('note').value = d.note;
  const html = shots(S.round, sel, d);
  if ($('strip').dataset.h !== html) { $('strip').dataset.h = $('strip').innerHTML = html; fill($('strip')); }
}
function drawBook() {
  const t = S.book?.title || '';
  if ($('book').value !== t) $('book').value = t;
  $('bookDone').hidden = !t;
}
const shortDate = n => new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'long', timeZone: 'UTC'}).format(n * 864e5);
function drawShelf() {
  const list = [...(S.book ? [[S.book, -1]] : []), ...S.books.map((b, i) => [b, i]).reverse()];
  $('shelf').hidden = !list.length;
  $('books').replaceChildren(...list.map(([b, i]) => {
    const card = document.createElement('div'), words = document.createElement('div'), title = document.createElement('b'), when = document.createElement('small');
    card.className = 'card row'; title.textContent = b.title;
    when.textContent = i < 0 ? 'Reading since ' + shortDate(b.from) : 'Finished ' + shortDate(b.to);
    words.append(title, when); card.append(words);
    if (i >= 0 && !S.book) {                           // undoes a mistaken tap on Finished
      const back = document.createElement('button');
      back.className = 'pill'; back.textContent = 'Not finished'; back.dataset.book = i; card.append(back);
    }
    return card;
  }));
}
/* ---------- weight ---------- */
const GRAMS = {lb: 453.59237, kg: 1000};
const inUnit = g => g / GRAMS[S.wunit];
const show1 = v => (Math.round(v * 10) / 10).toLocaleString(undefined, {maximumFractionDigits: 1, useGrouping: false});
const weighIns = () => Object.keys(S.weights).map(Number).sort((a, b) => a - b).map(day => ({day, v: inUnit(S.weights[day])}));
const change = (a, b) => { const d = Math.round(b * 10) / 10 - Math.round(a * 10) / 10, s = show1(Math.abs(d)); return s === '0' ? 'No change' : `${d < 0 ? '−' : '+'}${s} ${S.wunit}`; };
const parseWeight = t => { const s = t.trim().replace(',', '.'), g = /^\d+(\.\d*)?$/.test(s) ? Math.round(+s * GRAMS[S.wunit]) : NaN; return g >= MIN_G && g <= MAX_G ? g : null; };
function weighHint() {
  const day = S.round.start + sel, all = weighIns(), mine = all.find(w => w.day === day), first = all[0];
  text('weighHint', !mine ? (sel === todayIdx() ? 'What do you weigh today?' : 'What did you weigh?') : first.day === day ? 'First weigh-in saved' : `Saved. ${change(first.v, mine.v)} since ${shortDate(first.day)}`);
}
function drawWeigh() {
  const day = S.round.start + sel, g = S.weights[day], v = g ? show1(inUnit(g)) : '';
  if (document.activeElement !== $('weigh') || $('weigh').dataset.day !== String(day)) $('weigh').value = v;
  $('weigh').dataset.day = day;
  const before = weighIns().filter(w => w.day < day).pop();
  $('weigh').placeholder = before ? show1(before.v) : '0';
  text('weighUnit', S.wunit); weighHint();
}
/* A curve through every point that never bulges past them (monotone cubic). */
function curve(p) {
  const n = p.length, m = [], s = [];
  for (let i = 0; i < n - 1; i++) s[i] = (p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]);
  for (let i = 0; i < n; i++) m[i] = i === 0 ? s[0] : i === n - 1 ? s[n - 2] : s[i - 1] * s[i] <= 0 ? 0 : 2 * s[i - 1] * s[i] / (s[i - 1] + s[i]);
  const f = x => x.toFixed(2);
  return p.slice(1).reduce((d, [x, y], i) => { const [a, b] = p[i], h = (x - a) / 3; return d + `C${f(a + h)} ${f(b + m[i] * h)} ${f(x - h)} ${f(y - m[i + 1] * h)} ${f(x)} ${f(y)}`; }, `M${f(p[0][0])} ${f(p[0][1])}`);
}
let pts = [], picked = -1;
function drawWeight(animate) {
  const all = weighIns(), n = all.length, svg = $('chart');
  $('plot').hidden = $('wAll').hidden = $('wNow').hidden = !n;
  hideTip();
  if (!n) { pts = []; text('wSince', 'Add your weight on the Today screen and your graph starts here.'); return; }
  const first = all[0], last = all[n - 1];
  $('wNow').innerHTML = `${show1(last.v)}<span>${S.wunit}</span>`;
  text('wSince', n === 1 ? `Logged ${shortDate(last.day)}. Your line starts with the next one.` : `${change(first.v, last.v)} since ${shortDate(first.day)}`);
  const W = svg.clientWidth, H = 210, top = 34, bottom = H - 30, left = 4, right = W - 46;
  if (!W) return;
  // round gridline steps that leave the line some room
  let lo = Math.min(...all.map(w => w.v)), hi = Math.max(...all.map(w => w.v));
  const mid = (lo + hi) / 2, span = Math.max((hi - lo) * 1.15, 4), step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(s => span / s <= 4) || 1000;
  lo = Math.floor((mid - span / 2) / step) * step; hi = Math.ceil((mid + span / 2) / step) * step;
  const X = d => n === 1 ? (left + right) / 2 : left + 6 + (d - first.day) / (last.day - first.day) * (right - left - 12), Y = v => bottom - (v - lo) / (hi - lo) * (bottom - top);
  pts = all.map(w => ({...w, x: X(w.day), y: Y(w.v)}));
  let g = '';
  for (let t = lo; t <= hi + 1e-9; t += step) g += `<line class="rule" x1="${left}" x2="${right}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${W}" y="${Y(t) + 4.5}" text-anchor="end">${show1(t)}</text>`;
  const end = pts[n - 1];
  if (n > 1) {
    const d = curve(pts.map(p => [p.x, p.y]));
    g += `<defs><linearGradient id="fade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" style="stop-color:var(--accent);stop-opacity:.28"/><stop offset="1" style="stop-color:var(--accent);stop-opacity:0"/></linearGradient></defs>
      <path class="area" fill="url(#fade)" d="${d}L${end.x} ${bottom}L${pts[0].x} ${bottom}Z"/><path class="line" pathLength="1" d="${d}"/>
      <text x="${left}" y="${H - 6}">${shortDate(first.day)}</text><text x="${right}" y="${H - 6}" text-anchor="end">${shortDate(last.day)}</text>`;
  } else g += `<text x="${end.x}" y="${H - 6}" text-anchor="middle">${shortDate(last.day)}</text>`;
  svg.innerHTML = g + `<circle class="dot last" cx="${end.x}" cy="${end.y}" r="7"/><g id="pick" hidden><line class="cross" y1="${top - 4}" y2="${bottom}"/><circle class="dot" r="7"/></g>`;
  svg.setAttribute('aria-label', `Weight over time: ${n} weigh-in${n > 1 ? 's' : ''}, from ${show1(first.v)} to ${show1(last.v)} ${S.wunit}. Use the arrow keys to step through.`);
  svg.classList.toggle('draw', !!animate);
  $('wList').innerHTML = pts.map(p => `<div><span>${label(p.day)}</span><b>${show1(p.v)} ${S.wunit}</b><button data-w="${p.day}" aria-label="Remove ${shortDate(p.day)}">Remove</button></div>`).reverse().join('');
}
function hideTip() { picked = -1; $('tip').hidden = true; $('pick')?.setAttribute('hidden', ''); }
function showTip(i) {
  const p = pts[i], t = $('tip'), k = $('pick'); if (!p) return;
  picked = i; k.removeAttribute('hidden');
  k.children[0].setAttribute('x1', p.x); k.children[0].setAttribute('x2', p.x); k.children[1].setAttribute('cx', p.x); k.children[1].setAttribute('cy', p.y);
  t.children[0].textContent = `${show1(p.v)} ${S.wunit}`; t.children[1].textContent = shortDate(p.day); t.hidden = false;
  t.style.transform = `translate(${Math.min(Math.max(p.x - t.offsetWidth / 2, 0), $('plot').clientWidth - t.offsetWidth)}px,${p.y < 62 ? p.y + 24 : -14}px)`;
}
function stats() {
  let best = 0, run = 0, n = 0, streak = 0, i = cur();
  for (let k = 0; k < LEN; k++) { if (full(log(k))) { n++; best = Math.max(best, ++run); } else run = 0; }
  if (i === todayIdx() && !full(log(i))) i--;          // an unfinished today doesn't break the streak
  while (i >= 0 && full(log(i))) { streak++; i--; }
  return {full: n, best, streak: todayIdx() < 0 ? 0 : streak};
}
function drawProgress() {
  const s = stats(), ti = todayIdx(), days = Math.min(Math.max(ti + 1, 0), LEN);
  $('figs').innerHTML = [[s.full, 'full days'], [s.streak, 'in a row now'], [s.best, 'best run']].map(([n, t]) => `<div><b>${n}</b><small>${t}</small></div>`).join('');
  $('grid').innerHTML = Array.from({length: LEN}, (_, i) => { const n = count(log(i));
    return `<button data-i="${i}" ${i > ti ? 'disabled' : ''} class="${n === 4 ? 'done' : ''} ${i === ti ? 'now' : ''}" style="--f:${n * 25}%" aria-label="Day ${i + 1}, ${i > ti ? 'still to come' : n + ' of 4 done'}">${i + 1}</button>`; }).join('');
  $('bars').innerHTML = [['move', 'Workout'], ['food', 'Eat well'], ['water', 'Water'], ['read', 'Read']].map(([h, t]) => {
    let n = 0; for (let i = 0; i < days; i++) n += did(log(i), h);
    return `<div><p>${t}<span>${n} of ${days} days</span></p><i style="--w:${days ? n / days * 100 : 0}%"></i></div>`; }).join('');
  drawShelf();
  drawWeight(true);
}
function drawPictures() {
  const all = r => Object.keys(r.days).map(Number).sort((a, b) => a - b).flatMap(k => r.days[k].photos.map(id => {
    const i = k - r.start; return shot(id, i >= 0 && i < LEN ? 'Day ' + (i + 1) : label(k)); }));
  const mine = all(S.round), old = S.past.flatMap(all);
  $('addWrap').hidden = todayIdx() < 0;
  $('gallery').innerHTML = (mine.length > 1 ? `<div class="two">${mine[0]}${mine.at(-1)}</div>` : '') +
    (mine.length > 2 || mine.length === 1 ? `<div class="three">${mine.reverse().join('')}</div>` : mine.length ? '' : `<p style="color:var(--quiet)">No pictures yet. Add one today and you'll see your first next to your latest as the days go by.</p>`) +
    (old.length ? `<h2>Earlier rounds</h2><div class="three">${old.reverse().join('')}</div>` : '');
  fill($('gallery'));
}
function drawSettings() {
  $('u-l').setAttribute('aria-pressed', S.unit === 'l'); $('u-oz').setAttribute('aria-pressed', S.unit === 'oz');
  for (const b of $('colors').children) b.setAttribute('aria-pressed', b.dataset.c === S.color);
  $('u-lb').setAttribute('aria-pressed', S.wunit === 'lb'); $('u-kg').setAttribute('aria-pressed', S.wunit === 'kg');
  $('moveDate').value = iso(S.round.start); $('moveDate').max = iso(today + 60);
  $('backupSet').hidden = framed;
}
function paint() {
  document.documentElement.dataset.color = S.color;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.documentElement).backgroundColor;
}
function render() {
  paint();
  const intro = !S.round;
  $('intro').hidden = !intro; $('bar').hidden = intro;
  for (const [v] of TABS) $(v).hidden = intro || v !== view;
  document.querySelectorAll('#bar button').forEach(b => b.dataset.v === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (intro) {
    if (!$('startDate').value) $('startDate').value = iso(today);
    $('startDate').max = iso(today + 60);
    $('bringBack').hidden = !S.past.length; $('introRestore').hidden = framed;
    $('install').hidden = framed || standalone || !/iPhone|iPad|iPod/.test(navigator.userAgent);
  } else ({today: drawToday, progress: drawProgress, pictures: drawPictures, settings: drawSettings})[view]();
}
function go(v) { $('toast').classList.remove('show'); view = v; render(); scrollTo(0, 0); }

let toastT;
function toast(t) { $('toast').textContent = t; $('toast').classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), 4500); }
/* The first tap asks, the second does it. */
function sure(id, ask, fn) {
  const b = $(id), was = b.textContent; let t;
  const off = () => { clearTimeout(t); t = 0; b.textContent = was; };
  b.onclick = () => { if (t) { off(); fn(); } else { b.textContent = ask; t = setTimeout(off, 4000); } };
}
const tap = (id, fn) => $(id).onclick = () => { fn(); render(); };

/* ---------- taps ---------- */
$('bar').onclick = e => { const b = e.target.closest('button'); if (b) { if (b.dataset.v === 'today' && view === 'today') sel = cur(); go(b.dataset.v); } };
tap('prev', () => sel--); tap('next', () => sel++); tap('nudge', () => sel--);
tap('h-move', () => edit(d => d.move = d.move ? 0 : 1));
tap('h-food', () => edit(d => d.food = d.food ? 0 : 1));
tap('h-read', () => edit(d => d.read = d.read ? 0 : 1));
tap('h-water', () => edit(d => { if (did(d, 'water')) d.water = d.before; else { d.before = d.water; d.water = GOAL_ML; } d.met = 0; }));
const pour = ml => edit(d => { d.water = Math.min(Math.max(d.water + ml, 0), 1e4); if (d.water < OLD_ML) d.met = 0; d.before = did(d, 'water') ? Math.min(d.before, DONE_ML - 1) : d.water; });
tap('w0', () => pour(-UNIT[S.unit].step[0])); tap('w1', () => pour(UNIT[S.unit].step[0])); tap('w2', () => pour(UNIT[S.unit].step[1]));
tap('rest', () => {
  if (log(sel).move === 2) return edit(d => d.move = 0);
  const a = Math.floor(sel / 7) * 7;
  for (let i = a; i < Math.min(a + 7, LEN); i++) if (i !== sel && log(i).move === 2) return toast(`You took this week's recovery on day ${i + 1}. You get one in every 7 days.`);
  edit(d => d.move = 2);
});
tap('u-lb', () => { S.wunit = 'lb'; save(); }); tap('u-kg', () => { S.wunit = 'kg'; save(); });
$('weigh').oninput = () => {                           // saved as soon as it's a believable weight
  const g = parseWeight($('weigh').value), day = +$('weigh').dataset.day;
  if (g && day <= today) { S.weights[day] = g; save(); weighHint(); }
};
$('weigh').onchange = () => {
  const day = +$('weigh').dataset.day, t = $('weigh').value;
  if (!t.trim()) { delete S.weights[day]; save(); }
  else if (!parseWeight(t)) toast("That doesn't look like a weight. Try something like " + (S.wunit === 'kg' ? '72.5' : '160.5') + '.');
  const g = S.weights[S.round.start + sel]; $('weigh').value = g ? show1(inUnit(g)) : '';
  drawWeigh();
};
$('weigh').onkeydown = e => { if (e.key === 'Enter') $('weigh').blur(); };
const nearest = e => { const x = e.clientX - $('chart').getBoundingClientRect().left; let b = 0; pts.forEach((p, i) => { if (Math.abs(p.x - x) < Math.abs(pts[b].x - x)) b = i; }); showTip(b); };
$('chart').onpointerdown = $('chart').onpointermove = nearest;
$('chart').onpointerleave = $('chart').onpointercancel = $('chart').onblur = hideTip;
$('chart').onkeydown = e => {
  const d = {ArrowLeft: -1, ArrowRight: 1}[e.key]; if (!d || !pts.length) return;
  e.preventDefault(); showTip(picked < 0 ? pts.length - 1 : Math.min(Math.max(picked + d, 0), pts.length - 1));
};
$('wList').onclick = e => {                            // first tap asks, second removes
  const b = e.target.closest('[data-w]'); if (!b) return;
  if (b.textContent === 'Remove') { b.textContent = 'Tap again'; setTimeout(() => { b.textContent = 'Remove'; }, 4000); return; }
  delete S.weights[b.dataset.w]; save(); drawWeight();
};
$('book').oninput = () => {
  const t = $('book').value;
  S.book = t.trim() ? {title: t, from: S.book?.from ?? today, to: 0} : null;
  $('bookDone').hidden = !S.book;
  save();
};
$('book').onkeydown = e => { if (e.key === 'Enter') $('book').blur(); };
$('bookDone').onclick = () => {
  const title = S.book.title.trim();
  S.books.push({title, from: S.book.from, to: today}); S.book = null; save(); render();
  toast(`Finished “${title}”. It's in your list under Progress.`);
};
$('books').onclick = e => {
  const b = e.target.closest('[data-book]'); if (!b || S.book) return;
  const [k] = S.books.splice(+b.dataset.book, 1); S.book = {...k, to: 0}; save(); render();
};
$('note').oninput = () => edit(d => d.note = $('note').value);
$('addA').onchange = e => addPics(e.target, sel); $('addB').onchange = e => addPics(e.target, cur());
$('grid').onclick = e => { const b = e.target.closest('button'); if (b) { sel = +b.dataset.i; go('today'); } };
tap('u-l', () => { S.unit = 'l'; save(); }); tap('u-oz', () => { S.unit = 'oz'; save(); });

$('colors').onclick = e => { const b = e.target.closest('button'); if (b) { S.color = b.dataset.c; save(); render(); } };

function start(n) { S.round = {start: n, days: {}}; sel = cur(); save(); navigator.storage?.persist?.().catch(() => {}); go('today'); }
$('begin').onclick = () => { const n = fromIso($('startDate').value) ?? today; start(Math.min(n, today + 60)); };
$('startNow').onclick = () => { S.round.start = today; sel = 0; save(); go('today'); };
$('bringBack').onclick = () => { S.round = S.past.pop(); sel = cur(); save(); go('today'); };
$('moveDate').onchange = () => { const n = fromIso($('moveDate').value); if (n !== null) { S.round.start = Math.min(n, today + 60); sel = cur(); save(); } render(); };
sure('reset', 'Tap again to start over', () => { S.past.push(S.round); S.round = null; $('startDate').value = iso(today); save(); go('today'); });

let open = null;
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-pic]'); if (!b) return;
  open = b.dataset.pic; text('vTitle', b.dataset.t); $('vImg').removeAttribute('src'); $('vImg').alt = 'Picture from ' + b.dataset.t.toLowerCase();
  $('viewer').showModal();
  try { const id = open, u = await picUrl(id, 'big'); if (open === id && u) $('vImg').src = u; } catch { toast("That picture couldn't be opened."); }
});
$('vClose').onclick = () => $('viewer').close();
$('viewer').onclose = () => { open = null; };
sure('vDelete', 'Delete?', async () => {
  const id = open; $('viewer').close();
  for (const r of [S.round, ...S.past]) for (const d of Object.values(r?.days || {})) d.photos = d.photos.filter(p => p !== id);
  const ok = save();
  render();
  if (ok) { drop(id); try { await tx('readwrite', s => s.delete(id)); } catch {} }
});

/* ---------- backup ---------- */
const b64 = buf => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = no; r.readAsDataURL(new Blob([buf])); });
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
let ready = null;
$('backup').onclick = async () => {
  const b = $('backup');
  if (ready) {                                         // a fresh tap, which the share sheet needs
    const f = ready; ready = null; b.textContent = 'Make a backup';
    try {
      if (navigator.canShare?.({files: [f]})) await navigator.share({files: [f]});
      else { const a = document.createElement('a'), u = URL.createObjectURL(f); a.href = u; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 6e4); }
    } catch (e) { if (e.name !== 'AbortError') toast("The backup couldn't be shared."); }
    return;
  }
  b.disabled = true; b.textContent = 'Getting it ready…';
  try {
    const pics = {};
    for (const r of [S.round, ...S.past]) for (const d of Object.values(r?.days || {})) for (const id of d.photos) {
      const p = await tx('readonly', s => s.get(id)); if (p) pics[id] = {big: await b64(p.big), small: await b64(p.small)};
    }
    ready = new File([JSON.stringify({app: 'soft75', data: S, pics})], `75-soft-${iso(today)}.json`, {type: 'application/json'});
    b.textContent = 'Save backup file';
  } catch { toast("The backup couldn't be made."); b.textContent = 'Make a backup'; }
  b.disabled = false;
};
async function restore(input) {
  const f = input.files[0]; input.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()); if (j.app !== 'soft75' || !j.data) throw 0;
    const next = clean(j.data);
    for (const [id, p] of Object.entries(j.pics || {})) if (isId(id)) { const pic = {big: unb64(p.big), small: unb64(p.small)}; await tx('readwrite', s => s.put(pic, id)); }
    if (S.round) next.past.push(S.round);              // what was here is kept as an earlier round
    const same = b => next.books.some(x => x.title === b.title && x.from === b.from && x.to === b.to);
    next.books.push(...S.books.filter(b => !same(b))); next.book ||= S.book;
    next.weights = {...S.weights, ...next.weights};
    const before = S; S = next;
    if (!save()) { S = before; return; }
    sel = cur(); go('today'); toast('Your backup is back.');
  } catch { toast("That file isn't a 75 Soft backup."); }
}
$('restoreA').onchange = $('restoreB').onchange = e => restore(e.target);

/* ---------- midnight, and coming back to the app ---------- */
function tick() { const n = now(); if (n !== today) { today = n; sel = cur(); if (S.round) render(); } }
setInterval(tick, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
addEventListener('pageshow', tick);
addEventListener('storage', e => { if (e.key === KEY && e.newValue) { load(); sel = Math.min(sel, cur()); render(); } });

render();
addEventListener('resize', () => { if (view === 'progress' && S.round) drawWeight(); });
checkMirror();
if (!framed && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
