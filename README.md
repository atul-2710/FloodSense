# FloodSense – IoT Flood Alert & Management System (dashboard)

Monitor · Detect · Alert · Protect. ESP32 prototype + live MQTT feed + ThingSpeak history + Open-Meteo weather.

## Run it
```
cp .env.example .env        # fill in the values (never commit .env)
npm run server              # backend on http://localhost:8787
cd web && npm install && npm run dev      # dashboard on http://localhost:5173
npm test                    # 35 backend tests (run in the project root)
```
Production build: `cd web && npm run build` (output in `web/dist`).

## Expo checklist
1. Start the backend and the dashboard; open http://localhost:5173 (a ~3 s logo intro plays once per tab).
2. Header switch: **Prototype · Live** (real ESP32) or **Demo · simulated** (scripted SAFE→DANGER scenario; never touches the ESP32, ThingSpeak or Telegram).
3. Press **P** (or the Present button) for a large projector view; **Esc** leaves it.
4. If the ESP32 drops, the page says **ESP OFFLINE**, shows saved data (ThingSpeak / last live sample) and recovers by itself.
5. **Trends & Reports**: Export CSV, Print report (prints in light theme with the FloodSense header).

## Where things are
- `sketch.ino` / `hardware/` – final firmware (pins: TRIG D32, ECHO D34, LEDs D25/26/27, buzzer D14 via BC547, servos D13/D33).
- `server/` – API: ThingSpeak history, MQTT live feed + presence, weather. `web/` – React dashboard.
- `README-LIVE-FEED.md` – HiveMQ/MQTT setup and the presence protocol. MQTT topics keep the prefix `tidesignal/` so the sketch, broker permissions and server stay in sync.
- `web/public/brand/` – logo, favicons, web manifest.

## Honest limits
Lab prototype: readings are distances in a model, not river measurements; the servo gate is a demonstration; weather is model data for a grid point
(set WEATHER_LAT / WEATHER_LON in `.env`). Not an official flood warning.
