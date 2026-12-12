import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Edit3,
  ImagePlus,
  Loader2,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  addAdminSubcategory,
  createAdminCategory,
  createAdminProduct,
  deleteAdminCategory,
  deleteAdminProduct,
  deleteAdminSubcategory,
  renameAdminCategory,
  renameAdminSubcategory,
  updateAdminProduct,
  uploadAdminMedia,
} from '../services/adminService';
import {
  AdminCategoryItem,
  DietaryTag,
  NutritionRow,
  PackSize,
  Product,
} from '../types';
import {
  hydrateBackendProduct,
  resolveCatalogImage,
} from '../utils/catalog';
import {
  compressImageFileForUpload,
  formatReadableBytes,
} from '../utils/imageUpload';
import { comparePackSizes, normalizePackSizeLabel } from '../../../shared/packSize.ts';
import { ProductImage } from './ProductImage';

interface AdminProductsTabProps {
  products: Product[];
  rawProductMedia: Record<string, { image: string; gallery: string[] }>;
  categories: AdminCategoryItem[];
  onCategoriesChange: (next: AdminCategoryItem[]) => void;
  onProductsChange: (updater: (prev: Product[]) => Product[]) => void;
  onRawMediaUpdate: (productId: string, image: string, gallery: string[]) => void;
  onCatalogMutated: () => void;
  onReauthRequired: (err: unknown) => boolean;
  showToast: (msg: string) => void;
}

type ProductsSubView = 'products' | 'categories';

interface PackPriceRowDraft {
  id: string;
  packSize: string;
  price: string;
  mrp: string;
}

interface ProductFormState {
  name: string;
  shortName: string;
  category: string;
  subcategory: string;
  shortDescription: string;
  fullDescription: string;
  ingredients: string;
  image: string;
  gallery: string[];
  isActive: boolean;
  isBestSeller: boolean;
  isNew: boolean;
  popularityScore: string;
  dietary: DietaryTag[];
  nutrition: NutritionRow[];
  defaultSize: string;
  packRows: PackPriceRowDraft[];
}

const DIETARY_OPTIONS: DietaryTag[] = ['Vegetarian', 'Gluten Free', 'High Protein'];
const QUICK_PACK_PRESETS = ['50g', '100g', '200g', '250g', '500g', '1kg'];

const BUILTIN_IMAGE_PRESETS = [
  { key: 'brand-makhana-bowl', label: 'Barely Junk Bowl' },
  { key: 'makhana-sour-cream-onion', label: 'Sour Cream & Onion' },
  { key: 'makhana-tangy-masala', label: 'Tangy Masala' },
  { key: 'namkeen-chatpata-mix', label: 'Chatpata Mix' },
  { key: 'potato-chips-classic-salted', label: 'Classic Salted' },
  { key: 'peri-peri-makhana', label: 'Peri Peri Makhana' },
  { key: 'namkeen-masala-magic', label: 'Masala Magic' },
];

function makeRowId(): string {
  return `row_${Math.random().toString(36).slice(2, 9)}`;
}

function createNewProductForm(categories: AdminCategoryItem[]): ProductFormState {
  const firstCat = categories[0]?.name ?? 'Makhana';
  return {
    name: '',
    shortName: '',
    category: firstCat,
    subcategory: '',
    shortDescription: '',
    fullDescription: '',
    ingredients: '',
    image: 'brand-makhana-bowl',
    gallery: [],
    isActive: true,
    isBestSeller: false,
    isNew: true,
    popularityScore: '85',
    dietary: ['Vegetarian'],
    nutrition: [
      { label: 'Energy', per100g: '410 kcal' },
      { label: 'Protein', per100g: '9.5 g' },
    ],
    defaultSize: '100g',
    packRows: [
      { id: makeRowId(), packSize: '50g', price: '59', mrp: '75' },
      { id: makeRowId(), packSize: '100g', price: '99', mrp: '120' },
      { id: makeRowId(), packSize: '200g', price: '185', mrp: '230' },
    ],
  };
}

function productToFormState(
  product: Product,
  rawMedia?: { image: string; gallery: string[] }
): ProductFormState {
  const rawImage = rawMedia?.image ?? product.image;
  const rawGallery = (rawMedia?.gallery ?? product.gallery ?? []).filter(
    (g) => g && g !== rawImage
  );

  const sizes = [...product.availableSizes].sort(comparePackSizes);
  const packRows: PackPriceRowDraft[] = (sizes.length > 0 ? sizes : ['100g']).map((size) => {
    const p = product.prices[size] ?? product.prices[product.defaultSize] ?? { price: 99, mrp: 120 };
    return {
      id: makeRowId(),
      packSize: size,
      price: String(p.price ?? ''),
      mrp: String(p.mrp ?? ''),
    };
  });

  return {
    name: product.name,
    shortName: product.shortName,
    category: product.category,
    subcategory: product.subcategory ?? '',
    shortDescription: product.shortDescription,
    fullDescription: product.fullDescription,
    ingredients: product.ingredients,
    image: rawImage,
    gallery: rawGallery,
    isActive: product.isActive !== false,
    isBestSeller: Boolean(product.isBestSeller),
    isNew: Boolean(product.isNew),
    popularityScore: String(product.popularityScore ?? 80),
    dietary: [...product.dietary],
    nutrition:
      product.nutrition.length > 0
        ? product.nutrition.map((n) => ({ ...n }))
        : [{ label: 'Energy', per100g: '400 kcal' }],
    defaultSize: product.defaultSize || packRows[0]?.packSize || '100g',
    packRows,
  };
}

