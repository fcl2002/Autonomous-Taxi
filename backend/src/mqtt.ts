// Backend side of the vehicle MQTT link: specs/012-vehicle-link/contracts/vehicle-mqtt.md (v1).
// Sends missions; turns the vehicle's events, positions and presence into callbacks. No Firestore here.
import mqtt from "mqtt";
import type { Status } from "./dispatch.ts";

const BASE = "vazy/v1/vehicles/vazy-1/";

export type VehicleEvent =
  | { type: "accepted"; rideId: string }
  | { type: "refused"; rideId: string; reason?: string }
  | { type: "status"; rideId: string; status: Status };
export type Position = { x: number; y: number; heading: number; speed: number };

type Options = {
  url: string;
  username?: string;
  password?: string;
  onEvent: (event: VehicleEvent) => void;
  onPosition: (position: Position) => void;
  onPresence: (online: boolean) => void;
};

const STAGES = ["to_pickup", "at_pickup", "to_destination", "completed"];

/** Contract validation at the trust boundary: anything malformed is dropped and logged. */
function parse(topic: string, payload: Buffer) {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(payload.toString());
  } catch {
    return null;
  }
  if (data?.v !== 1) return null;
  const name = topic.slice(BASE.length);
  if (name === "presence") return data.state === "online" || data.state === "offline" ? data : null;
  if (name === "position") return ["x", "y", "heading", "speed"].every((k) => typeof data[k] === "number") ? data : null;
  if (name !== "events" || typeof data.rideId !== "string") return null;
  if (data.type === "accepted" || data.type === "refused") return data;
  if (data.type === "status" && STAGES.includes(data.status as string)) return data;
  return null;
}

export function connectVehicle({ url, username, password, onEvent, onPosition, onPresence }: Options) {
  // Persistent session + QoS 1: events sent while the backend was away are delivered when it reconnects.
  const client = mqtt.connect(url, { clientId: "vazy-backend", clean: false, keepalive: 5, username, password });
  client.on("connect", () => {
    console.log("vehicle link: mqtt connected");
    client.subscribe({ [`${BASE}events`]: { qos: 1 }, [`${BASE}presence`]: { qos: 1 }, [`${BASE}position`]: { qos: 0 } });
  });
  client.on("error", (error) => console.error("vehicle link: mqtt error", error.message));
  client.on("message", (topic, payload) => {
    const data = parse(topic, payload);
    if (!data) return console.warn(`vehicle link: dropped malformed message on ${topic}`);
    if (topic.endsWith("presence")) onPresence(data.state === "online");
    else if (topic.endsWith("position")) onPosition(data as unknown as Position);
    else onEvent(data as unknown as VehicleEvent);
  });

  return {
    sendMission(mission: { rideId: string; originStopId: string; destinationStopId: string }) {
      client.publish(`${BASE}mission`, JSON.stringify({ v: 1, ...mission, at: Date.now() }), { qos: 1 });
    },
    close: () => client.endAsync(),
  };
}
