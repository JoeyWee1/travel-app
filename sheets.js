// Small spreadsheet reader for .xlsx and .csv, with no dependencies.
// Runs in the browser and in Node. The same file lives at travel-app/sheets.js and
// travel-data/tools/sheets.mjs.
//
//   const book = await readSpreadsheet(bytes, fileName, inflateRaw)
//   book = { sheets: [{ name, rows: [[cell, ...], ...] }] }
//
// `inflateRaw(Uint8Array) -> Promise<Uint8Array>` decompresses raw deflate data
// (browser: DecompressionStream('deflate-raw'); Node: zlib.inflateRawSync).

export async function readSpreadsheet(bytes, fileName, inflateRaw) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (/\.xls$/i.test(fileName) && !isZip) throw new Error('Old .xls files are not supported. In Excel, use File > Save As > Excel Workbook (.xlsx) or CSV.');
  if (isZip) return readXlsx(bytes, inflateRaw);
  return { sheets: [{ name: fileName.replace(/\.[^.]+$/, ''), rows: parseCsv(new TextDecoder().decode(bytes)) }] };
}

// ---------- CSV ----------

export function parseCsv(textIn) {
  const text = textIn.replace(/^﻿/, '');
  const firstLine = text.slice(0, text.indexOf('\n') >>> 0);
  const delim = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

// ---------- XLSX ----------

const dec = new TextDecoder();

async function unzip(bytes, inflateRaw) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid .xlsx file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = {};
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Damaged .xlsx file');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries[name] = { method, csize, local };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return async (name) => {
    const e = entries[name];
    if (!e) return null;
    const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
    const data = bytes.subarray(start, start + e.csize);
    if (e.method === 0) return dec.decode(data);
    if (e.method === 8) return dec.decode(await inflateRaw(data));
    throw new Error(`Unsupported compression in ${name}`);
  };
}

const unescapeXml = (s) => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
});
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? unescapeXml(m[1]) : null; };
const allText = (xml) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unescapeXml(m[1])).join('');

function colIndex(ref) {
  const letters = ref.match(/^[A-Z]+/)[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

async function readXlsx(bytes, inflateRaw) {
  const read = await unzip(bytes, inflateRaw);
  const wb = await read('xl/workbook.xml');
  if (!wb) throw new Error('Not an Excel workbook');
  const rels = (await read('xl/_rels/workbook.xml.rels')) || '';
  const target = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) target[attr(m[0], 'Id')] = attr(m[0], 'Target');
  const ssXml = (await read('xl/sharedStrings.xml')) || '';
  const shared = [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => allText(m[1]));
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name');
    const rid = attr(m[0], 'r:id');
    let path = target[rid] || '';
    path = path.startsWith('/') ? path.slice(1) : `xl/${path}`;
    const xml = await read(path);
    if (!xml) continue;
    const rows = [];
    for (const r of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const rowNum = Number(attr(r[0], 'r')) || rows.length + 1;
      const row = [];
      for (const c of (r[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = `<c${c[1]}>`;
        const ref = attr(tag, 'r');
        const type = attr(tag, 't');
        const inner = c[2] || '';
        const v = inner.match(/<v>([\s\S]*?)<\/v>/);
        let val = '';
        if (type === 's') val = shared[Number(v && v[1])] ?? '';
        else if (type === 'inlineStr') val = allText(inner);
        else if (type === 'str' || type === 'e') val = v ? unescapeXml(v[1]) : '';
        else if (type === 'b') val = v ? v[1] === '1' : '';
        else if (v) { const n = Number(v[1]); val = Number.isFinite(n) ? n : unescapeXml(v[1]); }
        row[ref ? colIndex(ref) : row.length] = val;
      }
      for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = '';
      while (rows.length < rowNum - 1) rows.push([]);
      rows.push(row);
    }
    sheets.push({ name, rows: rows.filter((r) => r.some((x) => String(x).trim() !== '')) });
  }
  return { sheets };
}

// The header row is the first row with at least two non-empty text cells.
export function splitHeader(rows) {
  const i = rows.findIndex((r) => r.filter((c) => typeof c === 'string' && c.trim()).length >= 2);
  const at = i < 0 ? 0 : i;
  return { headers: (rows[at] || []).map((h) => String(h ?? '').trim()), body: rows.slice(at + 1) };
}
