// Pull single faces out of a TrueType Collection (.ttc) so each weight can be registered under
// its own family name (@napi-rs/canvas ignores the CSS weight for faces inside one .ttc).
import { readFileSync } from 'node:fs';

function faceName(buf, off) {
  // name table: PostScript name (nameID 6), platform 3 (UTF-16BE) or 1 (Mac Roman)
  const n = buf.readUInt16BE(off + 4);
  for (let i = 0; i < n; i++) {
    const r = off + 12 + i * 16;
    if (buf.toString('ascii', r, r + 4) !== 'name') continue;
    const t = buf.readUInt32BE(r + 8), count = buf.readUInt16BE(t + 2), strOff = t + buf.readUInt16BE(t + 4);
    for (let k = 0; k < count; k++) {
      const e = t + 6 + k * 12, pid = buf.readUInt16BE(e), nid = buf.readUInt16BE(e + 6), len = buf.readUInt16BE(e + 8), o = buf.readUInt16BE(e + 10);
      if (nid !== 6) continue;
      const raw = buf.subarray(strOff + o, strOff + o + len);
      if (pid === 3 || pid === 0) { let s = ''; for (let j = 0; j + 1 < raw.length; j += 2) s += String.fromCharCode(raw.readUInt16BE(j)); return s; }
      if (pid === 1) return raw.toString('latin1');
    }
  }
  return '';
}

/** Map PostScript name -> standalone sfnt Buffer for every face in the collection. */
export function splitTTC(path) {
  const buf = readFileSync(path), out = {};
  if (buf.toString('ascii', 0, 4) !== 'ttcf') return out;
  const nf = buf.readUInt32BE(8);
  for (let f = 0; f < nf; f++) {
    const off = buf.readUInt32BE(12 + f * 4), nt = buf.readUInt16BE(off + 4);
    const tables = [];
    for (let i = 0; i < nt; i++) { const r = off + 12 + i * 16; tables.push({ tag: buf.subarray(r, r + 4), sum: buf.readUInt32BE(r + 4), o: buf.readUInt32BE(r + 8), len: buf.readUInt32BE(r + 12) }); }
    const head = 12 + nt * 16; let size = head;
    for (const t of tables) size += (t.len + 3) & ~3;
    const o = Buffer.alloc(size);
    buf.copy(o, 0, off, off + 12);
    let p = head;
    tables.forEach((t, i) => {
      const r = 12 + i * 16; t.tag.copy(o, r); o.writeUInt32BE(t.sum, r + 4); o.writeUInt32BE(p, r + 8); o.writeUInt32BE(t.len, r + 12);
      buf.copy(o, p, t.o, t.o + t.len); p += (t.len + 3) & ~3;
    });
    out[faceName(buf, off) || `face${f}`] = o;
  }
  return out;
}
