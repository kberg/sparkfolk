// A tiny .zip writer and reader for save files: one deflated file in, the
// first .json file out. Uses the browser's built-in deflate (no libraries).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

// Make a .zip holding one file called `name` with these bytes.
export async function makeZip(name, data) {
  const nameBytes = new TextEncoder().encode(name);
  const packed = await pipe(data, new CompressionStream('deflate-raw'));
  const crc = crc32(data);
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true); // local file header
  local.setUint16(4, 20, true); // version needed
  local.setUint16(6, 0x0800, true); // file name is UTF-8
  local.setUint16(8, 8, true); // deflate
  local.setUint16(10, time, true);
  local.setUint16(12, date, true);
  local.setUint32(14, crc, true);
  local.setUint32(18, packed.length, true);
  local.setUint32(22, data.length, true);
  local.setUint16(26, nameBytes.length, true);
  local.setUint16(28, 0, true);

  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true); // central directory entry
  central.setUint16(4, 20, true); // made by
  central.setUint16(6, 20, true); // version needed
  central.setUint16(8, 0x0800, true);
  central.setUint16(10, 8, true);
  central.setUint16(12, time, true);
  central.setUint16(14, date, true);
  central.setUint32(16, crc, true);
  central.setUint32(20, packed.length, true);
  central.setUint32(24, data.length, true);
  central.setUint16(28, nameBytes.length, true);
  // extra, comment, disk, attributes and local header offset are all 0

  const localSize = 30 + nameBytes.length + packed.length;
  const centralSize = 46 + nameBytes.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory
  end.setUint16(8, 1, true); // entries on this disk
  end.setUint16(10, 1, true); // entries in all
  end.setUint32(12, centralSize, true);
  end.setUint32(16, localSize, true); // where the central directory starts

  return new Blob([local, nameBytes, packed, central, nameBytes, end], { type: 'application/zip' });
}

export function isZip(bytes) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

// The contents of the first .json file in a .zip (or its first file).
export async function readZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  let pick = null;
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad zip');
    const entry = {
      method: dv.getUint16(p + 10, true),
      size: dv.getUint32(p + 20, true),
      offset: dv.getUint32(p + 42, true),
      name: new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + dv.getUint16(p + 28, true))),
    };
    if (!entry.name.endsWith('/') && (!pick || (!pick.name.endsWith('.json') && entry.name.endsWith('.json')))) pick = entry;
    p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  if (!pick) throw new Error('empty zip');
  const o = pick.offset;
  const start = o + 30 + dv.getUint16(o + 26, true) + dv.getUint16(o + 28, true);
  const raw = bytes.subarray(start, start + pick.size);
  if (pick.method === 0) return raw;
  if (pick.method === 8) return pipe(raw, new DecompressionStream('deflate-raw'));
  throw new Error('unsupported zip compression');
}
