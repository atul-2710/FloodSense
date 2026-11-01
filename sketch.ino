/*
  Flood Management and Alert System  (ESP32)  -  Dam gate + IoT + live MQTT link

  Alert side : median-filtered level, 4 levels, LEDs, buzzer, Telegram, ThingSpeak, MQTT live feed
  Management : servo spillway gate that opens in steps as the water rises,
               and opens ONE STEP EARLY when the rate-of-rise detector fires
               (predictive release).

  Gate angle by level:  SAFE 0 | WATCH 30 | WARNING 60 | DANGER 90 degrees

  Pins
    D32 HC-SR04 TRIG   D34 HC-SR04 ECHO (via 1k/2k divider, input-only pin)
    D25/D26/D27 LEDs (green/yellow/red, 220 ohm)
    D14 -> 1k -> BC547 base -> active buzzer on the battery rail (1N4007 across the buzzer)
    D13 Servo signal (gate 1)   D33 Servo signal (gate 2)
  Power: ESP32 + HC-SR04 from USB 5 V (VIN). Servos + buzzer from the separate battery. Grounds joined.

  Libraries: ESP32Servo, PubSubClient
  (Rain sensor and OLED were removed. Rain/weather now come from a weather API in the dashboard.)
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <PubSubClient.h>   // MQTT live feed (library: PubSubClient by Nick O'Leary)
#include <ESP32Servo.h>
#include <time.h>

// =================== USER SETTINGS ===================
const char* WIFI_SSID  = "Wokwi-GUEST";            // change on real hardware
const char* WIFI_PASS  = "";
const char* BOT_TOKEN  = "YOUR_BOT_TOKEN";         // from @BotFather
const char* CHAT_ID    = "YOUR_CHAT_ID";           // from @userinfobot
const char* TS_API_KEY = "YOUR_THINGSPEAK_WRITE_KEY";

const float TH[3] = {30.0, 20.0, 10.0};            // WATCH, WARNING, DANGER (cm from sensor)
const float HYST  = 2.0;

const unsigned long RISE_WINDOW_MS = 30000;        // use 60000+ on real hardware
const float RISE_CM = 3.0;

const int GATE_ANGLE[4] = {0, 30, 60, 90};         // gate opening per level
const unsigned long GATE_STEP_MS = 15;             // slow, smooth movement (lower current spikes)

const unsigned long READ_EVERY_MS  = 500;
const unsigned long CLOUD_EVERY_MS = 20000;
// ---- Live feed over MQTT (HiveMQ Cloud). Use a publish-only credential for this device. ----
const char* MQTT_HOST  = "YOUR_CLUSTER.s1.eu.hivemq.cloud";   // leave as-is to disable the live feed
const int   MQTT_PORT  = 8883;                                // TLS
const char* MQTT_USER  = "YOUR_MQTT_USER";
const char* MQTT_PASS  = "YOUR_MQTT_PASSWORD";
const char* MQTT_TOPIC = "tidesignal/proto1/telemetry";       // must match MQTT_TOPIC in the server .env
const unsigned long MQTT_EVERY_MS = 1000;
const unsigned long MQTT_RETRY_MS = 5000;
const unsigned long WIFI_RETRY_MS  = 15000;
// =====================================================

const int TRIG = 32, ECHO = 34;                    // D34 is input-only: fine for the echo line
const int LED_G = 25, LED_Y = 26, LED_R = 27;
const int BUZZ = 14;                                // drives a BC547 (active-high: HIGH = buzzer on)
const int GATE_PIN = 13;
const int GATE2_PIN = 33;                           // second spillway gate, mirrors gate 1

const char* LEVEL_NAME[4]  = {"SAFE", "WATCH", "WARNING", "DANGER"};
const char* LEVEL_EMOJI[4] = {"\xE2\x9C\x85", "\xF0\x9F\x91\x80", "\xE2\x9A\xA0\xEF\xB8\x8F", "\xF0\x9F\x9A\xA8"};

Servo gateServo;
Servo gateServo2;

int   level = 0;
float distanceCm = -1;
unsigned long lastGoodRead = 0;                    // millis() of last valid ultrasonic read
const unsigned long SENSOR_STALE_MS = 5000;        // no valid echo for this long = sensor fault

float refDistance = -1;
unsigned long refTime = 0;
bool risingFast = false;

int gateAngle = 0, gateTarget = 0;
unsigned long lastGateStep = 0;

unsigned long lastRead = 0, lastCloud = 0, lastWifiTry = 0;

// ---------- Buzzer helpers ----------
// BUZZER_ACTIVE 1 = real ACTIVE buzzer (own oscillator: just switch the pin on/off).
// BUZZER_ACTIVE 0 = passive buzzer or the Wokwi buzzer part (needs a tone, otherwise it stays silent).
// BUZZER_ACTIVE_LOW 1 = module that sounds when the signal pin is LOW (many 3-pin buzzer modules do).
#define BUZZER_ACTIVE 1                            // real hardware: active buzzer via BC547. Set to 0 only to HEAR the buzzer in Wokwi.
#define BUZZER_ACTIVE_LOW 0
void buzzerOn() {
#if BUZZER_ACTIVE
  digitalWrite(BUZZ, BUZZER_ACTIVE_LOW ? LOW : HIGH);
#else
  tone(BUZZ, 2000);
#endif
}
void buzzerOff() {
#if BUZZER_ACTIVE
  digitalWrite(BUZZ, BUZZER_ACTIVE_LOW ? HIGH : LOW);
#else
  noTone(BUZZ);
#endif
}

// ---------- Sensors ----------
float readDistanceOnce() {
  digitalWrite(TRIG, LOW);  delayMicroseconds(2);
  digitalWrite(TRIG, HIGH); delayMicroseconds(10);
  digitalWrite(TRIG, LOW);
  long t = pulseIn(ECHO, HIGH, 30000);
  if (t == 0) return -1;
  return t * 0.0343 / 2.0;
}

float readDistanceMedian() {
  float v[5];
  int n = 0;
  for (int i = 0; i < 5; i++) {
    float d = readDistanceOnce();
    if (d > 0) v[n++] = d;
    delay(30);
  }
  if (n < 3) return -1;
  for (int i = 1; i < n; i++) {
    float key = v[i]; int j = i - 1;
    while (j >= 0 && v[j] > key) { v[j + 1] = v[j]; j--; }
    v[j + 1] = key;
  }
  return v[n / 2];
}

int computeLevel(float d, int current) {
  int lvl = 0;
  for (int i = 0; i < 3; i++) if (d <= TH[i]) lvl = i + 1;
  if (lvl < current) {
    lvl = (d <= TH[current - 1] + HYST) ? current : current - 1;
  }
  return lvl;
}

// ---------- Gate control ----------
// Gate follows the level; if water is rising fast, open one step early.
int gateLevelFor(int lvl, bool rising) {
  if (rising && lvl < 3) return lvl + 1;
  return lvl;
}

void updateGate(unsigned long now) {
  if (now - lastGateStep < GATE_STEP_MS) return;
  lastGateStep = now;
  if (gateAngle < gateTarget)      gateAngle++;
  else if (gateAngle > gateTarget) gateAngle--;
  else return;
  gateServo.write(gateAngle);
  gateServo2.write(gateAngle);
}

// ---------- Time ----------
String timeStr() {
  struct tm t;
  if (!getLocalTime(&t, 10)) return "--:--:--";
  char b[24];
  strftime(b, sizeof(b), "%d-%b %H:%M:%S", &t);
  return String(b);
}

// ---------- Telegram ----------
String urlEncode(const String& s) {
  String out;
  char buf[4];
  for (size_t i = 0; i < s.length(); i++) {
    uint8_t c = (uint8_t)s[i];
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') out += (char)c;
    else { snprintf(buf, sizeof(buf), "%%%02X", c); out += buf; }
  }
  return out;
}

void sendTelegram(const String& msg) {
  if (WiFi.status() != WL_CONNECTED) return;
  if (strcmp(BOT_TOKEN, "YOUR_BOT_TOKEN") == 0) {
    Serial.println("[TG] token not set, skipping: " + msg);
    return;
  }
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient https;
  String url = String("https://api.telegram.org/bot") + BOT_TOKEN +
               "/sendMessage?chat_id=" + CHAT_ID + "&text=" + urlEncode(msg);
  if (https.begin(client, url)) {
    https.setTimeout(5000);
    int code = https.GET();
    Serial.printf("[TG] HTTP %d\n", code);
    https.end();
  }
}

// ---------- ThingSpeak ----------
// field1 distance cm (omitted if sensor faulty) | field2 level 0-3 | field3 unused (was rain ADC)
// field4 actual gate angle | field5 gate target | field6 rapid-rise 0/1
// field7 unused (was raining) | field8 sensor OK 0/1
void sendThingSpeak() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (strcmp(TS_API_KEY, "YOUR_THINGSPEAK_WRITE_KEY") == 0) return;
  bool sensorOK = (lastGoodRead != 0) && (millis() - lastGoodRead < SENSOR_STALE_MS);
  HTTPClient http;
  String url = String("http://api.thingspeak.com/update?api_key=") + TS_API_KEY;
  if (sensorOK) url += "&field1=" + String(distanceCm, 1);   // never re-upload a stale distance
  url += "&field2=" + String(level) +
         "&field4=" + String(gateAngle) +
         "&field5=" + String(gateTarget) +
         "&field6=" + String(risingFast ? 1 : 0) +
         "&field8=" + String(sensorOK ? 1 : 0);
  http.begin(url);
  http.setTimeout(4000);
  int code = http.GET();
  Serial.printf("[TS] HTTP %d\n", code);
  http.end();
}

// ---------- Setup ----------
WiFiClientSecure mqttNet;
PubSubClient mqtt(mqttNet);
unsigned long lastMqtt = 0, lastMqttTry = 0, lastAck = 0;
uint32_t mqttSeq = 0;
bool serverOnline = false;                      // last retained status published by the TideSignal server

// Topics (must match the server .env). Presence works like this:
//   <base>/status  retained "online" when this device connects; the broker publishes the retained last-will "offline" if we die.
//   <base>/telemetry  1 s heartbeat + data.
//   server/status  retained "online"/"offline" from the server;  <base>/ack  the server acknowledges us every ~5 s.
const char* TOPIC_STATUS = "tidesignal/proto1/status";
const char* TOPIC_SERVER = "tidesignal/server/status";
const char* TOPIC_ACK    = "tidesignal/proto1/ack";
const unsigned long ACK_TIMEOUT_MS = 15000;

void onMqttMessage(char* topic, byte* payload, unsigned int len) {
  if (strcmp(topic, TOPIC_ACK) == 0) lastAck = millis();
  else if (strcmp(topic, TOPIC_SERVER) == 0) serverOnline = (len == 6 && memcmp(payload, "online", 6) == 0);
}

// Publishes a small JSON sample once per second. Never blocks for long: connects at most every 5 s.
void mqttLoop(unsigned long now) {
  if (strcmp(MQTT_HOST, "YOUR_CLUSTER.s1.eu.hivemq.cloud") == 0) return;
  if (WiFi.status() != WL_CONNECTED) return;
  if (!mqtt.connected()) {
    if (now - lastMqttTry < MQTT_RETRY_MS) return;
    lastMqttTry = now;
    String id = "tidesignal-esp32-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    // Last-will: if this device vanishes, the broker itself marks it offline.
    if (!mqtt.connect(id.c_str(), MQTT_USER, MQTT_PASS, TOPIC_STATUS, 0, true, "offline")) {
      Serial.printf("MQTT connect failed, rc=%d\n", mqtt.state());
      return;
    }
    mqtt.publish(TOPIC_STATUS, "online", true);
    mqtt.subscribe(TOPIC_SERVER);
    mqtt.subscribe(TOPIC_ACK);
    Serial.println("MQTT connected (status: online)");
  }
  mqtt.loop();
  if (now - lastMqtt < MQTT_EVERY_MS) return;
  lastMqtt = now;
  bool sensorOK = (lastGoodRead != 0) && (now - lastGoodRead < SENSOR_STALE_MS);
  bool srvOK = serverOnline && lastAck != 0 && (now - lastAck < ACK_TIMEOUT_MS);   // does the server answer us?
  char dist[16];
  if (sensorOK) snprintf(dist, sizeof(dist), "%.1f", distanceCm); else strcpy(dist, "null");   // never publish a stale distance
  char msg[200];
  snprintf(msg, sizeof(msg),
           "{\"seq\":%lu,\"d\":%s,\"lvl\":%d,\"gate\":%d,\"tgt\":%d,\"rise\":%d,\"ok\":%d,\"srv\":%d,\"up\":%lu,\"rssi\":%d}",
           (unsigned long)(++mqttSeq), dist, level, gateAngle, gateTarget,
           risingFast ? 1 : 0, sensorOK ? 1 : 0, srvOK ? 1 : 0, now / 1000, WiFi.RSSI());
  mqtt.publish(MQTT_TOPIC, msg);   // QoS 0, not retained: a missed sample is simply replaced by the next one
}

void setup() {
  Serial.begin(115200);
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
  pinMode(LED_G, OUTPUT);
  pinMode(LED_Y, OUTPUT);
  pinMode(LED_R, OUTPUT);
  pinMode(BUZZ, OUTPUT);
  buzzerOff();                                        // silent at boot (important for active-low modules)

  gateServo.setPeriodHertz(50);
  gateServo.attach(GATE_PIN, 500, 2400);
  gateServo.write(0);                                 // gate starts closed
  gateServo2.setPeriodHertz(50);
  gateServo2.attach(GATE2_PIN, 500, 2400);
  gateServo2.write(0);

  mqttNet.setInsecure();      // TLS-encrypted but server identity is NOT verified. For a certificate check use mqttNet.setCACert(<ISRG Root X1 PEM>).
  mqttNet.setTimeout(3);
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(256);
  mqtt.setKeepAlive(10);                     // broker declares us dead ~15 s after a silent drop
  mqtt.setCallback(onMqttMessage);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 10000) delay(250);

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("Wi-Fi connected");
    configTime(19800, 0, "pool.ntp.org", "time.nist.gov");
    sendTelegram("System online. Flood alert and dam gate control started at " + timeStr());
  } else {
    Serial.println("Wi-Fi failed, running in local-only mode");
  }
}

// ---------- Main loop ----------
void loop() {
  unsigned long now = millis();

  if (WiFi.status() != WL_CONNECTED && now - lastWifiTry > WIFI_RETRY_MS) {
    lastWifiTry = now;
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASS);
  }

  mqttLoop(now);

  // ---- 1. Sensors every 500 ms ----
  if (now - lastRead >= READ_EVERY_MS) {
    lastRead = now;
    String alertMsg = "";

    float d = readDistanceMedian();
    if (d > 0) {
      distanceCm = d;
      lastGoodRead = now;
      int newLevel = computeLevel(d, level);
      if (newLevel != level) {
        level = newLevel;
        alertMsg += String(LEVEL_EMOJI[level]) + " Water level: " + LEVEL_NAME[level] +
                    " (" + String(d, 1) + " cm from sensor)\n";
      }

      if (refDistance < 0) { refDistance = d; refTime = now; }
      else if (now - refTime >= RISE_WINDOW_MS) {
        float rise = refDistance - d;
        bool fast = (rise >= RISE_CM);
        if (fast && !risingFast) {
          alertMsg += "\xF0\x9F\x93\x88 Water rising fast: +" + String(rise, 1) +
                      " cm in " + String(RISE_WINDOW_MS / 1000) +
                      " s. Gate pre-opening.\n";
        }
        risingFast = fast;
        refDistance = d;
        refTime = now;
      }
    }

    // Decide gate target (follows level, one step early if rising fast)
    int newTarget = GATE_ANGLE[gateLevelFor(level, risingFast)];
    if (newTarget != gateTarget) {
      gateTarget = newTarget;
      alertMsg += "\xF0\x9F\x9A\xAA Dam gate moving to " + String(gateTarget) + "\xC2\xB0\n";
    }

    Serial.printf("Dist: %.1f cm | Level: %s | Gate: %d/%d deg | Rising: %s | MQTT: %s | Server: %s\n",
                  distanceCm, LEVEL_NAME[level], gateAngle, gateTarget, risingFast ? "YES" : "no",
                  mqtt.connected() ? "up" : "down", (serverOnline && lastAck && millis() - lastAck < ACK_TIMEOUT_MS) ? "acks" : "silent");

    if (alertMsg.length() > 0) sendTelegram(alertMsg + timeStr());
  }

  // ---- 2. Cloud upload every 20 s ----
  if (now - lastCloud >= CLOUD_EVERY_MS) {
    lastCloud = now;
    sendThingSpeak();
  }

  // ---- 3. Gate movement (smooth, one degree at a time) ----
  updateGate(now);

  // ---- 4. Local alerts ----
  bool beepFast  = (now / 250) % 2;

  digitalWrite(LED_G, level == 0);
  digitalWrite(LED_R, level == 3);

  if (level == 1 || level == 2)        digitalWrite(LED_Y, HIGH);
  else                                 digitalWrite(LED_Y, LOW);

  if (level == 3)                      buzzerOn();
  else if (level == 2 && beepFast)     buzzerOn();
  else                                 buzzerOff();

  delay(20);
}
