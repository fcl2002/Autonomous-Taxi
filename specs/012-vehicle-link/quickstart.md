# Quickstart: Vehicle Link

## Automated checks (no vehicle, no Mosquitto)

```bash
cd backend
npm run check        # dispatch rules, forward-only stages, calibration math
npm run test:rules   # JDK 21+
npm run test:smoke   # in-process broker + fake vehicle: normal ride, refusal, duplicate, connection drop
```

## Broker on the owner's laptop (one-time)

1. Install Mosquitto (`winget install EclipseFoundation.Mosquitto`).
2. Create the users:
   ```bash
   mosquitto_passwd -c passwd backend
   mosquitto_passwd passwd vazy-1
   ```
3. Use `backend/mosquitto/mosquitto.conf` and `backend/mosquitto/acl`. These are templates in the repo; the `passwd` file stays out of git.
4. Start it with `mosquitto -c backend/mosquitto/mosquitto.conf -v`.
5. Add the laptop to the team's Tailscale network, and note its Tailscale IP. The Pi connects to `mqtt://<that-ip>:1883` as `vazy-1`.

## Backend with the real vehicle

`backend/.env`:

```bash
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json
MQTT_URL=mqtt://localhost:1883
MQTT_USERNAME=backend
MQTT_PASSWORD=...
# SIMULATE_VEHICLE=1   ← remove, or the built-in simulator is used
```

Then `npm start`. It should print `vehicle link: mqtt`, and `vazy-1 online` once the Pi connects.

## Without hardware, against the real broker

```bash
npm run fake-vehicle   # same MQTT_URL; logs in as vazy-1 (VEHICLE_USERNAME / VEHICLE_PASSWORD)
```

## Manual scenarios (spec mapping)

| # | Steps | Expected | Spec |
|---|---|---|---|
| 1 | Vehicle online and idle; request a ride | The mission arrives in ≤2 s; the app shows on its way → waiting → to destination → arrived | US1-1, US1-2, SC-001/2 |
| 2 | Two passengers request; the first ride completes | The second mission is sent automatically | US1-3 |
| 3 | Vehicle in manual mode refuses | The passenger sees "Vazy couldn't start this ride", and can request again | US1-4 |
| 4 | Vehicle stopped at a stop during a ride | The car on the map is ≤5 m from the stop | US2-2, SC-003 |
| 5 | A second account with no ride opens the map | No vehicle shown | US2-3 |
| 6 | Mid-ride, turn off the Pi's network for 30 s | The vehicle keeps driving; the app shows "connection lost", then the correct stage within 5 s of reconnection | US3, SC-004 |
| 7 | Vehicle offline; request a ride | It's queued, not sent; it's sent when the vehicle comes online | US3-3 |
| 8 | Stop the backend mid-ride, restart it | The ride continues from the vehicle's current stage | Edge: restart |
| 9 | 1-hour demo | Firestore writes stay under 20k/day (Firebase console → Usage) | SC-006 |

## Calibration

Fill in `backend/calibration.json` with two points measured in both frames. Two stops are easiest: their `lngLat` are in `vazy-app/src/constants/stops.ts`, and `local` comes from the vehicle's map. At startup, the backend logs the fitted scale; it should be between 0.95 and 1.05.
