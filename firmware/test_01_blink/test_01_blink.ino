/* ============================================================================
   TEST 1 — toolchain and upload check (no sensor needed)
   Upload this first. If the onboard LED blinks and the Serial Monitor prints
   a counter, your board, driver, USB cable and Arduino setup are all working.
   Most ESP32-WROOM DevKits have a usable LED on GPIO2; if nothing blinks,
   the counter in the Serial Monitor still proves the upload path works.
   ============================================================================ */
const int LED = 2;
uint32_t n = 0;

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
  delay(300);
  Serial.println("CARDIOCHAIN TEST 1 — blink + serial OK");
}

void loop() {
  digitalWrite(LED, HIGH); delay(300);
  digitalWrite(LED, LOW);  delay(300);
  Serial.print("alive ");
  Serial.println(n++);
}
