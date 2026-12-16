import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@sidomni/shared'],
  images: {
    unoptimized: false,
  },
};

export default nextConfig;
