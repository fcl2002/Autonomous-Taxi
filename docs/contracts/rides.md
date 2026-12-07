# Contract: Ride `rides/{rideId}` (v1.1)

v1.1 (2026-12-03, vehicle link): adds the backend-written fields `acceptedAt`, `vehicleOnline` and `vehicleLngLat`, the failure reasons `vehicle_refused` and `vehicle_unreachable`, and the `assigned → failed` transition. Additive: v1 readers keep working.

- **Producers:**
  - the Vazy app creates rides and cancels them;
  - the backend (`backend/src/index.ts`) moves rides through every other status, driven by the built-in simulator (`backend/src/simulator.ts`) or the real vehicle over MQTT ([vehicle contract](../../specs/012-vehicle-link/contracts/vehicle-mqtt.md)).
- **Consumers:** the app's ride listener (`vazy-app/src/lib/rides.ts`) and the backend.
- **Enforced by:** `backend/firestore.rules` (clients) and the `NEXT` table in `vazy-app/src/constants/ride-status.ts`, shared by the app and the backend.
- **Correlation id:** `rideId`. It appears in every backend log line and every MQTT mission and event.

## Document

| Field | Type | Written by | Rules |
|---|---|---|---|
| `schemaVersion` | number | app (create) | `1` |
| `passengerUid` | string | app (create) | `== request.auth.uid` |
| `originStopId` | string | app (create) | one of the 9 stop ids in `vazy-app/src/constants/stops.ts` |
| `destinationStopId` | string | app (create) | a stop id, `!= originStopId` |
| `status` | string | app: `requested` at create, `requested`/`queued → cancelled` (clearing `queuePosition` in the same write); backend: all other changes | see the state machine below |
| `createdAt` | timestamp | app (`serverTimestamp()`) | `== request.time` |
| `queuePosition` | number \| null | backend | 1-based while `queued`, otherwise `null` |
| `failureReason` | string | backend | `invalid_stops`, `same_stop`, `active_ride_exists`, `vehicle_refused`, `vehicle_unreachable` (no answer within 30 s) |
| `updatedAt` | timestamp | backend | server time of the last status change |
| `vehicleStopId` | string | backend (at `assigned`) | the stop the car starts from, used to draw it driving to the pickup |
| `etaAt` | number (ms) \| null | backend | when the current step should end, by the vehicle's estimate. Set on `to_pickup`, `at_pickup` and `to_destination`, otherwise `null`. Drives the app's countdown and car animation. The real vehicle sends no estimate, so it stays `null` on MQTT rides and the app shows no countdown |
| `acceptedAt` | timestamp | backend | when the vehicle accepted the mission (restart recovery resends a mission that was never accepted) |
| `vehicleOnline` | boolean | backend | from `assigned` until the ride ends: `false` while the vehicle is disconnected (it keeps driving) |
| `vehicleLngLat` | `[lng, lat]` \| null | backend | live vehicle position, converted from the vehicle's map, at most once per second while the vehicle has the ride |

At create, the app sends exactly the first 6 fields.

## State machine

```text
requested ─► queued ─► assigned ─► to_pickup ─► at_pickup ─► to_destination ─► completed
    │           │
    ├───────────┴─► cancelled   (passenger, only before assigned)
    ├─► failed                   (backend validation, with failureReason)
                       assigned ─► failed   (vehicle_refused / vehicle_unreachable)
```

The vehicle's reports may skip forward between `assigned`, `to_pickup`, `at_pickup`, `to_destination` and `completed` (after a connection drop) but never go back (`isForward` in `vazy-app/src/constants/ride-status.ts`).

Terminal statuses are `completed`, `cancelled` and `failed`. A passenger has at most one ride in a non-terminal status. The backend fails any extra one with `active_ride_exists`; when two arrive together, the earlier request is kept.

## Dispatch (backend)

One vehicle carries one passenger at a time. When the vehicle is idle, the next ride is chosen as follows:
1. the oldest `queued` ride that has waited more than 10 minutes;
2. otherwise, the ride whose pickup is the fewest stops ahead of the vehicle on the one-way loop, with ties going to the oldest ride.

`queuePosition` is the order in which this rule would serve the rides now, starting from where the car will next be free (the current ride's destination when busy).

## `vehicles/{vehicleId}` (backend only; clients have no access)

`{ status: "idle" | "busy", currentStopId, rideId | null, online }`, with a single vehicle, `vazy-1`. A ride is only assigned when the vehicle is `idle` and `online`.

## Failure behaviour

- **Invalid request:** `failed` with a `failureReason`. The app shows a readable message.
- **Backend down:** rides stay `requested` or `queued` and are processed when it restarts. A ride in progress resumes from its saved status.
- **Duplicate events:** a change not allowed by `NEXT` (or, for vehicle reports, not forward) is ignored and logged.
- **Vehicle offline:** requests keep being queued; no mission is sent until it is back. A ride already accepted continues on the vehicle and catches up on reconnection.
