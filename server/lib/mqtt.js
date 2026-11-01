// Minimal MQTT 3.1.1 subscriber (QoS 0), no dependencies. Supports TLS (certificate verified) and plain TCP (tests only).
import net from 'node:net';
import tls from 'node:tls';

const str = s => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]); };
const varlen = n => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; o.push(d); } while (n > 0); return Buffer.from(o); };
const pkt = (first, body = Buffer.alloc(0)) => Buffer.concat([Buffer.from([first]), varlen(body.length), body]);
const MAX_PACKET = 64 * 1024;

/** Connects, subscribes to `topic`, calls onMessage(topic, Buffer). Reconnects with backoff. Credentials are never logged. */
export function mqttConnect({ host, port = 8883, secure = true, username, password, clientId, topic, topics, will, onMessage, onConnect = () => {}, onStatus = () => {}, keepAliveSec = 30 }) {
  const subs = topics ?? [topic];            // will = { topic, payload, retain } is published by the broker if we vanish
  let sock = null, closed = false, retry = 1000, pingTimer = null, lastRx = 0, timer = null;

  function connect() {
    if (closed) return;
    onStatus({ state: 'connecting' });
    let buf = Buffer.alloc(0), acked = false;
    sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    sock.setNoDelay(true);
    const ready = secure ? 'secureConnect' : 'connect';
    sock.once(ready, () => {
      const flags = 0x02 | (will ? 0x04 | (will.retain ? 0x20 : 0) : 0) | (username ? 0x80 : 0) | (password ? 0x40 : 0);
      const vh = Buffer.concat([str('MQTT'), Buffer.from([4, flags, keepAliveSec >> 8, keepAliveSec & 255])]);
      sock.write(pkt(0x10, Buffer.concat([vh, str(clientId), ...(will ? [str(will.topic), str(will.payload)] : []), ...(username ? [str(username)] : []), ...(password ? [str(password)] : [])])));
    });
    const take = () => {
      if (buf.length < 2) return null;
      let i = 1, len = 0, mul = 1, b;
      do { if (i >= buf.length) return null; b = buf[i++]; len += (b & 127) * mul; mul *= 128; if (mul > 128 ** 4) throw new Error('bad packet length'); } while (b & 128);
      if (len > MAX_PACKET) throw new Error('packet too large');
      if (buf.length < i + len) return null;
      const p = { type: buf[0] >> 4, flags: buf[0] & 15, body: buf.subarray(i, i + len) };
      buf = buf.subarray(i + len); return p;
    };
    sock.on('data', d => {
      lastRx = Date.now(); buf = Buffer.concat([buf, d]);
      try {
        for (let p; (p = take());) {
          if (p.type === 2) {                                        // CONNACK
            const rc = p.body[1];
            if (rc !== 0) { onStatus({ state: 'error', message: rc === 4 || rc === 5 ? 'Broker rejected the username/password (check credentials and topic permissions)' : `Broker refused connection (code ${rc})` }); closed = rc === 4 || rc === 5 ? true : closed; sock.destroy(); return; }
            acked = true; retry = 1000;
            sock.write(pkt(0x82, Buffer.concat([Buffer.from([0, 1]), ...subs.flatMap(t => [str(t), Buffer.from([0])])])));
            onStatus({ state: 'connected' }); onConnect();
          } else if (p.type === 3 && acked) {                        // PUBLISH
            const tl = p.body.readUInt16BE(0), qos = (p.flags >> 1) & 3, off = 2 + tl + (qos ? 2 : 0);
            onMessage(p.body.toString('utf8', 2, 2 + tl), p.body.subarray(off), { retain: !!(p.flags & 1) });
          }                                                          // SUBACK / PINGRESP need no action
        }
      } catch (e) { onStatus({ state: 'error', message: e.message }); sock.destroy(); }
    });
    sock.on('error', e => onStatus({ state: 'error', message: e.code === 'ENOTFOUND' ? 'Broker host not found' : e.message }));
    sock.on('close', () => {
      clearInterval(pingTimer); onStatus({ state: 'closed' });
      if (!closed) { timer = setTimeout(connect, retry); retry = Math.min(retry * 2, 30000); }
    });
    clearInterval(pingTimer);
    lastRx = Date.now();
    pingTimer = setInterval(() => {
      if (Date.now() - lastRx > keepAliveSec * 1500) return sock.destroy();   // broker silent: reconnect
      if (acked) sock.write(Buffer.from([0xc0, 0]));
    }, (keepAliveSec * 1000) / 2);
  }
  connect();
  return {
    publish(t, payload, retain = false) { if (!sock || sock.destroyed || !sock.writable) return false; sock.write(pkt(0x30 | (retain ? 1 : 0), Buffer.concat([str(t), Buffer.from(String(payload))]))); return true; },
    close() { closed = true; clearTimeout(timer); clearInterval(pingTimer); sock?.destroy(); } };
}
