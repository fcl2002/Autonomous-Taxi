// Run: node src/dispatch.check.ts
import { strict as assert } from "node:assert";
import { isForward } from "../../vazy-app/src/constants/ride-status.ts";
import { MAX_WAIT_MS, NEXT, pickNext, queuePositions, stopsAhead, type QueuedRide } from "./dispatch.ts";
import { fitCalibration } from "./geo.ts";

const ride = (id: string, originStopId: string, createdAt: number, destinationStopId = "faculte"): QueuedRide =>
  ({ id, originStopId, destinationStopId, createdAt });
const now = 1_000_000_000;

// Loop distance, including wrap-around past the last stop.
assert.equal(stopsAhead("nw-corner", "nw-corner"), 0);
assert.equal(stopsAhead("nw-corner", "rue-cuvier"), 3);
assert.equal(stopsAhead("faculte", "nw-corner"), 1);
assert.equal(stopsAhead("rue-cuvier", "central-crossing"), 7);

// Nearest ahead wins, even if it arrived later.
assert.equal(pickNext([ride("far", "faculte", now - 60_000), ride("near", "rue-cuvier", now)], "central-crossing", now)!.id, "near");
// A stop just behind the car is almost a full lap away.
assert.equal(pickNext([ride("behind", "nw-corner", now - 1), ride("ahead", "west-path", now)], "central-crossing", now)!.id, "ahead");
// Same distance: oldest first.
assert.equal(pickNext([ride("new", "rue-cuvier", now), ride("old", "rue-cuvier", now - 1)], "nw-corner", now)!.id, "old");
// Waiting over 10 min beats distance.
assert.equal(pickNext([ride("near", "central-crossing", now), ride("starving", "faculte", now - MAX_WAIT_MS - 1)], "nw-corner", now)!.id, "starving");
assert.equal(pickNext([], "nw-corner", now), undefined);

// Queue order follows the car: after A (to rue-cuvier), B at cell-dynamics is next, then C.
const positions = queuePositions(
  [ride("C", "nw-corner", now - 3), ride("A", "central-crossing", now - 2, "rue-cuvier"), ride("B", "cell-dynamics", now - 1)],
  "nw-corner",
  now,
);
assert.deepEqual([...positions], [["C", 1], ["A", 2], ["B", 3]]);

// Transitions: cancel only before the car is assigned, no going back.
assert.ok(NEXT.queued.includes("cancelled"));
assert.ok(NEXT.requested.includes("cancelled"));
assert.ok(!NEXT.assigned.includes("cancelled"));
assert.ok(!NEXT.completed.length);

assert.ok(NEXT.assigned.includes("failed"), "a refused or unanswered mission fails the ride");

// Vehicle reports only move forward; skipping is fine after a connection drop.
assert.ok(isForward("assigned", "to_pickup"));
assert.ok(isForward("to_pickup", "to_destination"));
assert.ok(!isForward("at_pickup", "at_pickup"), "repeat");
assert.ok(!isForward("to_destination", "to_pickup"), "old report");
assert.ok(!isForward("completed", "completed"));
assert.ok(!isForward("cancelled", "to_pickup"), "not a vehicle stage");

// Calibration: a map rotated 30 degrees, 1:1 scale, both reference points exact, round trip.
const close = (a: number[], b: number[], tol: number) => a.every((v, i) => Math.abs(v - b[i]) < tol);
const p1 = { local: [10, 5] as [number, number], lngLat: [2.3578988, 48.847436] as [number, number] };
const angle = Math.PI / 6;
const local2: [number, number] = [10 + 100 * Math.cos(angle), 5 + 100 * Math.sin(angle)];
// 100 m due east of p1 in geo, so the local x axis is rotated -30 degrees from east.
const eastDeg = 100 / (6371000 * Math.cos(48.847436 * Math.PI / 180) * Math.PI / 180);
const cal = fitCalibration([p1, { local: local2, lngLat: [2.3578988 + eastDeg, 48.847436] }]);
assert.ok(Math.abs(cal.scale - 1) < 1e-9, `scale ${cal.scale}`);
assert.ok(close(cal.toLngLat(p1.local), p1.lngLat, 1e-9));
assert.ok(close(cal.toLngLat(local2), [2.3578988 + eastDeg, 48.847436], 1e-9));
const mid: [number, number] = [(p1.local[0] + local2[0]) / 2, (p1.local[1] + local2[1]) / 2];
assert.ok(close(cal.toLngLat(mid), [2.3578988 + eastDeg / 2, 48.847436], 1e-9), "midpoint maps to midpoint");
assert.ok(close(cal.toLocal(cal.toLngLat([42, -7])), [42, -7], 1e-6), "round trip");
assert.throws(() => fitCalibration([p1, p1]));

console.log("dispatch checks passed");
