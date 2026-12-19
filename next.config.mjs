// Address of the posting engine (posting-engine/SETUP.md). Until it is set in Vercel, /upload keeps opening the old uploader.
const engine = process.env.POSTING_ENGINE_URL;

/** @type {import('next').NextConfig} */
const nextConfig = {
  async redirects() {
    return [
      { source: '/thunderpick', destination: 'https://bit.ly/ThunderDiez', permanent: false },
      // diez.gg/upload -> the Reels uploader (login required)
      ...(engine ? [] : [{ source: '/upload', destination: '/admin/upload', permanent: false }]),
    ];
  },
  async rewrites() {
    return engine ? [
      { source: '/upload', destination: `${engine}/upload` },
      { source: '/upload/:path*', destination: `${engine}/upload/:path*` },
    ] : [];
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
