import { AmazonAdapter } from './adapters/amazon.adapter';
import { CustomWebAdapter } from './adapters/custom-web.adapter';
import { FlipkartAdapter } from './adapters/flipkart.adapter';
import { MeeshoAdapter } from './adapters/meesho.adapter';
import { ShopifyAdapter } from './adapters/shopify.adapter';
import { WooCommerceAdapter } from './adapters/woocommerce.adapter';
import type { ChannelAdapter, ChannelCapabilities, ChannelPlatform } from './contracts';

const ADAPTERS: Record<ChannelPlatform, ChannelAdapter> = {
  SHOPIFY: new ShopifyAdapter(),
  WOOCOMMERCE: new WooCommerceAdapter(),
  CUSTOM_WEB: new CustomWebAdapter(),
  AMAZON: new AmazonAdapter(),
  FLIPKART: new FlipkartAdapter(),
  MEESHO: new MeeshoAdapter(),
};

export function getChannelAdapter(platform: ChannelPlatform): ChannelAdapter {
  return ADAPTERS[platform];
}

export function listChannelCapabilities(): Array<{
  platform: ChannelPlatform;
  contractVersion: string;
  capabilities: ChannelCapabilities;
}> {
  return (Object.keys(ADAPTERS) as ChannelPlatform[]).map((platform) => ({
    platform,
    contractVersion: ADAPTERS[platform].contractVersion,
    capabilities: ADAPTERS[platform].getCapabilities(),
  }));
}
