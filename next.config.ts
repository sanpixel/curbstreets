import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The phone apps (Capacitor) load this site, so the camera page and the identify API share one origin.
  async headers() {
    return [
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      { source: "/(.*)", headers: [{ key: "Permissions-Policy", value: "camera=(self), geolocation=(self)" }] },
    ];
  },
};

export default nextConfig;
