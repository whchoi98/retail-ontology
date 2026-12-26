/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output → minimal Docker image (Fargate ARM64)
  output: 'standalone',
  // /api/* in CloudFront/ALB routes to FastAPI (compute-stack listener rule
  // priority 10), so Next.js does not own that prefix. We still expose
  // /api/auth/callback and /api/health-web for ALB tg-web health checks.
  reactStrictMode: true,
  poweredByHeader: false,
  // No next/image usage — keep the /_next/image optimizer off. Next ≤15.5.27
  // had unauthenticated RCE advisories in that endpoint (SVG/AVIF), and an
  // unused endpoint is not worth exposing on the version we run now either.
  images: { unoptimized: true },
  experimental: {
    optimizePackageImports: ['cytoscape', 'react-cytoscapejs'],
  },
  // Type errors fail the build (same gate as CI `tsc --noEmit`). Response
  // shapes in lib/api-client.ts mirror the router Pydantic models.
};

export default nextConfig;
