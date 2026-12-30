/* ============================================================================
   CARDIOCHAIN — wiring diagnostic firmware (added by self-test suite)
   Emits fast, machine-parseable lines so the host harness (cc_selftest.ps1)
   can assert each wire independently:

     WIRING lop=<0|1> lon=<0|1> raw=<0..4095>

   lop = AD8232 LO+  on GPIO32   (leads-off comparator, HIGH = that lead off)
   lon = AD8232 LO-  on GPIO33
   raw = AD8232 OUTPUT on GPIO34 (12-bit ADC, ECG centred ~2048 when contact good)
   50 Hz so a few seconds gives a solid statistical sample.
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
  Serial.println("CARDIOCHAIN-WIRING v1 pins ecg=34 lop=32 lon=33 fs=50");
}

void loop() {
  int lop = digitalRead(PIN_LOP);
  int lon = digitalRead(PIN_LON);
  int raw = analogRead(PIN_ECG);
  Serial.print("WIRING lop="); Serial.print(lop);
  Serial.print(" lon=");       Serial.print(lon);
  Serial.print(" raw=");       Serial.println(raw);
  delay(20);   // 50 Hz
}
