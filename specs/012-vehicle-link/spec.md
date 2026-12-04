# Feature Specification: Vehicle Link

**Feature Branch**: `012-vehicle-link`

**Created**: 2026-12-03

**Status**: Draft

**Input**: User description: "Vehicle link (012-vehicle-link): connect the backend to the real vehicle through MQTT so rides are executed by the Raspberry Pi instead of the simulator. Owner decisions (2026-12-03): Mosquitto broker runs on the owner's laptop next to the backend and the Raspberry Pi reaches it over the team's Tailscale network (MVP, demo only, no cloud). The Pi runs Python + paho-mqtt as a ROS 2 node; ROS 2 keeps doing all navigation, planning, localization and control. The backend sends a mission (ride id, pickup stop id, destination stop id) and the Pi reports ride progress using the existing ride statuses (to_pickup, at_pickup, to_destination, completed) plus mission acceptance. The Pi publishes vehicle position continuously (local X/Y in meters, heading, speed, about 2 Hz); the backend converts local coordinates to latitude/longitude with a calibration from the team's map and shows the live car on the passenger's map during their ride (stored at most once per second). Vehicle online/offline presence. Losing the MQTT connection must NOT stop a ride the vehicle already accepted: the vehicle continues navigating locally; the connection loss only blocks new missions and status updates until reconnection, and the backend catches up when it comes back. Local safety stays on the vehicle (8BitDo manual override LB button, STM32 watchdogs). The simulator stays available for development and tests, and a standalone MQTT Pi simulator lets the whole link be tested without hardware. Out of scope: Pi-STM32 UART/CAN contract, ETA and clock-skew fix (after integration), multiple vehicles."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The real vehicle carries out a requested ride (Priority: P1)

As a passenger, I request a ride and the real Vazy vehicle drives to my pickup stop, waits for me, and takes me to my destination. My phone shows each stage as it happens.

**Why this priority**: This is the point of the whole system. Until now, rides were only carried out by a fake vehicle.

**Independent Test**: With the vehicle online and idle, request a ride from the app, and confirm that the vehicle receives it, drives the route, and the app shows "on its way", "waiting at pickup", "on the way to destination" and "arrived" in that order.

**Acceptance Scenarios**:

1. **Given** the vehicle is online and free, **When** a passenger's ride is next in line, **Then** the vehicle receives the ride with its pickup and destination stops within 2 seconds, and accepts it.
2. **Given** the vehicle accepted a ride, **When** it starts driving, reaches the pickup, leaves with the passenger and reaches the destination, **Then** the passenger's app shows each of those stages within 2 seconds of the vehicle reporting it.
3. **Given** the vehicle reports arrival at the destination, **When** the ride ends, **Then** the vehicle becomes free and the next passenger in line is sent to it automatically.
4. **Given** the vehicle refuses a ride (for example it is under manual control), **When** the refusal arrives, **Then** the passenger sees that the ride could not be started and can request again, and the vehicle is not marked busy.

---

### User Story 2 - The passenger sees the real vehicle on the map (Priority: P1)

As a passenger with a ride in progress, I see the vehicle's real position move on the map while it drives to me and while it takes me to my destination.

**Why this priority**: Seeing the car approach is the main reassurance a passenger has; a position estimated from timers is no longer good enough once the real car drives at its own pace.

**Independent Test**: During a ride, compare the car shown on the phone with the vehicle's actual location on the circuit; it should match within a few meters and update about once per second.

**Acceptance Scenarios**:

1. **Given** a ride in progress, **When** the vehicle moves, **Then** the car on the passenger's map updates at least once every 2 seconds.
2. **Given** a ride in progress, **When** the vehicle is stopped at a known stop, **Then** the car on the map is shown within 5 meters of that stop.
3. **Given** a passenger with no ride in progress, **When** they look at the map, **Then** they do not see the vehicle's position.
4. **Given** the vehicle's position has not been received for more than 10 seconds, **When** the passenger looks at the map, **Then** the car is shown at its last known position and marked as not live.

---

### User Story 3 - A dropped connection does not stop the ride (Priority: P1)

