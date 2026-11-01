# FloodSense live feed (MQTT) – setup

Why: ThingSpeak's free tier accepts one write per 15 s, so it can never be real time. The ESP32 now ALSO publishes a
1-second sample to an MQTT broker. The backend subscribes and pushes samples to the browser (Server-Sent Events).
ThingSpeak stays as history + fallback. If the live feed is silent for > 5 s the dashboard says so and uses ThingSpeak.

1. Broker (free): create a HiveMQ Cloud Serverless cluster. Note the cluster host name (…s1.eu.hivemq.cloud), TLS port 8883.
2. In Access Management create TWO credentials and give each ONLY these topics (labels may differ slightly):
   - esp32:              publish   tidesignal/proto1/telemetry, tidesignal/proto1/status
                         subscribe tidesignal/server/status, tidesignal/proto1/ack
   - tidesignal-server:  subscribe tidesignal/proto1/telemetry, tidesignal/proto1/status
                         publish   tidesignal/server/status, tidesignal/proto1/ack
   (If you cannot restrict by topic, a publish+subscribe credential works too, just less tightly.)
3. ESP32 (Wokwi or hardware): in sketch.ino set MQTT_HOST, MQTT_USER, MQTT_PASS (the esp32 credential).
   Add "PubSubClient" to libraries.txt (already included). Leave MQTT_HOST untouched to disable the feed.
4. Server: in .env set MQTT_HOST, MQTT_USER, MQTT_PASS (the tidesignal-server credential), MQTT_PORT=8883. Restart `npm run server`.
5. Open the dashboard in "Prototype · ThingSpeak" mode. The header shows LIVE · MQTT. http://localhost:8787/api/health shows stream.brokerConnected.

Notes
- Never put the MQTT password in the browser or in git. Only the server .env and your local sketch hold it.
- The sketch uses setInsecure(): traffic is encrypted but the broker's identity is not verified (acceptable for a class demo).
  For verification use setCACert() with the ISRG Root X1 certificate.
- Keep the Wokwi tab visible: browsers slow down hidden tabs, which looks like lag.
- Telegram alerts and ThingSpeak uploads are unchanged.

Presence (who is online?)
- ESP32 -> server: telemetry every 1 s is the heartbeat. On connect the ESP publishes retained "online" on tidesignal/proto1/status
  and registers a last-will "offline"; if it vanishes, the broker publishes that last-will for it (~15 s).
- Server -> ESP32: the server publishes retained "online"/"offline" on tidesignal/server/status and an ack every 5 s.
  The ESP reports whether it hears the server (field "srv"); the dashboard shows it on the "ESP <-> Server link" card.
- The dashboard says "ESP offline" when: no heartbeat for ESP_TIMEOUT_MS (default 15000), the broker reported the last-will,
  or the server lost the broker. A value that simply stays constant never makes the device stale.
- While offline it shows SAVED data (newest of the last live sample and ThingSpeak) and says so. It returns to live by itself.

Weather: rain and weather come from Open-Meteo (model data for WEATHER_LAT/WEATHER_LON in .env), not from a sensor.
