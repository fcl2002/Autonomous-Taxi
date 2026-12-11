import { Alert, StyleSheet, View } from "react-native";

import { ThemedButton } from "@/components/themed-button";
import { ThemedText } from "@/components/themed-text";
import { STOPS } from "@/constants/circuit";
import { Colors } from "@/constants/theme";
import { isTerminal } from "@/constants/ride-status";
import { cancelRide, type Ride } from "@/lib/rides";

const stopName = (id: string) => STOPS.find((stop) => stop.id === id)?.name ?? id;

const FAILURES: Record<string, string> = {
  active_ride_exists: "You already have a ride in progress.",
  same_stop: "Pickup and destination must be different stops.",
  invalid_stops: "That stop isn't on the circuit anymore.",
  vehicle_refused: "Vazy couldn't start this ride right now. Please request again.",
  vehicle_unreachable: "Vazy didn't respond. Please request again.",
};

// " in 0:07": time left in the current step, from the backend's estimate. The real vehicle sends none yet.
function countdown(ride: Ride, now: number) {
  if (!ride.etaAt) return "";
  const seconds = Math.max(0, Math.ceil((ride.etaAt - now) / 1000));
  return ` in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function message(ride: Ride, now: number) {
  switch (ride.status) {
    case "requested": return "Sending request…";
    case "queued": return ride.queuePosition ? `Accepted, you're #${ride.queuePosition} in line` : "Accepted, finding your place in line…";
    case "assigned": return `Vazy is on its way to ${stopName(ride.originStopId)}`;
    case "to_pickup": return `Vazy arrives at ${stopName(ride.originStopId)}${countdown(ride, now)}`;
    case "at_pickup": return ride.etaAt
      ? `Vazy is waiting at ${stopName(ride.originStopId)}, leaving${countdown(ride, now)}`
      : `Vazy is waiting for you at ${stopName(ride.originStopId)}`;
    case "to_destination": return `Arriving at ${stopName(ride.destinationStopId)}${countdown(ride, now)}`;
    case "completed": return `You've arrived at ${stopName(ride.destinationStopId)}`;
    case "cancelled": return "Ride cancelled";
    case "failed": return FAILURES[ride.failureReason ?? ""] ?? "Couldn't request this ride. Try again.";
  }
}

// The sheet content while the passenger has a ride. Status changes arrive through the ride listener.
export function RideStatus({ ride, now, onDone }: { ride: Ride; now: number; onDone: () => void }) {
  function confirmCancel() {
    Alert.alert("Cancel ride?", ride.status === "queued" ? "You'll lose your place in line." : "Your request will be withdrawn.", [
      { text: "Keep ride", style: "cancel" },
      { text: "Cancel ride", style: "destructive", onPress: () => cancelRide(ride.id).catch(console.warn) },
    ]);
  }

  return (
    <View>
      <ThemedText accessibilityLiveRegion="polite" style={styles.left} variant="bodyLarge">
        {message(ride, now)}
      </ThemedText>
      <ThemedText style={styles.route} variant="bodyPrimary">
        {`${stopName(ride.originStopId)} → ${stopName(ride.destinationStopId)}`}
      </ThemedText>
      {ride.vehicleOnline === false && !isTerminal(ride.status) && (
        <ThemedText accessibilityLiveRegion="polite" style={styles.route} variant="bodyPrimary">
          Connection to Vazy lost. The ride continues, and status will update when it&apos;s back.
        </ThemedText>
      )}
      {(ride.status === "requested" || ride.status === "queued") && <ThemedButton label="Cancel ride" onPress={confirmCancel} style={styles.action} />}
      {isTerminal(ride.status) && (
        <ThemedButton label={ride.status === "completed" ? "Conclude ride" : "Done"} onPress={onDone} style={styles.action} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  left: {
    textAlign: "left",
  },
  route: {
    marginTop: 8,
    textAlign: "left",
    color: Colors.light.textSecondary,
  },
  action: {
    marginTop: 24,
  },
});
