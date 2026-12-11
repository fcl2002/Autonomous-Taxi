// Ride orchestrator (docs/contracts/rides.md): validates requests, keeps the queue, assigns the one vehicle.
// Vehicle link: SIMULATE_VEHICLE=1 (built-in simulator) or MQTT_URL (real vehicle, specs/012-vehicle-link).
// Needs GOOGLE_APPLICATION_CREDENTIALS (service-account key) in backend/.env. Run: npm start
import { existsSync, readFileSync } from "node:fs";
import { initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore, type DocumentSnapshot } from "firebase-admin/firestore";
import { ACTIVE, isForward, NEXT, ON_VEHICLE, pickNext, queuePositions, type QueuedRide, type Status } from "./dispatch.ts";
import { fitCalibration } from "./geo.ts";
import { connectVehicle, type Position, type VehicleEvent } from "./mqtt.ts";
import { runMission, type Mission, type Report } from "./simulator.ts";
import { STOP_IDS } from "./stops.ts";

initializeApp();
const db = getFirestore();
const rides = db.collection("rides");
const vehicle = db.doc("vehicles/vazy-1");
const SIMULATE = process.env.SIMULATE_VEHICLE === "1";
const LINK = SIMULATE ? "simulator" : process.env.MQTT_URL ? "mqtt" : "none";
const ACCEPT_TIMEOUT_MS = 30_000;

// shortcut: one backend process handles one change at a time; run a single instance, add a lease if it ever runs twice.
let chain: Promise<unknown> = Promise.resolve();
const serial = (job: () => Promise<unknown>) => {
  chain = chain.then(job).catch((error) => console.error("vazy-backend: job failed", error));
};

/** Applies a status change only if `allowed(current)`; by default, if the contract's NEXT table allows it. */
async function move(
  rideId: string,
  to: Status,
  extra: Record<string, unknown> = {},
  allowed = (from: Status) => NEXT[from].includes(to),
) {
  // Log after commit: Firestore re-runs the callback when the ride changes underneath it.
  const from = await db.runTransaction(async (tx) => {
    const ride = await tx.get(rides.doc(rideId));
    const current = ride.get("status") as Status | undefined;
    if (current && allowed(current)) {
      tx.update(ride.ref, { status: to, updatedAt: FieldValue.serverTimestamp(), ...extra });
    }
    return current;
  });
  const moved = !!from && allowed(from);
  if (moved) console.log(`${rideId} ${from}→${to}`);
  else console.warn(`${rideId} ignored ${from}→${to}`);
  return moved;
}

const isOlder = (a: DocumentSnapshot, b: DocumentSnapshot) => {
  const [ta, tb] = [a.get("createdAt")?.toMillis() ?? 0, b.get("createdAt")?.toMillis() ?? 0];
  return ta < tb || (ta === tb && a.id < b.id);
};

async function validate(ride: DocumentSnapshot) {
  const { originStopId, destinationStopId, passengerUid } = ride.data()!;
  let failureReason: string | null = null;
  if (!STOP_IDS.has(originStopId) || !STOP_IDS.has(destinationStopId)) failureReason = "invalid_stops";
  else if (originStopId === destinationStopId) failureReason = "same_stop";
  else {
    // shortcut: reads all of the passenger's rides; filter by status once histories get long.
    const mine = await rides.where("passengerUid", "==", passengerUid).get();
    // Another unchecked request only counts if it came first, so the passenger keeps their earliest request.
    const blocking = (d: DocumentSnapshot) =>
      d.id !== ride.id && ACTIVE.includes(d.get("status")) && (d.get("status") !== "requested" || isOlder(d, ride));
    if (mine.docs.some(blocking)) failureReason = "active_ride_exists";
  }
  await move(ride.id, failureReason ? "failed" : "queued", failureReason ? { failureReason } : {});
}

const toQueued = (d: DocumentSnapshot): QueuedRide => ({
  id: d.id,
  originStopId: d.get("originStopId"),
  destinationStopId: d.get("destinationStopId"),
  createdAt: d.get("createdAt")?.toMillis() ?? Date.now(),
});

