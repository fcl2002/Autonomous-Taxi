// End-to-end check of the orchestrator against the Firestore emulator. Run: npm run test:smoke
// Part 1: built-in simulator. Part 2: MQTT link with an in-process broker and the fake vehicle.
// Both run the vehicle 10x faster and send rides as the app would.
import { strict as assert } from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { Aedes } from "aedes";
import mqtt from "mqtt";
import { initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

initializeApp({ projectId: "demo-vazy" });
const db = getFirestore();
const rides = db.collection("rides");

// A crash right after completing a ride, before freeing the car: recovery must place the car at that ride's end.
await rides.doc("crashed").set({ passengerUid: "zoe", originStopId: "nw-corner", destinationStopId: "faculte", status: "completed" });
await db.doc("vehicles/vazy-1").set({ status: "busy", rideId: "crashed", currentStopId: "nw-corner" });

let backend: ChildProcess = spawn(process.execPath, ["src/index.ts"], {
  env: { ...process.env, SIMULATE_VEHICLE: "1", SIM_SPEED: "10" },
  stdio: "inherit",
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Fixed sleeps made this test flaky on a slow start: wait for the state itself instead.
const until = async (check: () => Promise<boolean>, label: string) => {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${label}`);
};
const car = () => db.doc("vehicles/vazy-1").get();
const backendReady = () => until(async () => (await car()).get("online") === true, "backend recovery");
const request = (uid: string, originStopId: string, destinationStopId: string) =>
  rides.add({ schemaVersion: 1, passengerUid: uid, originStopId, destinationStopId, status: "requested", createdAt: FieldValue.serverTimestamp() });

try {
  // Order in which rides get the car.
  const assigned: string[] = [];
  rides.where("status", "==", "assigned").onSnapshot((snap) => {
    for (const change of snap.docChanges()) if (change.type === "added") assigned.push(change.doc.id);
  });
  await backendReady();

  const a = await request("ana", "central-crossing", "rue-cuvier");
  await until(async () => (await car()).get("rideId") === a.id, "A assigned"); // the car is now busy with A
  const b = await request("bob", "faculte", "nw-corner");
  const c = await request("cal", "cell-dynamics", "atrium-cafe");
  // Same passenger twice at once: exactly one is kept, and it must be the earlier one.
  const [d1, d2] = await Promise.all([request("dan", "west-path", "faculte"), request("dan", "west-path", "faculte")]);
  // Cancelled before the backend looks at it, or while queued: either way it never gets the car.
  const e = await request("eve", "quai-saint-bernard", "faculte");
  await e.update({ status: "cancelled", queuePosition: null }); // what the app sends

  const all = [a, b, c, d1, d2, e];
  for (let i = 0; i < 60; i++) {
    const docs = await Promise.all(all.map((ref) => ref.get()));
    if (docs.every((d) => ["completed", "failed", "cancelled"].includes(d.get("status")))) break;
    await sleep(1000);
  }
  const [A, B, C, D1, D2, E] = await Promise.all(all.map((ref) => ref.get()));

  assert.equal(E.get("status"), "cancelled");
  assert.equal(E.get("queuePosition") ?? null, null);
  const [kept, dropped] = D1.get("status") === "failed" ? [D2, D1] : [D1, D2];
  assert.equal(dropped.get("status"), "failed");
  assert.equal(dropped.get("failureReason"), "active_ride_exists");
  assert.equal(kept.get("status"), "completed");
  const older = D1.get("createdAt").toMillis() !== D2.get("createdAt").toMillis()
    ? (D1.get("createdAt").toMillis() < D2.get("createdAt").toMillis() ? D1 : D2)
    : (D1.id < D2.id ? D1 : D2);
  assert.equal(kept.id, older.id, "the earlier request must be the one kept");
  for (const done of [A, B, C]) assert.equal(done.get("status"), "completed", done.id);
  assert.equal(A.get("vehicleStopId"), "faculte", "recovered car must start from the crashed ride's destination");
  // A first; then from rue-cuvier: C (1 stop ahead), dan at west-path (1 ahead of atrium-cafe), B last.
  assert.deepEqual(assigned, [A.id, C.id, kept.id, B.id]);
  const finalCar = await car();
  assert.deepEqual([finalCar.get("status"), finalCar.get("currentStopId")], ["idle", "nw-corner"]);
  console.log("smoke check passed: simulator");

  // ---- Part 2: MQTT link (specs/012-vehicle-link) ----
  backend.kill();
  await sleep(500);
  for (const d of (await rides.get()).docs) await d.ref.delete();
  await db.doc("vehicles/vazy-1").set({ status: "idle", currentStopId: "nw-corner", rideId: null });

  const broker = await Aedes.createBroker();
  const server = createServer(broker.handle);
  await new Promise<void>((resolve) => server.listen(18830, resolve));
  const MQTT_URL = "mqtt://127.0.0.1:18830";
  process.env.SIM_SPEED = "10"; // read by simulator.ts when the fake vehicle loads it
  const { startFakeVehicle } = await import("./src/fake-vehicle.ts");
  const fake = startFakeVehicle({ url: MQTT_URL });
  const { SIMULATE_VEHICLE: _, ...env } = process.env;
  backend = spawn(process.execPath, ["src/index.ts"], { env: { ...env, MQTT_URL }, stdio: "inherit" });
  const waitFor = async (ref: FirebaseFirestore.DocumentReference, done: (s: string) => boolean, label: string) => {
    for (let i = 0; i < 60; i++) {
      const status = (await ref.get()).get("status");
      if (done(status)) return status;
      await sleep(500);
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  const ended = (s: string) => ["completed", "failed", "cancelled"].includes(s);
  await backendReady(); // online only after the fake vehicle's presence reaches the backend

  try {
    // Normal ride, long enough for several position writes (8 stops to pickup, 7 to destination).
    const r1 = await request("ana", "faculte", "west-path");
    assert.equal(await waitFor(r1, ended, "r1"), "completed");
    assert.ok((await r1.get()).get("acceptedAt"), "acceptance recorded");
    assert.ok(Array.isArray((await r1.get()).get("vehicleLngLat")), "live position written during the ride");

    // A duplicate, late report for a finished ride is ignored.
    const spy = await mqtt.connectAsync(MQTT_URL, { clientId: "spy" });
    await spy.publishAsync("vazy/v1/vehicles/vazy-1/events", JSON.stringify({ v: 1, type: "status", rideId: r1.id, status: "to_destination" }), { qos: 1 });
    await sleep(1000);
    assert.equal((await r1.get()).get("status"), "completed", "duplicate must not move the ride back");
    await spy.endAsync();

    // Refusal fails the ride with a reason and frees the vehicle.
    fake.refuseNext();
    const r2 = await request("bob", "central-crossing", "rue-cuvier");
    assert.equal(await waitFor(r2, ended, "r2"), "failed");
    assert.equal((await r2.get()).get("failureReason"), "vehicle_refused");

    // Connection drop mid-ride: the ride goes on, the passenger sees offline then online, and it completes.
    // The car is at west-path after r1; atrium-cafe is 8 stops ahead, so the ride is mid-way long enough to drop.
    const r3 = await request("cal", "atrium-cafe", "west-path");
    const online: boolean[] = [];
    const stop = r3.onSnapshot((snap) => {
      const value = snap.get("vehicleOnline");
      if (typeof value === "boolean" && online.at(-1) !== value) online.push(value);
    });
    // Any moving stage will do: polling for one exact short stage was flaky on slower CI machines.
    await waitFor(r3, (s) => ["to_pickup", "at_pickup", "to_destination"].includes(s), "r3 under way");
    fake.drop(3000);
    assert.equal(await waitFor(r3, ended, "r3"), "completed");
    stop();
    assert.deepEqual(online, [true, false, true], "vehicleOnline must go offline and back");
    console.log("smoke check passed: mqtt");
  } finally {
    await fake.close();
    await new Promise<void>((resolve) => broker.close(() => resolve()));
    server.close();
  }
} finally {
  backend.kill();
}
process.exit(0);
