// Draws the app icon (same design as public/icons/icon.svg) into PNG files.
// No extra packages needed. Run:  node tools/make-icons.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const hex = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (t) => Math.max(0, Math.min(1, t));

// Colour of the icon at (x, y), both 0..1
function shade(x, y) {
  let c = mix(hex('#2a1470'), hex('#7a35ff'), clamp((x + y) / 2));
  const over = (col, alpha = 1) => { c = mix(c, col, alpha); };
  const inCircle = (cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  [['#ff4f8b', .17, .17], ['#3ddc84', .83, .17], ['#24c6dc', .17, .83], ['#ff5468', .83, .83]]
    .forEach(([col, cx, cy]) => { if (inCircle(cx, cy, .05)) over(hex(col)); });
  if (inCircle(.5, .57, .29)) over(hex('#b8561c'));
  if (inCircle(.5, .5, .29)) {
    const d = Math.hypot(x - .38, y - .35) / .45; // radial gradient
    over(d < .45 ? mix(hex('#fff0a8'), hex('#ffcf4a'), d / .45) : mix(hex('#ffcf4a'), hex('#ff8a3d'), clamp((d - .45) / .55)));
  }
  if (((x - .42) / .1) ** 2 + ((y - .40) / .06) ** 2 <= 1) over([255, 255, 255], .55);
  return c;
}

function render(size) {
  const S = 4; // 4x4 supersampling for smooth edges
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0; // PNG filter: none
    for (let px = 0; px < size; px++) {
      let acc = [0, 0, 0];
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const c = shade((px + (sx + .5) / S) / size, (py + (sy + .5) / S) / size);
        acc = acc.map((v, i) => v + c[i]);
      }
      const o = py * (size * 4 + 1) + 1 + px * 4;
      acc.forEach((v, i) => { raw[o + i] = Math.round(v / (S * S)); });
      raw[o + 3] = 255;
    }
  }
  return png(size, raw);
}

// ---- minimal PNG encoder ----
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = path.join(__dirname, '..', 'public', 'icons');
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  fs.writeFileSync(path.join(out, name), render(size));
  console.log('wrote', name);
}
