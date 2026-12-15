import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

function crc(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc(body));
  return Buffer.concat([length, body, checksum]);
}

function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = Math.round(size * 0.22);
  for (let y = 0; y < size; y += 1) {
    raw[(size * 4 + 1) * y] = 0;
    for (let x = 0; x < size; x += 1) {
      const inside = rounded(x, y, size, radius);
      const gem = diamond(x, y, size);
      const left = gem && x < size / 2;
      const color = !inside ? [16, 17, 20, 0] : left ? [20, 150, 106, 255] : gem ? [61, 220, 151, 255] : [23, 25, 30, 255];
      const offset = (size * 4 + 1) * y + 1 + x * 4;
      raw[offset] = color[0];
      raw[offset + 1] = color[1];
      raw[offset + 2] = color[2];
      raw[offset + 3] = color[3];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function rounded(x, y, size, radius) {
  const inset = (point) => point < radius || point >= size - radius;
  if (!inset(x) && !inset(y)) return true;
  const cx = x < radius ? radius : size - radius - 1;
  const cy = y < radius ? radius : size - radius - 1;
  if (!inset(x)) return y >= 0 && y < size;
  if (!inset(y)) return x >= 0 && x < size;
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

function diamond(x, y, size) {
  const center = (size - 1) / 2;
  const reach = size * 0.3;
  return Math.abs(x - center) / reach + Math.abs(y - center) / reach <= 1;
}

mkdirSync("public/icons", { recursive: true });
for (const size of [16, 32, 48, 128]) writeFileSync(`public/icons/${size}.png`, png(size));
