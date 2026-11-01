import test from 'node:test'; import assert from 'node:assert/strict';
import net from 'node:net'; import http from 'node:http';
import { parseSample, createHub } from '../server/lib/stream.js';
import { mqttConnect } from '../server/lib/mqtt.js';

const good = o => JSON.stringify({ seq: 1, d: 25.4, lvl: 1, rain: 3000, gate: 30, tgt: 30, rise: 0, wet: 0, ok: 1, ...o });

test('parseSample accepts a valid sample and uses the server clock', () => {
  const s = parseSample(good(), 5000);
  assert.equal(s.t, 5000); assert.equal(s.distanceCm, 25.4); assert.equal(s.levelName, 'WATCH'); assert.equal(s.raining, false); assert.equal(s.sensorOk, true);
});
test('parseSample rejects malformed or hostile payloads', () => {
  for (const bad of ['not json', '[]', '"x"', 'null', JSON.stringify({ d: 5 }), good({ lvl: 9 }), good({ lvl: 1.5 }), 'x'.repeat(2000)]) assert.equal(parseSample(bad, 1), null, bad.slice(0, 20));
});
test('parseSample nulls out-of-range fields instead of trusting them', () => {
  const s = parseSample(good({ d: -1, rain: 99999, gate: 400, rise: 7, ok: undefined }), 1);
  assert.equal(s.distanceCm, null); assert.equal(s.rainRaw, null); assert.equal(s.gateAngle, null); assert.equal(s.risingFast, null); assert.equal(s.sensorOk, false);
  assert.equal(parseSample(good({ d: null, ok: 0 }), 1).distanceCm, null);
});
test('hub drops duplicates, counts rejects, computes a negative rate when the distance falls, caps the buffer', () => {
  const hub = createHub({ keep: 5 });
  assert.ok(hub.ingest(good({ seq: 1, d: 40 }), 0)); assert.equal(hub.ingest(good({ seq: 1, d: 40 }), 500), null);
  assert.equal(hub.ingest('garbage', 600), null); assert.equal(hub.info().rejected, 1);
  const s = hub.ingest(good({ seq: 2, d: 36 }), 10000); assert.equal(s.rateCmPerMin, -24);
  for (let i = 3; i < 12; i++) hub.ingest(good({ seq: i }), 10000 + i * 1000);
  assert.equal(hub.info().received, 11);
});

// ---- mock broker speaking just enough MQTT 3.1.1 ----
function mockBroker({ rc = 0, publishAfterSub }) {
  const seen = { connect: null, subscribed: false };
  const srv = net.createServer(sock => {
    let first = true;
    sock.on('data', d => {
      if (first && d[0] === 0x10) { first = false; seen.connect = d.toString('latin1'); sock.write(Buffer.from([0x20, 2, 0, rc])); return; }
      if (d[0] === 0x82) {
        seen.subscribed = d.toString('latin1').includes('tidesignal/proto1/telemetry'); sock.write(Buffer.from([0x90, 3, d[2], d[3], 0]));
        const topic = Buffer.from('tidesignal/proto1/telemetry'), body = Buffer.from(publishAfterSub);
        const rem = 2 + topic.length + body.length;                       // < 128, single-byte length
        sock.write(Buffer.concat([Buffer.from([0x30, rem, topic.length >> 8, topic.length & 255]), topic, body]));
      }
    });
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, port: srv.address().port, seen })));
}
test('mqtt client connects with credentials, subscribes, and delivers a published message', async () => {
  const b = await mockBroker({ publishAfterSub: good() });
  const got = await new Promise((res, rej) => {
    const c = mqttConnect({ host: '127.0.0.1', port: b.port, secure: false, username: 'srvuser', password: 'srvpass', clientId: 't1', topic: 'tidesignal/proto1/telemetry',
      onMessage: (t, p) => { c.close(); res({ t, p: p.toString() }); }, onStatus: s => s.state === 'error' && rej(new Error(s.message)) });
    setTimeout(() => rej(new Error('timeout')), 3000);
  });
  assert.equal(got.t, 'tidesignal/proto1/telemetry'); assert.equal(JSON.parse(got.p).lvl, 1);
  assert.ok(b.seen.connect.includes('srvuser') && b.seen.connect.includes('srvpass')); assert.ok(b.seen.subscribed); b.srv.close();
});
test('mqtt client reports rejected credentials and does not retry forever', async () => {
  const b = await mockBroker({ rc: 5, publishAfterSub: '{}' }); const states = [];
  const c = mqttConnect({ host: '127.0.0.1', port: b.port, secure: false, username: 'x', password: 'y', clientId: 't2', topic: 'tidesignal/proto1/telemetry', onMessage() {}, onStatus: s => states.push(s) });
  await new Promise(r => setTimeout(r, 500)); c.close(); b.srv.close();
  assert.ok(states.some(s => s.state === 'error' && /rejected/i.test(s.message))); assert.equal(states.filter(s => s.state === 'connecting').length, 1);
});
test('SSE: new viewers get hello + backfill, then live samples; the client limit is enforced', async () => {
  const hub = createHub({ maxClients: 1 }); hub.configure(); hub.ingest(good({ seq: 1 }), 1000);
  const srv = http.createServer((q, s) => { if (!hub.attach(q, s)) { s.writeHead(503); s.end(); } });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
  let first; const text = await new Promise(res => http.get({ port }, r => {
    first = r; let acc = ''; r.on('data', d => { acc += d; if (acc.includes('event: backfill') && !acc.includes('event: sample')) hub.ingest(good({ seq: 2, lvl: 2 }), 2000); if (acc.includes('event: sample')) res(acc); });
  }));
  assert.match(text, /event: hello/); assert.match(text, /event: backfill/); assert.match(text, /event: sample\ndata: .*"levelName":"WARNING"/);
  const second = await new Promise(res => { const a = http.get({ port }, r => res(r.statusCode)); });
  assert.equal(second, 503); first.destroy(); srv.closeAllConnections?.(); srv.close();
});

