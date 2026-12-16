'use client';

import { Plus, Trash2 } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';

interface BrandRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
}

export default function BrandsPage() {
  const [brands, setBrands] = useState<BrandRow[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ data: BrandRow[] }>('/catalogue/brands');
      setBrands(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load brands');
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
      await apiFetch('/catalogue/brands', {
        method: 'POST',
        body: JSON.stringify({ name, description: description || undefined }),
      });
      setName('');
      setDescription('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create brand');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/catalogue/brands/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot delete brand');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Brands</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Manage product brands across your master catalogue.
        </p>
      </div>

      {error && <ErrorState message={error} />}

      <Card>
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
          <InputField label="Brand Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="SidOmni Essentials" />
          <InputField label="Description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="In-house apparel line" />
          <Button type="submit">
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Brand</span>
          </Button>
        </form>
      </Card>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : brands.length === 0 ? (
        <EmptyState title="No brands" description="Create your first brand above." />
      ) : (
        <Card>
          <DataTableWrapper label="Brands">
            <thead>
              <tr>
                <TableHeadCell>Name</TableHeadCell>
                <TableHeadCell>Slug</TableHeadCell>
                <TableHeadCell>Description</TableHeadCell>
                <TableHeadCell>Actions</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {brands.map((b) => (
                <tr key={b.id}>
                  <TableCell>{b.name}</TableCell>
                  <TableCell mono>{b.slug}</TableCell>
                  <TableCell>{b.description ?? '—'}</TableCell>
                  <TableCell>
                    <Button variant="ghost" onClick={() => handleDelete(b.id)}>
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>Delete</span>
                    </Button>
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
