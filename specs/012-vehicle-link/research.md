# Research: Vehicle Link

## R1. Message layout: one mission topic, one event topic, position, presence

- **Decision**: Four topics under `vazy/v1/vehicles/vazy-1/`:
  - `mission` (backend → vehicle, QoS 1);
  - `events` (vehicle → backend, QoS 1) carrying `accepted`, `refused` and `status` messages, each with the `rideId`;
  - `position` (vehicle → backend, QoS 0, about 2 Hz);
  - `presence` (vehicle → backend, retained, QoS 1). The vehicle publishes `online` on connect, and its MQTT "last will" (a message the broker publishes for the vehicle when it disconnects abruptly) is `offline`.
- **Rationale**:
  - Mission answers and stage changes share one ordered topic, so the backend sees them in the order the vehicle sent them.
  - Position goes on a separate QoS 0 topic because a lost sample doesn't matter: the next one arrives half a second later.
  - The last will is the standard way to get FR-010 (offline within 10 s with a 5 s keepalive), even when the vehicle loses power.
- **Alternatives**:
  - One topic per message type: more ACL lines and no gain.
  - A heartbeat topic: duplicates what keepalive plus the last will already give.

## R2. Deduplication by stage order, not by sequence number

- **Decision**: A `status` event is applied only if it moves the ride **forward** in the vehicle stage order `assigned → to_pickup → at_pickup → to_destination → completed`, and skipping stages is allowed (FR-006). Repeated or older events are ignored and logged (FR-005). The `mission` is idempotent by `rideId`: receiving the same mission twice is the same mission.
- **Rationale**:
  - The ride's current status in Firestore already tells us what "older" means.
  - A sequence number would add counter state on the vehicle that must survive reboots, for no extra protection.
  - This satisfies constitution II (deduplicate retried messages) with the key that already exists.
- **Consequence**: The spec's "increasing sequence number" on the progress report is replaced by the stage order. The spec's Key Entities line has been updated.

## R3. Catching up after a connection drop

- **Decision**:
  - Both MQTT clients use **persistent sessions** (`clean: false`, fixed client ids) and QoS 1. The broker keeps missions and events that are published while the other side is away, and delivers them on reconnect.
  - **Contract rule for the vehicle:** every time it (re)connects, it publishes `presence: online`, then a `status` event with the **last stage of its latest mission**, including `completed`. A ride that finished during the drop is reported too; the smoke check found this case.
  - The backend applies that event with the forward-only rule.