export const AdminProductsTab: React.FC<AdminProductsTabProps> = ({
  products,
  rawProductMedia,
  categories,
  onCategoriesChange,
  onProductsChange,
  onRawMediaUpdate,
  onCatalogMutated,
  onReauthRequired,
  showToast,
}) => {
  const [subView, setSubView] = useState<ProductsSubView>('products');

  // Product list filters
  const [productSearch, setProductSearch] = useState('');
  const [productCategoryFilter, setProductCategoryFilter] = useState('All');

  // Add / Edit Product Drawer/Form
  const [formMode, setFormMode] = useState<'closed' | 'create' | 'edit'>('closed');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [formState, setFormState] = useState<ProductFormState>(() =>
    createNewProductForm(categories)
  );
  const [savingForm, setSavingForm] = useState(false);
  const [showAdvancedFields, setShowAdvancedFields] = useState(false);
  const [newPackSizeInput, setNewPackSizeInput] = useState('');

  // Image upload state
  const primaryFileInputRef = useRef<HTMLInputElement | null>(null);
  const galleryFileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingPrimary, setUploadingPrimary] = useState(false);
  const [uploadingGallery, setUploadingGallery] = useState(false);
  const [uploadStatsLabel, setUploadStatsLabel] = useState<string>('');
  const [showBuiltinPicker, setShowBuiltinPicker] = useState(false);

  // Quick product row actions
  const [busyProductId, setBusyProductId] = useState<string | null>(null);
  const [confirmDeleteProductId, setConfirmDeleteProductId] = useState<string | null>(null);

  // Category & Subcategory state
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategorySubs, setNewCategorySubs] = useState('');
  const [creatingCategory, setCreatingCategory] = useState(false);

  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editCategoryName, setEditCategoryName] = useState('');
  const [busyCategoryId, setBusyCategoryId] = useState<string | null>(null);
  const [confirmDeleteCategoryId, setConfirmDeleteCategoryId] = useState<string | null>(null);

  const [editingSubKey, setEditingSubKey] = useState<{ categoryId: string; oldName: string } | null>(
    null
  );
  const [editSubValue, setEditSubValue] = useState('');

  const totalSubcategoriesCount = useMemo(
    () => categories.reduce((sum, cat) => sum + cat.subcategories.length, 0),
    [categories]
  );

  const availableCategoryNames = useMemo(() => {
    const names = new Set<string>(categories.map((c) => c.name));
    for (const p of products) {
      if (p.category.trim()) names.add(p.category.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [categories, products]);

  const subcategoriesForSelectedCategory = useMemo(() => {
    const match = categories.find(
      (c) => c.name.trim().toLowerCase() === formState.category.trim().toLowerCase()
    );
    const list = new Set<string>(match?.subcategories ?? []);
    if (formState.subcategory.trim()) {
      list.add(formState.subcategory.trim());
    }
    return Array.from(list).sort((a, b) => a.localeCompare(b));
  }, [categories, formState.category, formState.subcategory]);

  const filteredProducts = useMemo(() => {
    const query = productSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (productCategoryFilter !== 'All' && p.category !== productCategoryFilter) return false;
      if (!query) return true;
      return (
        p.name.toLowerCase().includes(query) ||
        p.shortName.toLowerCase().includes(query) ||
        p.category.toLowerCase().includes(query) ||
        (p.subcategory ?? '').toLowerCase().includes(query) ||
        p.shortDescription.toLowerCase().includes(query) ||
        p.availableSizes.some((s) => s.toLowerCase().includes(query))
      );
    });
  }, [productCategoryFilter, productSearch, products]);

  // -------------------------------------------------------------------------
  // Image Upload + Compression Handlers
  // -------------------------------------------------------------------------

  const handleUploadPrimaryImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadingPrimary(true);
    setUploadStatsLabel('');
    try {
      const compressed = await compressImageFileForUpload(file, {
        maxDimension: 900,
        targetBytes: 140 * 1024,
      });
      const uploaded = await uploadAdminMedia({
        mimeType: compressed.mimeType,
        dataBase64: compressed.dataBase64,
      });
      setFormState((prev) => ({
        ...prev,
        image: uploaded.url,
      }));
      setUploadStatsLabel(
        `Compressed ${formatReadableBytes(compressed.originalBytes)} → ${formatReadableBytes(
          uploaded.sizeBytes
        )}`
      );
      showToast(
        `Image uploaded (${formatReadableBytes(compressed.originalBytes)} → ${formatReadableBytes(
          uploaded.sizeBytes
        )})`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to upload image.');
    } finally {
      setUploadingPrimary(false);
    }
  };

  const handleUploadGalleryImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setUploadingGallery(true);
    try {
      const uploadedUrls: string[] = [];
      for (const file of files.slice(0, 6)) {
        const compressed = await compressImageFileForUpload(file, {
          maxDimension: 900,
          targetBytes: 130 * 1024,
        });
        const uploaded = await uploadAdminMedia({
          mimeType: compressed.mimeType,
          dataBase64: compressed.dataBase64,
        });
        uploadedUrls.push(uploaded.url);
      }

      setFormState((prev) => ({
        ...prev,
        gallery: Array.from(new Set([...prev.gallery, ...uploadedUrls])).slice(0, 8),
      }));
      showToast(`Added ${uploadedUrls.length} compressed gallery photo(s).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to upload gallery images.');
    } finally {
      setUploadingGallery(false);
    }
  };

  // -------------------------------------------------------------------------
  // Pack Size & Pricing Builder Helpers (No Stock Fields!)
  // -------------------------------------------------------------------------

  const addPackSizeRow = (presetLabel?: string) => {
    const candidate = normalizePackSizeLabel(presetLabel ?? newPackSizeInput);
    if (!candidate) {
      showToast('Enter a pack size label like 50g, 250g, or 500g.');
      return;
    }
    const exists = formState.packRows.some(
      (r) => r.packSize.trim().toLowerCase() === candidate.toLowerCase()
    );
    if (exists) {
      showToast(`Pack size "${candidate}" is already listed.`);
      return;
    }

    setFormState((prev) => ({
      ...prev,
      packRows: [
        ...prev.packRows,
        { id: makeRowId(), packSize: candidate, price: '', mrp: '' },
      ],
    }));
    if (!presetLabel) setNewPackSizeInput('');
  };

  const removePackSizeRow = (rowId: string) => {
    if (formState.packRows.length <= 1) {
      showToast('A product must have at least one pack size.');
      return;
    }
    setFormState((prev) => {
      const removed = prev.packRows.find((r) => r.id === rowId);
      const nextRows = prev.packRows.filter((r) => r.id !== rowId);
      const nextDefault =
        removed && prev.defaultSize === removed.packSize
          ? nextRows[0]?.packSize ?? ''
          : prev.defaultSize;
      return {
        ...prev,
        packRows: nextRows,
        defaultSize: nextDefault,
      };
    });
  };

  // -------------------------------------------------------------------------
  // Open / Submit Product Form
  // -------------------------------------------------------------------------

  const openCreateForm = () => {
    setFormMode('create');
    setEditingProduct(null);
    setFormState(createNewProductForm(categories));
    setUploadStatsLabel('');
    setShowBuiltinPicker(false);
    setShowAdvancedFields(false);
  };

  const openEditForm = (product: Product) => {
    setFormMode('edit');
    setEditingProduct(product);
    setFormState(productToFormState(product, rawProductMedia[product.id]));
    setUploadStatsLabel('');
    setShowBuiltinPicker(false);
    setShowAdvancedFields(false);
  };

  const closeProductForm = () => {
    setFormMode('closed');
    setEditingProduct(null);
  };

  const handleSaveProductForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = formState.name.trim();
    const shortName = formState.shortName.trim() || name;
    const category = formState.category.trim();
    const subcategory = formState.subcategory.trim();
    const shortDescription = formState.shortDescription.trim();
    const fullDescription = formState.fullDescription.trim() || shortDescription;
    const ingredients = formState.ingredients.trim() || 'Natural roasted ingredients & spices.';

    if (name.length < 2) {
      showToast('Enter a product name (at least 2 characters).');
      return;
    }
    if (category.length < 2) {
      showToast('Select or create a category.');
      return;
    }
    if (shortDescription.length < 5) {
      showToast('Enter a short product description (at least 5 characters).');
      return;
    }

    const seenPackSizes = new Set<string>();
    const validatedRows: { packSize: string; price: number; mrp: number }[] = [];

    for (const row of formState.packRows) {
      const size = normalizePackSizeLabel(row.packSize);
      if (!size) {
        showToast('Every pack size row must have a label (e.g. 50g).');
        return;
      }
      if (seenPackSizes.has(size.toLowerCase())) {
        showToast(`Duplicate pack size "${size}" found.`);
        return;
      }
      seenPackSizes.add(size.toLowerCase());

      const price = Number(row.price);
      const mrpRaw = row.mrp.trim() ? Number(row.mrp) : price;
      if (!Number.isFinite(price) || price <= 0) {
        showToast(`Enter a valid Selling Price for ${size}.`);
        return;
      }
      if (!Number.isFinite(mrpRaw) || mrpRaw <= 0) {
        showToast(`Enter a valid MRP for ${size}.`);
        return;
      }
      validatedRows.push({
        packSize: size,
        price,
        mrp: Math.max(price, mrpRaw),
      });
    }

    if (validatedRows.length === 0) {
      showToast('Add at least one pack size with selling price and MRP.');
      return;
    }

    const sortedRows = [...validatedRows].sort((a, b) =>
      comparePackSizes(a.packSize, b.packSize)
    );
    const resolvedDefaultSize = sortedRows.some((r) => r.packSize === formState.defaultSize)
      ? formState.defaultSize
      : sortedRows[0].packSize;

    const imageKey = formState.image.trim() || 'brand-makhana-bowl';
    const galleryKeys = [imageKey, ...formState.gallery.filter((g) => g && g !== imageKey)];
    const cleanedNutrition = formState.nutrition
      .map((n) => ({ label: n.label.trim(), per100g: n.per100g.trim() }))
      .filter((n) => n.label && n.per100g);
    const popularityScore = Math.min(
      1000,
      Math.max(0, Math.round(Number(formState.popularityScore) || 80))
    );

    setSavingForm(true);
    try {
      if (formMode === 'create') {
        const variantsPayload: Record<
          PackSize,
          { price: number; mrp: number }
        > = {};
        for (const r of sortedRows) {
          variantsPayload[r.packSize] = { price: r.price, mrp: r.mrp };
        }

        const res = await createAdminProduct({
          name,
          shortName,
          category,
          subcategory: subcategory || undefined,
          shortDescription,
          fullDescription,
          ingredients,
          image: imageKey,
          gallery: galleryKeys,
          defaultSize: resolvedDefaultSize,
          inStock: true,
          isActive: formState.isActive,
          isBestSeller: formState.isBestSeller,
          isNew: formState.isNew,
          popularityScore,
          dietary: formState.dietary,
          nutrition: cleanedNutrition,
          variants: variantsPayload,
        });

        const rawCreated = res.product;
        onRawMediaUpdate(rawCreated.id, rawCreated.image, rawCreated.gallery);
        onProductsChange((prev) => [hydrateBackendProduct(rawCreated), ...prev]);
        showToast(`Created product "${rawCreated.name}"`);
      } else if (formMode === 'edit' && editingProduct) {
        const pricesPatch: Record<PackSize, { price: number; mrp: number }> = {};
        const nextSizeSet = new Set(sortedRows.map((r) => r.packSize));
        for (const r of sortedRows) {
          pricesPatch[r.packSize] = { price: r.price, mrp: r.mrp };
        }
        const removePackSizes = editingProduct.availableSizes.filter(
          (oldSize) => !nextSizeSet.has(oldSize)
        );

        const res = await updateAdminProduct(editingProduct.id, {
          name,
          shortName,
          category,
          subcategory: subcategory || null,
          shortDescription,
          fullDescription,
          ingredients,
          image: imageKey,
          gallery: galleryKeys,
          defaultSize: resolvedDefaultSize,
          isActive: formState.isActive,
          isBestSeller: formState.isBestSeller,
          isNew: formState.isNew,
          popularityScore,
          dietary: formState.dietary,
          nutrition: cleanedNutrition,
          prices: pricesPatch,
          ...(removePackSizes.length > 0 ? { removePackSizes } : {}),
        });

        const rawUpdated = res.product;
        onRawMediaUpdate(rawUpdated.id, rawUpdated.image, rawUpdated.gallery);
        const hydrated = hydrateBackendProduct(rawUpdated);
        onProductsChange((prev) =>
          prev.map((p) => (p.id === editingProduct.id ? hydrated : p))
        );
        showToast(`Updated product "${hydrated.name}"`);
      }

      closeProductForm();
      onCatalogMutated();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save product.');
    } finally {
      setSavingForm(false);
    }
  };

  const handleDeleteProduct = async (product: Product) => {
    setBusyProductId(product.id);
    try {
      await deleteAdminProduct(product.id);
      onProductsChange((prev) => prev.filter((p) => p.id !== product.id));
      setConfirmDeleteProductId(null);
      if (editingProduct?.id === product.id) {
        closeProductForm();
      }
      onCatalogMutated();
      showToast(`Deleted "${product.name}"`);
    } catch (err) {
      setConfirmDeleteProductId(null);
      if (!onReauthRequired(err)) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Unable to delete product. Set it to Inactive in Edit instead if used in orders.'
        );
      }
    } finally {
      setBusyProductId(null);
    }
  };

  // -------------------------------------------------------------------------
  // Category & Subcategory Handlers
  // -------------------------------------------------------------------------

  const handleCreateCategoryOrSubcategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCategoryName.trim();
    if (name.length < 2) {
      showToast('Category name must be at least 2 characters.');
      return;
    }
    const subs = newCategorySubs
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const existingCategory = categories.find(
      (c) => c.name.trim().toLowerCase() === name.toLowerCase()
    );

    if (existingCategory && subs.length === 0) {
      showToast(`Category "${existingCategory.name}" already exists. Enter a subcategory to add under it.`);
      return;
    }

    setCreatingCategory(true);
    try {
      if (existingCategory) {
        let updatedCat = existingCategory;
        for (const subName of subs) {
          const res = await addAdminSubcategory(existingCategory.id, subName);
          updatedCat = res.category;
        }
        onCategoriesChange(
          categories.map((c) => (c.id === existingCategory.id ? updatedCat : c))
        );
        setNewCategorySubs('');
        showToast(
          `Added ${subs.length === 1 ? `"${subs[0]}"` : `${subs.length} subcategories`} under "${existingCategory.name}"`
        );
      } else {
        const res = await createAdminCategory({ name, subcategories: subs });
        onCategoriesChange(
          [...categories, res.category].sort((a, b) => a.name.localeCompare(b.name))
        );
        setNewCategoryName('');
        setNewCategorySubs('');
        showToast(
          subs.length > 0
            ? `Added category "${res.category.name}" with ${subs.join(', ')}`
            : `Added category "${res.category.name}"`
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save category or subcategory.');
    } finally {
      setCreatingCategory(false);
    }
  };

  const handleRenameCategory = async (category: AdminCategoryItem) => {
    const nextName = editCategoryName.trim();
    if (nextName.length < 2) {
      showToast('Category name must be at least 2 characters.');
      return;
    }
    setBusyCategoryId(category.id);
    try {
      const res = await renameAdminCategory(category.id, nextName);
      onCategoriesChange(
        categories
          .map((c) => (c.id === category.id ? res.category : c))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      setEditingCategoryId(null);
      setEditCategoryName('');
      onCatalogMutated();
      showToast(`Renamed "${category.name}" → "${res.category.name}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to rename category.');
    } finally {
      setBusyCategoryId(null);
    }
  };

  const handleDeleteCategory = async (category: AdminCategoryItem) => {
    setBusyCategoryId(category.id);
    try {
      await deleteAdminCategory(category.id);
      onCategoriesChange(categories.filter((c) => c.id !== category.id));
      setConfirmDeleteCategoryId(null);
      showToast(`Deleted category "${category.name}"`);
    } catch (err) {
      setConfirmDeleteCategoryId(null);
      showToast(err instanceof Error ? err.message : 'Unable to delete category.');
    } finally {
      setBusyCategoryId(null);
    }
  };

  const handleRenameSubcategory = async (categoryId: string, oldName: string) => {
    const newName = editSubValue.trim();
    if (!newName) {
      showToast('Enter a valid subcategory name.');
      return;
    }
    setBusyCategoryId(categoryId);
    try {
      const res = await renameAdminSubcategory(categoryId, oldName, newName);
      onCategoriesChange(categories.map((c) => (c.id === categoryId ? res.category : c)));
      setEditingSubKey(null);
      setEditSubValue('');
      onCatalogMutated();
      showToast(`Updated "${oldName}" → "${newName}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to rename subcategory.');
    } finally {
      setBusyCategoryId(null);
    }
  };

  const handleDeleteSubcategory = async (categoryId: string, name: string) => {
    setBusyCategoryId(categoryId);
    try {
      const res = await deleteAdminSubcategory(categoryId, name);
      onCategoriesChange(categories.map((c) => (c.id === categoryId ? res.category : c)));
      onCatalogMutated();
      showToast(`Removed subcategory "${name}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove subcategory.');
    } finally {
      setBusyCategoryId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* =================================================================== */}
      {/* VIEW 1: PRODUCT & CATEGORIES (MATCHES HAND-DRAWN WIREFRAME 1)        */}
      {/* =================================================================== */}
      {subView === 'products' && (
        <div className="space-y-4">
          <div className="space-y-2.5">
            <h2 className="font-display text-lg font-bold text-[#1D3F1E] text-center sm:text-left">
              Product &amp; Categories
            </h2>

            {/* Two-row Header Bar matching Sketch 1 */}
            <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 space-y-3">
              {/* Row 1: Category & Subcategory count on left + Action Buttons on right */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm font-semibold text-[#1D3F1E] tabular-nums">
                  <span>
                    Category{' '}
                    <span className="font-bold text-[#3a6b35]">{categories.length}</span>
                  </span>
                  <span className="text-neutral-300" aria-hidden="true">
                    ·
                  </span>
                  <span>
                    Subcategory{' '}
                    <span className="font-bold text-[#3a6b35]">{totalSubcategoriesCount}</span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSubView('categories')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:border-[#3a6b35] text-[#1D3F1E] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Category &amp; Subcategory</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (formMode === 'create') closeProductForm();
                      else openCreateForm();
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{formMode === 'create' ? 'Close Form' : 'Add Product'}</span>
                  </button>
                </div>
              </div>

              {/* Row 2: Quantity count on left + All Categories & Search product on right */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#EAE6DC]">
                <div className="text-xs sm:text-sm font-semibold text-[#1D3F1E] tabular-nums">
                  Quantity{' '}
                  <span className="font-bold text-[#3a6b35]">
                    {filteredProducts.length}
                    {filteredProducts.length !== products.length ? ` of ${products.length}` : ''}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <select
                    aria-label="Filter products by category"
                    value={productCategoryFilter}
                    onChange={(e) => setProductCategoryFilter(e.target.value)}
                    className="px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl text-[#1D3F1E] font-medium focus:outline-none focus:border-[#3a6b35]"
                  >
                    <option value="All">All Categories</option>
                    {availableCategoryNames.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>

                  <div className="relative flex-1 sm:w-64">
                    <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Search product..."
                      className="w-full pl-8 pr-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* VIEW 2: ADD CATEGORIES & SUBCATEGORY (MATCHES HAND-DRAWN WIREFRAME 2) */}
      {/* =================================================================== */}
      {subView === 'categories' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSubView('products')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE5D9] bg-white hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Products</span>
              </button>
              <h2 className="font-display text-lg font-bold text-[#1D3F1E]">
                Add Categories &amp; Subcategory
              </h2>
            </div>
          </div>

          {/* Top Form Card: Category name * + Subcategory */}
          <form
            onSubmit={(e) => void handleCreateCategoryOrSubcategory(e)}
            className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-5">
                <label
                  htmlFor="admin-category-name-input"
                  className="block text-xs font-semibold text-[#1D3F1E] mb-1"
                >
                  Category name *
                </label>
                <input
                  id="admin-category-name-input"
                  type="text"
                  list="existing-category-names-list"
                  required
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="e.g. Makhana, Chips, Namkeen"
                  className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                />
                <datalist id="existing-category-names-list">
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.name} />
                  ))}
                </datalist>
              </div>

              <div className="sm:col-span-5">
                <label
                  htmlFor="admin-subcategory-name-input"
                  className="block text-xs font-semibold text-[#1D3F1E] mb-1"
                >
                  Subcategory
                </label>
                <input
                  id="admin-subcategory-name-input"
                  type="text"
                  value={newCategorySubs}
                  onChange={(e) => setNewCategorySubs(e.target.value)}
                  placeholder="e.g. Peri Peri, Cream & Onion"
                  className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                />
              </div>

              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={creatingCategory}
                  className="w-full py-2 px-4 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  {creatingCategory ? 'Saving...' : 'Add'}
                </button>
              </div>
            </div>
            <p className="text-[11px] text-neutral-500">
              Enter a new category name, or choose an existing category above and enter a subcategory name to add under it.
            </p>
          </form>

          {/* List of Category & Subcategory */}
          <div className="space-y-3">
            <h3 className="font-display text-sm font-bold text-[#1D3F1E] px-1">
              List of category &amp; subcategory
            </h3>

            {categories.length === 0 ? (
              <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                No categories yet. Add your first category above (e.g. Makhana, Chips, Namkeen).
              </div>
            ) : (
              <div className="space-y-3">
                {categories.map((cat) => {
                  const isEditingCat = editingCategoryId === cat.id;
                  const isBusy = busyCategoryId === cat.id;
                  const confirmingDelete = confirmDeleteCategoryId === cat.id;

                  return (
                    <article
                      key={cat.id}
                      className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-3"
                    >
                      {/* Category Header Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#EAE6DC]">
                        {isEditingCat ? (
                          <div className="flex items-center gap-2 flex-1">
                            <input
                              type="text"
                              value={editCategoryName}
                              onChange={(e) => setEditCategoryName(e.target.value)}
                              className="flex-1 max-w-sm px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#3a6b35] rounded-lg focus:outline-none"
                              autoFocus
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRenameCategory(cat)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                              aria-label="Save category name"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Save</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCategoryId(null);
                                setEditCategoryName('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-neutral-100 text-neutral-700 text-xs font-semibold cursor-pointer"
                              aria-label="Cancel rename"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Cancel</span>
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-baseline gap-2">
                            <h4 className="font-display text-base font-bold text-[#1D3F1E]">
                              {cat.name}
                            </h4>
                            <span className="text-xs text-neutral-500">
                              (Category) ·{' '}
                              <span className="tabular-nums">
                                {cat.productCount}{' '}
                                {cat.productCount === 1 ? 'product' : 'products'}
                              </span>
                            </span>
                          </div>
                        )}

                        {!isEditingCat && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setEditingCategoryId(cat.id);
                                setEditCategoryName(cat.name);
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>

                            {confirmingDelete ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDeleteCategory(cat)}
                                  className="px-3 py-1.5 rounded-xl bg-red-600 text-white text-xs font-semibold cursor-pointer"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCategoryId(null)}
                                  className="px-2.5 py-1.5 rounded-xl border border-[#EAE5D9] text-xs font-semibold text-neutral-600 cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy || cat.productCount > 0}
                                title={
                                  cat.productCount > 0
                                    ? 'Move or delete products in this category first'
                                    : 'Delete category'
                                }
                                onClick={() => setConfirmDeleteCategoryId(cat.id)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Subcategory Rows inside Category Card */}
                      <div className="pl-2 sm:pl-4 space-y-2">
                        <p className="text-xs font-semibold text-neutral-500">(Subcategory)</p>

                        {cat.subcategories.length === 0 ? (
                          <p className="text-xs text-neutral-400 italic">
                            No subcategories added yet.
                          </p>
                        ) : (
                          <div className="divide-y divide-[#EAE6DC]/70">
                            {cat.subcategories.map((sub) => {
                              const isEditingThisSub =
                                editingSubKey?.categoryId === cat.id &&
                                editingSubKey.oldName === sub;

                              return (
                                <div
                                  key={sub}
                                  className="py-2 flex flex-wrap items-center justify-between gap-2"
                                >
                                  {isEditingThisSub ? (
                                    <div className="flex items-center gap-2 flex-1">
                                      <input
                                        type="text"
                                        value={editSubValue}
                                        onChange={(e) => setEditSubValue(e.target.value)}
                                        className="flex-1 max-w-xs px-2.5 py-1 text-xs bg-[#FBF9F4] border border-[#3a6b35] rounded-lg focus:outline-none"
                                        autoFocus
                                      />
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleRenameSubcategory(cat.id, sub)}
                                        className="px-2.5 py-1 rounded-lg bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer"
                                        aria-label="Save subcategory"
                                      >
                                        Save
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingSubKey(null);
                                          setEditSubValue('');
                                        }}
                                        className="px-2.5 py-1 rounded-lg bg-neutral-100 text-neutral-700 text-xs font-semibold cursor-pointer"
                                        aria-label="Cancel subcategory edit"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      <span className="text-sm font-medium text-[#1D3F1E]">
                                        {sub}
                                      </span>
                                      <div className="flex items-center gap-2 shrink-0">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => {
                                            setEditingSubKey({ categoryId: cat.id, oldName: sub });
                                            setEditSubValue(sub);
                                          }}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap cursor-pointer"
                                          aria-label={`Edit ${sub}`}
                                        >
                                          <Edit3 className="w-3 h-3" />
                                          <span>Edit</span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleDeleteSubcategory(cat.id, sub)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 whitespace-nowrap cursor-pointer"
                                          aria-label={`Delete ${sub}`}
                                        >
                                          <Trash2 className="w-3 h-3" />
                                          <span>Delete</span>
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* ADD / EDIT PRODUCT FORM & PRODUCT LIST                              */}
      {/* =================================================================== */}
      {subView === 'products' && (
        <div className="space-y-4">
          {/* Add / Edit Product Form */}
          {formMode !== 'closed' && (
            <form
              onSubmit={(e) => void handleSaveProductForm(e)}
              className="bg-white rounded-2xl border-2 border-[#3a6b35] p-5 space-y-5 shadow-xs"
            >
              <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#EAE6DC]">
                <div>
                  <h3 className="font-display text-base font-bold text-[#1D3F1E]">
                    {formMode === 'create'
                      ? 'Add New Product'
                      : `Edit Product · ${editingProduct?.name ?? ''}`}
                  </h3>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Upload compressed product photos, select category &amp; subcategory, and set pack sizes &amp; pricing.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeProductForm}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#FBF9F4] border border-[#EAE5D9] text-xs font-semibold text-neutral-700 hover:text-[#1D3F1E] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Close</span>
                </button>
              </div>

              {/* Hidden file inputs for file/gallery uploads */}
              <input
                ref={primaryFileInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleUploadPrimaryImage(e)}
                className="hidden"
              />
              <input
                ref={galleryFileInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => void handleUploadGalleryImages(e)}
                className="hidden"
              />

              {/* Image Upload Section (File/Gallery with Auto-Compression) */}
              <div className="rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-[#1D3F1E]">Product Image</p>
                    <p className="text-[11px] text-neutral-500">
                      Supports PNG, JPG, JPEG, WebP, GIF, AVIF. Automatically compressed before saving so storage stays light.
                    </p>
                  </div>
                  {uploadStatsLabel && (
                    <span className="px-2.5 py-1 rounded-lg bg-[#E3F2DF] text-[#1D3F1E] text-[11px] font-semibold tabular-nums">
                      {uploadStatsLabel}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <div className="w-24 h-24 rounded-2xl bg-white border border-[#EAE5D9] p-2 shrink-0 flex items-center justify-center">
                    <ProductImage
                      src={resolveCatalogImage(formState.image, editingProduct?.id)}
                      alt={formState.name || 'Product preview'}
                      className="w-full h-full object-contain mix-blend-multiply"
                    />
                  </div>

                  <div className="flex-1 min-w-[220px] space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={uploadingPrimary}
                        onClick={() => primaryFileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {uploadingPrimary ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {uploadingPrimary
                            ? 'Compressing & Uploading...'
                            : 'Upload from File / Gallery'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={uploadingGallery}
                        onClick={() => galleryFileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-[#F6F3EA] border border-[#EAE5D9] text-xs font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-60"
                      >
                        {uploadingGallery ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ImagePlus className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {uploadingGallery ? 'Uploading...' : 'Add Gallery Photos'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowBuiltinPicker((prev) => !prev)}
                        className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-neutral-600 hover:text-[#1D3F1E] underline underline-offset-2 cursor-pointer"
                      >
                        {showBuiltinPicker ? 'Hide Built-in Presets' : 'Use Built-in Sample'}
                      </button>
                    </div>

                    {/* Additional Gallery Thumbnails */}
                    {formState.gallery.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {formState.gallery.map((gImg, idx) => (
                          <div
                            key={`${gImg}-${idx}`}
                            className="relative w-12 h-12 rounded-lg bg-white border border-[#EAE5D9] p-1 group"
                          >
                            <ProductImage
                              src={resolveCatalogImage(gImg, editingProduct?.id)}
                              alt={`Gallery ${idx + 1}`}
                              className="w-full h-full object-contain mix-blend-multiply"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setFormState((prev) => ({
                                  ...prev,
                                  gallery: prev.gallery.filter((_, i) => i !== idx),
                                }))
                              }
                              className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-red-600 text-white flex items-center justify-center text-[10px] cursor-pointer"
                              aria-label="Remove gallery photo"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {showBuiltinPicker && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {BUILTIN_IMAGE_PRESETS.map((preset) => (
                          <button
                            key={preset.key}
                            type="button"
                            onClick={() =>
                              setFormState((prev) => ({ ...prev, image: preset.key }))
                            }
                            className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer ${
                              formState.image === preset.key
                                ? 'bg-[#e8f0e6] border-[#3a6b35] text-[#1D3F1E] font-semibold'
                                : 'bg-white border-[#EAE5D9] text-neutral-600'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Core Product Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                    Product Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={formState.name}
                    onChange={(e) => setFormState((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g. Makhana – Peri Peri"
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                    Short Display Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={formState.shortName}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, shortName: e.target.value }))
                    }
                    placeholder="e.g. Peri Peri"
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                    Product Status
                  </label>
                  <select
                    value={formState.isActive ? 'active' : 'inactive'}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, isActive: e.target.value === 'active' }))
                    }
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  >
                    <option value="active">Active (Visible on Storefront)</option>
                    <option value="inactive">Inactive (Hidden from Storefront)</option>
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] font-semibold text-neutral-700">
                      Category *
                    </label>
                    <button
                      type="button"
                      onClick={() => setSubView('categories')}
                      className="text-[10px] font-semibold text-[#3a6b35] hover:underline cursor-pointer"
                    >
                      Manage Categories
                    </button>
                  </div>
                  <select
                    value={formState.category}
                    onChange={(e) =>
                      setFormState((p) => ({
                        ...p,
                        category: e.target.value,
                        subcategory: '',
                      }))
                    }
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  >
                    {availableCategoryNames.length === 0 && (
                      <option value="Makhana">Makhana</option>
                    )}
                    {availableCategoryNames.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                    Subcategory / Flavour
                  </label>
                  <select
                    value={formState.subcategory}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, subcategory: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  >
                    <option value="">None / General</option>
                    {subcategoriesForSelectedCategory.map((sub) => (
                      <option key={sub} value={sub}>
                        {sub}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                    Or Type New Subcategory
                  </label>
                  <input
                    type="text"
                    value={formState.subcategory}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, subcategory: e.target.value }))
                    }
                    placeholder="e.g. Peri Peri, Salty, Cheese"
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  />
                </div>
              </div>

              {/* Descriptions */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                    Short Description *
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={formState.shortDescription}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, shortDescription: e.target.value }))
                    }
                    placeholder="Crisp roasted lotus seeds tossed in bold peri peri spice."
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                    Full Description
                  </label>
                  <textarea
                    rows={2}
                    value={formState.fullDescription}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, fullDescription: e.target.value }))
                    }
                    placeholder="Detailed product story & tasting notes (defaults to short description if left blank)."
                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  />
                </div>
              </div>

              {/* Pack Size & Pricing Builder (ZERO STOCK INPUTS) */}
              <div className="rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-[#1D3F1E]">
                      Pack Size &amp; Pricing *
                    </p>
                    <p className="text-[11px] text-neutral-500">
                      Add one or more pack weights (e.g. 50g, 100g, 200g) with Selling Price and MRP.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {QUICK_PACK_PRESETS.filter(
                      (preset) =>
                        !formState.packRows.some(
                          (r) => r.packSize.toLowerCase() === preset.toLowerCase()
                        )
                    ).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => addPackSizeRow(preset)}
                        className="px-2 py-1 rounded-lg bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-[11px] font-semibold text-[#1D3F1E] cursor-pointer"
                      >
                        + {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  {formState.packRows.map((row) => {
                    const isDefault = formState.defaultSize === row.packSize;
                    return (
                      <div
                        key={row.id}
                        className="grid grid-cols-12 gap-2 items-center bg-white rounded-xl border border-[#EAE5D9] p-2.5"
                      >
                        <div className="col-span-4 sm:col-span-3">
                          <label className="block text-[10px] font-semibold text-neutral-500 mb-0.5">
                            Pack Size *
                          </label>
                          <input
                            type="text"
                            required
                            value={row.packSize}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setFormState((prev) => ({
                                ...prev,
                                defaultSize:
                                  prev.defaultSize === row.packSize ? nextVal : prev.defaultSize,
                                packRows: prev.packRows.map((r) =>
                                  r.id === row.id ? { ...r, packSize: nextVal } : r
                                ),
                              }));
                            }}
                            placeholder="50g"
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg font-semibold text-[#1D3F1E] focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>

                        <div className="col-span-4 sm:col-span-3">
                          <label className="block text-[10px] font-semibold text-neutral-500 mb-0.5">
                            Selling Price (₹) *
                          </label>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            required
                            value={row.price}
                            onChange={(e) =>
                              setFormState((prev) => ({
                                ...prev,
                                packRows: prev.packRows.map((r) =>
                                  r.id === row.id ? { ...r, price: e.target.value } : r
                                ),
                              }))
                            }
                            placeholder="59"
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums font-semibold text-[#1D3F1E] focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>

                        <div className="col-span-4 sm:col-span-3">
                          <label className="block text-[10px] font-semibold text-neutral-500 mb-0.5">
                            MRP (₹) *
                          </label>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            required
                            value={row.mrp}
                            onChange={(e) =>
                              setFormState((prev) => ({
                                ...prev,
                                packRows: prev.packRows.map((r) =>
                                  r.id === row.id ? { ...r, mrp: e.target.value } : r
                                ),
                              }))
                            }
                            placeholder="75"
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums text-neutral-600 focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>

                        <div className="col-span-12 sm:col-span-3 flex items-center justify-between sm:justify-end gap-2 pt-1 sm:pt-3">
                          <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-neutral-700 cursor-pointer">
                            <input
                              type="radio"
                              name="default-pack-size"
                              checked={isDefault}
                              onChange={() =>
                                setFormState((prev) => ({
                                  ...prev,
                                  defaultSize: row.packSize,
                                }))
                              }
                            />
                            <span>Default</span>
                          </label>

                          <button
                            type="button"
                            disabled={formState.packRows.length <= 1}
                            onClick={() => removePackSizeRow(row.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-700 cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Remove</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Add Custom Pack Size */}
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={newPackSizeInput}
                    onChange={(e) => setNewPackSizeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addPackSizeRow();
                      }
                    }}
                    placeholder="Custom pack size (e.g. 75g, 300g, 1kg)"
                    className="flex-1 sm:max-w-xs px-3 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                  />
                  <button
                    type="button"
                    onClick={() => addPackSizeRow()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Pack Size</span>
                  </button>
                </div>
              </div>

              {/* Optional Ingredients / Dietary / Nutrition Toggle */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvancedFields((p) => !p)}
                  className="text-xs font-semibold text-[#3a6b35] hover:underline cursor-pointer"
                >
                  {showAdvancedFields
                    ? 'Hide Ingredients, Dietary & Nutrition Details'
                    : '+ Edit Ingredients, Dietary Tags & Nutrition Details'}
                </button>

                {showAdvancedFields && (
                  <div className="mt-3 p-4 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] space-y-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                        Ingredients
                      </label>
                      <input
                        type="text"
                        value={formState.ingredients}
                        onChange={(e) =>
                          setFormState((p) => ({ ...p, ingredients: e.target.value }))
                        }
                        placeholder="Roasted Fox Nuts (Makhana), Cold-Pressed Oil, Spices"
                        className="w-full px-3 py-2 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-semibold text-neutral-700">
                          Dietary:
                        </span>
                        {DIETARY_OPTIONS.map((tag) => {
                          const checked = formState.dietary.includes(tag);
                          return (
                            <label
                              key={tag}
                              className="inline-flex items-center gap-1 text-xs text-neutral-700 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setFormState((p) => ({
                                    ...p,
                                    dietary: e.target.checked
                                      ? [...p.dietary, tag]
                                      : p.dietary.filter((t) => t !== tag),
                                  }))
                                }
                              />
                              <span>{tag}</span>
                            </label>
                          );
                        })}
                      </div>

                      <label className="inline-flex items-center gap-1.5 text-xs text-neutral-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={formState.isBestSeller}
                          onChange={(e) =>
                            setFormState((p) => ({ ...p, isBestSeller: e.target.checked }))
                          }
                        />
                        <span>Best Seller</span>
                      </label>

                      <label className="inline-flex items-center gap-1.5 text-xs text-neutral-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={formState.isNew}
                          onChange={(e) =>
                            setFormState((p) => ({ ...p, isNew: e.target.checked }))
                          }
                        />
                        <span>New Launch</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#EAE6DC]">
                <button
                  type="button"
                  onClick={closeProductForm}
                  className="px-4 py-2 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] text-xs font-semibold text-neutral-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingForm || uploadingPrimary || uploadingGallery}
                  className="px-5 py-2 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {savingForm
                    ? 'Saving...'
                    : formMode === 'create'
                      ? 'Create Product'
                      : 'Save Product Changes'}
                </button>
              </div>
            </form>
          )}

          {/* Product Catalog Cards (Purely Catalog & Pricing — NO Stock Numbers!) */}
          {filteredProducts.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
              No products match the current filter.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredProducts.map((product) => {
                const isActive = product.isActive !== false;
                const isBusy = busyProductId === product.id;
                const confirmingDelete = confirmDeleteProductId === product.id;
                const sortedSizes = [...product.availableSizes].sort(comparePackSizes);

                return (
                  <article
                    key={product.id}
                    className={`bg-white rounded-2xl border p-4 sm:p-5 space-y-3 ${
                      isActive ? 'border-[#EAE5D9]' : 'border-neutral-200 bg-neutral-50/70'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        <div className="w-16 h-16 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-1.5 shrink-0">
                          <ProductImage
                            src={product.image}
                            alt={product.name}
                            className="w-full h-full object-contain mix-blend-multiply"
                          />
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <h3 className="font-display text-base font-bold text-[#1D3F1E] truncate">
                              {product.name}
                            </h3>
                            <span className="text-xs text-[#3a6b35] font-medium">
                              {product.category}
                              {product.subcategory ? ` · ${product.subcategory}` : ''}
                              {!isActive ? ' · Inactive' : ''}
                            </span>
                          </div>

                          <p className="text-xs text-neutral-600 line-clamp-2 max-w-2xl">
                            {product.shortDescription}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openEditForm(product)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>

                        {confirmingDelete ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteProduct(product)}
                              className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteProductId(null)}
                              className="px-2.5 py-1.5 rounded-xl border border-[#EAE5D9] text-xs font-semibold text-neutral-600 whitespace-nowrap cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteProductId(product.id)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 whitespace-nowrap cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Pack Size & Pricing Summary Strip (NO stock quantity) */}
                    <div className="pt-2.5 border-t border-[#EAE6DC] flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-neutral-600 mr-1">
                        Pack size:
                      </span>
                      {sortedSizes.map((size) => {
                        const pricing = product.prices[size];
                        if (!pricing) return null;
                        const isDef = product.defaultSize === size;
                        return (
                          <div
                            key={size}
                            className={`inline-flex items-center gap-2 px-3 py-1 rounded-lg border text-xs tabular-nums ${
                              isDef
                                ? 'bg-[#FBF9F4] border-[#3a6b35]/50'
                                : 'bg-[#FBF9F4] border-[#EAE5D9]'
                            }`}
                          >
                            <span className="font-bold text-[#1D3F1E]">{size}</span>
                            <span className="font-semibold text-[#1D3F1E]">
                              ₹{pricing.price}
                            </span>
                            {pricing.mrp > pricing.price && (
                              <span className="text-neutral-400 line-through">
                                ₹{pricing.mrp}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
