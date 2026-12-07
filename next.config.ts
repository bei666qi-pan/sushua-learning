import type { NextConfig } from "next";
import createNextIntlPlugin from 'next-intl/plugin';
import { RetryChunkLoadPlugin } from 'webpack-retry-chunk-load-plugin';

const nextConfig: NextConfig = {
  output: "standalone",
  typescript: { ignoreBuildErrors: true },
  webpack(config, { isServer, dev }) {
    if (!isServer && !dev) config.plugins.push(new RetryChunkLoadPlugin({ maxRetries: 2, retryDelay: 500 }));
    return config;
  },
  devIndicators: false,
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // Runtime data is supplied through DATA_DIR/volumes. Bundling local imports,
  // databases and benchmark fixtures can add many gigabytes to standalone builds.
  outputFileTracingExcludes: { "*": ["./data/**"] },
  // Include framework modules that are resolved dynamically at runtime.
  outputFileTracingIncludes: { "*": ["./node_modules/next/dist/**", "./node_modules/@jitl/quickjs-wasmfile-release-sync/**"] },
  // Keep recently compiled routes ready while switching between preview pages.
  onDemandEntries: { maxInactiveAge: 10 * 60 * 1000, pagesBufferLength: 10 },
  distDir: process.env.SUSHUA_UI_BUILD_DIR || (process.env.NODE_ENV === "development" ? ".next-dev" : ".next"),
  experimental: {
    ...(process.env.NODE_ENV === "development"
      ? { turbopackFileSystemCacheForDev: true, turbopackMemoryEviction: "auto" }
      : { cpus: 1 }),
    webpackMemoryOptimizations: true,
  },
  // Load stable server libraries natively in development so authentication,
  // AI and storage SDK internals do not expand every route's compilation graph.
  serverExternalPackages: ["bullmq", "quickjs-emscripten", ...(process.env.NODE_ENV === "development"
    ? ["redis", "kysely", "drizzle-orm", "nodemailer", "tencentcloud-sdk-nodejs-ses", "better-auth", "ai", "@ai-sdk/openai-compatible", "@aws-sdk/s3-request-presigner", "cos-nodejs-sdk-v5"]
    : [])],
};

export default createNextIntlPlugin('./src/i18n/request.ts')(nextConfig);
