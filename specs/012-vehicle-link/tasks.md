# Tasks: Vehicle Link

**Input**: Design documents from `/specs/012-vehicle-link/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/vehicle-mqtt.md, quickstart.md

**Tests**: The spec requires an automated end-to-end check (FR-015, SC-005). The constitution requires checks for boundary adapters (calibration, forward-only stages).

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 Add the runtime dependency `mqtt` (^5) and the dev dependency `aedes` to backend/package.json (`npm install mqtt` and `npm install -D aedes` in backend/). Add the script `"fake-vehicle": "node --env-file-if-exists=.env src/fake-vehicle.ts"`.
- [x] T002 [P] Create backend/mosquitto/mosquitto.conf and backend/mosquitto/acl as templates:
  - the conf has `listener 1883`, `allow_anonymous false`, `password_file` and `acl_file`, plus a `shortcut:` comment that Tailscale provides the encryption (research R11);
  - the ACL gives user `backend` write on `vazy/v1/vehicles/+/mission` and read on `events`, `position` and `presence`, and gives user `vazy-1` the inverse.
  - Add `mosquitto/passwd` to backend/.gitignore.
- [x] T003 [P] Create backend/calibration.json with two placeholder points (the format is in data-model.md) and a top-level `"note"` saying the vehicle team must replace them.

## Phase 2: Foundational

- [x] T004 In vazy-app/src/constants/ride-status.ts:
  - add `"failed"` to `NEXT.assigned`;
  - export `VEHICLE_STAGES = ["assigned", "to_pickup", "at_pickup", "to_destination", "completed"]`;
  - export `isForward(from, to)`, which is true when both are in `VEHICLE_STAGES` and `to` comes later (data-model.md).
- [x] T005 [P] Create backend/src/geo.ts. It exports `fitCalibration(points)`, which returns `{ toLngLat([x, y]), toLocal([lng, lat]), scale }`, using the two-point similarity transform over an east/north metric frame centred on point 1 (research R8).
- [x] T006 Add checks to backend/src/dispatch.check.ts:
  - `isForward`: it allows a skip (`to_pickup → to_destination`) and refuses repeated, backwards and terminal-to-anything changes;
  - `fitCalibration`: both reference points map onto themselves within 0.1 m, the midpoint maps to the midpoint, `toLocal(toLngLat(p)) ≈ p`, and the scale is ≈ 1 for points built with a known rotation.
- [x] T007 Create backend/src/mqtt.ts following contracts/vehicle-mqtt.md. It exports `connectVehicle({ url, username, password, onEvent, onPosition, onPresence })`, which returns `{ sendMission(mission) }`:
  - client id `vazy-backend`, `clean: false`, keepalive 5, QoS 1 subscriptions to `events` and `presence`, QoS 0 to `position`;
  - it parses JSON and drops (with a log) any payload whose `v !== 1` or that is missing required fields;
  - `sendMission` publishes `{ v: 1, rideId, originStopId, destinationStopId, at }` with QoS 1.

## Phase 3: User Story 1 — the real vehicle carries out a ride (P1)

**Goal**: Missions go to the vehicle over MQTT; acceptance, refusal and stages drive the ride.
**Independent test**: quickstart scenarios 1–3 (with the fake vehicle: `npm run fake-vehicle`).

- [x] T008 [US1] In backend/src/index.ts, choose the link:
  - `SIMULATE_VEHICLE=1` means the simulator, as today;
  - otherwise, `MQTT_URL` means `connectVehicle(...)`;
  - with neither, log `no vehicle link` and keep rides queued.
  - Log `vehicle link: simulator|mqtt|none`.
- [x] T009 [US1] In backend/src/index.ts, add `applyStage(rideId, status)`:
  - it uses a transaction that updates the ride only when `isForward(current, status)`, and logs after the commit;
  - the simulator's `report` and MQTT `status` events both go through it;
  - on `completed`, it frees the vehicle at the ride's destination and runs `dispatch()`, as today.
- [x] T010 [US1] In backend/src/index.ts, after `dispatch()` assigns a ride on the MQTT link:
  - call `sendMission` and start a 30 s timer per `rideId`;
  - an `accepted` event clears the timer and writes `acceptedAt`;
  - a `refused` event, or the timer expiring, moves the ride `assigned → failed` with `failureReason` `vehicle_refused` / `vehicle_unreachable`, frees the vehicle (`idle`, `rideId: null`) and runs `dispatch()`;
  - events for a `rideId` that isn't the vehicle's current ride are ignored and logged.
- [x] T011 [US1] In backend/src/index.ts `recover()`, on the MQTT link: a ride still `assigned` without `acceptedAt` gets its mission re-sent and a new 30 s timer. Rides already accepted wait for the vehicle's events.
- [x] T012 [P] [US1] In vazy-app/src/components/ride-status.tsx:
  - add `FAILURES` entries `vehicle_refused` ("Vazy couldn't start this ride right now. Please request again.") and `vehicle_unreachable` ("Vazy didn't respond. Please request again.");
  - show the countdown only when `etaAt` is set (the real vehicle sends none). Otherwise use the plain stage text, for example "Vazy is on its way to {stop}".

## Phase 4: User Story 2 — the real vehicle on the map (P1)

**Goal**: The passenger sees the live car during their ride.
**Independent test**: quickstart scenarios 4–5.

- [x] T013 [US2] In backend/src/index.ts:
  - load backend/calibration.json at startup (missing → log once and ignore positions);
  - log the fitted `scale` and warn if it's outside 0.95–1.05;
  - on `onPosition`, while the vehicle has a ride in `VEHICLE_STAGES` except `completed`, write `vehicleLngLat: toLngLat([x, y])` to that ride **at most once per second**.
- [x] T014 [P] [US2] In vazy-app/src/lib/rides.ts, add `vehicleOnline?: boolean` and `vehicleLngLat?: [number, number] | null` to `Ride`.
- [x] T015 [US2] In vazy-app/src/app/map.tsx:
  - when `ride.vehicleLngLat` is set, draw the car there instead of the estimated position;
  - remember the phone time when `vehicleLngLat` last changed, and keep the 250 ms tick running while a ride is in the vehicle's hands;
  - after 10 s without a change, draw the car at half opacity, with the accessibility label "Vazy vehicle, position not live" (FR-009, research R7).

## Phase 5: User Story 3 — a dropped connection doesn't stop the ride (P1)

**Goal**: Presence gates dispatch and is shown to the passenger. Reconnection catches up.
**Independent test**: quickstart scenarios 6–8.

- [x] T016 [US3] In backend/src/index.ts:
  - `onPresence` writes `online` to `vehicles/vazy-1`, and writes `vehicleOnline` to the vehicle's current ride if it has one;
  - `dispatch()` assigns only when `status == "idle" && online`;
  - when presence becomes online, run `dispatch()`;
  - the simulator link sets `online: true` at startup;
  - also write `vehicleOnline` on `assigned`.
- [x] T017 [P] [US3] In vazy-app/src/components/ride-status.tsx, when `ride.vehicleOnline === false` and the ride isn't ended, show a second line: "Connection to Vazy lost. The ride continues, and status will update when it's back."

## Phase 6: User Story 4 — test the link without the vehicle (P2)

**Goal**: A contract-speaking stand-in, plus an automated end-to-end check.
**Independent test**: `npm run test:smoke`.

- [x] T018 [US4] Create backend/src/fake-vehicle.ts. It's an MQTT client `vazy-1` (`VEHICLE_USERNAME`/`VEHICLE_PASSWORD`, `clean: false`, last will `offline` retained), following contracts/vehicle-mqtt.md:
  - on `mission`, it answers `accepted` (or `refused` with `reason: "manual_mode"` if `FAKE_REFUSE_NEXT` was set, or `busy` when busy);
  - it plays the stages with `runMission` from simulator.ts and publishes `status` events;
  - it publishes `position` at 2 Hz along the route, converted with `toLocal` from the calibration;
  - on (re)connect, it publishes `online` and its current stage;
  - it exports `startFakeVehicle(options)`, returning `{ refuseNext(), drop(ms) }` for the smoke check;
  - it runs standalone when executed directly.
- [x] T019 [US4] Extend backend/smoke.check.ts with a second scenario run on the MQTT link (keep the existing simulator scenario):
  - start an `aedes` broker in-process on a free port, the backend with `MQTT_URL` pointing to it, and `startFakeVehicle` with `SIM_SPEED=10`;
  - assert the following:
    - a normal ride completes;
    - after `refuseNext()`, a ride ends `failed`/`vehicle_refused`;
    - a duplicated `status` event published by hand is ignored (the ride doesn't regress, and the log says ignored);
    - after `drop(3000)` mid-ride, the ride still completes and `vehicleOnline` went `false` then `true`;
    - `vehicleLngLat` was written during the ride.

## Phase 7: Polish

- [x] T020 [P] Update docs/contracts/rides.md to v1.1:
  - the new fields `acceptedAt`, `vehicleOnline`, `vehicleLngLat`;
  - the `failureReason` values `vehicle_refused` and `vehicle_unreachable`;
  - the `assigned → failed` transition and forward-only vehicle stages;
  - the `vehicles.online` field;
  - a link to specs/012-vehicle-link/contracts/vehicle-mqtt.md.
- [x] T021 [P] Update backend/README.md:
  - the layout (mqtt.ts, geo.ts, fake-vehicle.ts, calibration.json, mosquitto/);
  - the Run section (MQTT `.env` variables and the broker setup from quickstart.md);
  - tick the section 6 (MQTT) items that are done.
- [x] T022 Run `npm run check`, `npm run typecheck`, `npm run test:rules` and `npm run test:smoke` in backend/, then `npx tsc --noEmit`, `npx expo lint` and `npm run check` in vazy-app/, then `graphify update .` at the repo root.

## Dependencies

- Setup (T001–T003) → Foundational (T004–T007) → stories.
- US1 (T008–T012) is the base: US2, US3 and US4 all need the link choice and stage application from T008–T010.
- US2 and US3 are independent of each other. US4 (T018–T019) needs US1 to US3 to exist to test them.

## Parallel opportunities

- T002 and T003; T005 alongside T004 and T007.
- The app tasks T012, T014 and T017 alongside the backend tasks of the same story.
- T020 and T021 at the end.

## Implementation strategy

MVP = Phases 1–3 (US1): real missions and stages, which can be tried with `npm run fake-vehicle`. Then US3 (safety of drops) and US2 (live position, which needs the team's calibration), then US4 to lock it all in with the smoke check.
