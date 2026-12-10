import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Enable standalone output on Linux/Cloud Run or when explicitly requested;
  // Windows local builds skip standalone symlink creation unless NEXT_STANDALONE=true.
  output:
    process.env.NEXT_STANDALONE === "true" || process.platform !== "win32"
      ? "standalone"
      : undefined,
  serverExternalPackages: ["sharp"],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
