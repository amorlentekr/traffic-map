import fs from 'node:fs';

// DBF 전체 읽기 → { fields, count, get(i, name) }
export function openDbf(path, encoding = 'euc-kr') {
  const buf = fs.readFileSync(path);
  const count = buf.readUInt32LE(4);
  const headerLen = buf.readUInt16LE(8);
  const recLen = buf.readUInt16LE(10);
  const fields = [];
  let pos = 32;
  let off = 1;
  while (buf[pos] !== 0x0d) {
    const name = buf.subarray(pos, pos + 11).toString('latin1').replace(/\0.*$/, '');
    const len = buf[pos + 16];
    fields.push({ name, type: String.fromCharCode(buf[pos + 11]), len, off });
    off += len;
    pos += 32;
  }
  const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
  const dec = new TextDecoder(encoding);
  return {
    fields,
    count,
    get(i, name) {
      const fd = byName[name];
      const start = headerLen + i * recLen + fd.off;
      const raw = buf.subarray(start, start + fd.len);
      const s = (fd.type === 'C' ? dec.decode(raw) : raw.toString('latin1')).trim();
      return fd.type === 'N' ? (s === '' ? null : Number(s)) : s;
    },
  };
}

// SHP(Polyline) 순차 읽기 → 레코드별 parts 배열([[x,y],...])
export function* readPolylines(path) {
  const buf = fs.readFileSync(path);
  let pos = 100;
  while (pos < buf.length) {
    const contentLen = buf.readInt32BE(pos + 4) * 2;
    const rec = pos + 8;
    const type = buf.readInt32LE(rec);
    if (type === 0) {
      yield [];
    } else {
      const numParts = buf.readInt32LE(rec + 36);
      const numPoints = buf.readInt32LE(rec + 40);
      const partsStart = rec + 44;
      const ptsStart = partsStart + numParts * 4;
      const idx = [];
      for (let p = 0; p < numParts; p++) idx.push(buf.readInt32LE(partsStart + p * 4));
      idx.push(numPoints);
      const parts = [];
      for (let p = 0; p < numParts; p++) {
        const pts = [];
        for (let k = idx[p]; k < idx[p + 1]; k++) {
          const o = ptsStart + k * 16;
          pts.push([buf.readDoubleLE(o), buf.readDoubleLE(o + 8)]);
        }
        parts.push(pts);
      }
      yield parts;
    }
    pos = rec + contentLen;
  }
}
