/** Browser GPS as a promise. Rejects with Error("denied" | "unavailable" | "unsupported"). */
export function readDevicePosition(
  opts: PositionOptions = { enableHighAccuracy: false, maximumAge: 300_000, timeout: 10_000 },
): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error("unsupported"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (e) => reject(new Error(e.code === e.PERMISSION_DENIED ? "denied" : "unavailable")),
      opts,
    );
  });
}
