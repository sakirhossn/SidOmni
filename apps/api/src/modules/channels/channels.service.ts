import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AMAZON_LWA_HOSTS,
  AMAZON_SP_API_HOSTS,
  ChannelPlatform,
  EncryptedCredentialsEnvelope,
  FLIPKART_API_HOSTS,
  NormalizedChannelOrder,
  SsrfBlockedError,
  clearAmazonTokenCache,
  clearFlipkartTokenCache,
  decryptChannelCredentials,
  encryptChannelCredentials,
  getActiveCredentialsKeyVersion,
  getChannelAdapter,
  isLocalhostTestAllowed,
  listChannelCapabilities,
  normalizeMeeshoOrderRow,
  redactCredentials,
  validateSafeChannelUrl,
  type ChannelCredentialsPayload,
  type NormalizedChannelShipmentUpdate,
} from '@sidomni/channel-adapters';
import {
  DomainError,
  Prisma,
  assertAuthorizedLocation,
  assertOrderAllocationCompatibilityInTx,
  assertOrderWarehouseScopeInTx,
  computeVariantAvailableToSellInTx,
  executeChannelSyncJob,
  ingestNormalizedChannelOrderInTx,
  lockOrderAndItemsForUpdate,
  reserveOrderItemInTx,
  resolveAuthorizedLocationScope,
} from '@sidomni/database';
import { API_ERROR_CODES, detectMagicKind, hasPermission, sanitizeSpreadsheetCell } from '@sidomni/shared';
import * as ExcelJS from 'exceljs';
import type { PgBoss } from 'pg-boss';
import { createHash, randomUUID } from 'node:crypto';
import { QueueService } from '../../common/queue.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthContext } from '../../security/auth.guard';
import { parseCsvRecords, validateXlsxZipArchive } from '../imports/imports.service';

const SUPPORTED_PLATFORMS = new Set<ChannelPlatform>([
  'SHOPIFY',
  'WOOCOMMERCE',
  'CUSTOM_WEB',
  'AMAZON',
  'FLIPKART',
  'MEESHO',
]);

