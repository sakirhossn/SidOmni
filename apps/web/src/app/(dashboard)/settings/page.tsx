'use client';

import { hasPermission, type RoleCode } from '@sidomni/shared';
import {
  Bell,
  Building2,
  CheckCircle2,
  Edit3,
  Lock,
  Package,
  Receipt,
  Save,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';

interface SettingsRecord {
  id: string;
  currency: string;
  businessTimezone: string;
  financialYearStartMonth: number;
  financialYearEndMonth: number;
  inventoryValuationMethod: string;
  roundingMode: string;
  posMode: string;
  allowNegativeInventory: boolean;
  legalName: string | null;
  gstin: string | null;
  pan: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  stateCode: string | null;
  pincode: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  invoicePrefix: string;
  receiptFooter: string | null;
  defaultLocationId: string | null;
  lowStockThresholdDefault: number;
  reservationExpiryHours: number;
  posAutoPrintReceipt: boolean;
  posAllowDiscount: boolean;
  notifyLowStock: boolean;
  notifyReservationExpiry: boolean;
  notifyChannelSyncFailure: boolean;
}

interface SettingsResponse {
  organization: { id: string; name: string; slug: string; isActive: boolean };
  settings: SettingsRecord;
  locations: Array<{ id: string; code: string; name: string; locationType: string }>;
  invariants: Array<{ key: string; label: string; value: string; reason: string }>;
}

interface FormState {
  displayName: string;
  legalName: string;
  gstin: string;
  pan: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  stateCode: string;
  pincode: string;
  contactEmail: string;
  contactPhone: string;
  businessTimezone: 'Asia/Kolkata' | 'UTC';
  invoicePrefix: string;
  receiptFooter: string;
  defaultLocationId: string;
  lowStockThresholdDefault: number;
  reservationExpiryHours: number;
  posAutoPrintReceipt: boolean;
  posAllowDiscount: boolean;
  notifyLowStock: boolean;
  notifyReservationExpiry: boolean;
  notifyChannelSyncFailure: boolean;
}

function toFormState(data: SettingsResponse): FormState {
  const s = data.settings;
  return {
    displayName: data.organization.name,
    legalName: s.legalName ?? '',
    gstin: s.gstin ?? '',
    pan: s.pan ?? '',
    addressLine1: s.addressLine1 ?? '',
    addressLine2: s.addressLine2 ?? '',
    city: s.city ?? '',
    state: s.state ?? '',
    stateCode: s.stateCode ?? '',
    pincode: s.pincode ?? '',
    contactEmail: s.contactEmail ?? '',
    contactPhone: s.contactPhone ?? '',
    businessTimezone: s.businessTimezone === 'UTC' ? 'UTC' : 'Asia/Kolkata',
    invoicePrefix: s.invoicePrefix || 'INV',
    receiptFooter: s.receiptFooter ?? '',
    defaultLocationId: s.defaultLocationId ?? '',
    lowStockThresholdDefault: s.lowStockThresholdDefault,
    reservationExpiryHours: s.reservationExpiryHours,
    posAutoPrintReceipt: s.posAutoPrintReceipt,
    posAllowDiscount: s.posAllowDiscount,
    notifyLowStock: s.notifyLowStock,
    notifyReservationExpiry: s.notifyReservationExpiry,
    notifyChannelSyncFailure: s.notifyChannelSyncFailure,
  };
}

type SettingsTab = 'profile' | 'invoicing' | 'inventory' | 'notifications';

const inputCls =
  'min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px] text-[var(--color-foreground)] disabled:bg-[var(--color-surface-secondary)] disabled:text-[var(--color-muted-foreground)]';

type SettingsFieldKey =
  | 'displayName'
  | 'gstin'
  | 'pan'
  | 'contactEmail'
  | 'contactPhone'
  | 'stateCode'
  | 'pincode'
  | 'invoicePrefix'
  | 'lowStockThresholdDefault'
  | 'reservationExpiryHours';

function validateSettingsForm(form: FormState | null): Partial<Record<SettingsFieldKey, string>> {
  if (!form) return {};
  const errs: Partial<Record<SettingsFieldKey, string>> = {};
  if (form.displayName.trim().length < 2) {
    errs.displayName = 'Display name must be at least 2 characters.';
  }
  const gstin = form.gstin.trim().toUpperCase();
  if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
    errs.gstin = 'Invalid 15-character Indian GSTIN (e.g. 29AABCB1234F1Z5).';
  }
  const pan = form.pan.trim().toUpperCase();
  if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    errs.pan = 'Invalid 10-character Indian PAN (e.g. AABCB1234F).';
  }
  const email = form.contactEmail.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errs.contactEmail = 'Enter a valid business email address.';
  }
  const phone = form.contactPhone.trim();
  if (phone && !/^\+?[0-9\s-]{7,18}$/.test(phone)) {
    errs.contactPhone = 'Enter 7–18 digits (optional +, spaces, or hyphens).';
  }
  const stateCode = form.stateCode.trim();
  if (stateCode && !/^(0[1-9]|[12][0-9]|3[0-8]|9[7-9])$/.test(stateCode)) {
    errs.stateCode = 'Use a valid 2-digit GST state code (01–38 or 97–99).';
  }
  const pincode = form.pincode.trim();
  if (pincode && !/^[1-9][0-9]{5}$/.test(pincode)) {
    errs.pincode = 'Invalid 6-digit Indian pincode.';
  }
  const prefix = form.invoicePrefix.trim().toUpperCase();
  if (!/^[A-Z0-9-]{2,16}$/.test(prefix)) {
    errs.invoicePrefix = 'Invoice prefix must be 2–16 letters, digits, or hyphens.';
  }
  if (!Number.isInteger(form.lowStockThresholdDefault) || form.lowStockThresholdDefault < 0 || form.lowStockThresholdDefault > 10000) {
    errs.lowStockThresholdDefault = 'Must be an integer between 0 and 10,000.';
  }
  if (!Number.isInteger(form.reservationExpiryHours) || form.reservationExpiryHours < 1 || form.reservationExpiryHours > 168) {
    errs.reservationExpiryHours = 'Must be an integer between 1 and 168 hours.';
  }
  return errs;
}

