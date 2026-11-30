import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfgFile = path.resolve(here, process.env.PHOTO_ROTATE_CONFIG || 'config.json'); // env override is used by the tests
if (!fs.existsSync(cfgFile)) { console.error('config.json ontbreekt: kopieer config.example.json naar config.json en pas root aan.'); process.exit(1); }
export const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
cfg.logDir = path.resolve(here, cfg.logDir ?? 'logs');
cfg.workDir = path.resolve(here, cfg.workDir ?? 'work');
fs.mkdirSync(cfg.logDir, { recursive: true });
fs.mkdirSync(cfg.workDir, { recursive: true });

export const run = (exe, args) => execFileSync(exe, args, { maxBuffer: 1 << 30, windowsHide: true });
export const exif = args => run(cfg.exiftool, ['-m', '-q', ...args]);

// --- CSV (semicolon separated, quoted when needed) ------------------------
const q = v => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const csvLine = cols => cols.map(q).join(';') + '\n';
export function readCsv(file) {
  if (!fs.existsSync(file)) return [];
  const rows = []; let row = [], cur = '', inq = false;
  const t = fs.readFileSync(file, 'utf8');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inq) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else inq = false; } else cur += c; }
    else if (c === '"') inq = true;
    else if (c === ';') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur.replace(/\r$/, '')); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [head, ...data] = rows;
  return data.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
export function appendCsv(file, header, cols) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, csvLine(header));
  fs.appendFileSync(file, csvLine(cols));
}

// --- folders --------------------------------------------------------------
export function folders(filter) {
  const all = fs.readdirSync(cfg.root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
  if (!filter) return all;
  const hit = all.filter(n => n === filter);
  if (!hit.length) throw new Error(`Map niet gevonden: ${filter}`);
  return hit;
}
// date from folder name "2024-07-14 Holiday" -> "2024-07-14"
export const folderDate = name => (name.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || null;

// read metadata of all FZ300 jpegs in one folder (recursive, so subfolders are included)
export function readFolder(folder) {
  const dir = path.join(cfg.root, folder);
  let out;
  try {
    out = exif(['-r', '-ext', 'jpg', '-ext', 'jpeg', '-charset', 'filename=utf8', '-json', '-n',
      '-if', `$Model eq "${cfg.model}"`,
      '-Model', '-IFD0:Orientation', '-ImageWidth', '-ImageHeight', '-Software',
      '-Panasonic:Rotation', '-DateTimeOriginal', '-MPF:NumberOfImages', dir]).toString('utf8');
  } catch (e) { out = e.stdout?.toString('utf8') ?? ''; } // exit code 1 when no file matches
  if (!out.trim()) return [];
  return JSON.parse(out).map(r => ({
    path: path.normalize(r.SourceFile),
    folder,
    file: path.basename(r.SourceFile),
    orientation: r.Orientation ?? '',
    w: r.ImageWidth, h: r.ImageHeight,
    software: r.Software ?? '',
    panRotation: r.Rotation ?? '',
    date: r.DateTimeOriginal ?? '',
    mpf: r.NumberOfImages ?? '',
  }));
}

// Classify a file. Returns { action, angle } with angle = degrees clockwise to rotate the pixels.
//   ok     : nothing to do
//   auto   : known pattern (Windows Photo Viewer, Rotation=270CW, Orientation=1, pixels still landscape) -> 90 CW
//   review : any other rotation hint; needs confirmation via contact sheet
const tagAngle = { 1: 0, 3: 180, 6: 90, 8: 270 };
export function classify(m) {
  const o = Number(m.orientation || 1), pr = Number(m.panRotation || 1);
  const landscape = m.w > m.h;
  if (pr === 8 && o === 1 && /Windows Photo Viewer/i.test(m.software) && landscape)
    return { action: 'auto', angle: 90, reason: 'WPV+Rotate270CW+landscape-pixels' };
  if (o === 1 && pr === 1) return { action: 'ok', angle: 0, reason: '' };
  // Orientation=1 but pixels already portrait: Panasonic tag is stale, pixels probably already upright
  const angle = o !== 1 ? tagAngle[o] ?? 0 : landscape ? tagAngle[pr] ?? 0 : 0;
  return { action: 'review', angle, reason: `Orientation=${o} PanasonicRotation=${pr} ${landscape ? 'landscape' : 'portrait'}-pixels` };
}