// ---- presence (heartbeat-based, independent of whether the value changes) ----
import { parseWeather, weatherUrl } from '../server/lib/weather.js';
test('presence: constant water level never makes the device stale while heartbeats keep arriving', () => {
  const hub = createHub({ timeoutMs: 1000 }); hub.setStatus({ state: 'connected' });
  for (let i = 0; i < 10; i++) hub.ingest(good({ seq: i + 1, d: 25.4 }), i * 800);   // identical distance every sample
  hub.check(7200 + 500); assert.equal(hub.presence().online, true); assert.equal(hub.presence().reason, 'ok'); hub.stop();
});
test('presence: offline on silence, on broker last-will, on broker loss; online again with the next sample', () => {
  const hub = createHub({ timeoutMs: 1000 }); hub.setStatus({ state: 'connected' });
  assert.equal(hub.presence().reason, 'never');
  hub.ingest(good({ seq: 1 }), 0); assert.equal(hub.presence().online, true);
  hub.check(2500); assert.deepEqual([hub.presence().online, hub.presence().reason], [false, 'timeout']);
  hub.ingest(good({ seq: 2 }), 3000); assert.equal(hub.presence().online, true);
  hub.onDeviceStatus('offline', 3100); assert.deepEqual([hub.presence().online, hub.presence().reason], [false, 'lwt']);
  hub.ingest(good({ seq: 3 }), 4000); assert.equal(hub.presence().online, true);            // device came back
  hub.setStatus({ state: 'closed' }); assert.equal(hub.presence().reason, 'broker-down');
  hub.stop();
});
test('presence events are pushed to viewers and the ESP-sees-server flag is carried through', () => {
  const hub = createHub({ timeoutMs: 1000 }); hub.setStatus({ state: 'connected' });
  const s = hub.ingest(good({ seq: 1, srv: 1, up: 42, rssi: -61 }), 0);
  assert.equal(s.espSeesServer, true); assert.equal(s.uptimeS, 42); assert.equal(s.rssi, -61); assert.equal(hub.presence().espSeesServer, true); hub.stop();
});
test('mqtt client sends a retained last-will, subscribes to several topics, and can publish retained messages', async () => {
  const seen = { connect: '', sub: '', pubs: [] };
  const srv = net.createServer(sock => sock.on('data', d => {
    if (d[0] === 0x10) { seen.connect = d.toString('latin1'); seen.willFlags = d[9]; sock.write(Buffer.from([0x20, 2, 0, 0])); }
    else if (d[0] === 0x82) seen.sub = d.toString('latin1'); else if ((d[0] >> 4) === 3) seen.pubs.push({ first: d[0], text: d.toString('latin1', 2) });
  }));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const c = await new Promise(res => { const cl = mqttConnect({ host: '127.0.0.1', port: srv.address().port, secure: false, username: 'u', password: 'p', clientId: 'w1',
    topics: ['a/telemetry', 'a/status'], will: { topic: 'srv/status', payload: 'offline', retain: true }, onMessage() {}, onConnect: () => res(cl) }); });
  await new Promise(r => setTimeout(r, 80)); c.publish('srv/status', 'online', true); await new Promise(r => setTimeout(r, 200));   // separate TCP chunks
  assert.ok(seen.connect.includes('srv/status') && seen.connect.includes('offline')); assert.equal(seen.willFlags & 0x24, 0x24);   // will flag + will-retain
  assert.ok(seen.sub.includes('a/telemetry') && seen.sub.includes('a/status'));
  assert.equal(seen.pubs[0].first, 0x31); assert.ok(seen.pubs[0].text.includes('srv/status') && seen.pubs[0].text.includes('online'));
  c.close(); srv.close();
});
test('weather: parses current conditions + hourly outlook, rejects malformed responses', () => {
  const now = Date.parse('2026-10-24T08:30:00Z');
  const j = { current: { time: '2026-10-24T08:15', temperature_2m: 27.4, relative_humidity_2m: 71, precipitation: 0.4, rain: 0.4, weather_code: 61, cloud_cover: 88, wind_speed_10m: 12.5, wind_direction_10m: 140, is_day: 1 },
    hourly: { time: ['2026-10-24T08:00', '2026-10-24T09:00', '2026-10-24T10:00', '2026-10-26T10:00'], precipitation_probability: [40, 60, null, 10], precipitation: [0.2, 1.1, 0.5, 9] } };
  const w = parseWeather(j, { lat: 1, lon: 2, label: 'x' }, now);
  assert.equal(w.current.summary, 'Light rain'); assert.equal(w.current.rainMm, 0.4); assert.equal(w.observedAt, Date.parse('2026-10-24T08:15:00Z'));
  assert.equal(w.hourly.length, 3); assert.ok(Math.abs(w.next24hMm - 1.6) < 1e-9);   // far-future hour excluded
  assert.throws(() => parseWeather({}, {}, now), /Unexpected/); assert.throws(() => parseWeather(null, {}, now));
  assert.match(weatherUrl({ lat: 26.47, lon: 84.44 }).href, /latitude=26.47.*timezone=UTC/);
});
