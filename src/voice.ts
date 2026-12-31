/**
 * WhatsApp voice notes must be mono Ogg/Opus. Chrome and Edge record Opus inside WebM, so the packets are moved into an
 * Ogg file here. Nothing is re-encoded and no ffmpeg is needed.
 */
const CRC = new Uint32Array(256).map((_, i) => { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; return r >>> 0; });
const crc = (b: Uint8Array) => { let c = 0; for (const x of b) c = ((c << 8) ^ CRC[((c >>> 24) ^ x) & 255]) >>> 0; return c; };

/** Length of one Opus packet in 48 kHz samples (RFC 6716, section 3.1). */
export function opusSamples(p: Uint8Array) {
  if (!p.length) return 0;
  const cfg = p[0] >> 3, code = p[0] & 3;
  const frame = cfg < 12 ? [480, 960, 1920, 2880][cfg & 3] : cfg < 16 ? [480, 960][cfg & 1] : [120, 240, 480, 960][cfg & 3];
  return frame * (code === 0 ? 1 : code < 3 ? 2 : (p[1] ?? 0) & 63);
}

/** Opus packets of a WebM recording. Null when it isn't WebM/Opus. */
function webmPackets(b: Uint8Array): { head: Uint8Array | null; packets: Uint8Array[] } | null {
  if (b.length < 4 || b[0] !== 0x1a || b[1] !== 0x45 || b[2] !== 0xdf || b[3] !== 0xa3) return null;
  const packets: Uint8Array[] = []; let head: Uint8Array | null = null, i = 0;
  const vint = (keep: boolean) => { // EBML variable-length number; -1 = unknown size
    const first = b[i]; let len = 1; while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
    if (len > 8 || i + len > b.length) return null;
    let v = keep ? first : first & (0xff >> len), ones = (first & (0xff >> len)) === 0xff >> len;
    for (let k = 1; k < len; k++) { v = v * 256 + b[i + k]; ones &&= b[i + k] === 255; }
    i += len; return !keep && ones ? -1 : v;
  };
  while (i < b.length) {
    const id = vint(true), size = id === null ? null : vint(false);
    if (id === null || size === null) break; // cut-off end of the recording
    if ([0x18538067, 0x1f43b675, 0x1654ae6b, 0xae, 0xa0].includes(id)) continue; // containers: step inside
    if (size < 0) return null;
    const d = b.subarray(i, i + size); i += size;
    if (i > b.length) break;
    if (id === 0x86 && !new TextDecoder().decode(d).startsWith("A_OPUS")) return null;
    if (id === 0x63a2) head = d;
    if (id === 0xa3 || id === 0xa1) { const skip = 8 - Math.min(7, Math.floor(Math.log2(d[0] || 1))) + 3; if (d[skip - 1] & 0x06) return null; packets.push(d.subarray(skip)); }
  }
  return packets.length ? { head, packets } : null;
}

/** Ogg/Opus bytes for a recording, or null when the format can't be used. */
export function toOggOpus(b: Uint8Array): Uint8Array | null {
  if (b.length > 40 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return new TextDecoder("latin1").decode(b.subarray(0, 80)).includes("OpusHead") ? b : null;
  const w = webmPackets(b);
  if (!w) return null;
  const head = new Uint8Array(19), hv = new DataView(head.buffer);
  head.set(new TextEncoder().encode("OpusHead")); head[8] = 1; head[9] = 1; // one channel: decoders mix stereo packets down
  const pre = w.head && w.head.length >= 19 ? w.head[10] | (w.head[11] << 8) : 312;
  hv.setUint16(10, pre, true); hv.setUint32(12, 48000, true);
  const vendor = new TextEncoder().encode("ddotscrm"), tags = new Uint8Array(16 + vendor.length);
  tags.set(new TextEncoder().encode("OpusTags")); new DataView(tags.buffer).setUint32(8, vendor.length, true); tags.set(vendor, 12);
  const pages: Uint8Array[] = []; let seq = 0;
  const page = (packets: Uint8Array[], granule: number, flags: number) => {
    const lace = packets.flatMap((p) => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255]);
    const out = new Uint8Array(27 + lace.length + packets.reduce((n, p) => n + p.length, 0)), v = new DataView(out.buffer);
    out.set([0x4f, 0x67, 0x67, 0x53, 0, flags]); v.setBigUint64(6, BigInt(granule), true); v.setUint32(14, 1, true); v.setUint32(18, seq++, true);
    out[26] = lace.length; out.set(lace, 27);
    let at = 27 + lace.length; for (const p of packets) { out.set(p, at); at += p.length; }
    v.setUint32(22, crc(out), true); pages.push(out);
  };
  page([head], 0, 2); page([tags], 0, 0);
  let group: Uint8Array[] = [], segs = 0, granule = 0, inPage = 0;
  for (const p of w.packets) {
    const need = Math.floor(p.length / 255) + 1;
    if (need > 255) return null;
    if (group.length && (segs + need > 255 || inPage >= 48000)) { page(group, granule, 0); group = []; segs = 0; inPage = 0; }
    const n = opusSamples(p); group.push(p); segs += need; granule += n; inPage += n;
  }
  page(group, granule, 4);
  const all = new Uint8Array(pages.reduce((n, p) => n + p.length, 0)); let at = 0;
  for (const p of pages) { all.set(p, at); at += p.length; }
  return all;
}
