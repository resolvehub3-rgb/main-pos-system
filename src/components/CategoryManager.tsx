import React, { useEffect, useMemo, useState } from 'react';
import {
  Tags,
  Plus,
  Edit2,
  EyeOff,
  Eye,
  CheckCircle2,
  AlertTriangle,
  FolderTree,
  LayoutTemplate,
  Store,
  ShoppingBasket,
  Pill,
  Sparkles,
  Wine,
  Wrench,
  ArrowLeft,
  X,
  Check,
} from 'lucide-react';
import { db } from '../lib/supabaseClient';
import { canManageCategories } from '../lib/permissions';
import {
  CATEGORY_TEMPLATES,
  buildBatchInputFromSelection,
  buildInitialTemplateSelection,
  getTemplateCounts,
  type CategoryTemplate,
  type TemplateSelectionState,
} from '../lib/categoryTemplates';
import { Product, ProductCategory, Tenant } from '../types';

interface CategoryManagerProps {
  currentTenant: Tenant;
  products: Product[];
}

function TemplateIcon({ id, className }: { id: string; className?: string }) {
  switch (id) {
    case 'supermarket-minimart':
      return <ShoppingBasket className={className} />;
    case 'provision-cold-store':
      return <Store className={className} />;
    case 'pharmacy-chemical':
      return <Pill className={className} />;
    case 'cosmetics-beauty':
      return <Sparkles className={className} />;
    case 'wholesale-beverage':
      return <Wine className={className} />;
    case 'hardware-electronics':
      return <Wrench className={className} />;
    default:
      return <LayoutTemplate className={className} />;
  }
}

/**
 * Shop-admin category management (Inventory → Categories).
 * Create / rename / edit / deactivate categories and optional subcategories,
 * load opt-in store category templates with preview & customization, and
 * reassign products between categories. Enforced by the service layer —
 * cashiers are rejected server-side even if this UI were reached.
 */