@Injectable()
export class ChannelsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() @Inject(QueueService) private readonly queueService?: QueueService,
  ) {}

  private getBoss(): Promise<PgBoss | null> {
    return (this.queueService ?? QueueService.getSharedFallback()).getBoss('channel.sync');
  }

  private mapDomainError(err: unknown): never {
    if (err instanceof DomainError) {
      if (err.statusCode === 403) throw new ForbiddenException({ errorCode: err.errorCode, message: err.message });
      if (err.statusCode === 404) throw new NotFoundException({ errorCode: err.errorCode, message: err.message });
      if (err.statusCode === 409) throw new ConflictException({ errorCode: err.errorCode, message: err.message });
      throw new BadRequestException({ errorCode: err.errorCode, message: err.message });
    }
    throw err;
  }

  private evaluateSyncPreflight(
    account: {
      id: string;
      organizationId: string;
      platform: string;
      status: string;
      integrationMode: string;
      encryptedCredentialsJson: Prisma.JsonValue | null;
    },
    jobType: string,
  ): {
    allowed: boolean;
    failureCategory: 'PERMANENT_CONFIG' | 'TRANSIENT';
    recommendedResolution: string;
  } {
    if (
      account.integrationMode === 'FILE_BASED' ||
      account.status === 'FILE_BASED' ||
      account.status === 'API_ACCESS_PENDING'
    ) {
      return {
        allowed: false,
        failureCategory: 'PERMANENT_CONFIG',
        recommendedResolution:
          account.platform === 'MEESHO'
            ? 'Meesho operates in official CSV/XLSX file-based mode. Upload order, catalogue, or inventory sheets in the Meesho File Imports tab instead of API sync.'
            : `Channel account is ${account.status}; use file-based workflows or complete API onboarding before syncing.`,
      };
    }

    const platform = account.platform as ChannelPlatform;
    const caps = getChannelAdapter(platform).getCapabilities();
    const supportsJob =
      (jobType === 'ORDER_PULL' && caps.fetchOrders) ||
      (jobType === 'CATALOGUE_PULL' && caps.fetchListings) ||
      (jobType === 'INVENTORY_PUSH' && caps.updateInventory) ||
      (jobType === 'TRACKING_PUSH' && caps.updateTracking) ||
      (jobType === 'RECONCILE' && caps.fetchOrders);

    if (!supportsJob) {
      return {
        allowed: false,
        failureCategory: 'PERMANENT_CONFIG',
        recommendedResolution: `${account.platform} adapter does not support ${jobType} (${account.integrationMode} mode).`,
      };
    }

    if (!account.encryptedCredentialsJson) {
      return {
        allowed: false,
        failureCategory: 'PERMANENT_CONFIG',
        recommendedResolution: `Configure ${account.platform} API credentials and run Test Connection before enqueueing or retrying sync jobs.`,
      };
    }

    let creds: ChannelCredentialsPayload;
    try {
      creds = decryptChannelCredentials(
        account.organizationId,
        account.id,
        account.encryptedCredentialsJson as unknown as EncryptedCredentialsEnvelope,
      );
    } catch {
      return {
        allowed: false,
        failureCategory: 'PERMANENT_CONFIG',
        recommendedResolution: `Stored credentials could not be decrypted. Re-save ${account.platform} credentials and run Test Connection.`,
      };
    }

    const missing: string[] = [];
    if (platform === 'AMAZON') {
      if (!creds.lwaClientId) missing.push('LWA Client ID');
      if (!creds.lwaClientSecret) missing.push('LWA Client Secret');
      if (!creds.lwaRefreshToken) missing.push('LWA Refresh Token');
    } else if (platform === 'FLIPKART') {
      if (!creds.flipkartAppId) missing.push('Flipkart App ID');
      if (!creds.flipkartAppSecret) missing.push('Flipkart App Secret');
      if (!creds.flipkartAccessToken && !creds.flipkartRefreshToken) missing.push('Access/Refresh Token');
    } else if (platform === 'SHOPIFY') {
      if (!creds.shopDomain) missing.push('Shop Domain');
      if (!creds.accessToken) missing.push('Access Token');
    } else if (platform === 'WOOCOMMERCE') {
      if (!creds.storeUrl) missing.push('Store URL');
      if (!creds.consumerKey) missing.push('Consumer Key');
      if (!creds.consumerSecret) missing.push('Consumer Secret');
    } else if (platform === 'CUSTOM_WEB') {
      if (!creds.baseUrl) missing.push('Base URL');
      if (!creds.apiKey) missing.push('API Key');
    }

    if (missing.length > 0) {
      return {
        allowed: false,
        failureCategory: 'PERMANENT_CONFIG',
        recommendedResolution: `Missing required ${account.platform} credentials: ${missing.join(', ')}. Update credentials and run Test Connection.`,
      };
    }

    if (!['CONNECTED', 'PARTIALLY_SYNCED'].includes(account.status)) {
      return {
        allowed: false,
        failureCategory: 'PERMANENT_CONFIG',
        recommendedResolution: `Account status is ${account.status}. Run Test Connection to verify live connectivity before retrying.`,
      };
    }

    return {
      allowed: true,
      failureCategory: 'TRANSIENT',
      recommendedResolution: 'Configuration verified. Safe to retry if the previous failure was a transient network or rate-limit error.',
    };
  }

  async updateAccount(
    auth: AuthContext,
    accountId: string,
    input: {
      accountName?: string;
      defaultLocationId?: string | null;
      externalLocationId?: string | null;
      marketplaceRegion?: string | null;
      sellerId?: string | null;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:credentials' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const acct = await tx.channelAccount.findFirst({
          where: { id: accountId, organizationId: auth.organizationId },
        });
        if (!acct) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
        await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);
        if (input.defaultLocationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.defaultLocationId);
        }

        const updated = await tx.channelAccount.update({
          where: { id: acct.id },
          data: {
            ...(input.accountName !== undefined ? { accountName: input.accountName.trim() } : {}),
            ...(input.defaultLocationId !== undefined ? { defaultLocationId: input.defaultLocationId } : {}),
            ...(input.externalLocationId !== undefined ? { externalLocationId: input.externalLocationId } : {}),
            ...(input.marketplaceRegion !== undefined ? { marketplaceRegion: input.marketplaceRegion } : {}),
            ...(input.sellerId !== undefined ? { sellerId: input.sellerId } : {}),
          },
          select: {
            id: true,
            platform: true,
            accountName: true,
            status: true,
            integrationMode: true,
            defaultLocationId: true,
            externalLocationId: true,
            marketplaceRegion: true,
            sellerId: true,
            lastVerifiedAt: true,
            lastSyncAt: true,
            updatedAt: true,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'CHANNEL_ACCOUNT_UPDATED',
            resourceType: 'channel_account',
            resourceId: acct.id,
            correlationId: correlationId || 'channel-account-update',
            metadata: { changedFields: Object.keys(input) },
          },
        });

        return updated;
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  private assertPlatform(platform: string): ChannelPlatform {
    if (!SUPPORTED_PLATFORMS.has(platform as ChannelPlatform)) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: `Platform '${platform}' is not supported (supported: SHOPIFY, WOOCOMMERCE, CUSTOM_WEB, AMAZON, FLIPKART, MEESHO)`,
      });
    }
    return platform as ChannelPlatform;
  }

  private async assertAccountWarehouseAccess(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
    defaultLocationId: string | null | undefined,
  ): Promise<void> {
    if (defaultLocationId) {
      await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, defaultLocationId);
    }
  }

  private async validateCredentialUrls(
    platform: ChannelPlatform,
    creds: ChannelCredentialsPayload,
    allowInsecureLocalhostForTest = false,
  ): Promise<string | null> {
    const allowLocal = isLocalhostTestAllowed(allowInsecureLocalhostForTest);
    if (platform === 'SHOPIFY') {
      const domain = (creds.shopDomain ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      if (!domain) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Shopify shopDomain is required' });
      }
      const proto = allowLocal && (domain.startsWith('localhost') || domain.startsWith('127.0.0.1')) ? 'http' : 'https';
      await validateSafeChannelUrl(`${proto}://${domain}`, {
        allowInsecureLocalhostForTest: allowLocal,
        requiredHostSuffix: '.myshopify.com',
      });
      return domain;
    }
    if (platform === 'WOOCOMMERCE') {
      const raw = (creds.storeUrl ?? '').trim().replace(/\/+$/, '');
      await validateSafeChannelUrl(raw, { allowInsecureLocalhostForTest: allowLocal });
      return raw;
    }
    if (platform === 'AMAZON') {
      if (creds.spApiEndpoint?.trim()) {
        await validateSafeChannelUrl(creds.spApiEndpoint.trim(), {
          allowInsecureLocalhostForTest: allowLocal,
          allowedHosts: AMAZON_SP_API_HOSTS,
        });
      }
      if (creds.lwaTokenUrl?.trim()) {
        await validateSafeChannelUrl(creds.lwaTokenUrl.trim(), {
          allowInsecureLocalhostForTest: allowLocal,
          allowedHosts: AMAZON_LWA_HOSTS,
        });
      }
      return creds.sellerId?.trim() || creds.marketplaceId?.trim() || 'amazon-sp-api';
    }
    if (platform === 'FLIPKART') {
      if (creds.flipkartBaseUrl?.trim()) {
        await validateSafeChannelUrl(creds.flipkartBaseUrl.trim(), {
          allowInsecureLocalhostForTest: allowLocal,
          allowedHosts: FLIPKART_API_HOSTS,
        });
      }
      return creds.sellerId?.trim() || creds.flipkartLocationId?.trim() || 'flipkart-seller-api';
    }
    if (platform === 'MEESHO') {
      return creds.supplierId?.trim() || 'meesho-file-based';
    }
    const base = (creds.baseUrl ?? '').trim().replace(/\/+$/, '');
    await validateSafeChannelUrl(base, { allowInsecureLocalhostForTest: allowLocal });
    return base;
  }

  listPlatformCapabilities() {
    return listChannelCapabilities();
  }

  async listAccounts(auth: AuthContext): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'channel:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:read' });
    }
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const locFilter: Prisma.ChannelAccountWhereInput =
        scope.scope === 'ALL_LOCATIONS'
          ? {}
          : {
              OR: [
                { defaultLocationId: null },
                { defaultLocationId: { in: [...(scope.locationIds ?? [])] } },
              ],
            };

      const accounts = await tx.channelAccount.findMany({
        where: { organizationId: auth.organizationId, ...locFilter },
        orderBy: [{ platform: 'asc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          platform: true,
          accountName: true,
          storeDomain: true,
          defaultLocationId: true,
          externalLocationId: true,
          status: true,
          integrationMode: true,
          marketplaceRegion: true,
          sellerId: true,
          capabilitiesJson: true,
          fieldOwnershipJson: true,
          encryptedCredentialsJson: true,
          credentialKeyVersion: true,
          credentialRevision: true,
          tokenExpiresAt: true,
          lastVerifiedAt: true,
          lastSyncAt: true,
          ordersLastSyncAt: true,
          catalogueLastSyncAt: true,
          inventoryLastSyncAt: true,
          syncCursor: true,
          lastError: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { skuMappings: true, exceptions: true, syncJobs: true } },
        },
      });
      return accounts.map(({ encryptedCredentialsJson, ...rest }) => ({
        ...rest,
        hasCredentials: encryptedCredentialsJson !== null,
      }));
    });
  }

  async createAccount(
    auth: AuthContext,
    input: {
      platform: ChannelPlatform;
      accountName: string;
      defaultLocationId?: string;
      externalLocationId?: string;
      marketplaceRegion?: string;
      sellerId?: string;
      credentials: ChannelCredentialsPayload;
      allowInsecureLocalhostForTest?: boolean;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:credentials' });
    }
    const platform = this.assertPlatform(input.platform);
    const adapter = getChannelAdapter(platform);

    let storeDomain: string | null = null;
    try {
      storeDomain = await this.validateCredentialUrls(platform, input.credentials, input.allowInsecureLocalhostForTest);
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: err.message });
      }
      throw err;
    }

    const accountId = randomUUID();
    const keyVersion = getActiveCredentialsKeyVersion();
    const envelope = encryptChannelCredentials(
      auth.organizationId,
      accountId,
      input.credentials as Record<string, unknown>,
      keyVersion,
    );

    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        if (input.defaultLocationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.defaultLocationId);
          const loc = await tx.location.findFirst({
            where: { id: input.defaultLocationId, organizationId: auth.organizationId, isActive: true },
          });
          if (!loc) {
            throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Default location not found or inactive' });
          }
        }

        const isMeesho = platform === 'MEESHO';
        const isMeeshoPending = isMeesho && input.credentials.apiAccessStatus === 'API_ACCESS_PENDING';
        const integrationMode = isMeesho ? 'FILE_BASED' : 'API';
        const initialStatus = isMeeshoPending
          ? 'API_ACCESS_PENDING'
          : isMeesho
            ? 'FILE_BASED'
            : 'DISCONNECTED';

        const acct = await tx.channelAccount.create({
          data: {
            id: accountId,
            organizationId: auth.organizationId,
            platform,
            accountName: input.accountName.trim(),
            storeDomain,
            defaultLocationId: input.defaultLocationId ?? null,
            externalLocationId: input.externalLocationId?.trim() || null,
            status: initialStatus,
            integrationMode,
            marketplaceRegion: input.marketplaceRegion?.trim() || input.credentials.spApiRegion || null,
            sellerId: input.sellerId?.trim() || input.credentials.sellerId?.trim() || input.credentials.supplierId?.trim() || null,
            capabilitiesJson: adapter.getCapabilities() as unknown as Prisma.InputJsonValue,
            fieldOwnershipJson: adapter.getDefaultFieldOwnership() as unknown as Prisma.InputJsonValue,
            encryptedCredentialsJson: envelope as unknown as Prisma.InputJsonValue,
            credentialKeyVersion: keyVersion,
            credentialRevision: 1,
            createdByUserId: auth.userId,
          },
          select: {
            id: true,
            platform: true,
            accountName: true,
            storeDomain: true,
            defaultLocationId: true,
            externalLocationId: true,
            status: true,
            integrationMode: true,
            marketplaceRegion: true,
            sellerId: true,
            capabilitiesJson: true,
            fieldOwnershipJson: true,
            credentialKeyVersion: true,
            credentialRevision: true,
            createdAt: true,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'CHANNEL_ACCOUNT_CREATED',
            resourceType: 'channel_account',
            resourceId: acct.id,
            correlationId,
            metadata: redactCredentials({
              platform,
              accountName: acct.accountName,
              storeDomain,
              credentials: input.credentials,
            }) as Prisma.InputJsonValue,
          },
        });

        return acct;
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async updateCredentials(
    auth: AuthContext,
    accountId: string,
    input: {
      credentials: ChannelCredentialsPayload;
      defaultLocationId?: string;
      externalLocationId?: string;
      allowInsecureLocalhostForTest?: boolean;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:credentials' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const existing = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
        if (!existing) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
        await this.assertAccountWarehouseAccess(tx, auth, existing.defaultLocationId);
        if (input.defaultLocationId) {
          await assertAuthorizedLocation(tx, auth.organizationId, auth.userId, auth.role, input.defaultLocationId);
        }

        const platform = this.assertPlatform(existing.platform);
        const storeDomain = await this.validateCredentialUrls(platform, input.credentials, input.allowInsecureLocalhostForTest);
        const keyVersion = getActiveCredentialsKeyVersion();
        const envelope = encryptChannelCredentials(
          auth.organizationId,
          accountId,
          input.credentials as Record<string, unknown>,
          keyVersion,
        );

        const updated = await tx.channelAccount.update({
          where: { id: accountId },
          data: {
            storeDomain,
            ...(input.defaultLocationId !== undefined ? { defaultLocationId: input.defaultLocationId || null } : {}),
            ...(input.externalLocationId !== undefined ? { externalLocationId: input.externalLocationId.trim() || null } : {}),
            encryptedCredentialsJson: envelope as unknown as Prisma.InputJsonValue,
            credentialKeyVersion: keyVersion,
            credentialRevision: { increment: 1 },
            status: platform === 'MEESHO' ? 'FILE_BASED' : 'AUTH_REQUIRED',
            lastError: null,
          },
          select: {
            id: true,
            platform: true,
            accountName: true,
            storeDomain: true,
            externalLocationId: true,
            status: true,
            credentialKeyVersion: true,
            credentialRevision: true,
            updatedAt: true,
          },
        });
        clearAmazonTokenCache(accountId);
        clearFlipkartTokenCache(accountId);

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'CHANNEL_CREDENTIALS_UPDATED',
            resourceType: 'channel_account',
            resourceId: accountId,
            correlationId,
            metadata: redactCredentials({ platform, storeDomain, credentials: input.credentials }) as Prisma.InputJsonValue,
          },
        });

        return updated;
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async rotateCredentialsKey(auth: AuthContext, accountId: string, correlationId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:credentials' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
        if (!acct || !acct.encryptedCredentialsJson) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account or credentials not found' });
        }
        await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);
        const decrypted = decryptChannelCredentials(
          auth.organizationId,
          acct.id,
          acct.encryptedCredentialsJson as unknown as EncryptedCredentialsEnvelope,
        );
        const newVersion = getActiveCredentialsKeyVersion();
        const reencrypted = encryptChannelCredentials(auth.organizationId, acct.id, decrypted, newVersion);

        const updated = await tx.channelAccount.update({
          where: { id: acct.id },
          data: {
            encryptedCredentialsJson: reencrypted as unknown as Prisma.InputJsonValue,
            credentialKeyVersion: newVersion,
          },
          select: { id: true, credentialKeyVersion: true, updatedAt: true },
        });
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'CHANNEL_CREDENTIALS_KEY_ROTATED',
            resourceType: 'channel_account',
            resourceId: acct.id,
            correlationId,
            metadata: { fromVersion: acct.credentialKeyVersion, toVersion: newVersion },
          },
        });
        return updated;
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async revokeCredentials(auth: AuthContext, accountId: string, correlationId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:credentials' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
        if (!acct) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
        await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);

        const updated = await tx.channelAccount.update({
          where: { id: acct.id },
          data: {
            encryptedCredentialsJson: Prisma.JsonNull,
            credentialRevision: { increment: 1 },
            status: 'REVOKED',
            lastError: 'Credentials revoked',
          },
          select: { id: true, status: true, credentialRevision: true, updatedAt: true },
        });
        clearAmazonTokenCache(acct.id);
        clearFlipkartTokenCache(acct.id);
        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'CHANNEL_CREDENTIALS_REVOKED',
            resourceType: 'channel_account',
            resourceId: acct.id,
            correlationId,
            metadata: { platform: acct.platform },
          },
        });
        return updated;
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async verifyConnection(
    auth: AuthContext,
    accountId: string,
    correlationId: string,
    opts?: { allowInsecureLocalhostForTest?: boolean },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:credentials' });
    }
    const acct = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const found = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
      if (!found) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
      await this.assertAccountWarehouseAccess(tx, auth, found.defaultLocationId);
      return found;
    }).catch((e: unknown) => this.mapDomainError(e));

    if (!acct.encryptedCredentialsJson) {
      throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'No credentials configured' });
    }

    const platform = this.assertPlatform(acct.platform);
    if (platform === 'MEESHO' && acct.integrationMode === 'FILE_BASED') {
      const nextStatus = acct.status === 'API_ACCESS_PENDING' ? 'API_ACCESS_PENDING' : 'FILE_BASED';
      return {
        accountId: acct.id,
        status: nextStatus,
        connected: false,
        errorCode: 'AUTH_INVALID',
        message: 'Meesho uses structured CSV/Excel file-based integration; live API access is not enabled.',
      };
    }

    const adapter = getChannelAdapter(platform);
    const creds = decryptChannelCredentials(
      auth.organizationId,
      acct.id,
      acct.encryptedCredentialsJson as unknown as EncryptedCredentialsEnvelope,
    ) as ChannelCredentialsPayload;

    const result = await adapter.verifyConnection({
      organizationId: auth.organizationId,
      accountId: acct.id,
      platform,
      credentials: creds,
      allowInsecureLocalhostForTest: isLocalhostTestAllowed(opts?.allowInsecureLocalhostForTest),
    });

    const nextStatus = result.connected
      ? 'CONNECTED'
      : result.errorCode === 'AUTH_EXPIRED'
        ? 'AUTH_EXPIRED'
        : result.errorCode === 'AUTH_INVALID'
          ? 'AUTH_REQUIRED'
          : 'ERROR';

    const autoExtLoc = !acct.externalLocationId && result.locations?.[0]?.id ? result.locations[0].id : undefined;

    await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      await tx.channelAccount.update({
        where: { id: acct.id },
        data: {
          status: nextStatus,
          ...(autoExtLoc ? { externalLocationId: autoExtLoc } : {}),
          ...(result.connected ? { lastVerifiedAt: new Date(), lastError: null } : { lastError: result.message }),
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'CHANNEL_CONNECTION_VERIFIED',
          resourceType: 'channel_account',
          resourceId: acct.id,
          correlationId,
          metadata: { connected: result.connected, status: nextStatus, message: result.message },
        },
      });
    });

    return { accountId: acct.id, status: nextStatus, ...result };
  }

  // =========================================================================
  // SKU Mappings & Unmapped-Order Exception Queue
  // =========================================================================

  async listSkuMappings(auth: AuthContext, accountId: string): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'channel:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:read' });
    }
    try {
      const rows = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
        if (!acct) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
        await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);
        return tx.channelSkuMapping.findMany({
          where: { organizationId: auth.organizationId, channelAccountId: accountId },
          orderBy: { createdAt: 'desc' },
        });
      });
      return JSON.parse(JSON.stringify(rows, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))) as unknown[];
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async upsertSkuMapping(
    auth: AuthContext,
    accountId: string,
    input: {
      variantId: string;
      externalSku: string;
      externalProductId?: string;
      externalVariantId?: string;
      externalInventoryItemId?: string;
      syncInventory?: boolean;
    },
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage') && !hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage or channel:credentials' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
        if (!acct) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
        await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);

        const variant = await tx.productVariant.findFirst({ where: { id: input.variantId, organizationId: auth.organizationId } });
        if (!variant) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product variant not found' });

        const cleanSku = input.externalSku.trim();
        const mapping = await tx.channelSkuMapping.upsert({
          where: {
            organizationId_channelAccountId_externalSku: {
              organizationId: auth.organizationId,
              channelAccountId: accountId,
              externalSku: cleanSku,
            },
          },
          update: {
            variantId: variant.id,
            externalProductId: input.externalProductId?.trim() || null,
            externalVariantId: input.externalVariantId?.trim() || null,
            externalInventoryItemId: input.externalInventoryItemId?.trim() || null,
            syncInventory: input.syncInventory ?? true,
            isActive: true,
          },
          create: {
            organizationId: auth.organizationId,
            channelAccountId: accountId,
            variantId: variant.id,
            externalSku: cleanSku,
            externalProductId: input.externalProductId?.trim() || null,
            externalVariantId: input.externalVariantId?.trim() || null,
            externalInventoryItemId: input.externalInventoryItemId?.trim() || null,
            syncInventory: input.syncInventory ?? true,
          },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'CHANNEL_SKU_MAPPED',
            resourceType: 'channel_sku_mapping',
            resourceId: mapping.id,
            correlationId,
            metadata: { accountId, externalSku: cleanSku, variantId: variant.id },
          },
        });
        return mapping;
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async listExceptions(auth: AuthContext, accountId?: string): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'channel:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:read' });
    }
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      return tx.channelOrderException.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(accountId ? { channelAccountId: accountId } : {}),
          ...(scope.scope === 'ALL_LOCATIONS'
            ? {}
            : {
                account: {
                  OR: [
                    { defaultLocationId: null },
                    { defaultLocationId: { in: [...(scope.locationIds ?? [])] } },
                  ],
                },
              }),
        },
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        take: 100,
      });
    });
  }

  async resolveException(
    auth: AuthContext,
    exceptionId: string,
    variantId: string | undefined,
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        // Lock exception row BEFORE reading mutable state to prevent concurrent duplicate resolution
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.channel_order_exceptions
          WHERE id = ${exceptionId}::uuid AND organization_id = ${auth.organizationId}::uuid
          FOR UPDATE
        `;
        const exc = await tx.channelOrderException.findFirst({
          where: { id: exceptionId, organizationId: auth.organizationId },
          include: { account: true },
        });
        if (!exc) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Exception not found' });
        await this.assertAccountWarehouseAccess(tx, auth, exc.account.defaultLocationId);
        if (exc.status !== 'OPEN') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: `Exception is already ${exc.status}` });
        }

        // 1. STOCK_SHORTAGE: lock order, items & reservations; revalidate warehouse scope & compatibility; reserve all matching lines
        if (exc.exceptionType === 'STOCK_SHORTAGE') {
          if (!exc.resolvedOrderId || !exc.account.defaultLocationId) {
            throw new BadRequestException({
              errorCode: API_ERROR_CODES.VALIDATION_ERROR,
              message: 'Cannot retry stock reservation without resolvedOrderId and defaultLocationId',
            });
          }
          const targetLocationId = exc.account.defaultLocationId;
          await lockOrderAndItemsForUpdate(tx, auth.organizationId, exc.resolvedOrderId);
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM public.order_reservations
            WHERE order_id = ${exc.resolvedOrderId}::uuid AND organization_id = ${auth.organizationId}::uuid AND status = 'ACTIVE'
            ORDER BY id ASC
            FOR UPDATE
          `;

          const order = await tx.order.findFirst({
            where: { id: exc.resolvedOrderId, organizationId: auth.organizationId },
            include: { items: { orderBy: { id: 'asc' } }, reservations: { where: { status: 'ACTIVE' } } },
          });
          if (!order) {
            throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Referenced order not found' });
          }

          await assertOrderWarehouseScopeInTx(tx, auth.organizationId, auth.userId, auth.role, [
            targetLocationId,
            order.allocatedLocationId,
            ...order.items.map((i) => i.allocatedLocationId),
            ...order.reservations.map((r) => r.locationId),
          ]);

          if (['CANCELLED', 'DELIVERED', 'RETURNED'].includes(order.status)) {
            throw new ConflictException({
              errorCode: API_ERROR_CODES.CONFLICT,
              message: `Cannot retry stock reservation for order in ${order.status} state`,
            });
          }

          await assertOrderAllocationCompatibilityInTx(tx, auth.organizationId, order, targetLocationId);

          const targetItems = order.items.filter(
            (i) => i.skuSnapshot === exc.externalSku && i.reservedQty < i.quantity - i.shippedQty - i.cancelledQty,
          );

          let reservedLineCount = 0;
          let reservedQtyNow = 0;
          if (targetItems.length > 0) {
            const retryAttemptSeed = `${exc.id}:${randomUUID()}`;
            let lastShortageErr: DomainError | null = null;
            for (const targetItem of targetItems) {
              await tx.$executeRaw`SAVEPOINT sp_ex_res`;
              try {
                const { reservedNow } = await reserveOrderItemInTx(tx, {
                  organizationId: auth.organizationId,
                  orderId: order.id,
                  orderNumber: order.orderNumber,
                  item: targetItem,
                  locationId: targetLocationId,
                  actorUserId: auth.userId,
                  actorRole: auth.role,
                  idempotencyPrefix: 'ex-res',
                  idempotencySeed: retryAttemptSeed,
                  correlationId,
                  reason: `Retry channel reserve for ${order.orderNumber}`,
                });
                await tx.$executeRaw`RELEASE SAVEPOINT sp_ex_res`;
                if (reservedNow > 0) {
                  reservedLineCount++;
                  reservedQtyNow += reservedNow;
                }
              } catch (resErr) {
                await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_ex_res`;
                if (resErr instanceof DomainError) {
                  lastShortageErr = resErr;
                } else {
                  throw resErr;
                }
              }
            }
            if (reservedLineCount === 0 && lastShortageErr) {
              throw lastShortageErr;
            }
          }

          const refreshedItems = await tx.orderItem.findMany({
            where: { orderId: order.id },
            orderBy: { id: 'asc' },
          });
          const remainingShortageLinesCount = refreshedItems.filter(
            (i) => i.skuSnapshot === exc.externalSku && i.reservedQty < i.quantity - i.shippedQty - i.cancelledQty,
          ).length;
          const anyMatchingUnderReserved = remainingShortageLinesCount > 0;
          const allOrderItemsReserved = refreshedItems.every(
            (i) => i.reservedQty + i.shippedQty + i.cancelledQty >= i.quantity,
          );

          if (order.status === 'CONFIRMED' && allOrderItemsReserved) {
            await tx.order.update({
              where: { id: order.id },
              data: { status: 'ALLOCATED', allocatedLocationId: order.allocatedLocationId ?? targetLocationId },
            });
          } else if (!order.allocatedLocationId && refreshedItems.some((i) => i.reservedQty > 0)) {
            await tx.order.update({
              where: { id: order.id },
              data: { allocatedLocationId: targetLocationId },
            });
          }

          if (!anyMatchingUnderReserved) {
            await tx.channelOrderException.update({
              where: { id: exc.id },
              data: { status: 'RESOLVED', resolvedAt: new Date() },
            });
          }

          return {
            resolved: !anyMatchingUnderReserved,
            partialResolution: anyMatchingUnderReserved && reservedLineCount > 0,
            reservedLinesCount: reservedLineCount,
            remainingShortageLinesCount,
            reservedQtyNow,
            exceptionType: 'STOCK_SHORTAGE',
            orderId: order.id,
          };
        }

        // 2. DATA_INCONSISTENCY: acknowledge/discard or re-ingest if corrected
        if (exc.exceptionType === 'DATA_INCONSISTENCY') {
          await tx.channelOrderException.update({
            where: { id: exc.id },
            data: { status: 'RESOLVED', resolvedAt: new Date() },
          });
          return { resolved: true, exceptionType: 'DATA_INCONSISTENCY' };
        }

        // 3. UNMAPPED_SKU or UNMAPPED_CATALOGUE_SKU: requires variantId
        if (!variantId) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'variantId is required to resolve unmapped SKU exceptions',
          });
        }

        const variant = await tx.productVariant.findFirst({
          where: { id: variantId, organizationId: auth.organizationId },
        });
        if (!variant) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Product variant not found' });

        const listingPayload = exc.payloadJson as {
          externalProductId?: string;
          externalVariantId?: string;
          externalInventoryItemId?: string;
          title?: string;
          pricePaise?: number;
        } | null;

        await tx.channelSkuMapping.upsert({
          where: {
            organizationId_channelAccountId_externalSku: {
              organizationId: auth.organizationId,
              channelAccountId: exc.channelAccountId,
              externalSku: exc.externalSku,
            },
          },
          update: {
            variantId: variant.id,
            ...(listingPayload?.externalProductId ? { externalProductId: listingPayload.externalProductId } : {}),
            ...(listingPayload?.externalVariantId ? { externalVariantId: listingPayload.externalVariantId } : {}),
            ...(listingPayload?.externalInventoryItemId ? { externalInventoryItemId: listingPayload.externalInventoryItemId } : {}),
            isActive: true,
          },
          create: {
            organizationId: auth.organizationId,
            channelAccountId: exc.channelAccountId,
            variantId: variant.id,
            externalSku: exc.externalSku,
            externalProductId: listingPayload?.externalProductId ?? null,
            externalVariantId: listingPayload?.externalVariantId ?? null,
            externalInventoryItemId: listingPayload?.externalInventoryItemId ?? null,
            externalTitle: listingPayload?.title?.slice(0, 255) ?? null,
            externalPricePaise: typeof listingPayload?.pricePaise === 'number' ? BigInt(Math.max(0, listingPayload.pricePaise)) : null,
          },
        });

        if (exc.exceptionType === 'UNMAPPED_CATALOGUE_SKU') {
          await tx.channelOrderException.update({
            where: { id: exc.id },
            data: { status: 'RESOLVED', resolvedAt: new Date() },
          });
          return { resolved: true, exceptionType: 'UNMAPPED_CATALOGUE_SKU', variantId: variant.id };
        }

        const normOrder = exc.payloadJson as unknown as NormalizedChannelOrder;
        const ingested = await ingestNormalizedChannelOrderInTx(tx, {
          organizationId: auth.organizationId,
          account: exc.account,
          normOrder,
          actorUserId: auth.userId,
          actorRole: auth.role,
          correlationId,
        });

        if (ingested.orderId) {
          await tx.channelOrderException.update({
            where: { id: exc.id },
            data: { status: 'RESOLVED', resolvedOrderId: ingested.orderId, resolvedAt: new Date() },
          });
        }
        return { resolved: Boolean(ingested.orderId), ...ingested };
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async discardException(auth: AuthContext, exceptionId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const exc = await tx.channelOrderException.findFirst({
          where: { id: exceptionId, organizationId: auth.organizationId },
          include: { account: { select: { defaultLocationId: true } } },
        });
        if (!exc) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Exception not found' });
        await this.assertAccountWarehouseAccess(tx, auth, exc.account.defaultLocationId);
        return tx.channelOrderException.updateMany({
          where: { id: exceptionId, organizationId: auth.organizationId, status: 'OPEN' },
          data: { status: 'DISCARDED', resolvedAt: new Date() },
        });
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  // =========================================================================
  // Webhook Ingress, Durable Inbox & Deduplication
  // =========================================================================

  async ingestWebhook(
    accountId: string,
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    correlationId: string,
  ): Promise<unknown> {
    const lookupRows = await this.prisma.$queryRaw<Array<{ organization_id: string; platform: string }>>`
      SELECT organization_id, platform FROM public.lookup_channel_account_org(${accountId}::uuid)
    `;
    const route = lookupRows[0];
    if (!route) {
      throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
    }
    const platform = this.assertPlatform(route.platform);
    const adapter = getChannelAdapter(platform);

    const outcome = await this.prisma.runInTenant(route.organization_id, async (tx) => {
      const acct = await tx.channelAccount.findFirst({
        where: { id: accountId, organizationId: route.organization_id },
      });
      if (!acct || !acct.encryptedCredentialsJson || acct.status === 'REVOKED') {
        throw new UnauthorizedException({ errorCode: API_ERROR_CODES.UNAUTHORIZED, message: 'Channel account has no active credentials' });
      }
      const creds = decryptChannelCredentials(
        route.organization_id,
        acct.id,
        acct.encryptedCredentialsJson as unknown as EncryptedCredentialsEnvelope,
      ) as ChannelCredentialsPayload;

      const secret = creds.webhookSecret?.trim() || '';
      const verification = adapter.verifyWebhookSignature(rawBody, headers, secret);
      if (!verification.valid) {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.UNAUTHORIZED,
          message: verification.reason ?? 'Invalid webhook signature',
        });
      }

      const event = adapter.parseWebhookEvent(rawBody, headers);
      // Minimize stored customer PII in webhook inbox
      const minimizedEvent = event.order?.customer
        ? {
            ...event,
            order: {
              ...event.order,
              customer: {
                externalCustomerId: event.order.customer.externalCustomerId,
                fullName: event.order.customer.fullName,
              },
            },
          }
        : event;

      const payloadHash = createHash('sha256').update(rawBody).digest('hex');

      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO public.channel_webhook_events (
          organization_id, channel_account_id, platform, external_event_id,
          topic, payload_hash, raw_headers_json, payload_json, status
        )
        VALUES (
          ${route.organization_id}::uuid, ${acct.id}::uuid, ${platform}::"OrderChannelCode",
          ${event.externalEventId}, ${event.topic}, ${payloadHash},
          ${JSON.stringify({ topic: verification.topic ?? null })}::jsonb,
          ${JSON.stringify(minimizedEvent)}::jsonb, 'RECEIVED'
        )
        ON CONFLICT ("organization_id", "channel_account_id", "external_event_id") DO NOTHING
        RETURNING id
      `;

      if (!inserted[0]) {
        return { deduplicated: true, externalEventId: event.externalEventId };
      }

      const webhookEventId = inserted[0].id;
      const syncJob = await tx.channelSyncJob.create({
        data: {
          organizationId: route.organization_id,
          channelAccountId: acct.id,
          jobType: 'WEBHOOK_PROCESS',
          direction: 'INBOUND',
          status: 'QUEUED',
          idempotencyKey: `wh:${webhookEventId}`,
          expectedCredentialRevision: acct.credentialRevision,
          payloadJson: { webhookEventId },
          createdByUserId: acct.createdByUserId,
        },
      });

      return { deduplicated: false, webhookEventId, syncJobId: syncJob.id, externalEventId: event.externalEventId };
    });

    if (!outcome.deduplicated && outcome.syncJobId) {
      const boss = await this.getBoss();
      if (boss) {
        try {
          const sentId = await boss.send('channel.sync', {
            organizationId: route.organization_id,
            jobId: outcome.syncJobId,
            correlationId,
          });
          if (sentId) {
            await this.prisma.runInTenant(route.organization_id, (tx) =>
              tx.channelSyncJob.update({
                where: { id: outcome.syncJobId },
                data: { outboxDispatchedAt: new Date() },
              }),
            );
          }
        } catch {
          // Leave outboxDispatchedAt=NULL for durable worker outbox recovery
        }
      }
    }

    return outcome;
  }

  // =========================================================================
  // Sync Triggers, History & DLQ (Single Authoritative Engine)
  // =========================================================================

  async triggerSync(
    auth: AuthContext,
    accountId: string,
    jobType: 'ORDER_PULL' | 'CATALOGUE_PULL' | 'INVENTORY_PUSH' | 'TRACKING_PUSH' | 'RECONCILE',
    correlationId: string,
    opts?: {
      allowInsecureLocalhostForTest?: boolean;
      runInline?: boolean;
      shipment?: NormalizedChannelShipmentUpdate;
    },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage') && !hasPermission(auth.role, 'channel:credentials')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage or channel:credentials' });
    }
    const acct = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const found = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
      if (!found) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
      await this.assertAccountWarehouseAccess(tx, auth, found.defaultLocationId);
      return found;
    }).catch((e: unknown) => this.mapDomainError(e));

    const preflight = this.evaluateSyncPreflight(acct, jobType);
    if (!preflight.allowed) {
      throw new ConflictException({
        errorCode: API_ERROR_CODES.CONFLICT,
        message: preflight.recommendedResolution,
      });
    }

    const syncJob = await this.prisma.runInTenant(auth.organizationId, (tx) =>
      tx.channelSyncJob.create({
        data: {
          organizationId: auth.organizationId,
          channelAccountId: acct.id,
          jobType,
          direction: jobType === 'INVENTORY_PUSH' || jobType === 'TRACKING_PUSH' ? 'OUTBOUND' : 'INBOUND',
          status: 'QUEUED',
          idempotencyKey: `man:${acct.id}:${jobType}:${randomUUID()}`,
          expectedCredentialRevision: acct.credentialRevision,
          payloadJson: {
            allowInsecureLocalhostForTest: isLocalhostTestAllowed(opts?.allowInsecureLocalhostForTest),
            ...(opts?.shipment ? { shipment: opts.shipment } : {}),
          } as unknown as Prisma.InputJsonValue,
          createdByUserId: auth.userId,
        },
      }),
    );

    if (opts?.runInline) {
      return executeChannelSyncJob(this.prisma, auth.organizationId, syncJob.id, 'api-inline', correlationId);
    }

    const boss = await this.getBoss();
    if (boss) {
      try {
        const sentId = await boss.send('channel.sync', {
          organizationId: auth.organizationId,
          jobId: syncJob.id,
          correlationId,
        });
        if (sentId) {
          await this.prisma.runInTenant(auth.organizationId, (tx) =>
            tx.channelSyncJob.update({
              where: { id: syncJob.id },
              data: { outboxDispatchedAt: new Date() },
            }),
          );
        }
      } catch {
        // Leave outboxDispatchedAt=NULL so failed queue send is never reported as dispatched
      }
    }
    return syncJob;
  }

  async listSyncJobs(auth: AuthContext, accountId?: string): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'channel:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:read' });
    }
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const scope = await resolveAuthorizedLocationScope(tx, auth.organizationId, auth.userId, auth.role);
      const jobs = await tx.channelSyncJob.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(accountId ? { channelAccountId: accountId } : {}),
          ...(scope.scope === 'ALL_LOCATIONS'
            ? {}
            : {
                account: {
                  OR: [
                    { defaultLocationId: null },
                    { defaultLocationId: { in: [...(scope.locationIds ?? [])] } },
                  ],
                },
              }),
        },
        include: {
          account: {
            select: {
              id: true,
              organizationId: true,
              platform: true,
              accountName: true,
              status: true,
              integrationMode: true,
              encryptedCredentialsJson: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });

      return jobs.map((job) => {
        const isTerminalFailure = ['FAILED', 'DEAD_LETTER'].includes(job.status);
        const preflight = isTerminalFailure ? this.evaluateSyncPreflight(job.account, job.jobType) : null;
        return {
          id: job.id,
          organizationId: job.organizationId,
          channelAccountId: job.channelAccountId,
          jobType: job.jobType,
          direction: job.direction,
          status: job.status,
          attempts: job.attempts,
          maxAttempts: job.maxAttempts,
          lastError: job.lastError,
          deadLetteredAt: job.deadLetteredAt,
          completedAt: job.completedAt,
          createdAt: job.createdAt,
          account: {
            id: job.account.id,
            platform: job.account.platform,
            accountName: job.account.accountName,
            status: job.account.status,
            integrationMode: job.account.integrationMode,
          },
          retryable: Boolean(isTerminalFailure && preflight?.allowed),
          failureCategory: preflight?.failureCategory ?? null,
          recommendedResolution: preflight?.recommendedResolution ?? null,
        };
      });
    });
  }

  async retryDeadLetterJob(auth: AuthContext, jobId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const job = await tx.channelSyncJob.findFirst({
          where: { id: jobId, organizationId: auth.organizationId },
          include: {
            account: {
              select: {
                id: true,
                organizationId: true,
                platform: true,
                status: true,
                integrationMode: true,
                encryptedCredentialsJson: true,
                defaultLocationId: true,
              },
            },
          },
        });
        if (!job) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Sync job not found' });
        await this.assertAccountWarehouseAccess(tx, auth, job.account.defaultLocationId);
        if (!['FAILED', 'DEAD_LETTER'].includes(job.status)) {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Sync job is not in FAILED or DEAD_LETTER state' });
        }
        const preflight = this.evaluateSyncPreflight(job.account, job.jobType);
        if (!preflight.allowed) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.CONFLICT,
            message: preflight.recommendedResolution,
          });
        }
        await tx.channelSyncJob.update({
          where: { id: job.id },
          data: { status: 'QUEUED', attempts: 0, deadLetteredAt: null, nextRetryAt: null, lastError: null, outboxDispatchedAt: null },
        });
        return { retried: true, jobId };
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async discardDeadLetterJob(auth: AuthContext, jobId: string): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const job = await tx.channelSyncJob.findFirst({
          where: { id: jobId, organizationId: auth.organizationId },
          include: { account: { select: { defaultLocationId: true } } },
        });
        if (!job) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Sync job not found' });
        await this.assertAccountWarehouseAccess(tx, auth, job.account.defaultLocationId);
        return tx.channelSyncJob.updateMany({
          where: { id: jobId, organizationId: auth.organizationId, status: { in: ['FAILED', 'DEAD_LETTER'] } },
          data: { status: 'FAILED', completedAt: new Date(), lastError: 'Discarded by operator' },
        });
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  // =========================================================================
  // Meesho Structured File-Based Integration (Orders, Catalogue, Inventory, Shipments/Returns)
  // =========================================================================

  async listMeeshoFileImports(auth: AuthContext, accountId: string): Promise<unknown[]> {
    if (!hasPermission(auth.role, 'channel:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:read' });
    }
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
      if (!acct) throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Channel account not found' });
      await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);
      return tx.channelFileImport.findMany({
        where: { organizationId: auth.organizationId, channelAccountId: accountId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
    });
  }

  async previewMeeshoFileImport(
    auth: AuthContext,
    accountId: string,
    input: {
      importType: 'ORDERS' | 'CATALOGUE' | 'SKU_MAPPING' | 'INVENTORY' | 'SHIPMENTS' | 'CANCELLATIONS' | 'RETURNS' | 'SHIPMENTS_RETURNS';
      fileName: string;
      csvText?: string;
      base64Data?: string;
    },
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage') && !hasPermission(auth.role, 'import:execute')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage or import:execute' });
    }

    let rows: Array<Record<string, string>> = [];
    let fileHashInput: Buffer | string;

    if (input.base64Data) {
      const buffer = Buffer.from(input.base64Data, 'base64');
      if (buffer.length === 0) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Uploaded file is empty' });
      }
      if (buffer.length > 5 * 1024 * 1024) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'File exceeds 5 MB limit' });
      }
      const kind = detectMagicKind(buffer);
      const lowerName = input.fileName.toLowerCase();
      if (kind === 'xlsx' || lowerName.endsWith('.xlsx')) {
        if (kind !== 'xlsx') {
          throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Invalid XLSX file signature' });
        }
        await validateXlsxZipArchive(buffer);
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
        const ws = wb.worksheets[0];
        if (!ws) {
          throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'XLSX workbook contains no sheets' });
        }
        const headers: string[] = [];
        ws.eachRow((row, rowIdx) => {
          const vals = (row.values as Array<unknown>)
            .slice(1)
            .map((v) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).trim() : ''));
          if (rowIdx === 1) {
            headers.push(...vals);
            return;
          }
          if (vals.every((v) => v === '')) return;
          const rec: Record<string, string> = {};
          for (let i = 0; i < headers.length; i++) {
            const h = headers[i];
            if (h) rec[h] = vals[i] ?? '';
          }
          rows.push(rec);
        });
        fileHashInput = buffer;
      } else {
        const text = buffer.toString('utf8').trim();
        if (!text) {
          throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Uploaded CSV content is empty' });
        }
        rows = parseCsvRecords(text);
        fileHashInput = text;
      }
    } else {
      const cleanText = (input.csvText ?? '').trim();
      if (!cleanText) {
        throw new BadRequestException({ errorCode: API_ERROR_CODES.VALIDATION_ERROR, message: 'Uploaded CSV content is empty' });
      }
      rows = parseCsvRecords(cleanText);
      fileHashInput = cleanText;
    }

    if (rows.length === 0 || rows.length > 5000) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: `File must contain between 1 and 5000 rows (found ${String(rows.length)})`,
      });
    }

    const fileHash = createHash('sha256').update(input.importType).update(':').update(fileHashInput).digest('hex');

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
      if (!acct || acct.platform !== 'MEESHO') {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Meesho channel account not found' });
      }
      await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);

      const priorFile = await tx.channelFileImport.findFirst({
        where: { organizationId: auth.organizationId, channelAccountId: accountId, fileHash, status: { in: ['APPLIED', 'PARTIALLY_APPLIED'] } },
      });

      const previewRows: Array<Record<string, unknown>> = [];
      const errors: Array<{ rowNumber: number; message: string }> = [];
      let validRows = 0;
      let duplicateRows = 0;
      const seenKeys = new Set<string>();

      for (const [idx, row] of rows.entries()) {
        const rowNum = idx + 2;
        const isOrderStyle =
          input.importType === 'ORDERS' ||
          input.importType === 'SHIPMENTS_RETURNS' ||
          input.importType === 'SHIPMENTS' ||
          input.importType === 'CANCELLATIONS' ||
          input.importType === 'RETURNS';
        if (isOrderStyle) {
          const normalizedInput =
            input.importType === 'SHIPMENTS' && !row['Reason for Credit Entry'] && !row['Status']
              ? { ...row, 'Reason for Credit Entry': 'SHIPPED' }
              : input.importType === 'CANCELLATIONS' && !row['Reason for Credit Entry'] && !row['Status']
                ? { ...row, 'Reason for Credit Entry': 'CANCELLED' }
                : input.importType === 'RETURNS' && !row['Reason for Credit Entry'] && !row['Status']
                  ? { ...row, 'Reason for Credit Entry': 'RTO_COMPLETE' }
                  : row;
          const parsed = normalizeMeeshoOrderRow(normalizedInput, rowNum);
          if (!parsed.valid || !parsed.order) {
            errors.push({ rowNumber: rowNum, message: parsed.error ?? 'Invalid Meesho order row' });
            continue;
          }
          const extId = parsed.order.externalOrderId;
          if (seenKeys.has(extId)) {
            duplicateRows++;
            continue;
          }
          seenKeys.add(extId);
          const existingOrder =
            input.importType === 'ORDERS'
              ? await tx.order.findFirst({
                  where: { organizationId: auth.organizationId, channelAccountId: accountId, externalOrderId: extId },
                  select: { id: true },
                })
              : null;
          if (existingOrder) {
            duplicateRows++;
            continue;
          }
          validRows++;
          previewRows.push({
            rowNumber: rowNum,
            order: parsed.order,
            statusTag: parsed.statusTag,
            awbNumber: parsed.awbNumber,
            courierPartner: parsed.courierPartner,
          });
        } else {
          const sku = (row['SKU'] ?? row['sku'] ?? row['Supplier SKU'] ?? '').trim();
          const masterSku = (row['Master SKU'] ?? row['master_sku'] ?? sku).trim().toUpperCase();
          if (!sku) {
            errors.push({ rowNumber: rowNum, message: `Row ${String(rowNum)}: Missing SKU` });
            continue;
          }
          if (seenKeys.has(sku)) {
            duplicateRows++;
            continue;
          }
          seenKeys.add(sku);
          validRows++;
          previewRows.push({
            rowNumber: rowNum,
            externalSku: sku,
            masterSku,
            title: (row['Product Name'] ?? row['product_name'] ?? row['Title'] ?? sku).trim(),
            priceStr: (row['Price'] ?? row['Selling Price'] ?? row['Supplier Discounted Price (Incl. GST)'] ?? '0').trim(),
            stockQty: Number((row['Stock'] ?? row['Inventory'] ?? row['Quantity'] ?? '0').trim() || '0'),
          });
        }
      }

      const created = await tx.channelFileImport.create({
        data: {
          organizationId: auth.organizationId,
          channelAccountId: accountId,
          importType: input.importType,
          fileName: input.fileName.slice(0, 255),
          fileHash,
          status: priorFile ? 'DUPLICATE_FILE' : 'PREVIEWED',
          totalRows: rows.length,
          validRows,
          duplicateRows,
          errorRows: errors.length,
          previewJson: previewRows as unknown as Prisma.InputJsonValue,
          errorsJson: errors,
          createdByUserId: auth.userId,
        },
      });

      return {
        ...created,
        duplicateFileDetected: Boolean(priorFile),
      };
    });
  }

  async applyMeeshoFileImport(
    auth: AuthContext,
    accountId: string,
    importId: string,
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'order:manage') && !hasPermission(auth.role, 'import:execute')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires order:manage or import:execute' });
    }
    try {
      return await this.prisma.runInTenant(auth.organizationId, async (tx) => {
        const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
        if (!acct || acct.platform !== 'MEESHO') {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Meesho channel account not found' });
        }
        await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);

        const fileImp = await tx.channelFileImport.findFirst({
          where: { id: importId, organizationId: auth.organizationId, channelAccountId: accountId },
        });
        if (!fileImp) {
          throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'File import preview not found' });
        }
        if (fileImp.status === 'APPLIED') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'File import has already been applied' });
        }
        if (fileImp.status === 'DUPLICATE_FILE') {
          throw new ConflictException({ errorCode: API_ERROR_CODES.CONFLICT, message: 'Duplicate Meesho file already applied earlier' });
        }

        const previewRows = (Array.isArray(fileImp.previewJson) ? fileImp.previewJson : []) as Array<Record<string, unknown>>;
        const errors = [...(Array.isArray(fileImp.errorsJson) ? (fileImp.errorsJson as Array<{ rowNumber: number; message: string }>) : [])];
        let appliedRows = 0;

        for (const pr of previewRows) {
          if (
            fileImp.importType === 'ORDERS' ||
            fileImp.importType === 'SHIPMENTS_RETURNS' ||
            fileImp.importType === 'SHIPMENTS' ||
            fileImp.importType === 'CANCELLATIONS' ||
            fileImp.importType === 'RETURNS'
          ) {
            const normOrder = pr.order as NormalizedChannelOrder;
            const res = await ingestNormalizedChannelOrderInTx(tx, {
              organizationId: auth.organizationId,
              account: acct,
              normOrder,
              actorUserId: auth.userId,
              actorRole: auth.role,
              correlationId,
            });
            if (res.outcome === 'IMPORTED' || res.outcome === 'UPDATED') {
              appliedRows++;
            } else if (res.outcome === 'EXCEPTION') {
              errors.push({
                rowNumber: Number(pr.rowNumber ?? 0),
                message: `Order ${normOrder.externalOrderId} routed to exception queue (unmapped SKU or stock shortage)`,
              });
            }
          } else if (fileImp.importType === 'CATALOGUE' || fileImp.importType === 'SKU_MAPPING') {
            const externalSku = typeof pr.externalSku === 'string' ? pr.externalSku.trim() : '';
            const masterSku = (typeof pr.masterSku === 'string' ? pr.masterSku : externalSku).trim().toUpperCase();
            const catTitle = (typeof pr.title === 'string' ? pr.title : externalSku).slice(0, 255);
            const variant = await tx.productVariant.findUnique({
              where: { organizationId_masterSku: { organizationId: auth.organizationId, masterSku } },
            });
            if (!variant) {
              await tx.channelOrderException.upsert({
                where: {
                  organizationId_channelAccountId_externalOrderId_externalSku: {
                    organizationId: auth.organizationId,
                    channelAccountId: acct.id,
                    externalOrderId: `CAT:MEESHO:${externalSku}`,
                    externalSku,
                  },
                },
                update: {
                  exceptionType: 'UNMAPPED_CATALOGUE_SKU',
                  reason: `Unmapped Meesho catalogue SKU '${externalSku}'`,
                  payloadJson: pr as unknown as Prisma.InputJsonValue,
                  status: 'OPEN',
                },
                create: {
                  organizationId: auth.organizationId,
                  channelAccountId: acct.id,
                  externalOrderId: `CAT:MEESHO:${externalSku}`,
                  externalSku,
                  exceptionType: 'UNMAPPED_CATALOGUE_SKU',
                  reason: `Unmapped Meesho catalogue SKU '${externalSku}'`,
                  payloadJson: pr as unknown as Prisma.InputJsonValue,
                  status: 'OPEN',
                },
              });
              errors.push({ rowNumber: Number(pr.rowNumber ?? 0), message: `Unmapped SKU ${externalSku} queued for review` });
              continue;
            }
            await tx.channelSkuMapping.upsert({
              where: {
                organizationId_channelAccountId_externalSku: {
                  organizationId: auth.organizationId,
                  channelAccountId: acct.id,
                  externalSku,
                },
              },
              update: {
                variantId: variant.id,
                externalTitle: catTitle,
                isActive: true,
                lastSyncedAt: new Date(),
              },
              create: {
                organizationId: auth.organizationId,
                channelAccountId: acct.id,
                variantId: variant.id,
                externalSku,
                externalTitle: catTitle,
                lastSyncedAt: new Date(),
              },
            });
            appliedRows++;
          }
        }

        const nextStatus = errors.length > 0 && appliedRows > 0
          ? 'PARTIALLY_APPLIED'
          : errors.length > 0 && appliedRows === 0
            ? 'FAILED'
            : 'APPLIED';

        const updated = await tx.channelFileImport.update({
          where: { id: fileImp.id },
          data: {
            status: nextStatus,
            appliedRows,
            errorRows: errors.length,
            errorsJson: errors,
            appliedAt: new Date(),
          },
        });

        await tx.channelAccount.update({
          where: { id: acct.id },
          data: { lastSyncAt: new Date() },
        });

        await tx.auditLog.create({
          data: {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'MEESHO_FILE_IMPORT_APPLIED',
            resourceType: 'channel_file_import',
            resourceId: fileImp.id,
            correlationId,
            metadata: { importType: fileImp.importType, fileName: fileImp.fileName, appliedRows, errorRows: errors.length },
          },
        });

        return updated;
      });
    } catch (err) {
      this.mapDomainError(err);
    }
  }

  async getMeeshoTemplate(
    auth: AuthContext,
    accountId: string,
    importType: 'ORDERS' | 'CATALOGUE' | 'SKU_MAPPING' | 'INVENTORY' | 'SHIPMENTS' | 'CANCELLATIONS' | 'RETURNS' | 'SHIPMENTS_RETURNS',
    format: 'csv' | 'xlsx' = 'csv',
  ): Promise<{ fileName: string; mimeType: string; csv?: string; base64Data?: string }> {
    if (!hasPermission(auth.role, 'channel:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:read' });
    }
    await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
      if (!acct || acct.platform !== 'MEESHO') {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Meesho channel account not found' });
      }
      await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);
    });

    const templateMap: Record<string, { headers: string[]; sample: string[] }> = {
      ORDERS: {
        headers: ['Sub Order No', 'Order Date', 'SKU', 'Quantity', 'Supplier Listed Price (Incl. GST)', 'Supplier Discounted Price (Incl. GST)', 'Customer State', 'Reason for Credit Entry'],
        sample: ['MEE-SUB-1001', '2026-12-19', 'SKU-SAMPLE-01', '1', '999.00', '899.00', 'Maharashtra', 'DELIVERED'],
      },
      CATALOGUE: {
        headers: ['SKU', 'Master SKU', 'Product Name', 'Price', 'Stock'],
        sample: ['MEE-EXT-01', 'SKU-SAMPLE-01', 'Sample Product', '899.00', '25'],
      },
      SKU_MAPPING: {
        headers: ['SKU', 'Master SKU', 'Product Name'],
        sample: ['MEE-EXT-01', 'SKU-SAMPLE-01', 'Sample Product'],
      },
      INVENTORY: {
        headers: ['SKU', 'Master SKU', 'Available Inventory'],
        sample: ['MEE-EXT-01', 'SKU-SAMPLE-01', '25'],
      },
      SHIPMENTS: {
        headers: ['Sub Order No', 'Order Date', 'SKU', 'Quantity', 'Supplier Listed Price (Incl. GST)', 'Supplier Discounted Price (Incl. GST)', 'AWB Number', 'Courier Partner', 'Reason for Credit Entry'],
        sample: ['MEE-SUB-1001', '2026-12-19', 'SKU-SAMPLE-01', '1', '999.00', '899.00', 'AWB123456', 'Delhivery', 'SHIPPED'],
      },
      CANCELLATIONS: {
        headers: ['Sub Order No', 'Order Date', 'SKU', 'Quantity', 'Supplier Listed Price (Incl. GST)', 'Supplier Discounted Price (Incl. GST)', 'Reason for Credit Entry'],
        sample: ['MEE-SUB-1002', '2026-12-19', 'SKU-SAMPLE-01', '1', '999.00', '899.00', 'CANCELLED'],
      },
      RETURNS: {
        headers: ['Sub Order No', 'Order Date', 'SKU', 'Quantity', 'Supplier Listed Price (Incl. GST)', 'Supplier Discounted Price (Incl. GST)', 'Reason for Credit Entry'],
        sample: ['MEE-SUB-1003', '2026-12-19', 'SKU-SAMPLE-01', '1', '999.00', '899.00', 'RTO_COMPLETE'],
      },
      SHIPMENTS_RETURNS: {
        headers: ['Sub Order No', 'Order Date', 'SKU', 'Quantity', 'Supplier Listed Price (Incl. GST)', 'Supplier Discounted Price (Incl. GST)', 'AWB Number', 'Courier Partner', 'Reason for Credit Entry'],
        sample: ['MEE-SUB-1001', '2026-12-19', 'SKU-SAMPLE-01', '1', '999.00', '899.00', 'AWB123456', 'Delhivery', 'SHIPPED'],
      },
    };
    const tpl = templateMap[importType] ?? {
      headers: ['Sub Order No', 'Order Date', 'SKU', 'Quantity', 'Supplier Listed Price (Incl. GST)', 'Supplier Discounted Price (Incl. GST)'],
      sample: ['MEE-SUB-1001', '2026-12-19', 'SKU-SAMPLE-01', '1', '999.00', '899.00'],
    };
    const baseName = `meesho-${importType.toLowerCase()}-template`;

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Meesho Template');
      ws.addRow(tpl.headers);
      ws.addRow(tpl.sample.map((v) => sanitizeSpreadsheetCell(v)));
      const buf = Buffer.from(await wb.xlsx.writeBuffer());
      return {
        fileName: `${baseName}.xlsx`,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        base64Data: buf.toString('base64'),
      };
    }

    const csv = [
      tpl.headers.join(','),
      tpl.sample.map((v) => sanitizeSpreadsheetCell(v)).join(','),
    ].join('\n');
    return { fileName: `${baseName}.csv`, mimeType: 'text/csv', csv };
  }

  async exportMeeshoCsv(
    auth: AuthContext,
    accountId: string,
    exportType: 'inventory' | 'catalogue',
    format: 'csv' | 'xlsx' = 'csv',
  ): Promise<{ fileName: string; mimeType?: string; csv?: string; base64Data?: string }> {
    if (!hasPermission(auth.role, 'channel:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires channel:read' });
    }
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const acct = await tx.channelAccount.findFirst({ where: { id: accountId, organizationId: auth.organizationId } });
      if (!acct || acct.platform !== 'MEESHO') {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Meesho channel account not found' });
      }
      await this.assertAccountWarehouseAccess(tx, auth, acct.defaultLocationId);

      const mappings = await tx.channelSkuMapping.findMany({
        where: { organizationId: auth.organizationId, channelAccountId: accountId, isActive: true },
        orderBy: { externalSku: 'asc' },
      });

      const slug = acct.accountName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const headers =
        exportType === 'inventory'
          ? ['SKU', 'Available Inventory', 'Location']
          : ['External SKU', 'Master Variant ID', 'External Title', 'Sync Inventory'];
      const dataRows: string[][] = [];

      if (exportType === 'inventory') {
        for (const m of mappings) {
          const ats = acct.defaultLocationId
            ? await computeVariantAvailableToSellInTx(tx, auth.organizationId, m.variantId, acct.defaultLocationId)
            : 0;
          dataRows.push([
            sanitizeSpreadsheetCell(m.externalSku),
            String(ats),
            sanitizeSpreadsheetCell(acct.externalLocationId ?? 'DEFAULT'),
          ]);
        }
      } else {
        for (const m of mappings) {
          dataRows.push([
            sanitizeSpreadsheetCell(m.externalSku),
            sanitizeSpreadsheetCell(m.variantId),
            sanitizeSpreadsheetCell(m.externalTitle ?? ''),
            m.syncInventory ? 'YES' : 'NO',
          ]);
        }
      }

      if (format === 'xlsx') {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet('Meesho Export');
        ws.addRow(headers);
        for (const r of dataRows) ws.addRow(r);
        const buf = Buffer.from(await wb.xlsx.writeBuffer());
        return {
          fileName: `meesho-${exportType}-${slug}.xlsx`,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          base64Data: buf.toString('base64'),
        };
      }

      const lines = [headers.join(','), ...dataRows.map((r) => r.join(','))];
      return { fileName: `meesho-${exportType}-${slug}.csv`, mimeType: 'text/csv', csv: lines.join('\n') };
    });
  }
}
