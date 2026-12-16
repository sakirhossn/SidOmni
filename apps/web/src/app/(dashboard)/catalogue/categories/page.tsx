'use client';

import { FolderPlus, Trash2 } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';

interface CategoryRow {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  isActive: boolean;
}

export default function CategoriesPage() {
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ data: CategoryRow[] }>('/catalogue/categories');
      setCategories(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load categories');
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
      await apiFetch('/catalogue/categories', {
        method: 'POST',
        body: JSON.stringify({ name, parentId: parentId || null }),
      });
      setName('');
      setParentId('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create category');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/catalogue/categories/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot delete category');
    }
  };

  const nameById = new Map(categories.map((c) => [c.id, c.name]));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold text-[var(--color-foreground)]">Categories & Subcategories</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Organize your master catalogue hierarchy.
        </p>
      </div>

      {error && <ErrorState message={error} />}

      <Card>
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
          <InputField label="Category Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Apparel" />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cat-parent" className="text-[12px] font-medium">Parent Category (Optional)</label>
            <select
              id="cat-parent"
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[14px]"
            >
              <option value="">Top-Level Category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <Button type="submit">
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            <span>Add Category</span>
          </Button>
        </form>
      </Card>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : categories.length === 0 ? (
        <EmptyState title="No categories" description="Create your first product category above." />
      ) : (
        <Card>
          <DataTableWrapper label="Categories">
            <thead>
              <tr>
                <TableHeadCell>Name</TableHeadCell>
                <TableHeadCell>Slug</TableHeadCell>
                <TableHeadCell>Parent</TableHeadCell>
                <TableHeadCell>Actions</TableHeadCell>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id}>
                  <TableCell>{c.name}</TableCell>
                  <TableCell mono>{c.slug}</TableCell>
                  <TableCell>{c.parentId ? (nameById.get(c.parentId) ?? '—') : 'Top-level'}</TableCell>
                  <TableCell>
                    <Button variant="ghost" onClick={() => handleDelete(c.id)}>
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