As a passenger in the vehicle, if the connection between the vehicle and the ride service drops, the vehicle keeps taking me to my destination, and my phone catches up when the connection comes back.

**Why this priority**: The vehicle runs over a wireless link during demos; a short drop must never strand a passenger mid-ride.

**Independent Test**: During a ride, cut the vehicle's network for 30 seconds, then restore it. The vehicle keeps driving, and once reconnected the app shows the stage the vehicle is actually in.

**Acceptance Scenarios**:

1. **Given** a ride the vehicle has accepted, **When** the connection to the ride service drops, **Then** the vehicle continues the ride without stopping.
2. **Given** the connection dropped during a ride, **When** it comes back, **Then** the ride service learns the vehicle's current stage within 5 seconds, and the passenger's app shows it, skipping any stages missed in between.
3. **Given** the vehicle is offline, **When** passengers request rides, **Then** their requests are still accepted into the line, and no ride is sent to the vehicle until it is back online.
4. **Given** the vehicle goes offline, **When** the passenger looks at their ride, **Then** they are told the vehicle connection is temporarily lost, instead of a frozen status with no explanation.

---

### User Story 4 - The whole link can be tested without the vehicle (Priority: P2)

As a developer, I can run the complete ride flow, including the vehicle connection, with a stand-in that behaves like the real vehicle, so changes can be checked before anyone goes to the track.

**Why this priority**: Track time with the real vehicle is limited; most bugs must be caught before it.

**Independent Test**: Start the ride service and the vehicle stand-in, request rides, and confirm the same results as with the real vehicle, including a simulated connection drop.

**Acceptance Scenarios**:

1. **Given** the vehicle stand-in is running instead of the real vehicle, **When** rides are requested, **Then** they go through every stage exactly as in User Story 1.
2. **Given** the automated end-to-end check, **When** it runs, **Then** it covers a normal ride, a refused ride, a duplicated message and a connection drop, and fails if any of them behaves wrongly.

### Edge Cases

- **The vehicle never answers a sent ride** (offline at that moment, or the message is lost): after 30 seconds without acceptance the ride fails with a clear reason, the vehicle is treated as free, and the passenger can request again.
- **The same stage is reported twice**, or an older stage arrives after a newer one (common after a reconnection): the repeated or older report is ignored.
- **The vehicle reports a stage for a ride it was not given** (for example a ride from before a ride-service restart): the report is ignored and logged.
- **The ride service restarts during a ride**: when it comes back, it resumes listening to the vehicle and the ride continues from the vehicle's latest reported stage.
- **The vehicle is switched to manual control mid-ride**: local safety takes over on the vehicle; the ride stays in its current stage until the vehicle reports progress again. Cancelling a ride already in the vehicle's hands is out of scope.
- **A position report places the car far outside the circuit** (bad calibration or localization glitch): it is still shown, so the team notices the error, but it never changes the ride's stage.
- **Two ride-service instances run at once**: not supported, as today; the single-instance rule from the ride feature stays.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: When a ride is assigned, the ride service MUST send the vehicle a mission containing the ride's identifier, pickup stop and destination stop.
- **FR-002**: Rides MUST only be sent to the vehicle while it is online and free. Requests made while it is offline stay in the line.
- **FR-003**: The vehicle MUST answer each mission with acceptance or refusal. A refusal, or no answer within 30 seconds, MUST fail the ride with a readable reason and leave the vehicle free.
- **FR-004**: The vehicle MUST report ride progress using the stages the app already shows: on the way to pickup, at pickup, on the way to destination, completed.
- **FR-005**: Progress reports MUST be applied only if they move the ride forward from its current stage. Repeated, out-of-order and unknown-ride reports MUST be ignored and logged.
- **FR-006**: After a connection drop, the latest progress the vehicle reports MUST be applied even if intermediate stages were missed, as long as it moves the ride forward.
- **FR-007**: The vehicle MUST publish its position, heading and speed at least once per second while driving. The ride service MUST convert the position from the vehicle's local map to geographic coordinates using a calibration of that map.
- **FR-008**: The passenger with the ride in progress MUST see the vehicle's position on their map, updated at most once per second and at least once every 2 seconds while the vehicle reports it. Nobody else can see it.
- **FR-009**: When no position has arrived for more than 10 seconds, the app MUST keep the car at its last position and show that it is not live.
- **FR-010**: The ride service MUST know whether the vehicle is online, including when the vehicle disappears without saying goodbye, within 10 seconds.
- **FR-011**: While the vehicle is offline during a ride, the passenger MUST see a message that the vehicle connection is temporarily lost.
- **FR-012**: The vehicle MUST keep executing an accepted ride when the connection to the ride service drops. Stopping the vehicle remains a local safety function of the vehicle.
- **FR-013**: Only the ride service may send missions, and only the vehicle may report progress and position. Every connection to the message channel MUST be authenticated.
- **FR-014**: The ride service MUST be switchable between the built-in simulated vehicle and the real vehicle link without code changes.
- **FR-015**: A stand-in vehicle MUST speak the same messages as the real vehicle, and an automated check MUST cover a normal ride, a refusal, a duplicated message and a connection drop.
- **FR-016**: The message formats MUST be documented as a versioned contract that the vehicle team implements against.

