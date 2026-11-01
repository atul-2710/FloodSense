import { TH } from '../api';

export default function SystemInfo() {
  return (
    <div className="page">
      <div><h2>System Information</h2><p className="muted">Where the dashboard's numbers come from, and the firmware constants it uses.</p></div>

      <section className="panel about rise"><img src="/brand/lockup.png" alt="FloodSense: IoT Flood Alert and Management System" />
        <div><h3>About FloodSense</h3><p>FloodSense is an IoT flood-monitoring and early-warning prototype. An ESP32 measures the distance to a water surface with an ultrasonic sensor, classifies the risk (SAFE, WATCH, WARNING, DANGER), moves a demonstration dam gate and sends Telegram alerts. This dashboard shows the device live over MQTT, keeps history in ThingSpeak and adds weather context from Open-Meteo.</p>
          <p className="note">First-semester engineering project, Chandigarh University. Demonstration location label: Gandak River, Bihar. The prototype is not deployed at the river.</p></div></section>

      <section className="panel"><h3>Hardware pin map</h3>
        <table><thead><tr><th>Part</th><th>ESP32 pin</th></tr></thead><tbody>
          <tr><td>HC-SR04 TRIG / ECHO (via 1 kΩ + 2 kΩ divider)</td><td>D32 / D34</td></tr><tr><td>LEDs green / yellow / red</td><td>D25 / D26 / D27</td></tr>
          <tr><td>Buzzer (via BC547)</td><td>D14</td></tr><tr><td>Servo gate 1 / gate 2</td><td>D13 / D33</td></tr></tbody></table></section>


      <section className="panel"><h3>Data source</h3>
        <p><b>ESP32 prototype telemetry</b> via ThingSpeak, read by the FloodSense backend (the browser never sees the channel keys).</p>
        <ul className="note">
          <li>Class: prototype (Wokwi simulation or lab hardware). Never a river measurement.</li>
          <li>Upload rate: set by the sketch (<code>CLOUD_EVERY_MS</code>). ThingSpeak's free tier accepts one update per 15 s.</li>
          <li>Freshness is computed from the newest received entry, not from whether the dashboard is open.</li>
          <li>Fields: 1 distance (cm), 2 level, 4 gate angle, 5 gate target, 6 rapid-rise flag, 8 sensor OK (3 and 7 unused: rain sensor removed).</li>
        </ul></section>

      <section className="panel"><h3>Firmware constants used by the charts</h3>
        <table><thead><tr><th>Setting</th><th>Value</th></tr></thead><tbody>
          <tr><td>WATCH when distance ≤</td><td>{TH.watch} cm</td></tr>
          <tr><td>WARNING when distance ≤</td><td>{TH.warning} cm</td></tr>
          <tr><td>DANGER when distance ≤</td><td>{TH.danger} cm</td></tr>
          <tr><td>Gate range</td><td>0 to {TH.gateMax}°</td></tr></tbody></table>
        <p className="note">Distance is measured from the sensor to the water surface. A smaller distance means higher water. It is not water depth.</p></section>

      <section className="panel"><h3>Limits</h3>
        <p className="note">FloodSense is an academic prototype. It is not an official flood-warning service, and the servo gate is a laboratory demonstration, not a validated dam-control system.</p></section>
    </div>
  );
}
