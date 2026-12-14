"use strict";

// Minimal PNG decoder (8-bit RGB/RGBA, non-interlaced: what Chromium writes)
// and a pixel comparison, so screenshot noise can be measured without adding
// an image dependency.

const zlib = require("node:zlib");

function decode(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("Not a PNG file");
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      const bitDepth = chunk[8];
      const colorType = chunk[9];
      if (bitDepth !== 8 || chunk[12] !== 0 || ![2, 6].includes(colorType)) throw new Error("Unsupported PNG format");
      channels = colorType === 6 ? 4 : 3;
    } else if (type === "IDAT") {
      data.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? line[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      line[x] = value & 0xff;
    }
    for (let x = 0; x < width; x += 1) {
      const source = x * channels;
      const target = (y * width + x) * 4;
      pixels[target] = line[source];
      pixels[target + 1] = line[source + 1];
      pixels[target + 2] = line[source + 2];
      pixels[target + 3] = channels === 4 ? line[source + 3] : 255;
    }
    previous = line;
  }
  return { width, height, pixels };
}

// Counts pixels whose largest channel difference exceeds `threshold` (0-255).
function compare(bufferA, bufferB, threshold = 0) {
  const a = decode(bufferA);
  const b = decode(bufferB);
  if (a.width !== b.width || a.height !== b.height) {
    return { sameSize: false, a: [a.width, a.height], b: [b.width, b.height] };
  }
  let different = 0;
  let maxDelta = 0;
  for (let index = 0; index < a.pixels.length; index += 4) {
    const delta = Math.max(
      Math.abs(a.pixels[index] - b.pixels[index]),
      Math.abs(a.pixels[index + 1] - b.pixels[index + 1]),
      Math.abs(a.pixels[index + 2] - b.pixels[index + 2]),
      Math.abs(a.pixels[index + 3] - b.pixels[index + 3])
    );
    maxDelta = Math.max(maxDelta, delta);
    if (delta > threshold) different += 1;
  }
  const total = a.width * a.height;
  return { sameSize: true, width: a.width, height: a.height, differentPixels: different, ratio: different / total, maxDelta };
}

module.exports = { decode, compare };
