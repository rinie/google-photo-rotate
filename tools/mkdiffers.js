// node tools/mkdiffers.js [n] -> work\differs-<n>.txt: the first n "local-differs" rows of logs\gphotos-log.csv as "path<TAB>angle" (clockwise), for local.js apply-list.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, readCsv } from '../lib.js';
const n = Number(process.argv[2] || 999);
const last = new Map();
for (const r of readCsv(path.join(cfg.logDir, 'gphotos-log.csv'))) last.set(r.folder + '|' + r.file, r);
const rows = [...last.values()].filter(r => r.status === 'local-differs').slice(0, n);
const out = path.join(cfg.workDir, `differs-${rows.length}.txt`);
fs.writeFileSync(out, rows.map(r => `${path.join(cfg.root, r.folder, r.file)}\t${90 * Number(r.presses)}`).join('\n') + '\n');
console.log(rows.length, '->', out);
