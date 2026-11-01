import { useEffect, useState, type ReactNode } from 'react';
import { get, post, url, useNow, usePoll, fmtAge, fmtTime, LEVELS, type LatestRes, type Freshness, type Mode } from './api';
import { REASON_TEXT, espOnline, feedUsable, mergeLatest, useLiveFeed } from './feed';
import Alerts from './pages/Alerts';
import LocalDevice from './pages/LocalDevice';
import SystemInfo from './pages/SystemInfo';
import Trends from './pages/Trends';

const I = (d: string): ReactNode => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
const NAV = [['Local Device', 'M3 12h4l3-8 4 16 3-8h4'], ['Alert History', 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0'],
  ['Trends & Reports', 'M3 3v18h18M7 15l4-4 3 3 5-6'], ['System Information', 'M12 8h.01M11 12h1v5h1M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20']] as const;
type Page = (typeof NAV)[number][0];
export const FRESH_LABEL: Record<Freshness, string> = { online: 'Online', stale: 'Stale data', offline: 'Offline', 'no-data': 'No data' };
const stored = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };

/** Intro screen: shows the FloodSense lockup once per browser tab session, click to skip. */
function Splash({ onDone }: { onDone: () => void }) {
  const [out, setOut] = useState(false);
  useEffect(() => { const a = setTimeout(() => setOut(true), 2500), b = setTimeout(onDone, 3200); return () => { clearTimeout(a); clearTimeout(b); }; }, [onDone]);
  return (
    <div className={out ? 'splash out' : 'splash'} onClick={() => { setOut(true); setTimeout(onDone, 450); }} role="presentation">
      <div className="splash-in"><img src="/brand/lockup.png" alt="FloodSense: IoT Flood Alert and Management System" /><div className="splash-bar"><i /></div><p>Connecting to the device…</p></div>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<Page>('Local Device');
  const [theme, setTheme] = useState<'dark' | 'light'>(stored('ts-theme', 'dark') === 'light' ? 'light' : 'dark');
  const [mode, setMode] = useState<Mode>(stored('ts-mode', 'live') === 'demo' ? 'demo' : 'live');
  const [present, setPresent] = useState(false);
  const [splash, setSplash] = useState(() => { try { return sessionStorage.getItem('fs-splash') !== '1'; } catch { return true; } });
  const now = useNow();
  useEffect(() => { document.documentElement.dataset.theme = theme; save('ts-theme', theme); }, [theme]);
  useEffect(() => save('ts-mode', mode), [mode]);
  useEffect(() => {                                            // P = presentation view, Esc = leave it
    const k = (e: KeyboardEvent) => { if ((e.target as HTMLElement)?.tagName === 'INPUT') return; if (e.key === 'Escape') setPresent(false); else if (e.key.toLowerCase() === 'p' && !e.ctrlKey && !e.metaKey) setPresent(v => !v); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, []);

  const poll = usePoll<LatestRes>(s => get(url('/api/local/latest', mode), s), 5000, [mode]);
  const feed = useLiveFeed(mode === 'live');
  const esp = mode === 'live' ? espOnline(feed, now) : null;      // true = ESP alive, false = offline (saved data), null = no presence info
  const latest = { ...poll, data: mode === 'live' ? mergeLatest(poll.data, feed, now) : poll.data, error: esp === true ? null : poll.error };
  const d = latest.data, age = d?.lastTelemetryAt ? now - Date.parse(d.lastTelemetryAt) : null;
  const level = d?.latest?.level ?? null, alerting = level != null && level >= 2 && esp !== false;

  return (
    <div className={present ? 'app present' : 'app'}>
      {splash && <Splash onDone={() => { setSplash(false); try { sessionStorage.setItem('fs-splash', '1'); } catch { /* ignore */ } }} />}
      <aside className="side" aria-label="Main navigation">
        <div className="brand"><span className="logo-tile"><img src="/brand/mark.png" alt="" /></span>
          <div><b>Flood<span>Sense</span></b><small>IoT Flood Alert &amp; Management</small></div></div>
        <nav>{NAV.map(([n, ic]) => <button key={n} className={n === page ? 'nav on' : 'nav'} aria-current={n === page ? 'page' : undefined} onClick={() => setPage(n)}><span className="nav-l">{I(ic)}{n}</span></button>)}</nav>
        <p className="tagline">Monitor <i /> Detect <i /> Alert <i /> Protect</p>
        <svg className="side-waves" viewBox="0 0 240 70" preserveAspectRatio="none" aria-hidden>
          <g className="sw b"><path d="M0,34 q30,-20 60,0 t60,0 t60,0 t60,0 t60,0 t60,0 t60,0 V70 H0Z" /></g><g className="sw a"><path d="M0,42 q30,-18 60,0 t60,0 t60,0 t60,0 t60,0 t60,0 t60,0 V70 H0Z" /></g></svg>
        <p className="disclaimer">Academic prototype. Not an official flood warning or a certified dam-control system.</p>
      </aside>

      <div className="main">
        <header className="top">
          <div className="crumbs">
            <div className="seg" role="group" aria-label="Data mode">
              <button className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>Prototype · Live</button>
              <button className={mode === 'demo' ? 'on demo' : ''} onClick={() => setMode('demo')}>Demo · simulated</button></div>
            <span className="muted loc">{d?.label ?? 'Gandak River, Bihar — Prototype Demonstration Location'}</span>
          </div>
          <div className="top-r">
            {esp === true && <span className="badge live-chip" title="Heartbeat received over MQTT about once per second"><span className="dot" />ESP ONLINE · LIVE</span>}
            {esp === false && <span className="badge f-offline" title={feed.presence ? REASON_TEXT[feed.presence.reason] : undefined}><span className="dot" />ESP OFFLINE · saved data</span>}
            {mode === 'live' && feed.state === 'connecting' && !feedUsable(feed, now) && <span className="badge f-stale" title="The live stream cannot connect. Showing ThingSpeak data, about 20 s behind.">Live feed unavailable · using ThingSpeak</span>}
            {d && esp === null && <span className={`badge f-${d.freshness.status}`}><span className="dot" />Device: {FRESH_LABEL[d.freshness.status]}{age != null && ` · ${fmtAge(age)} ago`}</span>}
            <span className="muted">{esp === true ? 'Streaming' : esp === false ? 'Showing saved data' : latest.at ? `Checked ${fmtTime(latest.at)}` : 'Connecting…'}</span>
            <span className={alerting ? 'bell on' : 'bell'} role="status" aria-label={alerting ? `Active alert: ${LEVELS[level!]}` : 'No active alerts'}>{alerting ? `⚠ ${LEVELS[level!]}` : 'No active alert'}</span>
            <button className="ghost" onClick={() => setPresent(true)} title="Presentation view (P)">⛶ Present</button>
            <button className="ghost" onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))} aria-label="Toggle theme">{theme === 'dark' ? '☀ Light' : '☾ Dark'}</button>
          </div>
        </header>
        {mode === 'demo' && <div className="demo-bar" role="status"><b>DEMO MODE</b> Simulated scenario, not real telemetry. Nothing is sent to the ESP32, ThingSpeak or Telegram.
          <button className="ghost" onClick={() => post('/api/demo/reset')}>Restart scenario</button></div>}
        <main className="content" key={`${page}-${mode}`}>
          {page === 'Local Device' ? <LocalDevice latest={latest} now={now} mode={mode} liveRows={feed.buffer} esp={esp} presence={feed.presence} />
            : page === 'Alert History' ? <Alerts mode={mode} />
            : page === 'Trends & Reports' ? <Trends mode={mode} now={now} liveRows={feed.buffer} />
            : <SystemInfo />}
        </main>
        {present && <button className="present-exit" onClick={() => setPresent(false)}>Exit presentation · Esc</button>}
      </div>
    </div>
  );
}
