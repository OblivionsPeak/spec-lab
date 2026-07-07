// tga.js — minimal Targa encoder/decoder.
// Encodes uncompressed type-2, 32-bit BGRA, bottom-up rows, descriptor 0x08
// (8 attribute bits), plus the 26-byte TGA v2 footer — byte-identical to what
// Pillow writes for the Python generator's RGBA images.

// TGA v2 footer: extension offset (4B, 0) + developer offset (4B, 0) + signature
const FOOTER = [
  0, 0, 0, 0, 0, 0, 0, 0,
  ..."TRUEVISION-XFILE.".split("").map((c) => c.charCodeAt(0)), 0,
];

/** rgba: Uint8ClampedArray/Uint8Array of width*height*4 (RGBA, top-down). */
export function encodeTGA(rgba, width, height) {
  const out = new Uint8Array(18 + width * height * 4 + FOOTER.length);
  // 18-byte header
  out[2] = 2;                       // image type: uncompressed truecolor
  out[12] = width & 0xff;  out[13] = (width >> 8) & 0xff;
  out[14] = height & 0xff; out[15] = (height >> 8) & 0xff;
  out[16] = 32;                     // bits per pixel
  out[17] = 0x08;                   // descriptor: 8 alpha bits, bottom-left origin
  let p = 18;
  for (let y = height - 1; y >= 0; y--) {       // bottom-up
    let s = y * width * 4;
    for (let x = 0; x < width; x++, s += 4) {
      out[p++] = rgba[s + 2];       // B
      out[p++] = rgba[s + 1];       // G
      out[p++] = rgba[s];           // R
      out[p++] = rgba[s + 3];       // A
    }
  }
  out.set(FOOTER, p);
  return out;
}

/** Decodes uncompressed type-2 24/32-bit TGA. Returns { width, height, rgba } (top-down RGBA). */
export function decodeTGA(bytes) {
  const idLen = bytes[0], type = bytes[2];
  if (type !== 2) throw new Error(`unsupported TGA type ${type}`);
  const width = bytes[12] | (bytes[13] << 8);
  const height = bytes[14] | (bytes[15] << 8);
  const bpp = bytes[16];
  if (bpp !== 32 && bpp !== 24) throw new Error(`unsupported bpp ${bpp}`);
  const topDown = (bytes[17] & 0x20) !== 0;
  const n = bpp / 8;
  const rgba = new Uint8ClampedArray(width * height * 4);
  let p = 18 + idLen;
  for (let row = 0; row < height; row++) {
    const y = topDown ? row : height - 1 - row;
    let d = y * width * 4;
    for (let x = 0; x < width; x++, p += n, d += 4) {
      rgba[d] = bytes[p + 2];
      rgba[d + 1] = bytes[p + 1];
      rgba[d + 2] = bytes[p];
      rgba[d + 3] = n === 4 ? bytes[p + 3] : 255;
    }
  }
  return { width, height, rgba };
}
