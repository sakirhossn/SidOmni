'use client';

import { CheckCircle2, Download, Edit3, FileSpreadsheet, Globe, KeyRound, Plus, RefreshCw, RotateCcw, Settings2, ShieldAlert, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator, type StatusTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';
import { formatStatusLabel } from '@/lib/presentation';
import { hasPermission, type RoleCode } from '@sidomni/shared';

type PlatformType = 'SHOPIFY' | 'WOOCOMMERCE' | 'CUSTOM_WEB' | 'AMAZON' | 'FLIPKART' | 'MEESHO';

interface ChannelAccount {
  id: string;
  platform: PlatformType;
  accountName: string;
  storeDomain: string | null;
  defaultLocationId: string | null;
  externalLocationId: string | null;
  integrationMode?: string;
  marketplaceRegion?: string | null;
  sellerId?: string | null;
  status:
    | 'DISCONNECTED'
    | 'AUTH_REQUIRED'
    | 'API_ACCESS_PENDING'
    | 'FILE_BASED'
    | 'CONNECTED'
    | 'SYNCHRONIZING'
    | 'PARTIALLY_SYNCED'
    | 'SYNC_FAILED'
    | 'AUTH_EXPIRED'
    | 'ERROR'
    | 'PAUSED'
    | 'REVOKED';
  capabilitiesJson: Record<string, boolean>;
  hasCredentials?: boolean;
  credentialKeyVersion: string;
  credentialRevision?: number;
  lastVerifiedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  _count: { skuMappings: number; exceptions: number; syncJobs: number };
}

interface MeeshoFileImportRecord {
  id: string;
  importType: string;
  fileName: string;
  status: string;
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  errorRows: number;
  appliedRows: number;
  createdAt: string;
  duplicateFileDetected?: boolean;
}

interface SkuMapping {
  id: string;
  channelAccountId: string;
  variantId: string;
  externalSku: string;
  externalProductId: string | null;
  externalVariantId: string | null;
  syncInventory: boolean;
}

interface ChannelException {
  id: string;
  channelAccountId: string;
  externalOrderId: string;
  externalSku: string;
  exceptionType?: string;
  reason: string;
  status: 'OPEN' | 'RESOLVED' | 'DISCARDED';
  createdAt: string;
}

interface SyncJob {
  id: string;
  channelAccountId: string;
  jobType: string;
  direction: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'DEAD_LETTER';
  attempts: number;
  maxAttempts: number;
  importedCount?: number;
  updatedCount?: number;
  skippedCount?: number;
  failedCount?: number;
  pendingCount?: number;
  lastError: string | null;
  deadLetteredAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  account?: {
    id: string;
    platform: PlatformType;
    accountName: string;
    status: string;
    integrationMode: string;
  };
  retryable?: boolean;
  failureCategory?: 'PERMANENT_CONFIG' | 'TRANSIENT' | null;
  recommendedResolution?: string | null;
}

interface LocationOption {
  id: string;
  code: string;
  name: string;
}

interface VariantOption {
  id: string;
  masterSku: string;
  variantName: string;
  productName: string;
}

function accountStatusTone(status: ChannelAccount['status']): StatusTone {
  switch (status) {
    case 'CONNECTED':
      return 'success';
    case 'SYNCHRONIZING':
    case 'FILE_BASED':
      return 'info';
    case 'PARTIALLY_SYNCED':
    case 'PAUSED':
    case 'AUTH_REQUIRED':
    case 'API_ACCESS_PENDING':
      return 'warning';
    case 'AUTH_EXPIRED':
    case 'SYNC_FAILED':
    case 'ERROR':
    case 'REVOKED':
      return 'error';
    default:
      return 'neutral';
  }
}

function accountStatusLabel(status: ChannelAccount['status']): string {
  switch (status) {
    case 'CONNECTED':
      return 'Connected';
    case 'AUTH_REQUIRED':
    case 'AUTH_EXPIRED':
      return 'Authentication required';
    case 'API_ACCESS_PENDING':
      return 'API access pending';
    case 'FILE_BASED':
      return 'File-based integration';
    case 'SYNCHRONIZING':
      return 'Synchronizing';
    case 'PARTIALLY_SYNCED':
      return 'Partially synchronized';
    case 'SYNC_FAILED':
    case 'ERROR':
      return 'Failed synchronization';
    case 'DISCONNECTED':
    case 'REVOKED':
      return 'Disconnected';
    default:
      return status;
  }
}

function jobStatusTone(status: SyncJob['status']): StatusTone {
  switch (status) {
    case 'COMPLETED':
      return 'success';
    case 'FAILED':
    case 'DEAD_LETTER':
      return 'error';
    case 'PROCESSING':
    case 'QUEUED':
      return 'info';
    default:
      return 'neutral';
  }
}

export default function ChannelsPage() {
  const [role, setRole] = useState<RoleCode | null>(null);
  const [accounts, setAccounts] = useState<ChannelAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [mappings, setMappings] = useState<SkuMapping[]>([]);
  const [exceptions, setExceptions] = useState<ChannelException[]>([]);
  const [syncJobs, setSyncJobs] = useState<SyncJob[]>([]);
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'info' | 'warning'>('info');

  // Connection Centre filters & modals
  const [platformFilter, setPlatformFilter] = useState<'ALL' | PlatformType>('ALL');
  const [connectOpen, setConnectOpen] = useState(false);
  const [editAccount, setEditAccount] = useState<ChannelAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editLocationId, setEditLocationId] = useState('');
  const [editSellerId, setEditSellerId] = useState('');
  const [editRegion, setEditRegion] = useState('IN');
  const [configAccount, setConfigAccount] = useState<ChannelAccount | null>(null);
  const [cfgToken, setCfgToken] = useState('');
  const [cfgSecret, setCfgSecret] = useState('');
  const [cfgExtraToken, setCfgExtraToken] = useState('');
  const [cfgDomain, setCfgDomain] = useState('');
  const [cfgSellerId, setCfgSellerId] = useState('');
  const [cfgRegion, setCfgRegion] = useState<'IN' | 'EU' | 'NA' | 'FE'>('IN');

  // Add account form
  const [platform, setPlatform] = useState<PlatformType>('AMAZON');
  const [accountName, setAccountName] = useState('');
  const [defaultLocationId, setDefaultLocationId] = useState('');
  const [externalLocationId, setExternalLocationId] = useState('');
  const [storeUrlOrDomain, setStoreUrlOrDomain] = useState('');
  const [apiTokenOrKey, setApiTokenOrKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [extraToken, setExtraToken] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [marketplaceRegion, setMarketplaceRegion] = useState<'IN' | 'EU' | 'NA' | 'FE'>('IN');
  const [meeshoMode, setMeeshoMode] = useState<'FILE_BASED' | 'API_ACCESS_PENDING'>('FILE_BASED');
  const [webhookSecret, setWebhookSecret] = useState('');

  // Meesho file-based import state
  const [meeshoImports, setMeeshoImports] = useState<MeeshoFileImportRecord[]>([]);
  const [meeshoImportType, setMeeshoImportType] = useState<
    'ORDERS' | 'CATALOGUE' | 'SKU_MAPPING' | 'INVENTORY' | 'SHIPMENTS' | 'CANCELLATIONS' | 'RETURNS' | 'SHIPMENTS_RETURNS'
  >('ORDERS');
  const [meeshoFileName, setMeeshoFileName] = useState('');
  const [meeshoFileBase64, setMeeshoFileBase64] = useState('');
  const [meeshoPreview, setMeeshoPreview] = useState<MeeshoFileImportRecord | null>(null);

  // SKU mapping form
  const [mapVariantId, setMapVariantId] = useState('');
  const [mapExternalSku, setMapExternalSku] = useState('');
  const [resolveVariantByExc, setResolveVariantByExc] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [me, accts, excs, jobs, locs, prods] = await Promise.all([
        apiFetch<{ role: RoleCode }>('/auth/me').catch(() => ({ role: null })),
        apiFetch<ChannelAccount[]>('/channels/accounts'),
        apiFetch<ChannelException[]>('/channels/exceptions'),
        apiFetch<SyncJob[]>('/channels/sync-jobs'),
        apiFetch<{ data: LocationOption[] }>('/locations'),
        apiFetch<{
          data: Array<{ name: string; variants: Array<{ id: string; masterSku: string; variantName: string }> }>;
        }>('/catalogue/products?limit=100'),
      ]);
      if (me.role) setRole(me.role);
      setAccounts(accts);
      setExceptions(excs);
      setSyncJobs(jobs);
      setLocations(locs.data);
      if (!defaultLocationId && locs.data[0]?.id) setDefaultLocationId(locs.data[0].id);

      const flat: VariantOption[] = [];
      for (const p of prods.data) {
        for (const v of p.variants) {
          flat.push({ id: v.id, masterSku: v.masterSku, variantName: v.variantName, productName: p.name });
        }
      }
      setVariants(flat);
      if (!mapVariantId && flat[0]?.id) setMapVariantId(flat[0].id);

      const activeId = selectedAccountId && accts.some((a) => a.id === selectedAccountId) ? selectedAccountId : accts[0]?.id ?? '';
      setSelectedAccountId(activeId);
      if (activeId) {
        const activeAcct = accts.find((a) => a.id === activeId);
        const maps = await apiFetch<SkuMapping[]>(`/channels/accounts/${activeId}/mappings`);
        setMappings(maps);
        if (activeAcct?.platform === 'MEESHO') {
          const imps = await apiFetch<MeeshoFileImportRecord[]>(`/channels/accounts/${activeId}/meesho/imports`);
          setMeeshoImports(imps);
        } else {
          setMeeshoImports([]);
        }
      } else {
        setMappings([]);
        setMeeshoImports([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sales channels');
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId, defaultLocationId, mapVariantId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (
    key: string,
    fn: (() => Promise<void>) | (() => Promise<{ message: string; tone?: 'info' | 'warning' }>),
    successMessage: string,
  ) => {
    setError(null);
    setStatusMsg(null);
    setStatusTone('info');
    setBusyKey(key);
    try {
      const result = await fn();
      if (result) {
        setStatusMsg(result.message);
        setStatusTone(result.tone ?? 'info');
      } else {
        setStatusMsg(successMessage);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Channel action failed');
    } finally {
      setBusyKey(null);
    }
  };

  const canEditCredentials = role ? hasPermission(role, 'channel:credentials') : true;
  const canManageOrders = role ? hasPermission(role, 'order:manage') : true;
  const isBusy = busyKey !== null;
  const selectedAccount = accounts.find((a) => a.id === selectedAccountId) ?? null;

  if (loading) return <LoadingSkeleton rows={6} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Sales Channels</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Connect Amazon SP-API, Flipkart Seller API, Meesho (file-based), Shopify, WooCommerce, and Custom Websites with AES-256-GCM encrypted credentials and durable sync.
        </p>
      </div>

      {statusMsg && (
        <div
          role="status"
          className={
            statusTone === 'warning'
              ? 'rounded-[8px] border border-[var(--color-warning)] bg-[var(--color-surface)] px-4 py-3 text-[13px] text-[var(--color-warning)]'
              : 'rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[13px]'
          }
        >
          {statusMsg}
        </div>
      )}
      {error && <ErrorState message={error} />}

      <div className="space-y-6">
        <Card>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[16px] font-semibold">Marketplace Connection Centre ({accounts.length})</h2>
              <p className="text-[12px] text-[var(--color-muted-foreground)]">
                Dedicated account lifecycle for Amazon SP-API, Flipkart Seller API, Meesho CSV/XLSX, and web stores.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(['ALL', 'AMAZON', 'FLIPKART', 'MEESHO', 'SHOPIFY', 'WOOCOMMERCE', 'CUSTOM_WEB'] as const).map((pf) => (
                <Button
                  key={pf}
                  size="sm"
                  variant={platformFilter === pf ? 'primary' : 'outline'}
                  onClick={() => setPlatformFilter(pf)}
                >
                  {pf === 'ALL' ? 'All Platforms' : formatStatusLabel(pf)}
                </Button>
              ))}
              {canEditCredentials && (
                <Button
                  size="sm"
                  onClick={() => {
                    if (platformFilter !== 'ALL') setPlatform(platformFilter);
                    setConnectOpen(true);
                  }}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Connect Account</span>
                </Button>
              )}
            </div>
          </div>
          {accounts.filter((a) => platformFilter === 'ALL' || a.platform === platformFilter).length === 0 ? (
            <EmptyState
              title="No matching channel accounts"
              description="Connect Amazon SP-API, Flipkart Seller API, Meesho file workflows, or a web store to begin."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {accounts
                .filter((a) => platformFilter === 'ALL' || a.platform === platformFilter)
                .map((acct) => {
                  const caps = acct.capabilitiesJson;
                  const isFileBased = acct.integrationMode === 'FILE_BASED' || acct.status === 'FILE_BASED';
                  const isLiveConnected = ['CONNECTED', 'PARTIALLY_SYNCED'].includes(acct.status);
                  const supportedCaps = [
                    caps.fetchOrders ? 'Orders Pull' : null,
                    caps.fetchListings ? 'Catalogue Pull' : null,
                    caps.updateInventory ? 'Inventory Push' : null,
                    caps.updateTracking ? 'Tracking Push' : null,
                    isFileBased ? 'CSV / XLSX Imports' : null,
                  ].filter((c): c is string => Boolean(c));

                  return (
                    <div
                      key={acct.id}
                      className={`flex flex-col justify-between rounded-[12px] border p-4 transition-colors ${
                        selectedAccountId === acct.id
                          ? 'border-[var(--color-primary)] bg-[var(--color-selected-bg)]/20'
                          : 'border-[var(--color-border)] bg-[var(--color-surface)]'
                      }`}
                    >
                      <div>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Globe className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
                              <span className="text-[15px] font-semibold">{acct.accountName}</span>
                              <span className="rounded-[6px] bg-[var(--color-secondary-surface)] px-2 py-0.5 font-mono text-[11px] font-medium">
                                {formatStatusLabel(acct.platform)}
                              </span>
                            </div>
                            <p className="mt-1 font-mono text-[12px] text-[var(--color-muted-foreground)]">
                              Mode: {isFileBased ? 'FILE_BASED (Official CSV/XLSX)' : 'API'}
                              {acct.sellerId ? ` · Seller ${acct.sellerId}` : ''}
                              {acct.marketplaceRegion ? ` · Region ${acct.marketplaceRegion}` : ''}
                              {acct.storeDomain ? ` · ${acct.storeDomain}` : ''}
                            </p>
                          </div>
                          <StatusIndicator tone={accountStatusTone(acct.status)} label={accountStatusLabel(acct.status)} />
                        </div>

                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {supportedCaps.map((cap) => (
                            <span
                              key={cap}
                              className="rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] px-2 py-0.5 text-[11px] text-[var(--color-muted-foreground)]"
                            >
                              {cap}
                            </span>
                          ))}
                        </div>

                        <p className="mt-2 text-[12px] text-[var(--color-muted-foreground)]">
                          {isFileBased ? 'Last import:' : 'Last successful sync:'}{' '}
                          <span className="font-mono">{acct.lastSyncAt ? new Date(acct.lastSyncAt).toLocaleString('en-IN') : 'Never'}</span>
                          {!isFileBased && (
                            <>
                              {' · '}Verified:{' '}
                              <span className="font-mono">{acct.lastVerifiedAt ? new Date(acct.lastVerifiedAt).toLocaleString('en-IN') : 'Unverified'}</span>
                            </>
                          )}
                        </p>

                        {acct.lastError && (
                          <p className="mt-1.5 rounded-[6px] bg-[var(--color-error-bg)] px-2.5 py-1 text-[12px] text-[var(--color-error-text)]">
                            {acct.lastError}
                          </p>
                        )}
                        {acct.status === 'API_ACCESS_PENDING' && (
                          <p className="mt-1.5 text-[12px] text-[var(--color-warning)]">
                            Action required: Configure authorized {formatStatusLabel(acct.platform)} API credentials before testing connection or syncing.
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--color-border)] pt-3">
                        <Button
                          size="sm"
                          variant={selectedAccountId === acct.id ? 'primary' : isFileBased ? 'primary' : 'secondary'}
                          onClick={() => {
                            setSelectedAccountId(acct.id);
                            if (isFileBased) {
                              document.getElementById('meesho-file-hub')?.scrollIntoView({ behavior: 'smooth' });
                            }
                          }}
                        >
                          {isFileBased ? 'Import & Export Files' : selectedAccountId === acct.id ? 'Selected' : 'Select'}
                        </Button>
                        {canEditCredentials && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setEditAccount(acct);
                              setEditName(acct.accountName);
                              setEditLocationId(acct.defaultLocationId ?? '');
                              setEditSellerId(acct.sellerId ?? '');
                              setEditRegion(acct.marketplaceRegion ?? 'IN');
                            }}
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Edit Account</span>
                          </Button>
                        )}
                        {canEditCredentials && !isFileBased && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setConfigAccount(acct);
                              setCfgToken('');
                              setCfgSecret('');
                              setCfgExtraToken('');
                              setCfgDomain(acct.storeDomain ?? '');
                              setCfgSellerId(acct.sellerId ?? '');
                              setCfgRegion(
                                acct.marketplaceRegion
                                  ? (acct.marketplaceRegion as 'IN' | 'EU' | 'NA' | 'FE')
                                  : 'IN',
                              );
                            }}
                          >
                            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{acct.status === 'AUTH_EXPIRED' || acct.status === 'DISCONNECTED' ? 'Reconnect' : 'Configure'}</span>
                          </Button>
                        )}
                        {canEditCredentials && caps.verifyConnection && !isFileBased && (
                          <Button
                            size="sm"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `verify-${acct.id}`,
                                async () => {
                                  await apiFetch(`/channels/accounts/${acct.id}/verify`, { method: 'POST', body: JSON.stringify({}) });
                                },
                                'Connection verified.',
                              )
                            }
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{busyKey === `verify-${acct.id}` ? 'Testing...' : 'Test Connection'}</span>
                          </Button>
                        )}
                        {canManageOrders && isLiveConnected && !isFileBased && caps.fetchOrders && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `pull-${acct.id}`,
                                async () => {
                                  await apiFetch(`/channels/accounts/${acct.id}/sync`, {
                                    method: 'POST',
                                    body: JSON.stringify({ jobType: 'ORDER_PULL' }),
                                  });
                                },
                                'Order pull queued.',
                              )
                            }
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Sync Orders</span>
                          </Button>
                        )}
                        {canManageOrders && isLiveConnected && !isFileBased && caps.fetchListings && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `cat-${acct.id}`,
                                async () => {
                                  await apiFetch(`/channels/accounts/${acct.id}/sync`, {
                                    method: 'POST',
                                    body: JSON.stringify({ jobType: 'CATALOGUE_PULL' }),
                                  });
                                },
                                'Catalogue sync queued.',
                              )
                            }
                          >
                            <span>Sync Catalogue</span>
                          </Button>
                        )}
                        {canManageOrders && isLiveConnected && !isFileBased && caps.updateInventory && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `inv-${acct.id}`,
                                async () => {
                                  await apiFetch(`/channels/accounts/${acct.id}/sync`, {
                                    method: 'POST',
                                    body: JSON.stringify({ jobType: 'INVENTORY_PUSH' }),
                                  });
                                },
                                'Inventory push queued.',
                              )
                            }
                          >
                            <span>Push Inventory</span>
                          </Button>
                        )}
                        {canEditCredentials && !isFileBased && acct.hasCredentials && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `rot-${acct.id}`,
                                async () => {
                                  await apiFetch(`/channels/accounts/${acct.id}/rotate-key`, { method: 'POST', body: JSON.stringify({}) });
                                },
                                'Encryption key rotated.',
                              )
                            }
                          >
                            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Rotate Key</span>
                          </Button>
                        )}
                        {canEditCredentials && !isFileBased && acct.hasCredentials && (
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `rev-${acct.id}`,
                                async () => {
                                  await apiFetch(`/channels/accounts/${acct.id}/revoke`, { method: 'POST', body: JSON.stringify({}) });
                                },
                                'Credentials revoked.',
                              )
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Revoke</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </Card>

        <Dialog open={connectOpen} onClose={() => setConnectOpen(false)} title="Connect Marketplace or Store Account">
          <div>
            <p className="mb-3 text-[12px] text-[var(--color-muted-foreground)]">
              Requires MFA &amp; recent authentication (&le; 10 min). API accounts remain Disconnected until live Test Connection succeeds.
            </p>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const credentials =
                  platform === 'SHOPIFY'
                    ? { shopDomain: storeUrlOrDomain, accessToken: apiTokenOrKey, webhookSecret: webhookSecret || undefined }
                    : platform === 'WOOCOMMERCE'
                      ? {
                          storeUrl: storeUrlOrDomain,
                          consumerKey: apiTokenOrKey,
                          consumerSecret: apiSecret,
                          webhookSecret: webhookSecret || undefined,
                        }
                      : platform === 'AMAZON'
                        ? {
                            sellerId: sellerId || undefined,
                            marketplaceId: storeUrlOrDomain || 'A21TJRUUN4KGV',
                            spApiRegion: marketplaceRegion,
                            lwaClientId: apiTokenOrKey,
                            lwaClientSecret: apiSecret,
                            lwaRefreshToken: extraToken,
                          }
                        : platform === 'FLIPKART'
                          ? {
                              sellerId: sellerId || undefined,
                              flipkartLocationId: externalLocationId || undefined,
                              flipkartAppId: apiTokenOrKey,
                              flipkartAppSecret: apiSecret,
                            }
                          : platform === 'MEESHO'
                            ? {
                                supplierId: sellerId || undefined,
                                apiAccessStatus: meeshoMode,
                              }
                            : { baseUrl: storeUrlOrDomain, apiKey: apiTokenOrKey, webhookSecret: webhookSecret || undefined };
                void runAction(
                  'create-acct',
                  async () => {
                    await apiFetch('/channels/accounts', {
                      method: 'POST',
                      body: JSON.stringify({
                        platform,
                        accountName,
                        defaultLocationId: defaultLocationId || undefined,
                        externalLocationId: externalLocationId.trim() || undefined,
                        marketplaceRegion: platform === 'AMAZON' ? marketplaceRegion : 'IN',
                        sellerId: sellerId.trim() || undefined,
                        credentials,
                      }),
                    });
                    setAccountName('');
                    setExternalLocationId('');
                    setStoreUrlOrDomain('');
                    setApiTokenOrKey('');
                    setApiSecret('');
                    setExtraToken('');
                    setSellerId('');
                    setWebhookSecret('');
                  },
                  platform === 'MEESHO'
                    ? 'Meesho file-based channel account created.'
                    : 'Channel account saved with encrypted credentials. Click Verify to connect.',
                );
              }}
            >
              <div>
                <label htmlFor="ch-platform" className="mb-1 block text-[12px] font-medium">Platform</label>
                <select
                  id="ch-platform"
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value as PlatformType)}
                  className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                >
                  <option value="AMAZON">Amazon (SP-API)</option>
                  <option value="FLIPKART">Flipkart (Seller API)</option>
                  <option value="MEESHO">Meesho (File-Based CSV/Excel)</option>
                  <option value="SHOPIFY">Shopify</option>
                  <option value="WOOCOMMERCE">WooCommerce</option>
                  <option value="CUSTOM_WEB">Custom Website</option>
                </select>
              </div>
              <div>
                <label htmlFor="ch-name" className="mb-1 block text-[12px] font-medium">Account Name</label>
                <input
                  id="ch-name"
                  required
                  placeholder="e.g. SidOmni Amazon IN"
                  value={accountName}
                  onChange={(e) => setAccountName(e.target.value)}
                  className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                />
              </div>
              {(platform === 'AMAZON' || platform === 'FLIPKART' || platform === 'MEESHO') && (
                <div>
                  <label htmlFor="ch-seller-id" className="mb-1 block text-[12px] font-medium">
                    {platform === 'MEESHO' ? 'Meesho Supplier ID' : 'Seller ID'}
                  </label>
                  <input
                    id="ch-seller-id"
                    placeholder={platform === 'AMAZON' ? 'A1234567890BC' : platform === 'FLIPKART' ? 'FK-SELLER-ID' : 'MEESHO-SUP-01'}
                    value={sellerId}
                    onChange={(e) => setSellerId(e.target.value)}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                  />
                </div>
              )}
              {platform === 'AMAZON' && (
                <div>
                  <label htmlFor="ch-region" className="mb-1 block text-[12px] font-medium">SP-API Region</label>
                  <select
                    id="ch-region"
                    value={marketplaceRegion}
                    onChange={(e) => setMarketplaceRegion(e.target.value as 'IN' | 'EU' | 'NA' | 'FE')}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                  >
                    <option value="IN">India (A21TJRUUN4KGV / EU Endpoint)</option>
                    <option value="EU">Europe (EU)</option>
                    <option value="NA">North America (NA)</option>
                    <option value="FE">Far East (FE)</option>
                  </select>
                </div>
              )}
              {platform === 'MEESHO' && (
                <div>
                  <label htmlFor="ch-meesho-mode" className="mb-1 block text-[12px] font-medium">Integration Mode</label>
                  <select
                    id="ch-meesho-mode"
                    value={meeshoMode}
                    onChange={(e) => setMeeshoMode(e.target.value as 'FILE_BASED' | 'API_ACCESS_PENDING')}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                  >
                    <option value="FILE_BASED">File-based integration (CSV / Excel)</option>
                    <option value="API_ACCESS_PENDING">API access pending (Use CSV/Excel meanwhile)</option>
                  </select>
                </div>
              )}
              {platform !== 'FLIPKART' && platform !== 'MEESHO' && (
                <div>
                  <label htmlFor="ch-url" className="mb-1 block text-[12px] font-medium">
                    {platform === 'SHOPIFY'
                      ? 'Shopify Domain'
                      : platform === 'AMAZON'
                        ? 'Amazon Marketplace ID'
                        : 'Store HTTPS URL'}
                  </label>
                  <input
                    id="ch-url"
                    required={platform !== 'AMAZON'}
                    placeholder={
                      platform === 'SHOPIFY'
                        ? 'store.myshopify.com'
                        : platform === 'AMAZON'
                          ? 'A21TJRUUN4KGV'
                          : 'https://shop.example.com'
                    }
                    value={storeUrlOrDomain}
                    onChange={(e) => setStoreUrlOrDomain(e.target.value)}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                  />
                </div>
              )}
              {platform !== 'MEESHO' && (
                <div>
                  <label htmlFor="ch-token" className="mb-1 block text-[12px] font-medium">
                    {platform === 'SHOPIFY'
                      ? 'Admin Access Token'
                      : platform === 'WOOCOMMERCE'
                        ? 'Consumer Key'
                        : platform === 'AMAZON'
                          ? 'LWA Client ID'
                          : platform === 'FLIPKART'
                            ? 'Flipkart App ID'
                            : 'API Key'}
                  </label>
                  <input
                    id="ch-token"
                    type="password"
                    required
                    value={apiTokenOrKey}
                    onChange={(e) => setApiTokenOrKey(e.target.value)}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                  />
                </div>
              )}
              {(platform === 'WOOCOMMERCE' || platform === 'AMAZON' || platform === 'FLIPKART') && (
                <div>
                  <label htmlFor="ch-secret" className="mb-1 block text-[12px] font-medium">
                    {platform === 'WOOCOMMERCE'
                      ? 'Consumer Secret'
                      : platform === 'AMAZON'
                        ? 'LWA Client Secret'
                        : 'Flipkart App Secret'}
                  </label>
                  <input
                    id="ch-secret"
                    type="password"
                    required
                    value={apiSecret}
                    onChange={(e) => setApiSecret(e.target.value)}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                  />
                </div>
              )}
              {platform === 'AMAZON' && (
                <div>
                  <label htmlFor="ch-refresh-token" className="mb-1 block text-[12px] font-medium">LWA Refresh Token</label>
                  <input
                    id="ch-refresh-token"
                    type="password"
                    required
                    value={extraToken}
                    onChange={(e) => setExtraToken(e.target.value)}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                  />
                </div>
              )}
              {(platform === 'SHOPIFY' || platform === 'WOOCOMMERCE' || platform === 'CUSTOM_WEB') && (
                <div>
                  <label htmlFor="ch-wh-secret" className="mb-1 block text-[12px] font-medium">Webhook Signing Secret</label>
                  <input
                    id="ch-wh-secret"
                    type="password"
                    value={webhookSecret}
                    onChange={(e) => setWebhookSecret(e.target.value)}
                    className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                  />
                </div>
              )}
              <div>
                <label htmlFor="ch-loc" className="mb-1 block text-[12px] font-medium">Default Fulfilment Warehouse</label>
                <select
                  id="ch-loc"
                  value={defaultLocationId}
                  onChange={(e) => setDefaultLocationId(e.target.value)}
                  className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
                >
                  <option value="">None</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.code} — {l.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ch-ext-loc" className="mb-1 block text-[12px] font-medium">External Location ID (Optional)</label>
                <input
                  id="ch-ext-loc"
                  placeholder={platform === 'SHOPIFY' ? 'gid://shopify/Location/...' : 'External warehouse ID'}
                  value={externalLocationId}
                  onChange={(e) => setExternalLocationId(e.target.value)}
                  className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                />
              </div>
              <Button type="submit" disabled={isBusy} className="w-full">
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{busyKey === 'create-acct' ? 'Encrypting & Saving...' : 'Save Channel Account'}</span>
              </Button>
            </form>
          </div>
        </Dialog>

        <Dialog open={Boolean(editAccount)} onClose={() => setEditAccount(null)} title={editAccount ? `Edit Account — ${editAccount.accountName}` : 'Edit Account'}>
          {editAccount && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(
                  `edit-${editAccount.id}`,
                  async () => {
                    await apiFetch(`/channels/accounts/${editAccount.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        accountName: editName.trim(),
                        defaultLocationId: editLocationId || null,
                        sellerId: editSellerId.trim() || null,
                        marketplaceRegion: editAccount.platform === 'AMAZON' ? editRegion : 'IN',
                      }),
                    });
                    setEditAccount(null);
                  },
                  'Channel account updated.',
                );
              }}
            >
              <div>
                <label htmlFor="edit-ch-name" className="mb-1 block text-[12px] font-medium">Account Name</label>
                <input id="edit-ch-name" required value={editName} onChange={(e) => setEditName(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
              </div>
              <div>
                <label htmlFor="edit-ch-loc" className="mb-1 block text-[12px] font-medium">Default Warehouse</label>
                <select id="edit-ch-loc" value={editLocationId} onChange={(e) => setEditLocationId(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
                  <option value="">None</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.code} — {l.name}</option>
                  ))}
                </select>
              </div>
              {(editAccount.platform === 'AMAZON' || editAccount.platform === 'FLIPKART' || editAccount.platform === 'MEESHO') && (
                <div>
                  <label htmlFor="edit-ch-seller" className="mb-1 block text-[12px] font-medium">Seller / Supplier ID</label>
                  <input id="edit-ch-seller" value={editSellerId} onChange={(e) => setEditSellerId(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]" />
                </div>
              )}
              {editAccount.platform === 'AMAZON' && (
                <div>
                  <label htmlFor="edit-ch-region" className="mb-1 block text-[12px] font-medium">SP-API Region</label>
                  <select id="edit-ch-region" value={editRegion} onChange={(e) => setEditRegion(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
                    <option value="IN">India (IN)</option>
                    <option value="EU">Europe (EU)</option>
                    <option value="NA">North America (NA)</option>
                    <option value="FE">Far East (FE)</option>
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setEditAccount(null)}>Cancel</Button>
                <Button type="submit" disabled={isBusy}>{busyKey === `edit-${editAccount.id}` ? 'Saving...' : 'Save Changes'}</Button>
              </div>
            </form>
          )}
        </Dialog>

        <Dialog open={Boolean(configAccount)} onClose={() => setConfigAccount(null)} title={configAccount ? `Configure Credentials — ${configAccount.accountName}` : 'Configure Credentials'}>
          {configAccount && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const credentials =
                  configAccount.platform === 'AMAZON'
                    ? {
                        lwaClientId: cfgToken,
                        lwaClientSecret: cfgSecret,
                        lwaRefreshToken: cfgExtraToken,
                        sellerId: cfgSellerId || undefined,
                        spApiRegion: cfgRegion,
                      }
                    : configAccount.platform === 'FLIPKART'
                      ? {
                          flipkartAppId: cfgToken,
                          flipkartAppSecret: cfgSecret,
                          flipkartAccessToken: cfgExtraToken || undefined,
                          sellerId: cfgSellerId || undefined,
                        }
                      : configAccount.platform === 'SHOPIFY'
                        ? { shopDomain: cfgDomain, accessToken: cfgToken }
                        : configAccount.platform === 'WOOCOMMERCE'
                          ? { storeUrl: cfgDomain, consumerKey: cfgToken, consumerSecret: cfgSecret }
                          : { baseUrl: cfgDomain, apiKey: cfgToken };
                void runAction(
                  `cfg-${configAccount.id}`,
                  async () => {
                    await apiFetch(`/channels/accounts/${configAccount.id}/credentials`, {
                      method: 'PUT',
                      body: JSON.stringify({ credentials }),
                    });
                    setConfigAccount(null);
                  },
                  'Encrypted credentials updated. Click Test Connection to verify.',
                );
              }}
            >
              {(configAccount.platform === 'SHOPIFY' || configAccount.platform === 'WOOCOMMERCE' || configAccount.platform === 'CUSTOM_WEB') && (
                <div>
                  <label htmlFor="cfg-domain" className="mb-1 block text-[12px] font-medium">Store Domain / URL</label>
                  <input id="cfg-domain" required value={cfgDomain} onChange={(e) => setCfgDomain(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]" />
                </div>
              )}
              <div>
                <label htmlFor="cfg-token" className="mb-1 block text-[12px] font-medium">
                  {configAccount.platform === 'AMAZON' ? 'LWA Client ID' : configAccount.platform === 'FLIPKART' ? 'Flipkart App ID' : 'Access Token / Key'}
                </label>
                <input id="cfg-token" required value={cfgToken} onChange={(e) => setCfgToken(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]" />
              </div>
              {(configAccount.platform === 'AMAZON' || configAccount.platform === 'FLIPKART' || configAccount.platform === 'WOOCOMMERCE') && (
                <div>
                  <label htmlFor="cfg-secret" className="mb-1 block text-[12px] font-medium">
                    {configAccount.platform === 'AMAZON' ? 'LWA Client Secret' : configAccount.platform === 'FLIPKART' ? 'Flipkart App Secret' : 'Consumer Secret'}
                  </label>
                  <input id="cfg-secret" type="password" required value={cfgSecret} onChange={(e) => setCfgSecret(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]" />
                </div>
              )}
              {(configAccount.platform === 'AMAZON' || configAccount.platform === 'FLIPKART') && (
                <div>
                  <label htmlFor="cfg-extra" className="mb-1 block text-[12px] font-medium">
                    {configAccount.platform === 'AMAZON' ? 'LWA Refresh Token' : 'Flipkart Access Token (Optional if App OAuth)'}
                  </label>
                  <input id="cfg-extra" type="password" required={configAccount.platform === 'AMAZON'} value={cfgExtraToken} onChange={(e) => setCfgExtraToken(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]" />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setConfigAccount(null)}>Cancel</Button>
                <Button type="submit" disabled={isBusy}>{busyKey === `cfg-${configAccount.id}` ? 'Encrypting...' : 'Save Credentials'}</Button>
              </div>
            </form>
          )}
        </Dialog>
      </div>

      {selectedAccount?.platform === 'MEESHO' && (
        <Card id="meesho-file-hub">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
              <h2 className="text-[16px] font-semibold">
                Meesho CSV / XLSX Import &amp; Export Hub — {selectedAccount.accountName}
              </h2>
              <StatusIndicator
                tone={accountStatusTone(selectedAccount.status)}
                label={accountStatusLabel(selectedAccount.status)}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/finance?tab=settlements&channelCode=MEESHO">
                <Button size="sm" variant="outline">
                  Settlement Reconciliation →
                </Button>
              </Link>
              <Button
                size="sm"
                variant="secondary"
                disabled={isBusy}
                onClick={() =>
                  void runAction(
                    'meesho-exp-inv-xlsx',
                    async () => {
                      const res = await apiFetch<{ fileName: string; base64Data?: string; mimeType?: string }>(
                        `/channels/accounts/${selectedAccount.id}/meesho/export?type=inventory&format=xlsx`,
                      );
                      if (!res.base64Data) throw new Error('Missing XLSX payload');
                      const bin = atob(res.base64Data);
                      const bytes = new Uint8Array(bin.length);
                      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                      const blob = new Blob([bytes], {
                        type: res.mimeType ?? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = res.fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                    },
                    'Exported Meesho inventory XLSX.',
                  )
                }
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Export Inventory XLSX</span>
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={isBusy}
                onClick={() =>
                  void runAction(
                    'meesho-exp-inv',
                    async () => {
                      const res = await apiFetch<{ fileName: string; csv?: string }>(
                        `/channels/accounts/${selectedAccount.id}/meesho/export?type=inventory&format=csv`,
                      );
                      const blob = new Blob([res.csv ?? ''], { type: 'text/csv;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = res.fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                    },
                    'Exported Meesho inventory CSV.',
                  )
                }
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Export Inventory CSV</span>
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={isBusy}
                onClick={() =>
                  void runAction(
                    'meesho-exp-cat',
                    async () => {
                      const res = await apiFetch<{ fileName: string; csv?: string }>(
                        `/channels/accounts/${selectedAccount.id}/meesho/export?type=catalogue&format=csv`,
                      );
                      const blob = new Blob([res.csv ?? ''], { type: 'text/csv;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = res.fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                    },
                    'Exported Meesho catalogue CSV.',
                  )
                }
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Export Catalogue CSV</span>
              </Button>
            </div>
          </div>

          <div className="mb-4 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)]/60 p-3 text-[12px] text-[var(--color-muted-foreground)]">
            <p className="font-medium text-[var(--color-foreground)]">Supplier Panel Export Instructions</p>
            <p className="mt-0.5">
              Download the official CSV or Excel (.xlsx) sheet from Meesho Supplier Panel (Orders, Inventory, Returns, or Payments) — no automated portal scraping is used. You can also download a compatible template below before uploading.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() =>
                  void runAction(
                    'meesho-tpl-csv',
                    async () => {
                      const res = await apiFetch<{ fileName: string; csv?: string }>(
                        `/channels/accounts/${selectedAccount.id}/meesho/template?importType=${meeshoImportType}&format=csv`,
                      );
                      const blob = new Blob([res.csv ?? ''], { type: 'text/csv;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = res.fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                    },
                    `Downloaded ${meeshoImportType} CSV template.`,
                  )
                }
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download CSV Template</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() =>
                  void runAction(
                    'meesho-tpl-xlsx',
                    async () => {
                      const res = await apiFetch<{ fileName: string; base64Data?: string; mimeType?: string }>(
                        `/channels/accounts/${selectedAccount.id}/meesho/template?importType=${meeshoImportType}&format=xlsx`,
                      );
                      if (!res.base64Data) throw new Error('Missing XLSX template');
                      const bin = atob(res.base64Data);
                      const bytes = new Uint8Array(bin.length);
                      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                      const blob = new Blob([bytes], {
                        type: res.mimeType ?? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = res.fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                    },
                    `Downloaded ${meeshoImportType} XLSX template.`,
                  )
                }
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download XLSX Template</span>
              </Button>
            </div>
          </div>

          {canManageOrders && (
            <form
              className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-4 md:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(
                  'meesho-preview',
                  async () => {
                    const prev = await apiFetch<MeeshoFileImportRecord>(
                      `/channels/accounts/${selectedAccount.id}/meesho/preview`,
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          importType: meeshoImportType,
                          fileName: meeshoFileName || 'meesho-upload.csv',
                          base64Data: meeshoFileBase64,
                        }),
                      },
                    );
                    setMeeshoPreview(prev);
                  },
                  'Meesho file validated and previewed.',
                );
              }}
            >
              <div>
                <label htmlFor="meesho-imp-type" className="mb-1 block text-[12px] font-medium">Import Type</label>
                <select
                  id="meesho-imp-type"
                  value={meeshoImportType}
                  onChange={(e) =>
                    setMeeshoImportType(
                      e.target.value as
                        | 'ORDERS'
                        | 'CATALOGUE'
                        | 'SKU_MAPPING'
                        | 'INVENTORY'
                        | 'SHIPMENTS'
                        | 'CANCELLATIONS'
                        | 'RETURNS'
                        | 'SHIPMENTS_RETURNS',
                    )
                  }
                  className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
                >
                  <option value="ORDERS">Orders (CSV / XLSX)</option>
                  <option value="CATALOGUE">Catalogue (CSV / XLSX)</option>
                  <option value="SKU_MAPPING">SKU Mapping (CSV / XLSX)</option>
                  <option value="INVENTORY">Inventory (CSV / XLSX)</option>
                  <option value="SHIPMENTS">Shipments (CSV / XLSX)</option>
                  <option value="CANCELLATIONS">Cancellations (CSV / XLSX)</option>
                  <option value="RETURNS">Returns &amp; RTO (CSV / XLSX)</option>
                  <option value="SHIPMENTS_RETURNS">Combined Shipments / Returns</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label htmlFor="meesho-file" className="mb-1 block text-[12px] font-medium">Upload Meesho CSV or XLSX</label>
                <input
                  id="meesho-file"
                  type="file"
                  accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setMeeshoFileName(f.name);
                    void f.arrayBuffer().then((buf) => {
                      const bytes = new Uint8Array(buf);
                      let bin = '';
                      for (const b of bytes) {
                        bin += String.fromCharCode(b);
                      }
                      setMeeshoFileBase64(btoa(bin));
                    });
                  }}
                  className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[13px]"
                />
              </div>
              <div className="flex gap-2">
                <Button type="submit" disabled={isBusy || !meeshoFileBase64}>
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Preview Import</span>
                </Button>
                {meeshoPreview && meeshoPreview.status === 'PREVIEWED' && (
                  <Button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void runAction(
                        'meesho-apply',
                        async () => {
                          await apiFetch(
                            `/channels/accounts/${selectedAccount.id}/meesho/imports/${meeshoPreview.id}/apply`,
                            { method: 'POST', body: JSON.stringify({}) },
                          );
                          setMeeshoPreview(null);
                          setMeeshoFileBase64('');
                        },
                        'Meesho file import applied.',
                      )
                    }
                  >
                    Apply ({meeshoPreview.validRows})
                  </Button>
                )}
              </div>
            </form>
          )}

          {meeshoPreview && (
            <div className="mb-4 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-secondary-surface)] px-4 py-3 text-[13px]">
              Preview: <span className="font-mono">{meeshoPreview.fileName}</span> — Total: {meeshoPreview.totalRows}, Valid: {meeshoPreview.validRows}, Duplicates: {meeshoPreview.duplicateRows}, Errors: {meeshoPreview.errorRows}
              {meeshoPreview.duplicateFileDetected ? ' (Duplicate file hash detected)' : ''}
            </div>
          )}

          <DataTableWrapper label="Meesho file import history">
            <thead>
              <tr>
                <TableHeadCell>File</TableHeadCell>
                <TableHeadCell>Type</TableHeadCell>
                <TableHeadCell>Status</TableHeadCell>
                <TableHeadCell numeric>Valid / Dup / Err / Applied</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {meeshoImports.map((imp) => (
                <tr key={imp.id}>
                  <TableCell mono>{imp.fileName}</TableCell>
                  <TableCell>{imp.importType}</TableCell>
                  <TableCell>
                    <StatusIndicator
                      tone={imp.status === 'APPLIED' ? 'success' : imp.status === 'FAILED' ? 'error' : 'info'}
                      label={imp.status}
                    />
                  </TableCell>
                  <TableCell numeric>
                    {imp.validRows} / {imp.duplicateRows} / {imp.errorRows} / {imp.appliedRows}
                  </TableCell>
                </tr>
              ))}
            </tbody>
          </DataTableWrapper>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 text-[16px] font-semibold">SKU Mappings ({mappings.length})</h2>
          {selectedAccountId && canManageOrders && (
            <form
              className="mb-4 flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(
                  'map-sku',
                  async () => {
                    await apiFetch(`/channels/accounts/${selectedAccountId}/mappings`, {
                      method: 'POST',
                      body: JSON.stringify({ variantId: mapVariantId, externalSku: mapExternalSku }),
                    });
                    setMapExternalSku('');
                  },
                  'SKU mapping saved.',
                );
              }}
            >
              <div className="min-w-[140px] flex-1">
                <label htmlFor="map-ext-sku" className="mb-1 block text-[12px] font-medium">External SKU</label>
                <input
                  id="map-ext-sku"
                  required
                  placeholder="STORE-SKU-01"
                  value={mapExternalSku}
                  onChange={(e) => setMapExternalSku(e.target.value)}
                  className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[13px]"
                />
              </div>
              <div className="min-w-[160px] flex-1">
                <label htmlFor="map-var" className="mb-1 block text-[12px] font-medium">Master SKU</label>
                <select
                  id="map-var"
                  value={mapVariantId}
                  onChange={(e) => setMapVariantId(e.target.value)}
                  className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
                >
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>{v.masterSku} — {v.productName}</option>
                  ))}
                </select>
              </div>
              <Button type="submit" size="sm" disabled={isBusy || !mapVariantId}>Map SKU</Button>
            </form>
          )}
          <DataTableWrapper label="Channel SKU mappings">
            <thead>
              <tr>
                <TableHeadCell>External SKU</TableHeadCell>
                <TableHeadCell>Sync Inventory</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {mappings.map((m) => (
                <tr key={m.id}>
                  <TableCell mono>{m.externalSku}</TableCell>
                  <TableCell>{m.syncInventory ? 'Enabled' : 'Disabled'}</TableCell>
                </tr>
              ))}
            </tbody>
          </DataTableWrapper>
        </Card>

        <Card>
          <h2 className="mb-3 flex items-center gap-2 text-[16px] font-semibold">
            <ShieldAlert className="h-4 w-4 text-[var(--color-warning)]" aria-hidden="true" />
            <span>Unmapped-Order Exceptions ({exceptions.filter((e) => e.status === 'OPEN').length} open)</span>
          </h2>
          {exceptions.length === 0 ? (
            <p className="text-[13px] text-[var(--color-muted-foreground)]">No unmapped-order exceptions.</p>
          ) : (
            <ul className="space-y-3 text-[13px]">
              {exceptions.map((exc) => (
                <li key={exc.id} className="space-y-2 border-b border-[var(--color-border)] pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-medium">
                      [{exc.exceptionType ?? 'UNMAPPED_SKU'}] Order {exc.externalOrderId} · SKU {exc.externalSku}
                    </span>
                    <StatusIndicator tone={exc.status === 'OPEN' ? 'warning' : 'success'} label={exc.status} />
                  </div>
                  <p className="text-[12px] text-[var(--color-muted-foreground)]">{exc.reason}</p>
                  {exc.status === 'OPEN' && canManageOrders && (
                    <div className="flex flex-wrap items-center gap-2">
                      {((exc.exceptionType ?? 'UNMAPPED_SKU') === 'UNMAPPED_SKU' ||
                        exc.exceptionType === 'UNMAPPED_CATALOGUE_SKU') && (
                        <>
                          <label htmlFor={`exc-var-${exc.id}`} className="sr-only">Map to master SKU</label>
                          <select
                            id={`exc-var-${exc.id}`}
                            value={resolveVariantByExc[exc.id] ?? variants[0]?.id ?? ''}
                            onChange={(e) => setResolveVariantByExc((prev) => ({ ...prev, [exc.id]: e.target.value }))}
                            className="min-h-[34px] flex-1 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[12px]"
                          >
                            {variants.map((v) => (
                              <option key={v.id} value={v.id}>{v.masterSku} — {v.productName}</option>
                            ))}
                          </select>
                          <Button
                            size="sm"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `res-${exc.id}`,
                                async () => {
                                  await apiFetch(`/channels/exceptions/${exc.id}/resolve`, {
                                    method: 'POST',
                                    body: JSON.stringify({ variantId: resolveVariantByExc[exc.id] ?? variants[0]?.id }),
                                  });
                                },
                                exc.exceptionType === 'UNMAPPED_CATALOGUE_SKU'
                                  ? 'Catalogue SKU mapped.'
                                  : 'Exception mapped and order ingested.',
                              )
                            }
                          >
                            {exc.exceptionType === 'UNMAPPED_CATALOGUE_SKU' ? 'Map SKU' : 'Map & Retry'}
                          </Button>
                        </>
                      )}
                      {exc.exceptionType === 'STOCK_SHORTAGE' && (
                        <Button
                          size="sm"
                          disabled={isBusy}
                          onClick={() =>
                            void runAction(
                              `res-${exc.id}`,
                              async () => {
                                const res = await apiFetch<{
                                  resolved?: boolean;
                                  partialResolution?: boolean;
                                  reservedLinesCount?: number;
                                  remainingShortageLinesCount?: number;
                                  reservedQtyNow?: number;
                                }>(`/channels/exceptions/${exc.id}/resolve`, {
                                  method: 'POST',
                                  body: JSON.stringify({}),
                                });
                                if (res.resolved) {
                                  return {
                                    message: 'Stock reservation completely resolved.',
                                    tone: 'info',
                                  };
                                }
                                return {
                                  message: `Partial stock reservation: reserved ${String(res.reservedLinesCount ?? 0)} line(s) (${String(res.reservedQtyNow ?? 0)} unit(s)); ${String(res.remainingShortageLinesCount ?? 1)} line(s) still short.`,
                                  tone: 'warning',
                                };
                              },
                              'Stock reservation retried.',
                            )
                          }
                        >
                          Retry Stock Reservation
                        </Button>
                      )}
                      {exc.exceptionType === 'DATA_INCONSISTENCY' && (
                        <Button
                          size="sm"
                          disabled={isBusy}
                          onClick={() =>
                            void runAction(
                              `res-${exc.id}`,
                              async () => {
                                await apiFetch(`/channels/exceptions/${exc.id}/resolve`, {
                                  method: 'POST',
                                  body: JSON.stringify({}),
                                });
                              },
                              'Data inconsistency acknowledged.',
                            )
                          }
                        >
                          Acknowledge
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(
                            `disc-exc-${exc.id}`,
                            async () => {
                              await apiFetch(`/channels/exceptions/${exc.id}/discard`, { method: 'POST', body: JSON.stringify({}) });
                            },
                            'Exception discarded.',
                          )
                        }
                      >
                        Discard
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <h2 className="mb-3 text-[16px] font-semibold">Synchronization History &amp; Dead-Letter Queue ({syncJobs.length})</h2>
        <DataTableWrapper label="Channel sync jobs">
          <thead>
            <tr>
              <TableHeadCell>Marketplace / Account</TableHeadCell>
              <TableHeadCell>Job Type</TableHeadCell>
              <TableHeadCell>Status</TableHeadCell>
              <TableHeadCell numeric>Attempts</TableHeadCell>
              <TableHeadCell>Failure Time</TableHeadCell>
              <TableHeadCell>Last Error &amp; Resolution</TableHeadCell>
              <TableHeadCell>Actions</TableHeadCell>
            </tr>
          </thead>
          <tbody>
            {syncJobs.map((j) => {
              const failureTime = j.deadLetteredAt ?? j.completedAt ?? j.createdAt;
              return (
                <tr key={j.id}>
                  <TableCell>
                    <div className="font-medium">{j.account?.accountName ?? 'Channel Account'}</div>
                    <div className="font-mono text-[11px] text-[var(--color-muted-foreground)]">
                      {j.account ? formatStatusLabel(j.account.platform) : '—'} · {j.direction}
                    </div>
                  </TableCell>
                  <TableCell mono>{j.jobType}</TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <StatusIndicator tone={jobStatusTone(j.status)} label={j.status} />
                      {j.failureCategory && (
                        <span className="text-[11px] text-[var(--color-muted-foreground)]">
                          {j.failureCategory === 'PERMANENT_CONFIG' ? 'Config / Capability Blocked' : 'Transient Error'}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell numeric>{j.attempts} / {j.maxAttempts}</TableCell>
                  <TableCell>{new Date(failureTime).toLocaleString('en-IN')}</TableCell>
                  <TableCell>
                    <div className="max-w-xs space-y-1 text-[12px]">
                      <div className="text-[var(--color-foreground)]">{j.lastError ?? '—'}</div>
                      {j.recommendedResolution && (
                        <div className="text-[11px] text-[var(--color-muted-foreground)]">{j.recommendedResolution}</div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {(j.status === 'FAILED' || j.status === 'DEAD_LETTER') && canManageOrders && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={isBusy || !j.retryable}
                          title={!j.retryable ? (j.recommendedResolution ?? 'Blocked until configuration is fixed') : 'Re-queue job'}
                          onClick={() =>
                            void runAction(
                              `retry-${j.id}`,
                              async () => {
                                await apiFetch(`/channels/sync-jobs/${j.id}/retry`, { method: 'POST', body: JSON.stringify({}) });
                              },
                              'Dead-letter job re-queued.',
                            )
                          }
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          <span>{j.retryable ? 'Retry' : 'Retry Blocked'}</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={isBusy}
                          onClick={() =>
                            void runAction(
                              `discard-${j.id}`,
                              async () => {
                                await apiFetch(`/channels/sync-jobs/${j.id}/discard`, { method: 'POST', body: JSON.stringify({}) });
                              },
                              'Sync job discarded.',
                            )
                          }
                        >
                          <span>Discard</span>
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </tr>
              );
            })}
          </tbody>
        </DataTableWrapper>
      </Card>
    </div>
  );
}
