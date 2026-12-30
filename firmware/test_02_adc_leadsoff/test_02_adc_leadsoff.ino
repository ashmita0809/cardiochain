/* ============================================================================
   TEST 2 — ADC and leads-off wiring check (sensor connected, on your body)
   Upload this after wiring the AD8232. It prints human-readable diagnostics
   at 5 Hz instead of the raw stream, so you can confirm the wiring before you
   switch to the real firmware.

   What you should see, in the Arduino Serial Monitor at 115200 baud:
     - Electrodes OFF your body:   "LEADS-OFF"  (LO+ or LO- is HIGH)
     - Electrodes ON, sitting still: a value roughly in the 1500..2600 range
       that wobbles a little with each heartbeat
     - If the value is pinned near 0 or near 4095, the OUTPUT pin is mis-wired
       or the module has no 3.3 V power.
   ============================================================================ */

const int PIN_ECG = 34;
const int PIN_LOP = 32;
const int PIN_LON = 33;

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LOP, INPUT);
  pinMode(PIN_LON, INPUT);
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);
  delay(300);
  Serial.println("CARDIOCHAIN TEST 2 — ADC + leads-off diagnostics");
}

void loop() {
  bool lop = digitalRead(PIN_LOP);
  bool lon = digitalRead(PIN_LON);
  int  v   = analogRead(PIN_ECG);

  if (lop || lon) {
    Serial.print("LEADS-OFF   LO+=");
    Serial.print(lop);
    Serial.print(" LO-=");
    Serial.print(lon);
    Serial.print("   raw=");
    Serial.println(v);
  } else {
    Serial.print("contact OK  raw=");
    Serial.print(v);
    Serial.print("   ");
    // crude bar so a heartbeat is visible even in the plain monitor
    int bar = map(constrain(v, 1400, 2700), 1400, 2700, 0, 40);
    for (int i = 0; i < bar; i++) Serial.print('#');
    Serial.println();
  }
  delay(200);   // 5 Hz, readable
}