/** If the vehicle is idle and online, assigns the next ride; then rewrites everyone's place in line. */
async function dispatch() {
  const mission = await db.runTransaction(async (tx) => {
    const car = await tx.get(vehicle);
    if (car.get("status") !== "idle" || car.get("online") !== true) return null;
    const queued = await tx.get(rides.where("status", "==", "queued"));
    const next = pickNext(queued.docs.map(toQueued), car.get("currentStopId"), Date.now());
    if (!next) return null;
    tx.update(rides.doc(next.id), {
      status: "assigned",
      queuePosition: null,
      vehicleStopId: car.get("currentStopId"), // where the car starts, so the app can draw it driving to the pickup
      vehicleOnline: true,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(vehicle, { status: "busy", rideId: next.id });
    return { rideId: next.id, originStopId: next.originStopId, destinationStopId: next.destinationStopId, carStopId: car.get("currentStopId") };
  });
  if (mission) {
    console.log(`${mission.rideId} queued→assigned`);
    startMission(mission, "assigned");
  }

  const [car, queued] = await Promise.all([vehicle.get(), rides.where("status", "==", "queued").get()]);
  // A busy car is next free at its current ride's destination, so the line is ordered from there.
  const freeAt = car.get("rideId")
    ? (await rides.doc(car.get("rideId")).get()).get("destinationStopId")
    : car.get("currentStopId");
  const positions = queuePositions(queued.docs.map(toQueued), freeAt, Date.now());
  const batch = db.batch();
  const stale = queued.docs.filter((d) => d.get("queuePosition") !== positions.get(d.id));
  for (const d of stale) batch.update(d.ref, { queuePosition: positions.get(d.id) });
  if (stale.length) await batch.commit();
}

/** Applies a vehicle stage if it moves the ride forward (repeats and old reports are ignored). */
async function applyStage(rideId: string, status: Status, extra: Record<string, unknown> = {}) {
  if (!(await move(rideId, status, extra, (from) => isForward(from, status)))) return;
  if (status !== "completed") return;
  const ride = await rides.doc(rideId).get();
  await vehicle.update({ status: "idle", currentStopId: ride.get("destinationStopId"), rideId: null });
  await dispatch();
}

// ---- built-in simulator ----

const report: Report = (rideId, status, seconds) =>
  // etaAt: when the current step should end (backend clock), for the app's timer and car animation.
  serial(() => applyStage(rideId, status, { etaAt: seconds ? Date.now() + seconds * 1000 : null }));

// ---- MQTT link (contract: specs/012-vehicle-link/contracts/vehicle-mqtt.md) ----

const acceptTimers = new Map<string, NodeJS.Timeout>();

const link =
  LINK === "mqtt"
    ? connectVehicle({
        url: process.env.MQTT_URL!,
        username: process.env.MQTT_USERNAME,
        password: process.env.MQTT_PASSWORD,
        onEvent,
        onPosition,
        onPresence,
      })
    : null;

function startMission(mission: Mission, from: Status) {
  if (SIMULATE) void runMission(mission, from, report);
  if (!link) return;
  link.sendMission(mission);
  clearTimeout(acceptTimers.get(mission.rideId));
  acceptTimers.set(
    mission.rideId,
    setTimeout(() => serial(() => failMission(mission.rideId, "vehicle_unreachable")), ACCEPT_TIMEOUT_MS),
  );
}

/** Refused or unanswered mission: the ride fails with a reason and the vehicle is free for the next one. */
async function failMission(rideId: string, failureReason: string) {
  acceptTimers.delete(rideId);
  if (!(await move(rideId, "failed", { failureReason }, (from) => from === "assigned"))) return;
  await vehicle.update({ status: "idle", rideId: null });
  await dispatch();
}

function onEvent(event: VehicleEvent) {
  serial(async () => {
    const car = await vehicle.get();
    if (event.rideId !== car.get("rideId")) {
      return console.warn(`${event.rideId} ignored ${event.type}: not the vehicle's current ride`);
    }
    if (event.type === "refused") {
      console.warn(`${event.rideId} refused by vehicle: ${event.reason ?? "no reason"}`);
      clearTimeout(acceptTimers.get(event.rideId));
      return failMission(event.rideId, "vehicle_refused");
    }
    // Any stage also proves the mission was taken, in case the "accepted" message was lost.
    if (acceptTimers.has(event.rideId)) {
      clearTimeout(acceptTimers.get(event.rideId));
      acceptTimers.delete(event.rideId);
      await rides.doc(event.rideId).update({ acceptedAt: FieldValue.serverTimestamp() });
      console.log(`${event.rideId} accepted by vehicle`);
    }
    if (event.type === "status") await applyStage(event.rideId, event.status);
  });
}

function onPresence(online: boolean) {
  serial(async () => {
    const car = await vehicle.get();
    if (car.get("online") === online) return;
    console.log(`vazy-1 ${online ? "online" : "offline"}`);
    await vehicle.update({ online });
    if (car.get("rideId")) await rides.doc(car.get("rideId")).update({ vehicleOnline: online });
    if (online) await dispatch();
  });
}

let calibration: ReturnType<typeof fitCalibration> | null = null;
const calibrationFile = new URL("../calibration.json", import.meta.url);
if (existsSync(calibrationFile)) {
  calibration = fitCalibration(JSON.parse(readFileSync(calibrationFile, "utf8")).points);
  const warn = Math.abs(calibration.scale - 1) > 0.05 ? " (expected ~1: check the two points)" : "";
  console.log(`calibration scale ${calibration.scale.toFixed(3)}${warn}`);
} else {
  console.warn("no calibration.json: vehicle positions will not be shown");
}

let lastPositionWrite = 0;
function onPosition({ x, y }: Position) {
  // At most one write per second, and only while a passenger is riding or waiting (free plan write budget).
  if (!calibration || Date.now() - lastPositionWrite < 1000) return;
  lastPositionWrite = Date.now();
  const lngLat = calibration.toLngLat([x, y]);
  void vehicle.get().then((car) => {
    if (car.get("rideId")) return rides.doc(car.get("rideId")).update({ vehicleLngLat: lngLat });
  }).catch((error) => console.error("vazy-backend: position write failed", error));
}

/** Restart recovery: create the vehicle once, resume or release the ride it was on. */
async function recover() {
  const car = await vehicle.get();
  // Real presence arrives from the broker (retained) right after this; until then the vehicle is assumed offline.
  const online = LINK === "simulator";
  if (!car.exists) {
    await vehicle.set({ status: "idle", currentStopId: "nw-corner", rideId: null, online });
    return;
  }
  await vehicle.update({ online });
  if (car.get("status") !== "busy") return;
  const ride = await rides.doc(car.get("rideId")).get();
  const status = ride.get("status") as Status | undefined;
  if (!status || !ON_VEHICLE.includes(status)) {
    // Crashed between completing the ride and freeing the car: the car is at that ride's destination.
    const currentStopId = status === "completed" ? ride.get("destinationStopId") : car.get("currentStopId");
    await vehicle.update({ status: "idle", rideId: null, currentStopId });
    return;
  }
  const mission = { rideId: ride.id, originStopId: ride.get("originStopId"), destinationStopId: ride.get("destinationStopId"), carStopId: car.get("currentStopId") };
  if (SIMULATE) startMission(mission, status);
  // A mission sent but never accepted is sent again (idempotent by rideId); accepted ones wait for the vehicle.
  else if (link && status === "assigned" && !ride.get("acceptedAt")) startMission(mission, status);
}

serial(recover);
rides.where("status", "in", ["requested", "queued"]).onSnapshot(
  (snap) =>
    serial(async () => {
      for (const change of snap.docChanges()) {
        if (change.type !== "removed" && change.doc.get("status") === "requested") await validate(change.doc);
      }
      await dispatch();
    }),
  (error) => {
    console.error("vazy-backend: listener failed", error);
    process.exit(1);
  },
);
console.log(`vazy-backend: ${STOP_IDS.size} stops, vehicle link: ${LINK}`);
