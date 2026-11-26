/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  async headers() {
    return [
      {
        // Allow iframe embedding from FlagGuard Web UI (localhost:3000 / flagguard-web)
        source: '/(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'self' http://localhost:3000 http://localhost:8000 http://flagguard-web:3000 http://localhost:3001",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
