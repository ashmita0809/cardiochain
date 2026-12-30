/* ============================================================================
   CardioChain — ECG front-end firmware (v3)
   Board : ESP32-WROOM DevKit
   Sensor: AD8232 single-lead ECG module
   Role  : stream one raw ECG sample per line over USB serial at 250 Hz.
           "-1" on a line means the electrodes are off (leads-off detected).
   The browser reads this stream over Web Serial and runs the R-peak detector,
   so this sketch stays deliberately small — it only acquires and transmits.

   v2 added, without changing the sample format:
     - leads-off hysteresis: a single noisy comparator sample no longer blanks
       the trace; leads-off is entered after 3 consecutive flagged samples
       (12 ms) and left after 25 clean ones (100 ms);
     - one status line per second, starting with '#', for the electrode check:
         #S lop=<% of samples LO+ high> lon=<% LO- high> min=<adc> max=<adc> mean=<adc> pwr=<state>
       Numeric parsers ignore it (it is not a number).

   v3 adds a protected supply for the sensor on GPIO25. The AD8232 draws about
   0.17 mA, which a GPIO supplies easily, but a GPIO can only push a few mA: if
   the module's 3.3V and GND are shorted (or its 3.3V/GND wires are swapped) the
   pin sags instead of the board's 3V3 rail collapsing. The sketch reads the pin
   back, switches it off within ~12 ms when it sags, retries every 2 s, and
   reports pwr=ok | overload | settling. Wiring the module's 3.3V to 3V3 still
   works; GPIO25 then has nothing on it and reports ok.

   Wiring (match the AD8232 labels by NAME, not by position):
     AD8232 GND    -> ESP32 GND
     AD8232 3.3V   -> ESP32 GPIO25     (protected supply; or 3V3, never 5V)
     AD8232 OUTPUT -> ESP32 GPIO34     (ADC1_CH6, input-only analog pin)
     AD8232 LO+    -> ESP32 GPIO32
     AD8232 LO-    -> ESP32 GPIO33
     AD8232 SDN    -> leave unconnected (module keeps itself enabled)
   ============================================================================ */

#include "driver/gpio.h"

const int PIN_ECG = 34;          // AD8232 OUTPUT  -> GPIO34 (analog in)
const int PIN_LOP = 32;          // AD8232 LO+     -> GPIO32
const int PIN_LON = 33;          // AD8232 LO-     -> GPIO33
const gpio_num_t PIN_PWR = GPIO_NUM_25;   // AD8232 3.3V -> GPIO25 (protected supply)

const uint32_t FS        = 250;                   // sample rate (Hz)
const uint32_t PERIOD_US = 1000000UL / FS;        // 4000 us
const uint8_t  OFF_ENTER = 3;                     // flagged samples before reporting leads-off
const uint8_t  OFF_LEAVE = 25;                    // clean samples before reporting contact again
uint32_t nextTick = 0;

const uint16_t PWR_SETTLE = 13;                   // samples (~50 ms) for the module's capacitors to charge
const uint16_t PWR_RETRY  = 500;                  // samples (2 s) off after an overload
const uint8_t  PWR_TRIP   = 3;                    // consecutive sagging read-backs that count as overload
enum PwrState { PWR_OFF, PWR_SETTLING, PWR_ON };
PwrState pwrState = PWR_OFF;
uint16_t pwrTimer = PWR_RETRY;                    // first attempt on the first tick
uint8_t  pwrLow = 0;
bool     pwrTripped = false;                      // an overload happened in this status second

bool     leadsOff = true;
uint8_t  runHigh = 0, runLow = 0;

// one-second electrode statistics for the '#S' status line
uint16_t nStat = 0, nLop = 0, nLon = 0;
int      rawMin = 4095, rawMax = 0;
uint32_t rawSum = 0;

// Protected supply: on, let it settle, then switch off if the pin can't hold HIGH.
void powerTick() {
  switch (pwrState) {
    case PWR_OFF:
      if (++pwrTimer >= PWR_RETRY) { gpio_set_level(PIN_PWR, 1); pwrState = PWR_SETTLING; pwrTimer = 0; }
      break;
    case PWR_SETTLING:
      if (++pwrTimer >= PWR_SETTLE) { pwrState = PWR_ON; pwrLow = 0; }
      break;
    case PWR_ON:
      if (gpio_get_level(PIN_PWR) == 0) {
        if (++pwrLow >= PWR_TRIP) { gpio_set_level(PIN_PWR, 0); pwrState = PWR_OFF; pwrTimer = 0; pwrTripped = true; }
      } else pwrLow = 0;
      break;
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LOP, INPUT);
  pinMode(PIN_LON, INPUT);
  gpio_reset_pin(PIN_PWR);
  gpio_set_direction(PIN_PWR, GPIO_MODE_INPUT_OUTPUT);   // output, with the pad still readable
  gpio_set_drive_capability(PIN_PWR, GPIO_DRIVE_CAP_1);  // weak drive: a short sags the pin, not the board
  gpio_set_level(PIN_PWR, 0);
  analogReadResolution(12);            // 0..4095
  analogSetAttenuation(ADC_11db);      // full ~0..3.3 V input range
  delay(300);
  // Identity banner. The browser ignores non-numeric lines, and you can read
  // this in the Arduino Serial Monitor to confirm the board is the right one.
  Serial.println("CARDIOCHAIN-ECG v3 fs=250 board=ESP32 sensor=AD8232 status=1Hz pwr=GPIO25");
  nextTick = micros();
}

void loop() {
  // Fixed-rate scheduler: fire once every 4 ms without blocking.
  uint32_t now = micros();
  if ((int32_t)(now - nextTick) < 0) return;
  nextTick += PERIOD_US;
  if ((int32_t)(now - nextTick) > (int32_t)(PERIOD_US * 50)) nextTick = now;   // resync after a stall

  powerTick();

  // Leads-off: either comparator HIGH means an electrode is not making contact.
  bool lop = digitalRead(PIN_LOP) == HIGH;
  bool lon = digitalRead(PIN_LON) == HIGH;
  int  v   = analogRead(PIN_ECG);      // 0..4095, ECG centred near ~2048

  if (lop || lon) { runHigh = runHigh < 255 ? runHigh + 1 : 255; runLow = 0; }
  else            { runLow  = runLow  < 255 ? runLow  + 1 : 255; runHigh = 0; }
  if (!leadsOff && runHigh >= OFF_ENTER) leadsOff = true;
  if ( leadsOff && runLow  >= OFF_LEAVE) leadsOff = false;
  if (pwrState != PWR_ON) leadsOff = true;   // an unpowered sensor proves nothing

  Serial.println(leadsOff ? -1 : v);

  nStat++; nLop += lop; nLon += lon;
  if (v < rawMin) rawMin = v;
  if (v > rawMax) rawMax = v;
  rawSum += v;
  if (nStat >= FS) {
    Serial.print("#S lop=");  Serial.print((uint32_t)nLop * 100 / nStat);
    Serial.print(" lon=");    Serial.print((uint32_t)nLon * 100 / nStat);
    Serial.print(" min=");    Serial.print(rawMin);
    Serial.print(" max=");    Serial.print(rawMax);
    Serial.print(" mean=");   Serial.print(rawSum / nStat);
    Serial.print(" pwr=");    Serial.println(pwrTripped || pwrState == PWR_OFF ? "overload" : pwrState == PWR_ON ? "ok" : "settling");
    nStat = nLop = nLon = 0; rawMin = 4095; rawMax = 0; rawSum = 0; pwrTripped = false;
  }
}
