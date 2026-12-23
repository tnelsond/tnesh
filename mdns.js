// Tiny mDNS responder (no dependencies): answers "<name>.local" with this laptop's LAN address,
// so phones on the same wifi can open http://tnesh.local:8080/ instead of typing an IP that changes.
import dgram from 'dgram';

const GROUP = '224.0.0.251', PORT = 5353;

function encodeName(name) {
  const parts = name.split('.').filter(Boolean).map(l => { const b = Buffer.from(l); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...parts, Buffer.from([0])]);
}
function readName(buf, off) { // returns [name, offset after the name]
  const labels = []; let jumped = false, end = off, guard = 0;
  while (guard++ < 64) {
    const len = buf[off];
    if (len === undefined) throw new Error('bad name');
    if (len === 0) { off++; break; }
    if ((len & 0xc0) === 0xc0) { if (!jumped) end = off + 2; off = ((len & 0x3f) << 8) | buf[off + 1]; jumped = true; continue; }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len)); off += 1 + len;
  }
  return [labels.join('.'), jumped ? end : off];
}

export function startMdns(name, getIp) {
  const host = name.toLowerCase().endsWith('.local') ? name.toLowerCase() : name.toLowerCase() + '.local';
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const answer = (id, unicast) => {
    const ip = getIp(); if (!ip || ip === '127.0.0.1') return null;
    const hdr = Buffer.alloc(12); hdr.writeUInt16BE(unicast ? id : 0, 0); hdr.writeUInt16BE(0x8400, 2); hdr.writeUInt16BE(1, 6); // response, authoritative, 1 answer
    const rr = Buffer.alloc(10); rr.writeUInt16BE(1, 0); rr.writeUInt16BE(0x8001, 2); rr.writeUInt32BE(120, 4); rr.writeUInt16BE(4, 8); // A, IN + cache-flush, TTL 120 s, 4 bytes
    return Buffer.concat([hdr, encodeName(host), rr, Buffer.from(ip.split('.').map(Number))]);
  };
  sock.on('message', (buf, rinfo) => {
    try {
      if (buf.length < 12 || (buf.readUInt16BE(2) & 0x8000)) return; // only queries
      const id = buf.readUInt16BE(0), qd = buf.readUInt16BE(4); let off = 12;
      for (let i = 0; i < qd; i++) {
        const [q, o] = readName(buf, off); off = o + 4;
        const type = buf.readUInt16BE(o), cls = buf.readUInt16BE(o + 2);
        if (q.toLowerCase() !== host || (type !== 1 && type !== 255)) continue;
        const unicast = rinfo.port !== PORT; // a one-shot query (e.g. from a plain resolver) wants the reply sent straight back
        const msg = answer(id, unicast); if (!msg) return;
        if (unicast || (cls & 0x8000)) sock.send(msg, rinfo.port, rinfo.address);
        if (!unicast) sock.send(msg, PORT, GROUP);
        return;
      }
    } catch { /* ignore malformed packets */ }
  });
  sock.on('error', e => console.log(`  (couldn't start ${host}: ${e.message})`));
  sock.bind(PORT, () => {
    try { const ip = getIp(); try { sock.addMembership(GROUP, ip); } catch { sock.addMembership(GROUP); } sock.setMulticastTTL(255); sock.setMulticastLoopback(true); } catch (e) { console.log(`  (couldn't start ${host}: ${e.message})`); return; }
    const m = answer(0, false); if (m) { sock.send(m, PORT, GROUP); setTimeout(() => sock.send(answer(0, false) || m, PORT, GROUP), 1000); } // announce
  });
  return host;
}
