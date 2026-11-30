// Local, lossless orientation fix for Panasonic DMC-FZ300 photos.
//   node local.js scan  ["<map>"]        -> logs\local-scan.csv (overview, nothing changed)
//   node local.js fix   ["<map>"]        -> fixes only the known 'auto' pattern, in place
//   node local.js sheet "<map>"          -> contact sheet + logs\review\<map>.csv for the 'review' files
//   node local.js apply "<map>"          -> applies the confirmed decisions from logs\review\<map>.csv
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { cfg, run, exif, folders, readFolder, classify, appendCsv, readCsv, csvLine } from './lib.js';

const [cmd, folderArg] = process.argv.slice(2);
const scanCsv = path.join(cfg.logDir, 'local-scan.csv');
const fixCsv = path.join(cfg.logDir, 'local-fix.csv');
const reviewDir = path.join(cfg.logDir, 'review');
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

// --- lossless rotate of one file, in place --------------------------------
async function rotateFile(file, angle) {
  const tmp = path.join(cfg.workDir, 'rot.jpg');
  const back = path.join(cfg.workDir, 'back.jpg');
  const th = path.join(cfg.workDir, 'thumb.jpg');
  const thr = path.join(cfg.workDir, 'thumb-rot.jpg');
  for (const f of [tmp, back, th, thr]) fs.rmSync(f, { force: true });

  const st = fs.statSync(file);
  run(cfg.jpegtran, ['-perfect', '-copy', 'all', '-rotate', String(angle), '-outfile', tmp, file]);

  // verify: rotating back must give exactly the same decoded pixels
  run(cfg.jpegtran, ['-perfect', '-copy', 'none', '-rotate', String((360 - angle) % 360), '-outfile', back, tmp]);
  const [a, b] = await Promise.all([file, back].map(f => sharp(f, { autoOrient: false }).raw().toBuffer({ resolveWithObject: true })));
  let ndiff = a.data.length === b.data.length ? 0 : -1;
  if (ndiff === 0) for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) ndiff++;
  if (ndiff !== 0) throw new Error(`roundtrip verschil ${ndiff} bytes`);
  const meta = await sharp(tmp, { autoOrient: false }).metadata();

  // embedded EXIF thumbnail (IFD1) rotates along
  const args = ['-overwrite_original', '-n',
    '-IFD0:Orientation=1', '-Panasonic:Rotation=1',
    `-ExifIFD:ExifImageWidth=${meta.width}`, `-ExifIFD:ExifImageHeight=${meta.height}`,
    // jpegtran drops the MPF large preview stored after EOI; remove the now dangling MPF index
    '-MPF:all='];
  const thumb = exif(['-b', '-ThumbnailImage', tmp]);
  if (thumb.length > 0) {
    fs.writeFileSync(th, thumb);
    run(cfg.jpegtran, ['-copy', 'none', '-rotate', String(angle), '-outfile', thr, th]);
    args.push(`-ThumbnailImage<=${thr}`, '-IFD1:Orientation=1');
  }
  exif([...args, tmp]);

  fs.utimesSync(tmp, st.atime, st.mtime);
  fs.copyFileSync(tmp, file); // overwrite in place (keeps file identity/ACL)
  fs.utimesSync(file, st.atime, st.mtime);
  return `${meta.width}x${meta.height} roundtrip=0`;
}

// pixels already upright, only the rotation tags are stale: reset them (no pixel change), keep the file date
function fixTags(file) {
  const st = fs.statSync(file);
  exif(['-overwrite_original', '-n', '-IFD0:Orientation=1', '-Panasonic:Rotation=1', file]);
  fs.utimesSync(file, st.atime, st.mtime);
  return 'alleen tags';
}

const FIXHDR =['time', 'path', 'angle', 'status', 'detail'];
async function fixList(items) {
  let ok = 0, err = 0;
  for (const { path: p, angle } of items) {
    try {
      const d = await rotateFile(p, angle);
      appendCsv(fixCsv, FIXHDR, [now(), p, angle, 'ok', d]); ok++;
      console.log(`ok    ${angle}°  ${p}`);
    } catch (e) {
      appendCsv(fixCsv, FIXHDR, [now(), p, angle, 'error', e.message.split('\n')[0]]); err++;
      console.log(`FOUT  ${p}: ${e.message.split('\n')[0]}`);
    }
  }
  return { ok, err };
}

// --- commands ---------------------------------------------------------------
if (cmd === 'scan') {
  const list = folders(folderArg);
  fs.writeFileSync(scanCsv, csvLine(['folder', 'file', 'action', 'angle', 'reason', 'orientation', 'w', 'h', 'software', 'panRotation', 'date', 'mpf', 'path']));
  const tot = { ok: 0, auto: 0, review: 0 };
  for (const f of list) {
    const rows = readFolder(f);
    const c = { ok: 0, auto: 0, review: 0 };
    for (const m of rows) {
      const k = classify(m); c[k.action]++; tot[k.action]++;
      fs.appendFileSync(scanCsv, csvLine([m.folder, m.file, k.action, k.angle, k.reason, m.orientation, m.w, m.h, m.software, m.panRotation, m.date, m.mpf, m.path]));
    }
    if (rows.length) console.log(`${f.padEnd(45)} ok=${c.ok} auto=${c.auto} review=${c.review}`);
  }
  console.log(`Totaal: ok=${tot.ok} auto=${tot.auto} review=${tot.review}  -> ${scanCsv}`);
}

