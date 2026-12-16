'use client';

import { Plus } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';

interface CustomerRow {
  id: string;
  customerCode: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  gstin: string | null;
  customerType: string;
  addresses: Array<{ id: string; city: string; state: string; pincode: string }>;
}

export default function CustomersPage() {
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [q, setQ] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [gstin, setGstin] = useState('');
  const [customerType, setCustomerType] = useState<'RETAIL' | 'WHOLESALE'>('RETAIL');
  const [line1, setLine1] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [pincode, setPincode] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
      const res = await apiFetch<CustomerRow[]>(`/orders/customers${qs}`);
      setCustomers(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load customers');
    } finally {
      setLoading(false);
    }
  }, [q]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch('/orders/customers', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          phone: phone || undefined,
          email: email || undefined,
          gstin: gstin || undefined,
          customerType,
          ...(line1 && city && stateName && pincode
            ? { address: { line1, city, state: stateName, pincode } }
            : {}),
        }),
      });
      setFullName('');
      setPhone('');
      setEmail('');
      setGstin('');
      setLine1('');
      setCity('');
      setStateName('');
      setPincode('');
      setStatusMsg('Customer created.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create customer');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Customers &amp; Addresses</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Manage retail and B2B wholesale customers with GSTIN and shipping addresses.
        </p>
      </div>

      <Card>
        <h2 className="mb-3 text-[16px] font-semibold">Add Customer</h2>
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="cust-name" className="mb-1 block text-[12px] font-medium">Full Name *</label>
            <input id="cust-name" required value={fullName} onChange={(e) => setFullName(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
          </div>
          <div>
            <label htmlFor="cust-type" className="mb-1 block text-[12px] font-medium">Type</label>
            <select id="cust-type" value={customerType} onChange={(e) => setCustomerType(e.target.value as 'RETAIL' | 'WHOLESALE')} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]">
              <option value="RETAIL">RETAIL</option>
              <option value="WHOLESALE">WHOLESALE</option>
            </select>
          </div>
          <div>
            <label htmlFor="cust-phone" className="mb-1 block text-[12px] font-medium">Phone</label>
            <input id="cust-phone" value={phone} onChange={(e) => setPhone(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
          </div>
          <div>
            <label htmlFor="cust-email" className="mb-1 block text-[12px] font-medium">Email</label>
            <input id="cust-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
          </div>
          <div>
            <label htmlFor="cust-gstin" className="mb-1 block text-[12px] font-medium">GSTIN (Optional)</label>
            <input id="cust-gstin" maxLength={15} value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 font-mono text-[14px]" />
          </div>
          <div>
            <label htmlFor="cust-line1" className="mb-1 block text-[12px] font-medium">Address Line 1</label>
            <input id="cust-line1" value={line1} onChange={(e) => setLine1(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
          </div>
          <div>
            <label htmlFor="cust-city" className="mb-1 block text-[12px] font-medium">City</label>
            <input id="cust-city" value={city} onChange={(e) => setCity(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
          </div>
          <div>
            <label htmlFor="cust-state" className="mb-1 block text-[12px] font-medium">State</label>
            <input id="cust-state" value={stateName} onChange={(e) => setStateName(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
          </div>
          <div>
            <label htmlFor="cust-pin" className="mb-1 block text-[12px] font-medium">Pincode</label>
            <input id="cust-pin" value={pincode} onChange={(e) => setPincode(e.target.value)} className="min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
          </div>
          <div className="sm:col-span-3">
            <Button type="submit">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Create Customer</span>
            </Button>
          </div>
        </form>
      </Card>

      {statusMsg && <div role="status" className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[13px]">{statusMsg}</div>}
      {error && <ErrorState message={error} />}

      <Card>
        <div className="mb-3">
          <label htmlFor="cust-search" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">Search Customers</label>
          <input id="cust-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, code, or phone..." className="min-h-[40px] w-full max-w-md rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]" />
        </div>
        {loading ? (
          <LoadingSkeleton rows={4} />
        ) : customers.length === 0 ? (
          <EmptyState title="No customers" description="Add a retail or wholesale customer above." />
        ) : (
          <DataTableWrapper label="Customers">
            <thead>
              <tr>
                <TableHeadCell>Code</TableHeadCell>
                <TableHeadCell>Name</TableHeadCell>
                <TableHeadCell>Type</TableHeadCell>
                <TableHeadCell>Phone</TableHeadCell>
                <TableHeadCell>GSTIN</TableHeadCell>
                <TableHeadCell>Primary Address</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => (
                <tr key={c.id}>
                  <TableCell mono>{c.customerCode}</TableCell>
                  <TableCell>{c.fullName}</TableCell>
                  <TableCell>{c.customerType}</TableCell>
                  <TableCell>{c.phone ?? '—'}</TableCell>
                  <TableCell mono>{c.gstin ?? '—'}</TableCell>
                  <TableCell>{c.addresses[0] ? `${c.addresses[0].city}, ${c.addresses[0].state} ${c.addresses[0].pincode}` : '—'}</TableCell>
                </tr>
              ))}
            </tbody>
          </DataTableWrapper>
        )}
      </Card>
    </div>
  );
}
