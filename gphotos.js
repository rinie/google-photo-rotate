// Makes Google Photos match the (correct) local FZ300 files, by browsing the timeline.
//   node gphotos.js "<map>" [--dry]     one folder
//   node gphotos.js --all [--dry]       all folders
//   node gphotos.js --list <file> [--dry] folders listed in a text file (one per line)
// --dry: determine how many Shift+R presses are needed, but do not press.
// Shift+R in Google Photos = rotate 90 degrees counter-clockwise.
// Log: logs\gphotos-log.csv  (re-run skips files with status ok/already)
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { cfg, folders, readFolder, appendCsv, readCsv } from './lib.js';

const g = cfg.gphotos;
const args = process.argv.slice(2);
const dry = args.includes('--dry');
const all = args.includes('--all');
const li = args.indexOf('--list');                       // --list <file>: one folder name per line
const listFile = li >= 0 ? args[li + 1] : null;
const folderArg = args.find((a, i) => !a.startsWith('--') && (li < 0 || i !== li + 1));
if (!all && !folderArg && !listFile) { console.log('Gebruik: node gphotos.js "<map>" | --list <bestand> | --all  [--dry]'); process.exit(1); }

const logFile = path.join(cfg.logDir, 'gphotos-log.csv');
const HDR = ['time', 'folder', 'file', 'status', 'presses', 'diff', 'margin', 'candidates', 'href', 'note'];
const done = new Set(readCsv(logFile).filter(r => ['ok', 'already'].includes(r.status)).map(r => `${r.folder}|${r.file}`));
const log = (folder, file, status, o = {}) => {
  appendCsv(logFile, HDR, [new Date().toISOString().replace('T', ' ').slice(0, 19), folder, file, status,
    o.presses ?? '', o.diff ?? '', o.margin ?? '', o.candidates ?? '', o.href ?? '', o.note ?? '']);
  console.log(`${status.padEnd(13)} ${folder} / ${file} ${o.presses != null ? `(${o.presses}x)` : ''} ${o.diff ?? ''} ${o.note ?? ''}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- image fingerprint ------------------------------------------------------
// 16x16 grayscale; `cw` = extra clockwise rotation in degrees
const tiny = (input, cw = 0) => sharp(input, { autoOrient: true }).rotate(cw).resize(16, 16, { fit: 'fill' }).grayscale().raw().toBuffer();
const diff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / a.length; };
// n = Shift+R presses (0-3) that make the Google image match ref; margin = gap to the next best rotation
async function presses(ref, buf) {
  const ds = [];
  for (let n = 0; n < 4; n++) ds.push(diff(ref, await tiny(buf, (360 - 90 * n) % 360)));
  const n = ds.indexOf(Math.min(...ds));
  const others = ds.filter((_, i) => i !== n);
  return { n, d: ds[n], margin: Math.min(...others) - ds[n] };
}

// --- dates in search-result labels (nl + en) --------------------------------
const MONTHS = { jan: 1, feb: 2, mrt: 3, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, dec: 12 };
// "Foto - Liggend - 19 sep 2026, 10:43:47" -> epoch seconds (local wall clock, as UTC) or null
function labelTime(label) {
  const s = (label || '').toLowerCase();
  let y, mo, d;
  let m = s.match(/(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})/);          // 19 sep 2026
  if (m && MONTHS[m[2]]) [d, mo, y] = [m[1], MONTHS[m[2]], m[3]];
  else if ((m = s.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/)) && MONTHS[m[1]]) [mo, d, y] = [MONTHS[m[1]], m[2], m[3]];
  else return null;
  const t = s.match(/(\d{1,2}):(\d{2}):(\d{2})\s*(am|pm)?/);
  if (!t) return null;
  let hh = Number(t[1]); if (t[4] === 'pm' && hh < 12) hh += 12; if (t[4] === 'am' && hh === 12) hh = 0;
  return Date.UTC(y, mo - 1, d, hh, t[2], t[3]) / 1000;
}
// EXIF "2026:09:19 10:43:47" -> epoch seconds (same convention)
const exifTime = s => { const m = (s || '').match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/); return m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) / 1000 : null; };

// --- Google Photos ------------------------------------------------------------
// open a photo by its stable URL (the /search/<token>/photo/<id> form stops working once the token expires)
const photoUrl = href => 'https://photos.google.com/photo/' + href.split('/photo/')[1].split(/[?#/]/)[0];

// the photo viewer shows the photo in a visible <img> on *.usercontent.google.com / googleusercontent.com;
// a second, hidden <img> holds the preloaded neighbour
async function currentImage(page) {
  const pick = () => {
    const imgs = [...document.querySelectorAll('img')]
      .filter(i => /usercontent\.google\.com|googleusercontent\.com/.test(i.src) && i.complete && i.naturalWidth > 0)
      .filter(i => getComputedStyle(i).visibility === 'visible' && i.offsetParent !== null)
      .map(i => { const r = i.getBoundingClientRect(); return { src: i.src, a: r.width * r.height }; })
      .filter(i => i.a > 200 * 200)
      .sort((x, y) => y.a - x.a);
    return imgs[0]?.src ?? null;
  };
  let src = null;
  for (let i = 0; i < 20 && !src; i++) { src = await page.evaluate(pick); if (!src) await sleep(500); }
  if (!src) return null;
  // "...=w930-h697-s-no-gm?authuser=0" -> "...=w256-h256-no?authuser=0"
  const small = src.replace(/=[^/?=]*(\?|$)/, '=w256-h256-no$1');
  const res = await page.request.get(small);
  return res.ok() ? Buffer.from(await res.body()) : null;
}

async function waitForLogin(page) {
  await page.goto('https://photos.google.com/');
  const loggedIn = () => /^https:\/\/photos\.google\.com\/(?!about)/.test(page.url()) || page.url() === 'https://photos.google.com/';
  if (loggedIn()) return;
  console.log('Log in in het Chrome-venster; het script gaat vanzelf verder...');
  for (let i = 0; i < 600 && !loggedIn(); i++) await sleep(2000);
  if (!loggedIn()) throw new Error('Niet ingelogd binnen 20 minuten');
}
// --- browse mode ------------------------------------------------------------------
// Per folder: one entry photo (known link from the log, else ONE file-name search), then step through
// the timeline with the arrow keys (ArrowLeft = newer, ArrowRight = older) and match on the file name
// shown in the info panel plus the capture time in the page labels.

const loggedOut = () => !page.url().startsWith('https://photos.google.com');

async function infoName() {
  return page.evaluate(() => {
    const l = [...document.querySelectorAll('[aria-label^="Bestandsnaam:"], [aria-label^="Filename:"]')]
      .find(e => e.offsetParent !== null);
    return l ? l.getAttribute('aria-label').replace(/^[^:]+:\s*/, '').trim() : null;
  });
}
async function pageTimes() {
  const ls = await page.evaluate(() => [...document.querySelectorAll('[aria-label]')]
    .filter(e => e.offsetParent !== null).map(e => e.getAttribute('aria-label')));
  return ls.map(labelTime).filter(t => t != null);
}
// capture time from the info panel ("Fotodatum: 3 aug 2020" + "Tijdsduur: ma, 11:43"): minute precision
async function panelMinute() {
  const ls = await page.evaluate(() => [...document.querySelectorAll('[aria-label]')]
    .filter(e => e.offsetParent !== null).map(e => e.getAttribute('aria-label')));
  const date = ls.find(l => /^(Fotodatum|Date taken|Date):/i.test(l));
  const time = ls.find(l => /^(Tijdsduur|Time):/i.test(l))?.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (!date || !time) return null;
  // photos of the current year are shown without the year ("Fotodatum: 9 mei")
  let d = date.replace(/^[^:]+:/, '').trim();
  if (!/\d{4}/.test(d)) d += ` ${new Date().getFullYear()}`;
  const t = labelTime(`${d} ${time[1]}:${time[2]}:00 ${time[3] || ''}`);
  return t == null ? null : t / 60;
}
async function panelCamera() {
  return page.evaluate(() => [...document.querySelectorAll('[aria-label]')].filter(e => e.offsetParent !== null)
    .map(e => e.getAttribute('aria-label')).find(l => /^(Cameranaam|Camera):/i.test(l)) || '');
}
// Google may show a time shifted by whole hours (time zone correction, e.g. 16:22 shown for EXIF 17:22).
// Returns the shift in whole hours when diff (seconds) is k*3600 +- tol for |k| <= 14, else null.
function hourShift(diff, tol) {
  const k = Math.round(diff / 3600);
  return Math.abs(k) <= 14 && Math.abs(diff - k * 3600) <= tol ? k : null;
}
// same file name already established: the time must match, allowing a whole-hour shift; returns the shift (hours) or null
async function timeMatches(m) {
  const want = exifTime(m.date);
  for (const t of await pageTimes()) { const k = hourShift(t - want, 2); if (k != null) return k; }
  const pm = await panelMinute();
  return pm == null ? null : hourShift((pm - Math.floor(want / 60)) * 60, 60);
}
// make sure the info panel (with the file name) is open
async function ensureInfo() {
  for (let i = 0; i < 2; i++) {
    for (let k = 0; k < 10; k++) { if (await infoName()) return true; await sleep(300); }
    await page.keyboard.press('i'); await sleep(1500);
  }
  return !!(await infoName());
}
// step one photo; returns false at the end of the timeline
// (after a reload the viewer may not have keyboard focus: refocus / reopen and retry before giving up)
async function step(key) {
  const before = page.url();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt === 1) { await page.bringToFront(); await page.evaluate(() => { document.activeElement?.blur?.(); window.focus(); }); await sleep(500); }
    if (attempt === 2) { await page.goto(before); await sleep(g.waitAfterOpenMs); await ensureInfo(); }
    await page.keyboard.press(key);
    for (let k = 0; k < 30; k++) { await sleep(300); if (page.url() !== before) break; }
    if (page.url() !== before) { await sleep(g.waitAfterStepMs); return true; }
  }
  console.log(`  ${key} reageert niet meer bij ${before}`);
  return false;
}

// one search for the first open file of the folder; returns { url } (stable photo URL) or { err }
// any photo of the folder is a fine entry point (we walk both ways), so accept a hit on any of their times
// file names repeat per day in some trips ("Wales 001"): if the name search finds nothing usable,
// try once more with the capture date of the file ("14 september 2024")
const NL_MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
async function searchEntry(m, items) {
  const r = await searchOnce(path.parse(m.file).name, items);
  if (r.url || r.err === 'timeout') return r;
  const [y, mo, d] = String(m.date).split(/[: ]/);
  const r2 = await searchOnce(`${Number(d)} ${NL_MONTHS[Number(mo) - 1]} ${y}`, items);
  return r2.url ? r2 : { err: `${r.err}/${r2.err}` };
}
async function searchOnce(query, items) {
  const wants = items.map(x => exifTime(x.date));
  const links = page.locator('a[href*="/photo/"]');
  await sleep(g.pauseBetweenSearchesMs);
  await page.goto(g.searchUrl + encodeURIComponent(query));
  let r = 'timeout';
  for (let t = 0; t < g.waitAfterSearchMs && r === 'timeout'; t += 500) {
    await sleep(500);
    if (await links.count()) r = 'links';
    else if (/Geen resultaten|No results/.test(await page.evaluate(() => document.body.innerText))) r = 'none';
  }
  if (r !== 'links') return { err: r };
  await sleep(1500);
  for (let s = 0; s < 6; s++) {
    const found = await links.evaluateAll(as => as.map(a => ({ href: a.href, label: a.getAttribute('aria-label') || '' })));
    const hit = found.find(c => { const t = labelTime(c.label); return t != null && wants.some(w => hourShift(t - w, 2) != null); });
    if (hit) return { url: photoUrl(hit.href) };
    await page.mouse.move(600, 500); await page.mouse.wheel(0, 4000); await sleep(1500);
  }
  return { err: 'notime' };
}

async function processPhoto(folder, m, url) {
  const ref = await tiny(m.path);
  const buf = await currentImage(page);
  if (!buf) { log(folder, m.file, 'noimage', { href: url }); return 'noimage'; }
  const p = await presses(ref, buf);
  const o = { href: url, diff: p.d.toFixed(1), margin: p.margin.toFixed(1), presses: p.n };
  if (p.d > g.maxDiff || p.margin < g.minMargin) { log(folder, m.file, 'nomatch', o); return 'nomatch'; }
  if (p.n === 0) { log(folder, m.file, 'already', o); return 'already'; }
  // Untouched camera original without any rotation hint, but Google shows it differently: most likely
  // rotated by hand in Google (camera pointed up/down). Do not touch Google; propose fixing the local file:
  // local rotated clockwise by 90*n degrees equals what Google shows.
  const untouched = /^Ver\./.test(m.software) && Number(m.orientation || 1) === 1 && Number(m.panRotation || 1) === 1;
  if (untouched) { log(folder, m.file, 'local-differs', { ...o, note: `lokaal ${90 * p.n}° rechtsom draaien?` }); return 'local-differs'; }
  if (dry) { log(folder, m.file, 'would-rotate', o); return 'would-rotate'; }
  for (let i = 0; i < p.n; i++) { await page.keyboard.press('Shift+R'); await sleep(g.waitAfterRotateMs); }
  await page.reload(); await sleep(g.waitAfterOpenMs + 1000);
  const after = await currentImage(page);
  const chk = after ? await presses(ref, after) : null;
  const status = chk?.n === 0 ? 'ok' : 'verify-failed';
  log(folder, m.file, status, { ...o, diff: chk?.d?.toFixed(1), note: `na draaien: ${chk ? chk.n + 'x nodig' : 'geen beeld'}` });
  await ensureInfo();
  return status;
}

// attach to the Chrome started by start-chrome.cmd (stays open and logged in between runs)
let browser;
try { browser = await chromium.connectOverCDP(g.cdpUrl); }
catch { console.log('Chrome niet gevonden op ' + g.cdpUrl + ' - start eerst start-chrome.cmd'); process.exit(1); }
const page = await browser.contexts()[0].newPage(); // used by the helper functions above (called only after this line)
await page.setViewportSize({ width: 1400, height: 900 });
await waitForLogin(page);

const list = listFile
  ? fs.readFileSync(listFile, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean).flatMap(f => folders(f))
  : all ? folders() : folders(folderArg);
const tally = {};
const count = s => { tally[s] = (tally[s] || 0) + 1; };
const knownLinks = readCsv(logFile).filter(r => r.href);

outer: for (const folder of list) {
  const items = readFolder(folder).filter(m => exifTime(m.date) != null);
  const byName = new Map(items.map(m => [m.file.toLowerCase(), m]));
  const todo = new Set(items.filter(m => !done.has(`${folder}|${m.file}`)).map(m => m.file.toLowerCase()));
  if (!todo.size) continue;
  console.log(`== ${folder}: ${todo.size} van ${items.length} te controleren`);

  let entry = knownLinks.filter(r => r.folder === folder).map(r => r.href).pop();
  if (!entry) {
    const first = items.find(m => todo.has(m.file.toLowerCase()));
    const r = await searchEntry(first, items);
    if (loggedOut()) { console.log('Uitgelogd door Google; gestopt.'); break outer; }
    if (!r.url) { console.log(`  geen instappunt gevonden (${r.err}); map overgeslagen`); count('noentry'); continue; }
    entry = r.url;
  }

  const mins = items.map(m => exifTime(m.date) / 60);
  const lo = Math.min(...mins) - 120, hi = Math.max(...mins) + 120;   // folder period +- 2 h, in minutes
  let shift = null;                                                   // Google's display shift (minutes), from the first match
  for (const key of ['ArrowLeft', 'ArrowRight']) {        // newer, then older
    await page.goto(entry); await sleep(g.waitAfterOpenMs);
    if (loggedOut()) { console.log('Uitgelogd door Google; gestopt.'); break outer; }
    if (!(await ensureInfo())) { console.log('  infopaneel niet gevonden'); break; }
    let misses = 0, first = true;
    while (todo.size && misses < g.maxMisses) {
      if (!first && !(await step(key))) break;
      first = false;
      if (loggedOut()) { console.log('Uitgelogd door Google; gestopt.'); break outer; }
      const name = (await infoName())?.toLowerCase();
      const m = name && byName.get(name);
      // the same file name may exist on other days: the capture time must match too (whole-hour shift allowed;
      // the first match fixes the folder's shift, which moves the folder's period along)
      const k = m ? await timeMatches(m) : null;
      const pm = await panelMinute();
      const fz = (await panelCamera()).includes(cfg.model);
      if (process.env.DEBUG) console.log('   ', key, name, pm && new Date(pm * 60000).toISOString().slice(0, 16), fz, k, misses);
      if (k == null) {
        // other folders, other cameras and other days sit in between: keep walking while inside the folder's
        // period (folders can span weeks); stop at an FZ300 photo outside it; other photos count as misses
        const p = pm == null ? null : pm - (shift ?? 0);
        const inside = p != null && p >= lo && p <= hi;
        if (fz && p != null && !inside && shift != null) break;
        if (inside) misses = 0; else misses++;
        continue;
      }
      shift = k * 60; misses = 0;
      if (!todo.has(name)) continue;
      todo.delete(name);
      count(await processPhoto(folder, m, page.url()));
    }
  }
  for (const n of todo) { log(folder, byName.get(n).file, 'notfound', { note: 'niet tegengekomen bij bladeren' }); count('notfound'); }
}
console.log('Klaar:', tally, '->', logFile);
await page.close(); await browser.close(); // disconnects only; Chrome stays open
