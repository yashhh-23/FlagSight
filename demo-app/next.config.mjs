/** @type {import('next').NextConfig} */
const defaultWebOrigin =
  process.env.PUBLIC_WEB_ORIGIN || `http://localhost:${process.env.FLAGGUARD_WEB_PORT || 3000}`;
const extraAncestors = (
  process.env.ALLOWED_FRAME_ANCESTORS ||
  `http://localhost:${process.env.FLAGSMITH_PORT || 8000} http://flagguard-web:${process.env.FLAGGUARD_WEB_PORT || 3000} http://localhost:${process.env.DEMO_APP_PORT || 3001}`
)
  .split(/[\s,]+/)
  .map((s) => s.trim())
  .filter(Boolean);
const frameAncestorsValue = Array.from(new Set(["'self'", defaultWebOrigin, ...extraAncestors])).join(' ');

const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  async headers() {
    return [
      {
        // Allow iframe embedding from FlagGuard Web UI and configured frame ancestors
        source: '/(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: `frame-ancestors ${frameAncestorsValue}`,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
