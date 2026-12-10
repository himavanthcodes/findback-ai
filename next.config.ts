import type { NextConfig } from "next";

const isVercel = Boolean(process.env.VERCEL);

const nextConfig: NextConfig = {
  // Enable standalone output on Linux/Cloud Run; omit on Vercel (uses Vercel's own builder)
  // and on local Windows unless NEXT_STANDALONE=true.
  output: isVercel
    ? undefined
    : process.env.NEXT_STANDALONE === "true" || process.platform !== "win32"
      ? "standalone"
      : undefined,
  serverExternalPackages: ["sharp"],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
