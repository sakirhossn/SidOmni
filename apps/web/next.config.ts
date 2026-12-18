import fs from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

const rootEnvPath = path.resolve(__dirname, '../../.env.local');
if (fs.existsSync(rootEnvPath)) {
  const content = fs.readFileSync(rootEnvPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
    const key = match?.[1];
    const val = match?.[2];
    if (key && val !== undefined && process.env[key] === undefined) {
      process.env[key] = val.trim().replace(/^["']|["']$/g, '');
    }
  }
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  allowedDevOrigins: ['*.trycloudflare.com'],
  transpilePackages: ['@sidomni/shared'],
  images: {
    unoptimized: false,
  },
};

export default nextConfig;
