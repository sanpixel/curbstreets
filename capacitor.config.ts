import type { CapacitorConfig } from "@capacitor/cli";

// The phone apps are a shell around the live site, so every Vercel deploy reaches them with no app update.
// cap-shell/ is only shown when the phone is offline at launch.
const config: CapacitorConfig = {
  appId: "com.clocknumbers.curbstreets",
  appName: "Curbstreets",
  webDir: "cap-shell",
  server: { url: "https://curbstreets.clocknumbers.com", cleartext: false, errorPath: "index.html" },
  backgroundColor: "#0b0f14",
  android: { allowMixedContent: false },
  ios: { contentInset: "never" },
};

export default config;