else if (cmd === 'fix') {
  // metadata is re-read, so a re-run only picks up files that still match the pattern
  for (const f of folders(folderArg)) {
    const items = readFolder(f).map(m => ({ ...m, ...classify(m) })).filter(m => m.action === 'auto');
    if (!items.length) continue;
    console.log(`== ${f}: ${items.length} bestanden`);
    const r = await fixList(items);
    console.log(`== ${f}: ok=${r.ok} fout=${r.err}`);
  }
}

else if (cmd === 'sheet') {
  if (!folderArg) throw new Error('Geef een map op');
  const items = readFolder(folderArg).map(m => ({ ...m, ...classify(m) })).filter(m => m.action === 'review');
  if (!items.length) { console.log('Geen review-kandidaten in deze map.'); process.exit(0); }
  fs.mkdirSync(reviewDir, { recursive: true });
  const csvFile = path.join(reviewDir, `${folderArg}.csv`);
  if (!fs.existsSync(csvFile)) {
    fs.writeFileSync(csvFile, csvLine(['file', 'reason', 'proposed', 'decision', 'path']));
    for (const m of items) fs.appendFileSync(csvFile, csvLine([m.file, m.reason, m.angle, '', m.path]));
  }
  // contact sheet: left = raw pixels as stored, right = after proposed rotation
  const W = 240, cols = 4, cellW = 2 * W + 30, cellH = W + 40;
  const tiles = [];
  for (let i = 0; i < items.length; i++) {
    const m = items[i];
    const raw = await sharp(m.path, { autoOrient: false }).resize(W, W, { fit: 'inside' }).toBuffer();
    const rot = await sharp(raw).rotate(m.angle).toBuffer();
    const x = (i % cols) * cellW, y = Math.floor(i / cols) * cellH;
    const label = `<svg width="${cellW}" height="30"><text x="4" y="20" font-family="Arial" font-size="15">${m.file}  → ${m.angle}° rechtsom</text></svg>`;
    tiles.push({ input: Buffer.from(label), left: x, top: y + W + 5 },
      { input: raw, left: x, top: y }, { input: rot, left: x + W + 10, top: y });
  }
  const out = path.join(reviewDir, `${folderArg}.jpg`);
  await sharp({ create: { width: cols * cellW, height: Math.ceil(items.length / cols) * cellH, channels: 3, background: '#fff' } })
    .composite(tiles).jpeg({ quality: 80 }).toFile(out);
  console.log(`${items.length} kandidaten. Contactsheet: ${out}\nBeslissingen: ${csvFile} (kolom decision: 90/180/270 of 0 = niet draaien)`);
}

else if (cmd === 'apply') {
  if (!folderArg) throw new Error('Geef een map op');
  const csvFile = path.join(reviewDir, `${folderArg}.csv`);
  const rows = readCsv(csvFile).filter(r => ['90', '180', '270'].includes(r.decision.trim()));
  // only files that are still unfixed (Panasonic:Rotation/Orientation unchanged) -> resumable
  const still = new Set(readFolder(folderArg).filter(m => classify(m).action === 'review').map(m => m.path));
  const todo = rows.filter(r => still.has(path.normalize(r.path))).map(r => ({ path: path.normalize(r.path), angle: Number(r.decision) }));
  console.log(`${todo.length} van ${rows.length} bevestigde bestanden nog te doen`);
  const r = await fixList(todo);
  console.log(`ok=${r.ok} fout=${r.err}`);
}

else if (cmd === 'rotate-one') { // node local.js rotate-one <file> <angle>  (for testing on a copy)
  console.log(await rotateFile(path.resolve(folderArg), Number(process.argv[4])));
}

else if (cmd === 'apply-list') { // node local.js apply-list <file>   lines "path<TAB>angle"; skips paths already done this way
  const done = new Set(readCsv(fixCsv).filter(r => r.status === 'ok' && /\(lijst\)$/.test(r.detail)).map(r => r.path));
  const items = fs.readFileSync(folderArg, 'utf8').split(/\r?\n/).filter(Boolean).map(l => l.split('\t'))
    .map(([p, a]) => ({ path: p, angle: Number(a) })).filter(i => !done.has(i.path));
  let ok = 0, err = 0;
  for (const { path: p, angle } of items) {
    try { const d = angle === 0 ? fixTags(p) : await rotateFile(p, angle); appendCsv(fixCsv, FIXHDR, [now(), p, angle, 'ok', `${d} (lijst)`]); ok++; console.log(`ok    ${angle}°  ${p}`); }
    catch (e) { appendCsv(fixCsv, FIXHDR, [now(), p, angle, 'error', e.message.split('\n')[0]]); err++; console.log(`FOUT  ${p}: ${e.message.split('\n')[0]}`); }
  }
  console.log({ ok, err, overgeslagen: done.size });
}

else console.log('Gebruik: node local.js scan|fix|sheet|apply ["<map>"] | apply-list <bestand>');
