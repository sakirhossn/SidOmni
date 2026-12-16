'use client';

import { MapPinPlus, Power, Trash2 } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';

interface LocationRow {
  id: string;
  code: string;
  name: string;
  locationType: 'WAREHOUSE' | 'RETAIL_STORE' | 'STORAGE_LOCATION';
  isActive: boolean;
  isDefault: boolean;
  city: string | null;
  state: string | null;
  bins: Array<{ id: string; code: string; name: string }>;
}

export default function LocationsPage() {
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [locationType, setLocationType] = useState<'WAREHOUSE' | 'RETAIL_STORE' | 'STORAGE_LOCATION'>('WAREHOUSE');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [binInputs, setBinInputs] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ data: LocationRow[] }>('/locations');
      setLocations(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load locations');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/locations', {
        method: 'POST',
        body: JSON.stringify({ code, name, locationType, city: city || undefined, state: stateName || undefined }),
      });
      setCode('');
      setName('');
      setCity('');
      setStateName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create location');
    }
  };

  const handleToggleActive = async (loc: LocationRow) => {
    setError(null);
    try {
      await apiFetch(`/locations/${loc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !loc.isActive }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update location');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/locations/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot delete location');
    }
  };

  const handleAddBin = async (locationId: string) => {
    const binCode = (binInputs[locationId] ?? '').trim();
    if (!binCode) return;
    setError(null);
    try {
      await apiFetch(`/locations/${locationId}/bins`, {
        method: 'POST',
        body: JSON.stringify({ code: binCode, name: `Bin ${binCode}` }),
      });
      setBinInputs((prev) => ({ ...prev, [locationId]: '' }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add bin');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Locations & Storage Bins</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Manage warehouses, retail stores, storage locations, and bin structure.
        </p>
      </div>

      {error && <ErrorState message={error} />}

      <Card>
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 sm:items-end">
          <InputField
            label="Location Code"
            required
            value={code}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setCode(e.target.value)}
            placeholder="WH-BLR-01"
          />
          <InputField label="Location Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Bengaluru Hub" />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="loc-type" className="text-[12px] font-medium">Type</label>
            <select
              id="loc-type"
              value={locationType}
              onChange={(e) => setLocationType(e.target.value as 'WAREHOUSE' | 'RETAIL_STORE' | 'STORAGE_LOCATION')}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              <option value="WAREHOUSE">Warehouse</option>
              <option value="RETAIL_STORE">Retail Store</option>
              <option value="STORAGE_LOCATION">Storage Location</option>
            </select>
          </div>
          <InputField label="City" value={city} onChange={(e) => setCity(e.target.value)} placeholder="Bengaluru" />
          <Button type="submit">
            <MapPinPlus className="h-4 w-4" aria-hidden="true" />
            <span>Add Location</span>
          </Button>
        </form>
      </Card>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : locations.length === 0 ? (
        <EmptyState title="No locations" description="Add a warehouse or retail store above." />
      ) : (
        <Card>
          <DataTableWrapper label="Locations and bins">
            <thead>
              <tr>
                <TableHeadCell>Code</TableHeadCell>
                <TableHeadCell>Name</TableHeadCell>
                <TableHeadCell>Type</TableHeadCell>
                <TableHeadCell>City / State</TableHeadCell>
                <TableHeadCell>Bins</TableHeadCell>
                <TableHeadCell>Status</TableHeadCell>
                <TableHeadCell>Actions</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {locations.map((l) => (
                <tr key={l.id}>
                  <TableCell mono>{l.code}</TableCell>
                  <TableCell>{l.name}</TableCell>
                  <TableCell>{l.locationType}</TableCell>
                  <TableCell>{[l.city, l.state].filter(Boolean).join(', ') || '—'}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[12px]">
                        {l.bins.length > 0 ? l.bins.map((b) => b.code).join(', ') : 'None'}
                      </span>
                      <input
                        type="text"
                        aria-label={`New bin code for ${l.code}`}
                        value={binInputs[l.id] ?? ''}
                        onChange={(e) => setBinInputs((p) => ({ ...p, [l.id]: e.target.value }))}
                        placeholder="A1-01"
                        className="h-7 w-20 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 font-mono text-[11px]"
                      />
                      <Button variant="secondary" onClick={() => handleAddBin(l.id)}>+Bin</Button>
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusIndicator tone={l.isActive ? 'success' : 'neutral'} label={l.isActive ? 'Active' : 'Inactive'} />
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button variant="ghost" onClick={() => handleToggleActive(l)}>
                        <Power className="h-4 w-4" aria-hidden="true" />
                        <span>{l.isActive ? 'Deactivate' : 'Activate'}</span>
                      </Button>
                      <Button variant="ghost" onClick={() => handleDelete(l.id)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                        <span>Delete</span>
                      </Button>
                    </div>
                  </TableCell>
                </tr>
              ))}
            </tbody>
          </DataTableWrapper>
        </Card>
      )}
    </div>
  );
}