### Key Entities

- **Mission**: a ride handed to the vehicle. Ride identifier, pickup stop, destination stop, contract version.
- **Mission answer**: the vehicle's acceptance or refusal of a mission, with a reason when refused.
- **Progress report**: a ride identifier and the stage the vehicle is in. Repeats and old reports are recognised because stages only move forward (see plan research R2).
- **Vehicle position**: local position in meters, heading, speed and time, converted by the ride service into geographic coordinates.
- **Vehicle presence**: online or offline, kept up to date even when the vehicle disconnects abruptly.
- **Map calibration**: the correspondence between the vehicle's local map and geographic coordinates, provided by the vehicle team.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In 5 consecutive rides on the circuit with the real vehicle, 5 of 5 complete with every stage shown on the passenger's phone in the right order.
- **SC-002**: Each stage change reported by the vehicle appears on the passenger's phone within 2 seconds in 95% of cases.
- **SC-003**: With the vehicle stopped at a stop, the car on the passenger's map is within 5 meters of that stop in 9 of 10 checks.
- **SC-004**: In 3 rides where the vehicle's network is cut for 30 seconds mid-ride, 3 of 3 rides complete and the phone shows the correct stage within 5 seconds of reconnection.
- **SC-005**: The automated end-to-end check covering the 4 situations in User Story 4 passes, and finishes in under 2 minutes without the real vehicle.
- **SC-006**: During a 1-hour demo, the ride data storage stays within the free plan's daily write limit.

## Assumptions

- **Vehicle and network**: the message broker runs on the owner's laptop next to the ride service, and the vehicle reaches it over the team's private network (Tailscale). This is for the MVP demo only; no cloud hosting (owner decision, 2026-12-03).
- **Vehicle software**: the vehicle team implements its side as a node in their existing robot software; all navigation, planning, localization and control stay on the vehicle.
- **Stages**: the vehicle reports the stage names the app already uses, instead of its own state names, so no translation table is needed. The vehicle team builds its stage handling around them.
- **Stops on the vehicle side**: the mission names stops by their stable stop identifiers. The vehicle team keeps a table from each of the 9 stop identifiers to a position on their map.
- **Map calibration**: the vehicle team provides at least two points measured in both their local map and geographic coordinates (or the map origin and axis direction). Until then, the live car position cannot be shown accurately; everything else works.
- **Position rate**: the vehicle publishes about 2 times per second; the ride service stores at most once per second, and only while a ride is in progress, to stay within the free plan.
- **Safety**: the 8BitDo manual override and STM32 watchdogs on the vehicle are the safety mechanisms. Losing the connection does not stop an accepted ride (owner decision, 2026-12-03).
- **Out of scope**: the Raspberry Pi to STM32 link, the arrival-time estimate and the clock-difference fix (planned after integration), multiple vehicles, cancelling a ride already accepted by the vehicle.