export default function SettingsPage() {
  const [role, setRole] = useState<RoleCode | null>(null);
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [savedForm, setSavedForm] = useState<FormState | null>(null);
  const [tab, setTab] = useState<SettingsTab>('profile');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [me, settingsRes] = await Promise.all([
        apiFetch<{ role: RoleCode | null }>('/auth/me').catch(() => ({ role: null })),
        apiFetch<SettingsResponse>('/settings'),
      ]);
      if (me.role) setRole(me.role);
      setData(settingsRes);
      const initial = toFormState(settingsRes);
      setForm(initial);
      setSavedForm(initial);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load organization settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const isDirty = useMemo(() => {
    if (!form || !savedForm) return false;
    return JSON.stringify(form) !== JSON.stringify(savedForm);
  }, [form, savedForm]);

  const fieldErrors = useMemo(() => (editing ? validateSettingsForm(form) : {}), [editing, form]);
  const hasFieldErrors = Object.keys(fieldErrors).length > 0;

  useEffect(() => {
    if (!editing || !isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [editing, isDirty]);

  const canUpdate = role ? hasPermission(role, 'org:settings:update') : false;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || !canUpdate) return;
    setError(null);
    setStatusMsg(null);

    const gstinClean = form.gstin.trim().toUpperCase();
    const panClean = form.pan.trim().toUpperCase();
    const errs = validateSettingsForm(form);
    if (Object.keys(errs).length > 0) {
      setError(Object.values(errs)[0] ?? 'Please correct the highlighted validation errors before saving.');
      return;
    }

    setSaving(true);
    try {
      await apiFetch('/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: form.displayName,
          legalName: form.legalName || null,
          gstin: gstinClean || null,
          pan: panClean || null,
          addressLine1: form.addressLine1 || null,
          addressLine2: form.addressLine2 || null,
          city: form.city || null,
          state: form.state || null,
          stateCode: form.stateCode || null,
          pincode: form.pincode || null,
          contactEmail: form.contactEmail || null,
          contactPhone: form.contactPhone || null,
          businessTimezone: form.businessTimezone,
          invoicePrefix: form.invoicePrefix,
          receiptFooter: form.receiptFooter || null,
          defaultLocationId: form.defaultLocationId || null,
          lowStockThresholdDefault: form.lowStockThresholdDefault,
          reservationExpiryHours: form.reservationExpiryHours,
          posAutoPrintReceipt: form.posAutoPrintReceipt,
          posAllowDiscount: form.posAllowDiscount,
          notifyLowStock: form.notifyLowStock,
          notifyReservationExpiry: form.notifyReservationExpiry,
          notifyChannelSyncFailure: form.notifyChannelSyncFailure,
        }),
      });
      await load();
      setEditing(false);
      setStatusMsg('Organization settings saved and audited.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save organization settings');
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    if (isDirty && !window.confirm('Discard unsaved organization settings changes?')) {
      return;
    }
    if (savedForm) setForm(savedForm);
    setEditing(false);
    setError(null);
  };

  if (loading && !data) return <LoadingSkeleton rows={6} />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data || !form) return <EmptyState title="Settings unavailable" description="Could not load organization profile." />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] text-[var(--color-foreground)]">
            Organization Settings
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Manage business profile, GST identity, invoicing, POS preferences, inventory policies, and operational alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canUpdate ? (
            editing ? (
              <>
                <Button type="button" variant="outline" size="sm" onClick={handleCancel} disabled={saving}>
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>Cancel</span>
                </Button>
                <Button type="submit" form="org-settings-form" size="sm" disabled={saving || !isDirty || hasFieldErrors}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{saving ? 'Saving...' : 'Save Changes'}</span>
                </Button>
              </>
            ) : (
              <Button type="button" size="sm" onClick={() => { setEditing(true); setStatusMsg(null); }}>
                <Edit3 className="h-4 w-4" aria-hidden="true" />
                <span>Edit Settings</span>
              </Button>
            )
          ) : (
            <StatusIndicator tone="neutral" label="Read-Only (Requires org:settings:update)" />
          )}
        </div>
      </div>

      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-[8px] border border-[var(--color-success)] bg-[var(--color-success-bg)] px-4 py-2.5 text-[13px] text-[var(--color-success)]">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{statusMsg}</span>
        </div>
      )}
      {error && <ErrorState message={error} />}

      {/* Categorized Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-3" role="tablist" aria-label="Settings categories">
        {(
          [
            ['profile', 'Organization & Tax Profile', Building2],
            ['invoicing', 'Invoicing & POS', Receipt],
            ['inventory', 'Inventory & Invariants', Package],
            ['notifications', 'Notifications & Access', Bell],
          ] as const
        ).map(([id, label, Icon]) => (
          <Button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            variant={tab === id ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setTab(id)}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            <span>{label}</span>
          </Button>
        ))}
      </div>

      <form id="org-settings-form" onSubmit={(e) => void handleSave(e)} className="space-y-6">
        {tab === 'profile' && (
          <Card>
            <CardHeader
              title="Business Identity & Indian Tax Registration"
              description="Appears on GST tax invoices, credit notes, purchase orders, and customer receipts."
            />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="org-display-name" className="mb-1 block text-[12px] font-medium">
                  Display Name <span className="text-[var(--color-error)]">*</span>
                </label>
                <input
                  id="org-display-name"
                  className={inputCls}
                  disabled={!editing}
                  required
                  aria-invalid={Boolean(fieldErrors.displayName)}
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                />
                {fieldErrors.displayName && (
                  <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.displayName}</p>
                )}
              </div>
              <div>
                <label htmlFor="org-legal-name" className="mb-1 block text-[12px] font-medium">
                  Registered Legal Name
                </label>
                <input
                  id="org-legal-name"
                  className={inputCls}
                  disabled={!editing}
                  placeholder="e.g. BharatCraft Retail Pvt Ltd"
                  value={form.legalName}
                  onChange={(e) => setForm({ ...form, legalName: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="org-gstin" className="mb-1 block text-[12px] font-medium">
                  GSTIN (15-digit)
                </label>
                <input
                  id="org-gstin"
                  className={`${inputCls} font-mono uppercase`}
                  disabled={!editing}
                  maxLength={15}
                  placeholder="29AABCB1234F1Z5"
                  aria-invalid={Boolean(fieldErrors.gstin)}
                  value={form.gstin}
                  onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                />
                {fieldErrors.gstin && (
                  <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.gstin}</p>
                )}
              </div>
              <div>
                <label htmlFor="org-pan" className="mb-1 block text-[12px] font-medium">
                  PAN (10-character)
                </label>
                <input
                  id="org-pan"
                  className={`${inputCls} font-mono uppercase`}
                  disabled={!editing}
                  maxLength={10}
                  placeholder="AABCB1234F"
                  aria-invalid={Boolean(fieldErrors.pan)}
                  value={form.pan}
                  onChange={(e) => setForm({ ...form, pan: e.target.value.toUpperCase() })}
                />
                {fieldErrors.pan && (
                  <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.pan}</p>
                )}
              </div>
              <div>
                <label htmlFor="org-email" className="mb-1 block text-[12px] font-medium">
                  Business Contact Email
                </label>
                <input
                  id="org-email"
                  type="email"
                  className={inputCls}
                  disabled={!editing}
                  placeholder="billing@company.in"
                  aria-invalid={Boolean(fieldErrors.contactEmail)}
                  value={form.contactEmail}
                  onChange={(e) => setForm({ ...form, contactEmail: e.target.value })}
                />
                {fieldErrors.contactEmail && (
                  <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.contactEmail}</p>
                )}
              </div>
              <div>
                <label htmlFor="org-phone" className="mb-1 block text-[12px] font-medium">
                  Business Contact Phone
                </label>
                <input
                  id="org-phone"
                  className={inputCls}
                  disabled={!editing}
                  placeholder="+91 80 4123 4567"
                  aria-invalid={Boolean(fieldErrors.contactPhone)}
                  value={form.contactPhone}
                  onChange={(e) => setForm({ ...form, contactPhone: e.target.value })}
                />
                {fieldErrors.contactPhone && (
                  <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.contactPhone}</p>
                )}
              </div>
              <div className="md:col-span-2">
                <label htmlFor="org-addr1" className="mb-1 block text-[12px] font-medium">
                  Registered Address Line 1
                </label>
                <input
                  id="org-addr1"
                  className={inputCls}
                  disabled={!editing}
                  value={form.addressLine1}
                  onChange={(e) => setForm({ ...form, addressLine1: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="org-city" className="mb-1 block text-[12px] font-medium">
                  City
                </label>
                <input
                  id="org-city"
                  className={inputCls}
                  disabled={!editing}
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-1">
                  <label htmlFor="org-state-code" className="mb-1 block text-[12px] font-medium">
                    State Code
                  </label>
                  <input
                    id="org-state-code"
                    className={`${inputCls} font-mono`}
                    disabled={!editing}
                    maxLength={2}
                    placeholder="29"
                    aria-invalid={Boolean(fieldErrors.stateCode)}
                    value={form.stateCode}
                    onChange={(e) => setForm({ ...form, stateCode: e.target.value })}
                  />
                  {fieldErrors.stateCode && (
                    <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.stateCode}</p>
                  )}
                </div>
                <div className="col-span-1">
                  <label htmlFor="org-state" className="mb-1 block text-[12px] font-medium">
                    State
                  </label>
                  <input
                    id="org-state"
                    className={inputCls}
                    disabled={!editing}
                    placeholder="Karnataka"
                    value={form.state}
                    onChange={(e) => setForm({ ...form, state: e.target.value })}
                  />
                </div>
                <div className="col-span-1">
                  <label htmlFor="org-pin" className="mb-1 block text-[12px] font-medium">
                    Pincode
                  </label>
                  <input
                    id="org-pin"
                    className={`${inputCls} font-mono`}
                    disabled={!editing}
                    maxLength={6}
                    placeholder="560038"
                    aria-invalid={Boolean(fieldErrors.pincode)}
                    value={form.pincode}
                    onChange={(e) => setForm({ ...form, pincode: e.target.value })}
                  />
                  {fieldErrors.pincode && (
                    <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.pincode}</p>
                  )}
                </div>
              </div>
            </div>
          </Card>
        )}

        {tab === 'invoicing' && (
          <Card>
            <CardHeader
              title="Invoicing, Regional & POS Preferences"
              description="Configure sequential GST invoice prefixes, business timezone, and retail POS behaviour."
            />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="org-tz" className="mb-1 block text-[12px] font-medium">
                  Business Timezone
                </label>
                <select
                  id="org-tz"
                  className={inputCls}
                  disabled={!editing}
                  value={form.businessTimezone}
                  onChange={(e) => setForm({ ...form, businessTimezone: e.target.value as 'Asia/Kolkata' | 'UTC' })}
                >
                  <option value="Asia/Kolkata">Asia/Kolkata (IST, UTC+05:30)</option>
                  <option value="UTC">UTC</option>
                </select>
              </div>
              <div>
                <label htmlFor="org-inv-prefix" className="mb-1 block text-[12px] font-medium">
                  GST Invoice Prefix
                </label>
                <input
                  id="org-inv-prefix"
                  className={`${inputCls} font-mono uppercase`}
                  disabled={!editing}
                  maxLength={16}
                  required
                  aria-invalid={Boolean(fieldErrors.invoicePrefix)}
                  value={form.invoicePrefix}
                  onChange={(e) => setForm({ ...form, invoicePrefix: e.target.value.toUpperCase() })}
                />
                {fieldErrors.invoicePrefix && (
                  <p role="alert" className="mt-1 text-[11px] text-[var(--color-error-text)]">{fieldErrors.invoicePrefix}</p>
                )}
              </div>
              <div className="md:col-span-2">
                <label htmlFor="org-receipt-footer" className="mb-1 block text-[12px] font-medium">
                  POS Receipt &amp; Invoice Footer Note
                </label>
                <input
                  id="org-receipt-footer"
                  className={inputCls}
                  disabled={!editing}
                  placeholder="Thank you for shopping with us. Subject to local jurisdiction."
                  value={form.receiptFooter}
                  onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })}
                />
              </div>
              <label className="flex items-center gap-2.5 text-[14px]">
                <input
                  type="checkbox"
                  disabled={!editing}
                  checked={form.posAutoPrintReceipt}
                  onChange={(e) => setForm({ ...form, posAutoPrintReceipt: e.target.checked })}
                  className="h-4 w-4 accent-[var(--color-primary)]"
                />
                <span>Prompt receipt print automatically after POS checkout</span>
              </label>
              <label className="flex items-center gap-2.5 text-[14px]">
                <input
                  type="checkbox"
                  disabled={!editing}
                  checked={form.posAllowDiscount}
                  onChange={(e) => setForm({ ...form, posAllowDiscount: e.target.checked })}
                  className="h-4 w-4 accent-[var(--color-primary)]"
                />
                <span>Allow line-level discounts during POS billing</span>
              </label>
            </div>
          </Card>
        )}

        {tab === 'inventory' && (
          <div className="space-y-6">
            <Card>
              <CardHeader
                title="Fulfilment & Inventory Policies"
                description="Control default warehouse allocation, safety stock alerts, and order reservation lifetimes."
              />
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label htmlFor="org-def-loc" className="mb-1 block text-[12px] font-medium">
                    Default Fulfilment Warehouse
                  </label>
                  <select
                    id="org-def-loc"
                    className={inputCls}
                    disabled={!editing}
                    value={form.defaultLocationId}
                    onChange={(e) => setForm({ ...form, defaultLocationId: e.target.value })}
                  >
                    <option value="">No default (select per order)</option>
                    {data.locations.map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {loc.code} — {loc.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="org-low-stock" className="mb-1 block text-[12px] font-medium">
                    Default Low-Stock Threshold (units)
                  </label>
                  <input
                    id="org-low-stock"
                    type="number"
                    min={0}
                    max={10000}
                    className={`${inputCls} tabular-nums`}
                    disabled={!editing}
                    value={form.lowStockThresholdDefault}
                    onChange={(e) => setForm({ ...form, lowStockThresholdDefault: Number(e.target.value) })}
                  />
                </div>
                <div>
                  <label htmlFor="org-res-expiry" className="mb-1 block text-[12px] font-medium">
                    Reservation Expiry Window (hours)
                  </label>
                  <input
                    id="org-res-expiry"
                    type="number"
                    min={1}
                    max={168}
                    className={`${inputCls} tabular-nums`}
                    disabled={!editing}
                    value={form.reservationExpiryHours}
                    onChange={(e) => setForm({ ...form, reservationExpiryHours: Number(e.target.value) })}
                  />
                </div>
              </div>
            </Card>

            <Card>
              <CardHeader
                title="Protected Financial & Inventory Invariants"
                description="System-enforced accounting and stock-integrity controls that cannot be weakened via UI settings."
              />
              <DataTableWrapper label="Protected accounting and inventory invariants">
                <thead>
                  <tr>
                    <TableHeadCell>Control</TableHeadCell>
                    <TableHeadCell>Enforced Value</TableHeadCell>
                    <TableHeadCell>Protection Rationale</TableHeadCell>
                    <TableHeadCell>Status</TableHeadCell>
                  </tr>
                </thead>
                <tbody>
                  {data.invariants.map((inv) => (
                    <tr key={inv.key}>
                      <TableCell>{inv.label}</TableCell>
                      <TableCell mono>{inv.value}</TableCell>
                      <TableCell>{inv.reason}</TableCell>
                      <TableCell>
                        <StatusIndicator tone="success" label="Enforced" />
                      </TableCell>
                    </tr>
                  ))}
                </tbody>
              </DataTableWrapper>
            </Card>
          </div>
        )}

        {tab === 'notifications' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader
                title="Operational Alert Preferences"
                description="Choose which workspace events appear in the top-bar notification centre."
              />
              <div className="space-y-3">
                <label className="flex items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    disabled={!editing}
                    checked={form.notifyLowStock}
                    onChange={(e) => setForm({ ...form, notifyLowStock: e.target.checked })}
                    className="h-4 w-4 accent-[var(--color-primary)]"
                  />
                  <span>Alert when SKU available-to-sell falls below safety stock</span>
                </label>
                <label className="flex items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    disabled={!editing}
                    checked={form.notifyReservationExpiry}
                    onChange={(e) => setForm({ ...form, notifyReservationExpiry: e.target.checked })}
                    className="h-4 w-4 accent-[var(--color-primary)]"
                  />
                  <span>Alert when order stock reservations expire automatically</span>
                </label>
                <label className="flex items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    disabled={!editing}
                    checked={form.notifyChannelSyncFailure}
                    onChange={(e) => setForm({ ...form, notifyChannelSyncFailure: e.target.checked })}
                    className="h-4 w-4 accent-[var(--color-primary)]"
                  />
                  <span>Alert when marketplace synchronization requires attention</span>
                </label>
              </div>
            </Card>

            <Card>
              <CardHeader
                title="Security, Access & Locations"
                description="Navigate to dedicated security, RBAC, and warehouse access administration."
              />
              <div className="space-y-2.5">
                <Link
                  href="/settings/security"
                  className="flex items-center justify-between rounded-[8px] border border-[var(--color-border)] px-3.5 py-2.5 text-[14px] hover:bg-[var(--color-surface-secondary)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <ShieldCheck className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
                    Security, TOTP MFA &amp; Active Sessions
                  </span>
                  <Lock className="h-4 w-4 text-[var(--color-muted-foreground)]" aria-hidden="true" />
                </Link>
                <Link
                  href="/settings/roles"
                  className="flex items-center justify-between rounded-[8px] border border-[var(--color-border)] px-3.5 py-2.5 text-[14px] hover:bg-[var(--color-surface-secondary)]"
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <Users className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
                    Roles, Permissions &amp; User Invitations
                  </span>
                </Link>
              </div>
            </Card>
          </div>
        )}
      </form>
    </div>
  );
}