export const CategoryManager: React.FC<CategoryManagerProps> = ({ currentTenant, products }) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('#F28C28');
  const [parentId, setParentId] = useState('');
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');

  // Template picker & preview modal state
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<CategoryTemplate | null>(null);
  const [selection, setSelection] = useState<TemplateSelectionState>({
    selectedParents: {},
    selectedSubs: {},
  });

  const tenantId = currentTenant.id;
  const authorized = canManageCategories(db.getCurrentUser(), tenantId);
  const categories = db.getCategories(tenantId);

  const existingByName = useMemo(() => {
    const map = new Map<string, ProductCategory>();
    for (const c of categories) {
      map.set(c.name.trim().toLowerCase(), c);
    }
    return map;
  }, [categories]);

  useEffect(() => {
    if (!templateModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTemplateModalOpen(false);
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [templateModalOpen]);

  const productCount = (categoryId: string) =>
    products.filter((p) => p.category_id === categoryId).length;

  const parentCategories = categories.filter((c) => !c.parent_id);
  const subcategoriesOf = (id: string) => categories.filter((c) => c.parent_id === id);

  const openTemplatePicker = (preset?: CategoryTemplate) => {
    if (preset) {
      setSelectedTemplate(preset);
      setSelection(buildInitialTemplateSelection(preset, categories));
    } else {
      setSelectedTemplate(null);
    }
    setTemplateModalOpen(true);
  };

  const chooseTemplatePreset = (preset: CategoryTemplate) => {
    setSelectedTemplate(preset);
    setSelection(buildInitialTemplateSelection(preset, categories));
  };

  const toggleParentSelection = (catKey: string, checked: boolean) => {
    if (!selectedTemplate) return;
    const cat = selectedTemplate.categories.find((c) => c.key === catKey);
    if (!cat) return;

    setSelection((prev) => {
      const nextParents = { ...prev.selectedParents, [catKey]: checked };
      const nextSubs = { ...prev.selectedSubs };
      if (!checked) {
        // Unchecking a parent unchecks all its subcategories
        for (const sub of cat.subcategories) {
          nextSubs[sub.key] = false;
        }
      } else {
        // Checking a parent re-enables its non-existing subcategories
        for (const sub of cat.subcategories) {
          if (!existingByName.has(sub.name.trim().toLowerCase())) {
            nextSubs[sub.key] = true;
          }
        }
      }
      return { selectedParents: nextParents, selectedSubs: nextSubs };
    });
  };

  const toggleSubSelection = (parentKey: string, subKey: string, checked: boolean) => {
    setSelection((prev) => {
      const nextSubs = { ...prev.selectedSubs, [subKey]: checked };
      const nextParents = { ...prev.selectedParents };
      if (checked) {
        // Ensure the parent is selected when a subcategory is checked
        const parentItem = selectedTemplate?.categories.find((c) => c.key === parentKey);
        if (parentItem && !existingByName.has(parentItem.name.trim().toLowerCase())) {
          nextParents[parentKey] = true;
        }
      }
      return { selectedParents: nextParents, selectedSubs: nextSubs };
    });
  };

  const selectAllInTemplate = () => {
    if (!selectedTemplate) return;
    setSelection(buildInitialTemplateSelection(selectedTemplate, categories));
  };

  const clearAllInTemplate = () => {
    setSelection({ selectedParents: {}, selectedSubs: {} });
  };

  const toggleAllSubcategories = (include: boolean) => {
    if (!selectedTemplate) return;
    setSelection((prev) => {
      const nextSubs: Record<string, boolean> = {};
      for (const cat of selectedTemplate.categories) {
        const existingParent = existingByName.get(cat.name.trim().toLowerCase());
        const parentUsable =
          (Boolean(prev.selectedParents[cat.key]) && !existingParent) ||
          Boolean(existingParent && existingParent.is_active && !existingParent.parent_id);

        for (const sub of cat.subcategories) {
          const subExists = existingByName.has(sub.name.trim().toLowerCase());
          nextSubs[sub.key] = include && parentUsable && !subExists;
        }
      }
      return { ...prev, selectedSubs: nextSubs };
    });
  };

  const previewCounts = useMemo(() => {
    if (!selectedTemplate) return { parentsToAdd: 0, subsToAdd: 0, totalToAdd: 0, anySubSelected: false };
    let parentsToAdd = 0;
    let subsToAdd = 0;
    for (const cat of selectedTemplate.categories) {
      const existingParent = existingByName.get(cat.name.trim().toLowerCase());
      const parentUsable =
        (Boolean(selection.selectedParents[cat.key]) && !existingParent) ||
        Boolean(existingParent && existingParent.is_active && !existingParent.parent_id);

      if (selection.selectedParents[cat.key] && !existingParent) {
        parentsToAdd += 1;
      }
      if (parentUsable) {
        for (const sub of cat.subcategories) {
          if (selection.selectedSubs[sub.key] && !existingByName.has(sub.name.trim().toLowerCase())) {
            subsToAdd += 1;
          }
        }
      }
    }
    return {
      parentsToAdd,
      subsToAdd,
      totalToAdd: parentsToAdd + subsToAdd,
      anySubSelected: subsToAdd > 0,
    };
  }, [selectedTemplate, selection, existingByName]);

  const handleSaveTemplate = () => {
    if (!selectedTemplate) return;
    const batch = buildBatchInputFromSelection(selectedTemplate, selection, categories);
    const result = db.addCategoriesFromTemplate({
      tenant_id: tenantId,
      templateName: batch.templateName,
      items: batch.items,
    });

    if (result.success) {
      const skippedNote =
        result.skippedCount > 0 ? ` (${result.skippedCount} already existed and were kept)` : '';
      setMessage({
        kind: 'success',
        text: `Saved ${result.createdCount} categories from "${selectedTemplate.name}"${skippedNote}.`,
      });
      setTemplateModalOpen(false);
      setSelectedTemplate(null);
    } else {
      setMessage({
        kind: 'error',
        text: result.message || 'Could not save selected categories.',
      });
    }
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const result = db.addCategory({
      tenant_id: tenantId,
      name,
      description: description || undefined,
      color,
      parent_id: parentId || null,
    });
    if (result.success) {
      setMessage({ kind: 'success', text: `Category "${result.category?.name}" created.` });
      setName('');
      setDescription('');
      setParentId('');
    } else {
      setMessage({ kind: 'error', text: result.message || 'Could not create the category.' });
    }
  };

  const startEdit = (category: ProductCategory) => {
    setEditingId(category.id);
    setEditName(category.name);
    setEditDescription(category.description || '');
  };

  const saveEdit = () => {
    if (!editingId) return;
    const result = db.updateCategory(editingId, {
      name: editName,
      description: editDescription || undefined,
    });
    if (result.success) {
      setMessage({ kind: 'success', text: 'Category updated.' });
      setEditingId(null);
    } else {
      setMessage({ kind: 'error', text: result.message || 'Could not update the category.' });
    }
  };

  const toggleActive = (category: ProductCategory) => {
    if (category.is_active) {
      const count = productCount(category.id);
      const warning = count
        ? `"${category.name}" still has ${count} product(s). They keep their category and history, but no NEW products can use it until it is reactivated. Deactivate anyway?`
        : `Deactivate "${category.name}"? Existing records are preserved.`;
      if (!confirm(warning)) return;
    }
    const result = db.setCategoryActive(category.id, !category.is_active);
    if (result.success) {
      setMessage({
        kind: 'success',
        text: category.is_active
          ? `"${category.name}" deactivated — historical records preserved.`
          : `"${category.name}" reactivated.`,
      });
    } else {
      setMessage({ kind: 'error', text: result.message || 'Could not change category status.' });
    }
  };

  const assignProduct = (productId: string, newCategoryId: string) => {
    const ok = db.updateProduct(
      productId,
      newCategoryId
        ? {
            category_id: newCategoryId,
            category_name: categories.find((c) => c.id === newCategoryId)?.name,
          }
        : { category_id: undefined, category_name: undefined }
    );
    setMessage(
      ok
        ? { kind: 'success', text: 'Product category updated.' }
        : { kind: 'error', text: 'Could not reassign — the category is inactive or not in this shop.' }
    );
  };

  if (!authorized) {
    return (
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex items-center gap-2 text-rose-600">
          <AlertTriangle className="w-5 h-5" />
          <p className="font-bold text-sm">
            Category management is restricted to the shop owner or authorized shop administrator.
          </p>
        </div>
      </div>
    );
  }

  const renderCategoryRow = (category: ProductCategory, isSub: boolean) => {
    const count = productCount(category.id);
    const editing = editingId === category.id;
    return (
      <tr key={category.id} className={`hover:bg-slate-50/70 ${isSub ? 'bg-slate-50/40' : ''}`}>
        <td className="py-3">
          <div className={`flex items-center gap-2 ${isSub ? 'pl-6' : ''}`}>
            {!isSub && <FolderTree className="w-4 h-4 text-slate-300" />}
            <span
              className="w-2.5 h-2.5 rounded-full flex-shrink-0"
              style={{ backgroundColor: category.color || '#F28C28' }}
            />
            {editing ? (
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg font-bold text-slate-900 text-xs w-44 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
              />
            ) : (
              <span className={`font-bold text-slate-900 ${isSub ? 'text-xs' : ''}`}>
                {isSub && <span className="text-slate-400 mr-1">↳</span>}
                {category.name}
              </span>
            )}
          </div>
        </td>
        <td className="py-3 text-slate-500">
          {editing ? (
            <input
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              placeholder="Optional details"
              className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg text-slate-700 text-xs w-48 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
            />
          ) : (
            category.description || '—'
          )}
        </td>
        <td className="py-3 font-bold text-slate-800 tabular-nums">{count}</td>
        <td className="py-3">
          {category.is_active ? (
            <span className="text-emerald-700 text-xs font-semibold">Active</span>
          ) : (
            <span className="text-slate-500 text-xs font-medium">
              Deactivated
              {category.deactivated_at
                ? ` · ${new Date(category.deactivated_at).toLocaleDateString()}`
                : ''}
            </span>
          )}
        </td>
        <td className="py-3 text-right space-x-2 whitespace-nowrap">
          {editing ? (
            <>
              <button
                onClick={saveEdit}
                className="px-2.5 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-[10px] transition cursor-pointer"
              >
                Save
              </button>
              <button
                onClick={() => setEditingId(null)}
                className="px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-[10px] transition cursor-pointer"
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => startEdit(category)}
                className="px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[10px] transition inline-flex items-center gap-1 cursor-pointer"
              >
                <Edit2 className="w-3 h-3" />
                <span>Rename</span>
              </button>
              <button
                onClick={() => toggleActive(category)}
                className={`px-2.5 py-1 rounded font-bold text-[10px] transition inline-flex items-center gap-1 cursor-pointer ${
                  category.is_active
                    ? 'bg-rose-50 hover:bg-rose-100 text-rose-600'
                    : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                }`}
              >
                {category.is_active ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                <span>{category.is_active ? 'Deactivate' : 'Reactivate'}</span>
              </button>
            </>
          )}
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-6">
      {/* Feedback banner */}
      {message && (
        <div
          className={`flex items-center justify-between gap-2 p-3.5 rounded-xl text-xs font-semibold border ${
            message.kind === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
              : 'bg-rose-50 border-rose-200 text-rose-600'
          }`}
        >
          <span className="flex items-center gap-2">
            {message.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            {message.text}
          </span>
          <button onClick={() => setMessage(null)} className="font-bold underline shrink-0 cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Opt-in quick setup when shop has no categories yet */}
      {categories.length === 0 && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
            <div>
              <h3 className="text-lg font-black text-slate-900">
                Quick Start with a Store Category Template
              </h3>
              <p className="text-xs text-slate-500 mt-1 max-w-2xl">
                New shops start completely empty by design. Pick your store type to preview and
                customize ready-made categories and subcategories—nothing is saved until you confirm.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openTemplatePicker()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B1F3A] hover:bg-[#142c50] text-white text-xs font-bold transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LayoutTemplate className="w-4 h-4 text-[#F28C28]" />
              <span>Load Category Template</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {CATEGORY_TEMPLATES.map((preset) => {
              const counts = getTemplateCounts(preset);
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => openTemplatePicker(preset)}
                  className="group text-left p-4 rounded-xl border border-slate-200 hover:border-[#F28C28] hover:bg-orange-50/30 transition flex flex-col justify-between gap-3 cursor-pointer"
                >
                  <div>
                    <div className="flex items-center gap-2.5">
                      <span className="h-8 w-8 rounded-lg bg-slate-100 group-hover:bg-[#F28C28]/15 text-[#0B1F3A] group-hover:text-[#F28C28] flex items-center justify-center shrink-0 transition">
                        <TemplateIcon id={preset.id} className="w-4 h-4" />
                      </span>
                      <span className="text-sm font-bold text-slate-900 leading-snug">
                        {preset.name}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                      {preset.description}
                    </p>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] font-semibold">
                    <span className="text-slate-500 tabular-nums">
                      {counts.parents} categories · {counts.subcategories} subcategories
                    </span>
                    <span className="text-[#F28C28] font-bold whitespace-nowrap">
                      Preview
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Create category */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-1">
          <div className="flex items-center gap-2">
            <Tags className="w-5 h-5 text-[#F28C28]" />
            <h3 className="text-lg font-black text-slate-900">Create Category</h3>
          </div>
          {categories.length > 0 && (
            <button
              type="button"
              onClick={() => openTemplatePicker()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-bold transition whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LayoutTemplate className="w-3.5 h-3.5 text-[#F28C28]" />
              <span>Load Category Template</span>
            </button>
          )}
        </div>
        <p className="text-xs text-slate-500 mb-4">
          Your shop&apos;s own categories — e.g. Water, Soft Drinks, Toiletries, Groceries, Household
          &amp; Cleaning Products, Hard Goods. Optional subcategories supported one level deep.
        </p>

        <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs font-medium text-slate-700">
          <div>
            <label className="block font-bold mb-1">Category Name *</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Soft Drinks"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">Details (optional)</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Bottled carbonated drinks"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-800 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">Parent (for subcategory)</label>
            <select
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
            >
              <option value="">— None (top level) —</option>
              {parentCategories
                .filter((c) => c.is_active)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <label className="block font-bold mb-1">Colour</label>
            <input
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              className="w-full h-[42px] p-1 bg-slate-50 border border-slate-300 rounded-xl cursor-pointer"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              className="w-full flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#F28C28] hover:bg-orange-600 text-white font-extrabold shadow-md shadow-orange-500/20 transition whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create</span>
            </button>
          </div>
        </form>
      </div>

      {/* Category list */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-bold text-slate-900 tabular-nums">
            Existing Categories ({categories.length})
          </h3>
          {categories.length > 0 && (
            <span className="text-xs text-slate-500 tabular-nums">
              {parentCategories.length} main · {categories.length - parentCategories.length} subcategories
            </span>
          )}
        </div>
        {categories.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">
            No categories yet — pick a store template above, create one manually, or add one while creating a product.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                  <th className="pb-2">Category</th>
                  <th className="pb-2">Details</th>
                  <th className="pb-2">Products</th>
                  <th className="pb-2">Status</th>
                  <th className="pb-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {parentCategories.map((c) => (
                  <React.Fragment key={c.id}>
                    {renderCategoryRow(c, false)}
                    {subcategoriesOf(c.id).map((sub) => renderCategoryRow(sub, true))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[10px] text-slate-400 mt-3">
          Deactivating a category never deletes products or historical stock records — it only
          prevents assigning new products to it. Reactivate any time.
        </p>
      </div>

      {/* Reassign products to categories */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <h3 className="text-sm font-bold text-slate-900 mb-1">Assign Products to Categories</h3>
        <p className="text-xs text-slate-500 mb-4">
          Move products between your active categories. Deactivated categories are not selectable.
        </p>
        {products.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">No products in this shop yet.</p>
        ) : (
          <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                  <th className="pb-2">Product</th>
                  <th className="pb-2">Current Category</th>
                  <th className="pb-2 text-right">Move To</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {products.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 font-bold text-slate-900">{p.name}</td>
                    <td className="py-2.5 text-slate-600">{p.category_name || 'Uncategorised'}</td>
                    <td className="py-2.5 text-right">
                      <select
                        value={p.category_id || ''}
                        onChange={(e) => assignProduct(p.id, e.target.value)}
                        className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg font-semibold text-slate-800 text-[11px] focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                      >
                        <option value="">Uncategorised</option>
                        {categories
                          .filter((c) => c.is_active)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.parent_id ? `↳ ${c.name}` : c.name}
                            </option>
                          ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Category Template Picker & Preview Modal */}
      {templateModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="category-template-modal-title"
          className="modal-backdrop-in fixed inset-0 z-50 bg-[#071527]/75 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6"
          onClick={() => setTemplateModalOpen(false)}
        >
          <div
            className="modal-panel-in bg-white text-slate-900 rounded-2xl shadow-2xl ring-1 ring-black/10 max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-5 bg-[#0B1F3A] text-white flex items-start justify-between gap-4 shrink-0">
              <div className="min-w-0">
                {selectedTemplate ? (
                  <button
                    type="button"
                    onClick={() => setSelectedTemplate(null)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white mb-1.5 transition cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>All Store Templates</span>
                  </button>
                ) : (
                  <p className="text-xs font-semibold text-[#F28C28] mb-1">
                    Opt-In Category Presets
                  </p>
                )}
                <h2
                  id="category-template-modal-title"
                  className="text-lg sm:text-xl font-extrabold tracking-tight text-white"
                >
                  {selectedTemplate ? selectedTemplate.name : 'Choose a Store Category Template'}
                </h2>
                <p className="text-xs text-slate-300 mt-1">
                  {selectedTemplate
                    ? 'Check or uncheck any categories and subcategories before saving them to your shop.'
                    : 'Select your business type to preview and customize categories before saving.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTemplateModalOpen(false)}
                aria-label="Close category template modal"
                className="h-9 w-9 rounded-xl border border-white/15 bg-white/5 text-slate-200 hover:bg-white/15 hover:text-white flex items-center justify-center transition shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            {!selectedTemplate ? (
              <div className="p-6 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-3">
                {CATEGORY_TEMPLATES.map((preset) => {
                  const counts = getTemplateCounts(preset);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => chooseTemplatePreset(preset)}
                      className="group text-left p-4 rounded-xl border border-slate-200 hover:border-[#F28C28] hover:bg-orange-50/30 transition flex flex-col justify-between gap-3 cursor-pointer"
                    >
                      <div>
                        <div className="flex items-center gap-2.5">
                          <span className="h-9 w-9 rounded-lg bg-slate-100 group-hover:bg-[#F28C28]/15 text-[#0B1F3A] group-hover:text-[#F28C28] flex items-center justify-center shrink-0 transition">
                            <TemplateIcon id={preset.id} className="w-4 h-4" />
                          </span>
                          <span className="text-sm font-bold text-slate-900">
                            {preset.name}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                          {preset.description}
                        </p>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] font-semibold">
                        <span className="text-slate-500 tabular-nums">
                          {counts.parents} categories · {counts.subcategories} subcategories
                        </span>
                        <span className="text-[#F28C28] font-bold whitespace-nowrap">
                          Preview &amp; Customize
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <>
                {/* Preview Toolbar */}
                <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
                  <div className="text-xs text-slate-600 font-medium tabular-nums">
                    <strong className="text-slate-900">{previewCounts.parentsToAdd}</strong> main{' '}
                    ·{' '}
                    <strong className="text-slate-900">{previewCounts.subsToAdd}</strong>{' '}
                    subcategories selected
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleAllSubcategories(!previewCounts.anySubSelected)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700 transition whitespace-nowrap cursor-pointer"
                    >
                      {previewCounts.anySubSelected ? 'Main Categories Only' : 'Include Subcategories'}
                    </button>
                    <button
                      type="button"
                      onClick={selectAllInTemplate}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700 transition whitespace-nowrap cursor-pointer"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={clearAllInTemplate}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-bold text-slate-600 transition whitespace-nowrap cursor-pointer"
                    >
                      Clear All
                    </button>
                  </div>
                </div>

                {/* Preview Tree */}
                <div className="p-6 overflow-y-auto space-y-3 flex-1">
                  {selectedTemplate.categories.map((cat) => {
                    const existingParent = existingByName.get(cat.name.trim().toLowerCase());
                    const parentAlreadyExists = Boolean(existingParent);
                    const parentChecked = Boolean(selection.selectedParents[cat.key]);
                    const parentDisabled = parentAlreadyExists;
                    const parentCanReceiveChildren =
                      !existingParent || (existingParent.is_active && !existingParent.parent_id);

                    return (
                      <div
                        key={cat.key}
                        className="rounded-xl border border-slate-200 overflow-hidden"
                      >
                        <label
                          className={`flex items-start gap-3 p-3.5 transition ${
                            parentDisabled
                              ? 'bg-slate-50/70 cursor-default'
                              : 'bg-white hover:bg-slate-50/80 cursor-pointer'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={parentAlreadyExists ? true : parentChecked}
                            disabled={parentDisabled}
                            onChange={(e) => toggleParentSelection(cat.key, e.target.checked)}
                            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#F28C28] focus:ring-[#F28C28] accent-[#F28C28]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ backgroundColor: cat.color }}
                                />
                                <span className="text-sm font-bold text-slate-900">
                                  {cat.name}
                                </span>
                              </div>
                              <span className="text-[11px] font-medium text-slate-500 tabular-nums whitespace-nowrap">
                                {parentAlreadyExists
                                  ? existingParent?.is_active
                                    ? 'Already in shop'
                                    : 'Exists (deactivated)'
                                  : `${cat.subcategories.length} subcategories`}
                              </span>
                            </div>
                            {cat.description && (
                              <p className="text-xs text-slate-500 mt-0.5">{cat.description}</p>
                            )}
                          </div>
                        </label>

                        {cat.subcategories.length > 0 && (
                          <div className="bg-slate-50/60 border-t border-slate-100 px-3.5 py-2.5 pl-10 grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {cat.subcategories.map((sub) => {
                              const subExists = existingByName.has(sub.name.trim().toLowerCase());
                              const subDisabled = subExists || !parentCanReceiveChildren;
                              const subChecked = subExists
                                ? true
                                : Boolean(selection.selectedSubs[sub.key]);

                              return (
                                <label
                                  key={sub.key}
                                  className={`flex items-start gap-2.5 py-1 text-xs ${
                                    subDisabled
                                      ? 'text-slate-400 cursor-default'
                                      : 'text-slate-700 hover:text-slate-900 cursor-pointer'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={subChecked}
                                    disabled={subDisabled}
                                    onChange={(e) =>
                                      toggleSubSelection(cat.key, sub.key, e.target.checked)
                                    }
                                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 accent-[#F28C28]"
                                  />
                                  <div className="min-w-0">
                                    <span className="font-semibold block leading-snug">
                                      {sub.name}
                                      {subExists && (
                                        <span className="ml-1.5 text-[10px] font-medium text-slate-400">
                                          (Already in shop)
                                        </span>
                                      )}
                                    </span>
                                    {sub.description && (
                                      <span className="text-[11px] text-slate-400 block">
                                        {sub.description}
                                      </span>
                                    )}
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Modal Footer */}
                <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
                  <p className="text-xs text-slate-600 tabular-nums">
                    {previewCounts.totalToAdd > 0 ? (
                      <>
                        <strong className="text-slate-900">{previewCounts.totalToAdd}</strong> new{' '}
                        {previewCounts.totalToAdd === 1 ? 'category' : 'categories'} will be saved
                        for {currentTenant.name}.
                      </>
                    ) : (
                      'Select at least one new category or subcategory to save.'
                    )}
                  </p>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setTemplateModalOpen(false)}
                      className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold transition whitespace-nowrap cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={previewCounts.totalToAdd === 0}
                      onClick={handleSaveTemplate}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#F28C28] hover:bg-orange-600 disabled:opacity-45 disabled:hover:bg-[#F28C28] text-white text-xs font-extrabold shadow-md shadow-orange-500/20 transition whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Check className="w-4 h-4" />
                      <span>Save Selected Categories</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
