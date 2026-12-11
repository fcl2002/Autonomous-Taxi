# Contract: Vehicle MQTT link (v1)

The contract between the Vazy backend (`backend/src/mqtt.ts`) and the vehicle's MQTT node on the Raspberry Pi (Python, `paho-mqtt`, ROS 2). The vehicle team implements its side against this document.

- **Broker**: Mosquitto on the owner's laptop, reached over Tailscale at `mqtt://<laptop-tailscale-ip>:1883`. Anonymous access is off.
- **Clients**:

  | Client id | Username | Role |
  |---|---|---|
  | `vazy-backend` | `backend` | sends missions |
  | `vazy-1` | `vazy-1` | runs missions, reports |

  Both use **persistent sessions** (`clean_session=False` / `clean: false`) and **keepalive 5 s**.
- **Correlation id**: `rideId` appears in every mission and event, and in every log line on both sides.
- **Encoding**: UTF-8 JSON. Every payload has `"v": 1`. A receiver ignores, and logs, any payload with an unknown `v` or a missing required field.
- **Times**: `at` is milliseconds since the Unix epoch, from the sender's clock. It's for logs only; no decision depends on it.

## Topics

Base: `vazy/v1/vehicles/vazy-1/`

| Topic | Direction | QoS | Retained | Payload |
|---|---|---|---|---|
| `…/mission` | backend → vehicle | 1 | no | Mission |
| `…/events` | vehicle → backend | 1 | no | Accepted, Refused, Status |
| `…/position` | vehicle → backend | 0 | no | Position |
| `…/presence` | vehicle → backend | 1 | **yes** | Presence (also the vehicle's last will) |

ACL: `backend` may publish `…/mission` and subscribe to the other three. `vazy-1` may subscribe to `…/mission` and publish the other three.

## Payloads

### Mission (backend → vehicle)

```json
{ "v": 1, "rideId": "Abc123", "originStopId": "central-crossing", "destinationStopId": "rue-cuvier", "at": 1764770000000 }
```

- The stop ids are the 9 ids in `vazy-app/src/constants/stops.ts`: `nw-corner`, `central-crossing`, `quai-saint-bernard`, `rue-cuvier`, `cell-dynamics`, `espace-langues`, `atrium-cafe`, `west-path`, `faculte`. The vehicle maps each id to a pose on its own map.
- **Idempotent by `rideId`**: the same `rideId` received again (a resend after a restart, or a broker redelivery) is the same mission. The vehicle answers again with its current state, and doesn't start the mission twice.
- The vehicle runs one mission at a time. A mission for a new `rideId` while it's busy with another one is **refused** with `reason: "busy"`.

### Accepted / Refused (vehicle → backend, on `events`)

```json
{ "v": 1, "type": "accepted", "rideId": "Abc123", "at": 1764770000500 }
{ "v": 1, "type": "refused", "rideId": "Abc123", "reason": "manual_mode", "at": 1764770000500 }
```

- The vehicle must answer within **30 s**. Otherwise the backend fails the ride (`vehicle_unreachable`) and treats the vehicle as free.
- `reason` is free text for the logs. Suggested values: `manual_mode`, `busy`, `unknown_stop`, `not_localized`.

### Status (vehicle → backend, on `events`)

```json
{ "v": 1, "type": "status", "rideId": "Abc123", "status": "to_pickup", "at": 1764770001000 }
```

- `status` is one of `to_pickup`, `at_pickup`, `to_destination`, `completed`, in that order.
- The backend applies a status only if it moves the ride **forward**. Skipping stages is fine (for example `to_pickup` then `to_destination`). Repeated or older statuses are ignored.
- **On every (re)connect**, the vehicle publishes `presence: online` and then a Status with the **last stage of its latest mission**, **including `completed`** if that mission finished while the vehicle was disconnected. This is how the backend catches up after a connection drop. The backend ignores it if it's old news.
- After `completed`, the vehicle is free for a new mission, but it keeps that ride's id and stage for the reconnect rule above, until the next mission replaces them.

### Position (vehicle → backend)

```json
{ "v": 1, "x": 12.4, "y": -3.1, "heading": 1.57, "speed": 0.8, "at": 1764770001000 }
```

- `x`, `y` are in meters in the vehicle's map frame. `heading` is in radians in that frame (counter-clockwise from +x). `speed` is in m/s.
- Publish about **2 Hz**, always, not only during missions. The backend forwards at most 1 per second, and only while a ride is in progress.

### Presence (vehicle → backend, retained)

```json
{ "v": 1, "state": "online" }
```

- Publish `online` (retained) right after connecting.
- Set the MQTT **last will** to `{"v":1,"state":"offline"}` (retained, QoS 1) when connecting, so the broker announces `offline` if the vehicle drops.
- Publish `offline` before a clean shutdown.

## Behaviour on connection loss

- **Vehicle side**: an accepted mission continues locally. Status changes that happen while offline don't need to be queued; the reconnect rule (current stage) is enough. Local safety (8BitDo override, STM32 watchdogs) isn't affected by MQTT.
- **Backend side**: rides stay in their last status. The passenger sees "vehicle connection lost" while presence is `offline`. No new mission is sent until presence is `online`.

## Versioning

A breaking change (renamed fields or topics, new required fields) means `v: 2` and topic prefix `vazy/v2/`, rolled out to both sides together. Adding an optional field isn't breaking.

## Example: one full ride

```text
backend → mission   {rideId:R, originStopId:central-crossing, destinationStopId:rue-cuvier}
vehicle → events    {type:accepted, rideId:R}
vehicle → events    {type:status, rideId:R, status:to_pickup}
vehicle → position  … 2 Hz …
vehicle → events    {type:status, rideId:R, status:at_pickup}
vehicle → events    {type:status, rideId:R, status:to_destination}
vehicle → events    {type:status, rideId:R, status:completed}
```
