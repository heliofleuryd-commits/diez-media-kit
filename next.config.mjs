// diez.gg/upload is served by the scheduler in posting-engine/. It runs on Cloudflare because it needs a job every minute.
// The old uploader stays at /admin/upload.
const engine = process.env.POSTING_ENGINE_URL || 'https://diez-posting-engine.diez-posting-engine.workers.dev';

/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      { source: '/thunderpick', destination: 'https://bit.ly/ThunderDiez', permanent: false },
    ];
  },
  async rewrites() {
    return [
      { source: '/upload', destination: `${engine}/upload` },
      { source: '/upload/:path*', destination: `${engine}/upload/:path*` },
    ];
  },
  transpilePackages: ['remotion', '@remotion/player'],
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '**.tiktokcdn.com' },
      { protocol: 'https', hostname: '**.tiktokcdn-us.com' },
      { protocol: 'https', hostname: '**.ytimg.com' },
      { protocol: 'https', hostname: '**.cdninstagram.com' },
      { protocol: 'https', hostname: '**.instagram.com' },
      { protocol: 'https', hostname: 'p16-sign.tiktokcdn-us.com' },
      { protocol: 'https', hostname: 'p77-sign.tiktokcdn-us.com' },
    ],
  },
};

export default nextConfig;
