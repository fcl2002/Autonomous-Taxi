# Implementation Plan: Vehicle Link

**Branch**: `012-vehicle-link` | **Date**: 2026-12-03 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/012-vehicle-link/spec.md`

## Summary

The backend gets a second "vehicle" behind the same interface the simulator already has: a mission goes in, status events come out. The new one is an MQTT adapter (`backend/src/mqtt.ts`) that talks to the Raspberry Pi through Mosquitto on the owner's laptop, over Tailscale.

The vehicle:
- answers each mission with `accepted` or `refused`;
- reports stages using the existing ride statuses;
- streams its local position;
- announces online and offline through a retained presence message and an MQTT last will.

The backend:
- applies stages **forward-only**, so duplicates and catch-up after a drop are safe;
- fails a mission that's refused or unanswered for 30 s;
- dispatches only to an online vehicle;
- converts local positions to lng/lat with a two-point calibration;
- copies `vehicleOnline` and `vehicleLngLat` (at most 1/s) onto the passenger's ride, so the app shows the real car and a "connection lost" notice.

A fake vehicle speaks the same contract, and the smoke check runs everything against an in-process broker.

## Technical Context

**Language/Version**: TypeScript. The backend runs on Node ≥ 22.18 with type stripping. The app uses React Native 0.88 / Expo 58. The vehicle side (not in this repo) is Python with `paho-mqtt` in a ROS 2 node.

**Primary Dependencies**:
- Backend: `firebase-admin`, plus the **new** `mqtt` (MQTT.js 5).
- Backend tests: the **new** dev dependency `aedes` (in-process broker).
- App: no new dependency.

**Storage**: Firestore. New fields on `rides/{id}` and `vehicles/vazy-1` (see [data-model.md](./data-model.md)). The calibration is a JSON file in `backend/`.

**Testing**:
- `npm run check`: dispatch rules, forward-only stages and calibration math.
- `npm run test:rules`: unchanged rules, still passes.
- `npm run test:smoke`: the Firestore emulator, an in-process broker and the fake vehicle, covering a normal ride, a refusal, a duplicate, a connection drop and a restart.
- Manual scenarios in [quickstart.md](./quickstart.md).

**Target Platform**:
- the backend and Mosquitto on the owner's Windows laptop;
- the vehicle on a Raspberry Pi over Tailscale;
- the app on Android.

**Project Type**: The mobile app (`vazy-app/`) plus the backend service (`backend/`).

**Performance Goals**:
- A stage reaches the phone in ≤ 2 s (SC-002).
- The position on the phone updates every 1–2 s.

**Constraints**:
- The Spark plan allows 20k writes/day (position ≤ 1 write/s, only during a ride).
- Losing the MQTT connection must not stop an accepted ride.
- There's a single backend instance.

**Scale/Scope**: 1 vehicle and a demo load.
- Backend: about 3 new files (`mqtt.ts`, `geo.ts`, `fake-vehicle.ts`) and edits to `index.ts`, `dispatch.check.ts` and `smoke.check.ts`.
- App: edits to `ride-status.ts`, `rides.ts`, `ride-status.tsx` and `map.tsx`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Notes |
|---|---|---|
| I. Safety boundaries | ✅ | Commands go backend → MQTT → Pi only; the app and Firebase never reach the vehicle. A mission only names stops. Motion, planning and stopping stay on the vehicle (8BitDo override, STM32 watchdogs). Losing MQTT never commands anything. |
| II. Contracts at every boundary | ✅ | [contracts/vehicle-mqtt.md](./contracts/vehicle-mqtt.md) v1 defines topics, payloads, ids, units, the timeout, reconnection and failure behaviour. The rides contract goes to v1.1 (additive fields, plus the `assigned → failed` transition). The mission is idempotent by `rideId`, and events are deduplicated by forward-only stage. |
| III. UI first, one slice | ✅ | No new screens. The ride sheet gains two states: "vehicle connection lost", and the car marked "not live". |
| IV. Secure, minimal data access | ✅ with note | The broker has auth and a per-client ACL; credentials live in the gitignored `.env`. The position is visible only to the ride's passenger, on their ride doc. No TLS on the broker because Tailscale encrypts the link; recorded as a `shortcut:` (research R11). |
| V. Observable, testable, simple | ✅ | `rideId` is in every message and log line. New boundary adapters (MQTT, calibration) get automated checks. The new dependencies are one runtime client (Node has no MQTT) and one test-only broker. |

**Post-design re-check**: still passes.

## Project Structure

### Documentation (this feature)

```text
specs/012-vehicle-link/
├── spec.md
├── plan.md               # this file
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── vehicle-mqtt.md   # the document the vehicle team implements
├── checklists/
│   └── requirements.md
└── tasks.md              # $speckit-tasks
```

### Source Code

```text
backend/
├── calibration.json          # NEW: two reference points (vehicle team fills in)
├── mosquitto/                # NEW: mosquitto.conf + acl templates (passwd stays gitignored)
├── smoke.check.ts            # CHANGED: aedes broker + fake vehicle; refusal, duplicate, drop cases
├── package.json              # CHANGED: deps mqtt, dev aedes; script fake-vehicle
└── src/
    ├── index.ts              # CHANGED: link choice (sim | mqtt); forward-only apply; 30 s accept timeout;
    │                         #          dispatch only when online; presence → vehicleOnline; position → vehicleLngLat
    ├── dispatch.ts           # CHANGED: isForward(from, to) on VEHICLE_STAGES
    ├── dispatch.check.ts     # CHANGED: forward-only and calibration asserts
    ├── geo.ts                # NEW: two-point similarity transform local ↔ lng/lat
    ├── mqtt.ts               # NEW: MQTT adapter: sendMission(), events/position/presence → callbacks
    ├── fake-vehicle.ts       # NEW: contract-speaking stand-in (reuses simulator timings), `npm run fake-vehicle`
    └── simulator.ts          # unchanged

vazy-app/src/
├── constants/ride-status.ts  # CHANGED: assigned → failed; export VEHICLE_STAGES
├── lib/rides.ts              # CHANGED: Ride gains vehicleOnline, vehicleLngLat
├── components/ride-status.tsx# CHANGED: "connection lost" line; refusal/unreachable messages; no countdown without etaAt
└── app/map.tsx               # CHANGED: real position when present (else estimate); fade + "not live" after 10 s

docs/contracts/rides.md       # CHANGED: v1.1 fields and transition
```

**Structure Decision**: Everything stays in `backend/src`, beside the simulator it mirrors. The fake vehicle lives in the backend because it reuses `runMission` and is driven by the smoke check. The Python vehicle node belongs to the vehicle team's repository; this repo ships only the contract it implements.

## Complexity Tracking

| Choice | Why | Simpler option rejected because |
|---|---|---|
| New runtime dependency `mqtt` | Node has no MQTT client | Hand-writing the MQTT protocol is far bigger and riskier |
| New dev dependency `aedes` | The smoke check runs without installing Mosquitto (SC-005) | Requiring Mosquitto for tests ties the checks to one laptop |
| Forward-only stages instead of sequence numbers | The ride's status already orders events | A vehicle-side counter must survive reboots, for no extra safety |
