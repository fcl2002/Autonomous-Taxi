// Stand-in for the Raspberry Pi's MQTT node: speaks specs/012-vehicle-link/contracts/vehicle-mqtt.md (v1).
// Stage timings come from simulator.ts. Positions are the last stop reached, sent in the vehicle's local frame.
// Run against a broker: npm run fake-vehicle (MQTT_URL, VEHICLE_USERNAME, VEHICLE_PASSWORD; SIM_SPEED to go faster).
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import mqtt from "mqtt";
import { STOP_DEFS } from "../../vazy-app/src/constants/stops.ts";
import type { Status } from "./dispatch.ts";
import { fitCalibration } from "./geo.ts";
import { runMission } from "./simulator.ts";

const BASE = "vazy/v1/vehicles/vazy-1/";
const OFFLINE = JSON.stringify({ v: 1, state: "offline" });

type Mission = { rideId: string; originStopId: string; destinationStopId: string };

export function startFakeVehicle({ url, username, password }: { url: string; username?: string; password?: string }) {
  const calibration = fitCalibration(JSON.parse(readFileSync(new URL("../calibration.json", import.meta.url), "utf8")).points);
  const lngLatOf = (id: string) => STOP_DEFS.find((stop) => stop.id === id)!.lngLat;
  let atStop = "nw-corner";
  let current: { mission: Mission; stage: Status } | null = null;
  // Latest mission's last stage, kept after completion: a ride that finished while offline is still reported.
  let last: { rideId: string; status: Status } | null = null;
  let refuseNext = false;

  const client = mqtt.connect(url, {
    clientId: "vazy-1",
    clean: false,
    keepalive: 5,
    username,
    password,
    will: { topic: `${BASE}presence`, payload: Buffer.from(OFFLINE), qos: 1, retain: true },
  });
  const send = (name: string, data: object, qos: 0 | 1 = 1, retain = false) => {
    // While disconnected, stage changes are not queued: the reconnect rule (current stage) catches the backend up.
    if (client.connected) client.publish(BASE + name, JSON.stringify({ v: 1, ...data, at: Date.now() }), { qos, retain });
  };

  client.on("connect", () => {
    client.subscribe(`${BASE}mission`, { qos: 1 });
    send("presence", { state: "online" }, 1, true);
    if (last) send("events", { type: "status", ...last });
  });
  client.on("error", (error) => console.error("fake vehicle: mqtt error", error.message));

  client.on("message", (_topic, payload) => {
    const mission = JSON.parse(payload.toString()) as Mission & { v: number };
    if (mission.v !== 1) return;
    if (current?.mission.rideId === mission.rideId) {
      // Same mission again (resend or redelivery): answer with the current state, don't start twice.
      send("events", { type: "accepted", rideId: mission.rideId });
      if (current.stage !== "assigned") send("events", { type: "status", rideId: mission.rideId, status: current.stage });
      return;
    }
    if (current || refuseNext) {
      send("events", { type: "refused", rideId: mission.rideId, reason: current ? "busy" : "manual_mode" });
      refuseNext = false;
      return;
    }
    current = { mission, stage: "assigned" };
    send("events", { type: "accepted", rideId: mission.rideId });
    void runMission({ ...mission, carStopId: atStop }, "assigned", (rideId, status) => {
      if (!current || current.mission.rideId !== rideId) return;
      current.stage = status;
      last = { rideId, status };
      if (status === "at_pickup") atStop = mission.originStopId;
      if (status === "completed") {
        atStop = mission.destinationStopId;
        current = null;
      }
      send("events", { type: "status", rideId, status });
    });
  });

  // ~2 Hz position, always (the backend only forwards it during a ride).
  const positions = setInterval(() => {
    const [x, y] = calibration.toLocal(lngLatOf(atStop));
    send("position", { x, y, heading: 0, speed: current ? 1 : 0 }, 0);
  }, 500);

  return {
    refuseNext: () => {
      refuseNext = true;
    },
    /** Abrupt network loss for `ms` (the broker publishes the last will), then reconnects. */
    drop(ms: number) {
      client.options.reconnectPeriod = ms;
      client.stream.destroy(); // no DISCONNECT packet, so the broker sends the last will like a real drop
    },
    close() {
      clearInterval(positions);
      return client.endAsync();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.MQTT_URL ?? "mqtt://localhost:1883";
  startFakeVehicle({ url, username: process.env.VEHICLE_USERNAME, password: process.env.VEHICLE_PASSWORD });
  console.log(`fake vehicle: connected to ${url} as vazy-1`);
}
