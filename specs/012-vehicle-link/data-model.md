# Data Model: Vehicle Link

All changes are additions to existing documents. Every new field is written only by the backend.

## `rides/{rideId}`: new fields and one new transition

| Field | Type | When | Meaning |
|---|---|---|---|
| `acceptedAt` | timestamp | on the `accepted` event | The vehicle took the mission. Restart recovery uses it to decide whether to resend. |
| `vehicleOnline` | boolean | on `assigned`, then on every presence change until the ride ends | The app shows "vehicle connection lost" when it's `false`. |
| `vehicleLngLat` | `[lng, lat]` \| null | at most once per second while the ride is `assigned`, `to_pickup`, `at_pickup` or `to_destination` | The live car position, converted from the vehicle's map. |
| `failureReason` | string | new values | `vehicle_refused`, `vehicle_unreachable` |

`etaAt` stays as it is. The real vehicle doesn't send it, so it is `null` on MQTT rides, and the app hides the countdown.

**New transition** in the shared `NEXT` table (`vazy-app/src/constants/ride-status.ts`): `assigned → failed`.

**Forward-only vehicle stages**: `assigned < to_pickup < at_pickup < to_destination < completed`. A vehicle status is applied when its position in this order is later than the ride's current one. It's exported from the same file as `VEHICLE_STAGES`.

## `vehicles/vazy-1` (backend only)

| Field | Type | Meaning |
|---|---|---|
| `status` | `"idle"` \| `"busy"` | unchanged |
| `currentStopId` | string | unchanged |
| `rideId` | string \| null | unchanged |
| `online` | boolean | **new**: from `presence`. Always `true` with the built-in simulator. |

`dispatch()` assigns only when `status == "idle" && online`.

## `backend/calibration.json` (filled in by the vehicle team; not secret, committed)

```json
{
  "points": [
    { "local": [0, 0], "lngLat": [2.3578988, 48.847436] },
    { "local": [52.1, -18.4], "lngLat": [2.3594867, 48.8469206] }
  ]
}
```

Exactly two points, measured in both frames (for example two stops). If the file is missing, positions are ignored, and the app keeps the estimated car.

## State machine (rides v1.1)

```text
requested ─► queued ─► assigned ─► to_pickup ─► at_pickup ─► to_destination ─► completed
    │           │          │     (the vehicle may skip forward between these)
    ├───────────┴─► cancelled  (passenger, only before assigned)
    ├─────────────────────────► failed  (validation)
                           └─► failed  (vehicle_refused / vehicle_unreachable)
```