- **Rationale**:
  - This covers both directions of the drop. A vehicle that kept driving while offline reports where it is now (US3 #2).
  - A backend that restarted gets the vehicle's latest stage as soon as the vehicle reconnects, or straight away from the broker's queued messages.

## R4. Mission acceptance timeout and refusal

- **Decision**:
  - After publishing a mission, the backend waits for `accepted`.
  - `refused` → ride `failed` with `failureReason: "vehicle_refused"`.
  - No answer within 30 s → `failed` with `"vehicle_unreachable"`.
  - Either way the vehicle goes back to `idle` and `dispatch()` runs.
  - This needs a new transition `assigned → failed` in the shared `NEXT` table.
  - On backend restart, a ride still `assigned` with no acceptance gets its mission re-sent and a new 30 s timer.
- **Rationale**: This matches spec FR-003. Re-sending is safe because the mission is idempotent by `rideId`.
- **Tracking acceptance**: The backend writes `acceptedAt` on the ride when `accepted` arrives, so that restart recovery can tell "sent but not accepted" from "accepted".

## R5. Dispatch only to an online vehicle

- **Decision**:
  - The backend stores `online: boolean` on `vehicles/vazy-1` from the `presence` topic.
  - `dispatch()` assigns only when the vehicle is `idle && online`.
  - When presence turns `online`, the backend runs `dispatch()`.
  - With the built-in simulator, `online` is always `true`.
- **Rationale**: FR-002. Requests keep being accepted into the line while the vehicle is offline.

## R6. Letting the passenger see presence and live position

- **Decision**: The backend copies what the passenger needs onto **their active ride document**, which the rules already let them read:
  - `vehicleOnline` (boolean, written on every presence change while the ride is in the vehicle's hands);
  - `vehicleLngLat` (`[lng, lat]`, at most once per second).
- **Rationale**:
  - No new collection and no new rules.
  - Only the passenger of the ride can read it (FR-008).
  - The writes are bounded: at 1 write/s, a 1-hour demo is 3,600 writes, well under the free plan's 20,000/day (SC-006).
- **Alternatives**: Opening `vehicles/vazy-1` to reads would show the car to everyone, which FR-008 forbids.

## R7. "Not live" without trusting the phone's clock

- **Decision**: The app records **its own** time when `vehicleLngLat` last changed in the snapshot. More than 10 s without a change → the car is drawn faded with a "not live" label (FR-009).
- **Rationale**:
  - Comparing a server timestamp with the phone clock is exactly the clock-difference problem that was deferred.
  - Measuring on the phone avoids it.

## R8. Converting the vehicle's map to latitude/longitude

- **Decision**:
  - The calibration is two reference points, each with local `[x, y]` in meters and `[lng, lat]`, in `backend/calibration.json`, which the vehicle team fills in.
  - The backend converts each geographic point to east/north meters around the first point (the same equirectangular approximation as `meters()` in the app, accurate at campus scale).
  - It solves the **similarity transform** (rotation, uniform scale and shift) that maps local to east/north exactly through the two points, using complex numbers: `a = (w2 − w1) / (z2 − z1)`, `b = w1 − a·z1`.
  - It then converts the result back to lng/lat.
  - A check asserts that both reference points map onto themselves, and that a point halfway between them maps halfway.
- **Rationale**:
  - A ROS map is a rigid, right-handed metric frame, so rotation, shift and a scale close to 1 cover it.
  - Two points are the minimum and easy to measure (for example, two stops).
  - The scale that comes out is a free sanity check: if it isn't close to 1, the points are wrong, and the backend logs a warning.
- **Before calibration**: if the file is missing, position messages are ignored (logged once). Rides still work, and the app falls back to the estimated car from feature 009 (US2 needs the calibration, per the spec's Assumptions).

## R9. MQTT library and test broker

- **Decision**:
  - Runtime: the `mqtt` package (MQTT.js 5), the standard Node client, which reconnects automatically.
  - Tests: `aedes` (an in-process MQTT broker, dev dependency only), so `npm run test:smoke` needs no Mosquitto installed.
  - Demo: Mosquitto on the owner's laptop.
- **Rationale**: Node has no built-in MQTT client. Using `aedes` keeps the automated check self-contained (SC-005).

## R10. Stand-in vehicle

- **Decision**:
  - `backend/src/fake-vehicle.ts` is a small MQTT client that speaks the contract. It reuses the existing `runMission` timings from `simulator.ts` for the stage events, and publishes positions along the route.
  - It runs on its own (`npm run fake-vehicle`) against any broker, and is used by the smoke check.
  - It can be told to refuse the next mission, or to drop and restore its connection, so US4's cases can be tested.
- **Rationale**:
  - It reuses the simulator, so there's one source of fake timings.
  - It's written in TypeScript so the automated check needs no Python.
  - The vehicle team implements the same contract in their Python ROS 2 node. The contract document (not this file) is their reference.
- **Note**: The positions it publishes are generated in the **local frame**, through the inverse of the calibration. This also tests the conversion end to end.

## R11. Broker security on the demo network

- **Decision**:
  - Mosquitto with `allow_anonymous false`, a password file and an ACL file:
    - user `backend` may write `mission` and read `events`, `position` and `presence`;
    - user `vazy-1` may do the inverse.
  - The listener is on port 1883, reachable over Tailscale.
  - Credentials live in `backend/.env` (gitignored) and on the Pi. They're never committed.
- **Rationale**:
  - This meets constitution IV (least privilege, no credentials in code).
  - TLS isn't added: Tailscale already encrypts every connection between the laptop and the Pi (WireGuard), and the broker isn't exposed outside the tailnet. This is recorded as a `shortcut:` in the broker config notes, to be upgraded if the broker ever leaves the tailnet.

## R12. Choosing simulator or real link

- **Decision**:
  - `SIMULATE_VEHICLE=1` keeps the built-in simulator, as today.
  - Otherwise, `MQTT_URL` plus `MQTT_USERNAME`/`MQTT_PASSWORD` select the MQTT link.
  - With neither set, the backend logs that no vehicle is connected, and rides wait in the line.
- **Rationale**: FR-014, and the owner's current `.env` keeps working unchanged.
