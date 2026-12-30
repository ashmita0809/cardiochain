# CardioChain console: what each button does

Open `http://localhost:8000` for the live hardware console, `http://localhost:8002` for the attacker website, or `http://localhost:8001` for the simulation copy.

On the live console, attacks come only from the attacker website: a separate site on its own port that talks to the console through the server and never holds a key. The simulation copy keeps its own Attack drills tab.

## Sign-in page

| Button | What it does |
|---|---|
| **Sign in** / **Create account** (tabs) | Switch between signing in and making a new account. |
| **Patient** / **Clinician** | On Create account, pick which kind of account to make. |
| **Sign in** | Logs you in with the email and password typed above. The demo accounts table lists three ready-made logins (password `demo1234`). |
| **Create patient account** | Makes a patient account. The name must match the record number (try Fatima Sheikh, `MRN 41-1518`). |
| **Verify and continue** | First step of a clinician sign-up. Checks the hospital email and registration number, then shows a 6-digit code. |
| **Complete registration** | Second step: type the code shown and the clinician account is created. |
| **Back** | Returns to the first clinician sign-up step. |

## On every page after signing in

| Button | What it does |
|---|---|
| Tabs along the top | Move between the pages for your role. |
| **Connect ECG board** | Connects the ESP32 + AD8232 over USB (Chrome or Edge). Not shown to patients. |
| **Use bridge** / **Connect via bridge** | Reads the board through `tools/serve.py` instead of USB. Only appears when the bridge has found the board. |
| **Disconnect** | Stops reading the ECG board. |
| **Sign out** | Logs out and goes back to the sign-in page. |
| A bracket under the ECG trace | Click it to see the result for that one-second packet. **Back to the live packet** (or Esc) returns to live. |

## Patient (`ananya@example.com`)

- **My devices**: each row is one device with its latest reading. Click a row to open it.
- **Device page**: heart rate, ECG, current readings, and any blocked messages in plain words. No buttons; it updates by itself.
- **How you are protected**: the four checks run on every reading. Read-only.

## Clinician (`m.iyer@hospital.in`)

| Page | Button | What it does |
|---|---|---|
| Patients | Click a patient row | Opens that patient and their devices. |
| Patient | Click a device row | Opens that device's live page. |
| Device | **Apply to device** | Sends a new pacemaker base rate or pump basal rate. Values in the safe range are applied; anything else is refused (code E09) and logged. Monitors have no setting. |
| Device register | **Register device** | Adds a new device of the chosen type to the chosen patient. |
| Device register | **Remove**, then **Confirm removal** or **Keep it** | Removes a device. Anything it sends afterwards is refused. **Keep it** cancels. |
| Security review | (none) | Lists every refused reading and its code, with a short key to the codes. |
| Audit trail | (none) | The log of every event, newest first. |

## Security desk (`secops@hospital.in`)

| Page | Button | What it does |
|---|---|---|
| Live pipeline | Device dropdown | Picks which device to watch (simulation has four). |
| Live pipeline | Attacker site link | Live console only. Shows whether the attacker website is connected; click it to open the attacker site. |
| Live pipeline | **Wrist bench test: on/off** | Hardware console only. When on, wrist readings with good electrode contact are accepted even if the heartbeat shape isn't clean. Turn it off for the real demo. |
| Live pipeline | **Full wiring test** | Opens the wiring checker page in a new tab. |
| Attack drills (simulation only) | **Open attacker console** | Opens the attacker window. It can see traffic but holds no keys. Its attacks show up here within a second. |
| Attack drills (simulation only) | **Run every drill** | Runs all 13 attacks one after another and shows a table of which gate stopped each one. |
| Attack drills (simulation only) | Any drill card | Runs that one attack and shows where it was stopped and what harm it would have done. |
| Audit chain | **Verify chain** | Re-checks every row's seal and reports "Chain intact" or the first broken row. |
| Audit chain | **Edit an accepted row** | Secretly changes one stored row. Press **Verify chain** afterwards to show the tampering being caught. |

## Attacker website (`http://localhost:8002`)

| Button | What it does |
|---|---|
| A target on the left | Picks which device to attack. |
| Any attack module | Sends that one attack. The verdict appears under Outcome, and a red stamp lands on the console's ECG strip. |
| **Run the full campaign** | Sends all 13 attacks, about 20 seconds in total. |

The light at the top right turns green once it finds the live console. Attacks need the ECG board connected, because they tamper with the live packets.
