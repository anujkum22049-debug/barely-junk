import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  Check,
  Crop,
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
  type CompressedImageResult,
  formatReadableBytes,
  readFileAsDataUrl,
} from '../utils/imageUpload';
import { comparePackSizes, normalizePackSizeLabel } from '../../../shared/packSize.ts';
import { searchProductsByIdentity } from '../../../shared/productSearch.ts';
import { ProductImage } from './ProductImage';
import { ProductImageEditorModal } from './ProductImageEditorModal';
import { EASE_OUT_EXPO } from './MotionPrimitives';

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
  nutritionText: string;
  defaultSize: string;
  packRows: PackPriceRowDraft[];
}

const MAX_PRODUCT_IMAGES = 3;

function makeRowId(): string {
  return `row_${Math.random().toString(36).slice(2, 9)}`;
}

function formatNutritionRowsToText(rows: NutritionRow[]): string {
  return rows
    .filter((n) => n.label.trim() && n.per100g.trim())
    .map((n) => {
      const label = n.label.trim();
      const val = n.per100g.trim();
      return /^(per\s*100\s*g|note(?:\s*\d+)?)$/i.test(label)
        ? val
        : `${label}: ${val}`;
    })
    .join('\n');
}

function parseNutritionTextToRows(raw: string): NutritionRow[] {
  const parts = raw
    .split(/[\n,;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 20);

  const rows: NutritionRow[] = [];
  for (const part of parts) {
    const colonIdx = part.indexOf(':');
    if (colonIdx > 0) {
      const label = part.slice(0, colonIdx).trim().slice(0, 60);
      const per100g = part.slice(colonIdx + 1).trim().slice(0, 60);
      if (label && per100g) {
        rows.push({ label, per100g });
        continue;
      }
    }

    const eqOrDashMatch = part.match(/^(.+?)\s*(?:=|-|–)\s*(.+)$/);
    if (eqOrDashMatch) {
      const label = eqOrDashMatch[1].trim().slice(0, 60);
      const per100g = eqOrDashMatch[2].trim().slice(0, 60);
      if (label && per100g) {
        rows.push({ label, per100g });
        continue;
      }
    }

    const trailingNumMatch = part.match(
      /^(.*?)\s+([0-9]+(?:\.[0-9]+)?(?:\s*(?:kcal|cal|kj|g|mg|mcg|%))?)$/i
    );
    if (trailingNumMatch && trailingNumMatch[1].trim()) {
      rows.push({
        label: trailingNumMatch[1].trim().slice(0, 60),
        per100g: trailingNumMatch[2].trim().slice(0, 60),
      });
      continue;
    }

    rows.push({
      label: rows.length === 0 ? 'Note' : `Note ${rows.length + 1}`,
      per100g: part.slice(0, 60),
    });
  }

  return rows;
}

function parsePackSizeAndPriceInput(
  raw: string
): { packSize: string; price: string; mrp: string } | null {
  const cleaned = raw.replace(/₹/g, ' ').trim();
  if (!cleaned) return null;

  const tokens = cleaned
    .split(/[\s,/|-]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;

  const packSize = normalizePackSizeLabel(tokens[0]);
  if (!packSize) return null;

  const numericValues = tokens
    .slice(1)
    .map((t) => Number(t))
    .filter((n) => Number.isFinite(n) && n > 0);

  if (numericValues.length >= 2) {
    const selling = Math.round(numericValues[0]);
    const mrp = Math.max(selling, Math.round(numericValues[1]));
    return { packSize, price: String(selling), mrp: String(mrp) };
  }

  if (numericValues.length === 1) {
    const selling = Math.round(numericValues[0]);
    return { packSize, price: String(selling), mrp: String(selling) };
  }

  return { packSize, price: '', mrp: '' };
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
    ingredients: 'Natural roasted ingredients & spices.',
    image: '',
    gallery: [],
    isActive: true,
    isBestSeller: false,
    isNew: true,
    popularityScore: '85',
    dietary: ['Vegetarian'],
    nutrition: [],
    nutritionText: '',
    defaultSize: '50g',
    packRows: [
      { id: makeRowId(), packSize: '50g', price: '', mrp: '' },
      { id: makeRowId(), packSize: '100g', price: '', mrp: '' },
    ],
  };
}

function productToFormState(
  product: Product,
  rawMedia?: { image: string; gallery: string[] }
): ProductFormState {
  const rawImage = rawMedia?.image ?? product.image;
  const rawGallery = (rawMedia?.gallery ?? product.gallery ?? [])
    .filter((g) => g && g !== rawImage)
    .slice(0, MAX_PRODUCT_IMAGES - 1);

  const sizes = [...product.availableSizes].sort(comparePackSizes);
  const packRows: PackPriceRowDraft[] = (sizes.length > 0 ? sizes : ['50g']).map((size) => {
    const p =
      product.prices[size] ??
      product.prices[product.defaultSize] ?? { price: 99, mrp: 120 };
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
        : [],
    nutritionText: formatNutritionRowsToText(product.nutrition),
    defaultSize: product.defaultSize || packRows[0]?.packSize || '50g',
    packRows,
  };
}

function serializeProductFormSnapshot(state: ProductFormState): string {
  return JSON.stringify({
    name: state.name,
    shortName: state.shortName,
    category: state.category,
    subcategory: state.subcategory,
    shortDescription: state.shortDescription,
    fullDescription: state.fullDescription,
    ingredients: state.ingredients,
    image: state.image,
    gallery: state.gallery,
    isActive: state.isActive,
    isBestSeller: state.isBestSeller,
    isNew: state.isNew,
    popularityScore: state.popularityScore,
    dietary: state.dietary,
    nutritionText: state.nutritionText,
    defaultSize: state.defaultSize,
    packRows: state.packRows.map((r) => ({
      packSize: r.packSize,
      price: r.price,
      mrp: r.mrp,
    })),
  });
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

  // Add / Edit Product Form & Modal State
  const prefersReducedMotion = useReducedMotion();
  const [formMode, setFormMode] = useState<'closed' | 'create' | 'edit'>('closed');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [formState, setFormState] = useState<ProductFormState>(() =>
    createNewProductForm(categories)
  );
  const [savingForm, setSavingForm] = useState(false);
  const [formError, setFormError] = useState('');
  const [customSubcategoryMode, setCustomSubcategoryMode] = useState(false);
  const [newPackSizeInput, setNewPackSizeInput] = useState('');
  const [showDiscardPrompt, setShowDiscardPrompt] = useState(false);
  const initialEditSnapshotRef = useRef<string>('');
  const editModalRef = useRef<HTMLDivElement | null>(null);
  const lastEditTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setFormError('');
  }, [formState, newPackSizeInput]);

  const reportFormError = useCallback(
    (message: string) => {
      setFormError(message);
      showToast(message);
    },
    [showToast]
  );

  // Image upload & editor queue state (Max 3 images per product)
  const primaryFileInputRef = useRef<HTMLInputElement | null>(null);
  const galleryFileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingPrimary, setUploadingPrimary] = useState(false);
  const [uploadingGallery, setUploadingGallery] = useState(false);
  const [uploadStatsLabel, setUploadStatsLabel] = useState<string>('');
  const [imageEditorQueue, setImageEditorQueue] = useState<
    Array<{
      sourceUrl: string;
      originalBytes: number;
      slot: 'primary' | 'gallery-new' | 'gallery-edit';
      galleryIndex?: number;
      label: string;
    }>
  >([]);
  const [imageEditorTotalInBatch, setImageEditorTotalInBatch] = useState(0);
  const [imageEditorCompletedInBatch, setImageEditorCompletedInBatch] = useState(0);
  const activeEditorItem = imageEditorQueue[0] ?? null;
  const isImageEditorOpen = activeEditorItem !== null;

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

  const searchOutcome = useMemo(() => {
    const categoryFiltered =
      productCategoryFilter === 'All'
        ? products
        : products.filter((p) => p.category === productCategoryFilter);
    return searchProductsByIdentity(categoryFiltered, productSearch);
  }, [productCategoryFilter, productSearch, products]);

  const filteredProducts = useMemo(
    () => searchOutcome.matches.map((match) => match.item),
    [searchOutcome]
  );

  const totalUploadedImagesCount = useMemo(() => {
    const mainCount = formState.image.trim() ? 1 : 0;
    const extraCount = formState.gallery.filter(
      (g) => g.trim() && g.trim() !== formState.image.trim()
    ).length;
    return mainCount + extraCount;
  }, [formState.gallery, formState.image]);

  // -------------------------------------------------------------------------
  // Image Upload + Compression Handlers (Max 3 Images Per Product)
  // -------------------------------------------------------------------------

  const enqueueImageFilesForEditor = async (
    files: File[],
    mode: 'primary' | 'gallery'
  ) => {
    const validFiles: File[] = [];
    for (const file of files) {
      if (file.size === 0) {
        showToast('Selected image file is empty.');
        continue;
      }
      if (file.size > 20 * 1024 * 1024) {
        showToast(`"${file.name}" exceeds 20 MB. Please choose a smaller image.`);
        continue;
      }
      validFiles.push(file);
    }
    if (validFiles.length === 0) return;

    try {
      const items: Array<{
        sourceUrl: string;
        originalBytes: number;
        slot: 'primary' | 'gallery-new' | 'gallery-edit';
        label: string;
      }> = [];
      for (let idx = 0; idx < validFiles.length; idx += 1) {
        const file = validFiles[idx];
        const dataUrl = await readFileAsDataUrl(file);
        const slotNumber =
          mode === 'primary'
            ? 1
            : totalUploadedImagesCount + idx + 1;
        items.push({
          sourceUrl: dataUrl,
          originalBytes: file.size,
          slot: mode === 'primary' ? 'primary' : 'gallery-new',
          label: mode === 'primary' ? 'Main Product Image' : `Product Image ${Math.min(slotNumber, MAX_PRODUCT_IMAGES)}`,
        });
      }
      setImageEditorTotalInBatch(items.length);
      setImageEditorCompletedInBatch(0);
      setImageEditorQueue(items);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to read selected image file.');
    }
  };

  const handleUploadPrimaryImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await enqueueImageFilesForEditor([file], 'primary');
  };

  const handleUploadGalleryImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    const currentMain = formState.image.trim();
    const currentExtras = formState.gallery.filter((g) => g.trim() && g.trim() !== currentMain);
    const currentTotal = (currentMain ? 1 : 0) + currentExtras.length;
    const remainingSlots = MAX_PRODUCT_IMAGES - currentTotal;

    if (remainingSlots <= 0) {
      showToast(`Maximum ${MAX_PRODUCT_IMAGES} images allowed per product.`);
      return;
    }

    const filesToEdit = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      showToast(
        `You can add ${remainingSlots} more image(s). Opening the first ${remainingSlots} in the editor.`
      );
    }
    await enqueueImageFilesForEditor(filesToEdit, 'gallery');
  };

  const handleOpenEditorForExistingMain = () => {
    const raw = formState.image.trim();
    if (!raw) return;
    setImageEditorTotalInBatch(1);
    setImageEditorCompletedInBatch(0);
    setImageEditorQueue([
      {
        sourceUrl: resolveCatalogImage(raw, editingProduct?.id),
        originalBytes: 0,
        slot: 'primary',
        label: 'Main Product Image',
      },
    ]);
  };

  const handleOpenEditorForExistingGallery = (index: number) => {
    const raw = formState.gallery[index];
    if (!raw) return;
    setImageEditorTotalInBatch(1);
    setImageEditorCompletedInBatch(0);
    setImageEditorQueue([
      {
        sourceUrl: resolveCatalogImage(raw, editingProduct?.id),
        originalBytes: 0,
        slot: 'gallery-edit',
        galleryIndex: index,
        label: `Product Image ${index + 2}`,
      },
    ]);
  };

  const handleCancelActiveImageEdit = useCallback(() => {
    setImageEditorQueue((prev) => {
      const next = prev.slice(1);
      if (next.length === 0) {
        setImageEditorTotalInBatch(0);
        setImageEditorCompletedInBatch(0);
      } else {
        setImageEditorCompletedInBatch((c) => c + 1);
      }
      return next;
    });
  }, []);

  const handleApplyEditedImage = useCallback(
    async (compressed: CompressedImageResult) => {
      const current = imageEditorQueue[0];
      if (!current) return;

      const isPrimary = current.slot === 'primary';
      if (isPrimary) setUploadingPrimary(true);
      else setUploadingGallery(true);

      try {
        const uploaded = await uploadAdminMedia({
          mimeType: compressed.mimeType,
          dataBase64: compressed.dataBase64,
        });

        setFormState((prev) => {
          if (current.slot === 'primary') {
            return {
              ...prev,
              image: uploaded.url,
              gallery: prev.gallery
                .filter((g) => g !== uploaded.url)
                .slice(0, MAX_PRODUCT_IMAGES - 1),
            };
          }

          if (current.slot === 'gallery-edit' && typeof current.galleryIndex === 'number') {
            const nextGallery = [...prev.gallery];
            nextGallery[current.galleryIndex] = uploaded.url;
            return {
              ...prev,
              gallery: nextGallery
                .filter((g, idx, arr) => g && g !== prev.image.trim() && arr.indexOf(g) === idx)
                .slice(0, MAX_PRODUCT_IMAGES - 1),
            };
          }

          // gallery-new
          const prevMain = prev.image.trim();
          if (!prevMain) {
            return {
              ...prev,
              image: uploaded.url,
              gallery: prev.gallery
                .filter((g) => g && g !== uploaded.url)
                .slice(0, MAX_PRODUCT_IMAGES - 1),
            };
          }
          return {
            ...prev,
            gallery: Array.from(new Set([...prev.gallery, uploaded.url]))
              .filter((g) => g && g !== prevMain)
              .slice(0, MAX_PRODUCT_IMAGES - 1),
          };
        });

        setUploadStatsLabel(
          `Square 900×900 · ${formatReadableBytes(uploaded.sizeBytes)}${
            compressed.originalBytes > 0 && compressed.originalBytes !== 900 * 900
              ? ` (from ${formatReadableBytes(compressed.originalBytes)})`
              : ''
          }`
        );
        showToast(
          `${current.label} saved (${formatReadableBytes(uploaded.sizeBytes)})`
        );

        setImageEditorQueue((prev) => {
          const next = prev.slice(1);
          if (next.length === 0) {
            setImageEditorTotalInBatch(0);
            setImageEditorCompletedInBatch(0);
          } else {
            setImageEditorCompletedInBatch((c) => c + 1);
          }
          return next;
        });
      } finally {
        if (isPrimary) setUploadingPrimary(false);
        else setUploadingGallery(false);
      }
    },
    [imageEditorQueue, showToast]
  );

  const handleRemoveMainImage = () => {
    setFormState((prev) => {
      if (prev.gallery.length > 0) {
        const [nextMain, ...restGallery] = prev.gallery;
        return {
          ...prev,
          image: nextMain,
          gallery: restGallery,
        };
      }
      return {
        ...prev,
        image: '',
      };
    });
    setUploadStatsLabel('');
  };

  const handleRemoveGalleryImage = (index: number) => {
    setFormState((prev) => ({
      ...prev,
      gallery: prev.gallery.filter((_, i) => i !== index),
    }));
  };

  const handlePromoteGalleryImageToMain = (index: number) => {
    setFormState((prev) => {
      const target = prev.gallery[index];
      if (!target) return prev;
      const nextGallery = [
        ...(prev.image.trim() ? [prev.image.trim()] : []),
        ...prev.gallery.filter((_, i) => i !== index),
      ]
        .filter((g) => g && g !== target)
        .slice(0, MAX_PRODUCT_IMAGES - 1);
      return {
        ...prev,
        image: target,
        gallery: nextGallery,
      };
    });
  };

  // -------------------------------------------------------------------------
  // Pack Size & Pricing Builder Helpers (No Stock Fields!)
  // -------------------------------------------------------------------------

  const addPackSizeRow = (presetLabel?: string) => {
    const parsed = parsePackSizeAndPriceInput(presetLabel ?? newPackSizeInput);
    if (!parsed) {
      showToast('Enter a pack size like 200g, or include price (e.g. 200g 185 230).');
      return;
    }
    const exists = formState.packRows.some(
      (r) => r.packSize.trim().toLowerCase() === parsed.packSize.toLowerCase()
    );
    if (exists) {
      showToast(`Pack size "${parsed.packSize}" is already listed.`);
      return;
    }

    setFormState((prev) => ({
      ...prev,
      packRows: [
        ...prev.packRows,
        {
          id: makeRowId(),
          packSize: parsed.packSize,
          price: parsed.price,
          mrp: parsed.mrp,
        },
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

  const isEditModalOpen = formMode === 'edit' && editingProduct !== null;
  const isProductModalOpen = formMode === 'create' || isEditModalOpen;

  const isFormDirty = useMemo(() => {
    if (!isProductModalOpen) return false;
    return serializeProductFormSnapshot(formState) !== initialEditSnapshotRef.current;
  }, [formState, isProductModalOpen]);

  const openCreateForm = (triggerEl?: HTMLButtonElement | null) => {
    if (triggerEl) {
      lastEditTriggerRef.current = triggerEl;
    }
    const initial = createNewProductForm(categories);
    const matchingCat = categories.find(
      (c) => c.name.trim().toLowerCase() === initial.category.trim().toLowerCase()
    );
    initialEditSnapshotRef.current = serializeProductFormSnapshot(initial);
    setFormMode('create');
    setEditingProduct(null);
    setFormError('');
    setShowDiscardPrompt(false);
    setFormState(initial);
    setUploadStatsLabel('');
    setNewPackSizeInput('');
    setImageEditorQueue([]);
    setImageEditorTotalInBatch(0);
    setImageEditorCompletedInBatch(0);
    setCustomSubcategoryMode((matchingCat?.subcategories.length ?? 0) === 0);
  };

  const openEditForm = (product: Product, triggerEl?: HTMLButtonElement | null) => {
    if (triggerEl) {
      lastEditTriggerRef.current = triggerEl;
    }
    const initial = productToFormState(product, rawProductMedia[product.id]);
    const matchingCat = categories.find(
      (c) => c.name.trim().toLowerCase() === initial.category.trim().toLowerCase()
    );
    initialEditSnapshotRef.current = serializeProductFormSnapshot(initial);
    setFormMode('edit');
    setEditingProduct(product);
    setFormError('');
    setShowDiscardPrompt(false);
    setFormState(initial);
    setUploadStatsLabel('');
    setNewPackSizeInput('');
    setImageEditorQueue([]);
    setImageEditorTotalInBatch(0);
    setImageEditorCompletedInBatch(0);
    setCustomSubcategoryMode((matchingCat?.subcategories.length ?? 0) === 0);
  };

  const closeProductForm = useCallback(() => {
    setFormMode('closed');
    setEditingProduct(null);
    setFormError('');
    setShowDiscardPrompt(false);
    setImageEditorQueue([]);
    setImageEditorTotalInBatch(0);
    setImageEditorCompletedInBatch(0);
    const trigger = lastEditTriggerRef.current;
    lastEditTriggerRef.current = null;
    if (trigger && trigger.isConnected) {
      requestAnimationFrame(() => {
        trigger.focus({ preventScroll: true });
      });
    }
  }, []);

  const handleBackdropDismiss = useCallback(() => {
    if (savingForm || isImageEditorOpen) return;
    if (isFormDirty) {
      setShowDiscardPrompt(true);
      return;
    }
    closeProductForm();
  }, [closeProductForm, isFormDirty, isImageEditorOpen, savingForm]);

  // Body scroll lock (preserving exact background scroll position), initial focus, Escape dismissal, and Tab focus trap for Add/Edit Product Modal
  useEffect(() => {
    if (!isProductModalOpen) return;

    const savedScrollY = window.scrollY;
    const prevOverflow = document.body.style.overflow;
    const prevPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    const focusTimer = requestAnimationFrame(() => {
      const modalNode = editModalRef.current;
      if (!modalNode) return;
      const firstInput = modalNode.querySelector<HTMLElement>('#product-name-input');
      if (firstInput) {
        firstInput.focus({ preventScroll: true });
      } else {
        modalNode.focus({ preventScroll: true });
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImageEditorOpen) return;
      if (e.key === 'Escape') {
        if (savingForm) return;
        e.preventDefault();
        if (isFormDirty) {
          setShowDiscardPrompt(true);
        } else {
          closeProductForm();
        }
        return;
      }

      if (e.key === 'Tab') {
        const modalNode = editModalRef.current;
        if (!modalNode) return;
        const focusable = Array.from(
          modalNode.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);

        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || !modalNode.contains(active) || active === first) {
            e.preventDefault();
            last.focus({ preventScroll: true });
          }
        } else if (!active || !modalNode.contains(active) || active === last) {
          e.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPaddingRight;
      window.scrollTo({ top: savedScrollY, behavior: 'auto' });
    };
  }, [closeProductForm, isFormDirty, isImageEditorOpen, isProductModalOpen, savingForm]);

  const handleSaveProductForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const name = formState.name.trim();
    const shortName =
      formMode === 'edit' && editingProduct
        ? name !== editingProduct.name
          ? name
          : formState.shortName.trim() || name
        : name;
    const category = formState.category.trim();
    const subcategory = formState.subcategory.trim();
    const shortDescription = formState.shortDescription.trim();
    const fullDescription =
      formMode === 'edit' && editingProduct
        ? shortDescription !== editingProduct.shortDescription
          ? shortDescription
          : formState.fullDescription.trim() || shortDescription
        : shortDescription;
    const ingredients =
      formState.ingredients.trim() || 'Natural roasted ingredients & spices.';

    if (name.length < 2) {
      reportFormError('Enter a product name (at least 2 characters).');
      return;
    }
    if (category.length < 2) {
      reportFormError('Select a category.');
      return;
    }
    if (!subcategory) {
      reportFormError('Select or enter a subcategory.');
      return;
    }
    if (shortDescription.length < 5) {
      reportFormError('Enter a short description (at least 5 characters).');
      return;
    }

    const parsedNutrition = parseNutritionTextToRows(formState.nutritionText);
    if (parsedNutrition.length === 0) {
      reportFormError('Enter nutrition info (e.g. Energy: 410 kcal, Protein: 9.5 g).');
      return;
    }

    const candidatePackRows = [...formState.packRows];
    const pendingPackInput = newPackSizeInput.trim();
    let shouldClearPendingPackInput = false;
    if (pendingPackInput) {
      const parsedPending = parsePackSizeAndPriceInput(pendingPackInput);
      if (!parsedPending) {
        reportFormError(
          'Enter a valid pack size and price (e.g. 200g 185 230), or clear the Size & Prices box.'
        );
        return;
      }
      if (!parsedPending.price) {
        reportFormError(
          `Click "Add Pack size" or include a selling price for "${parsedPending.packSize}" (e.g. ${parsedPending.packSize} 150 180).`
        );
        return;
      }
      const alreadyListed = candidatePackRows.some(
        (r) =>
          normalizePackSizeLabel(r.packSize).toLowerCase() ===
          parsedPending.packSize.toLowerCase()
      );
      if (alreadyListed) {
        reportFormError(`Pack size "${parsedPending.packSize}" is already listed.`);
        return;
      }
      candidatePackRows.push({
        id: makeRowId(),
        packSize: parsedPending.packSize,
        price: parsedPending.price,
        mrp: parsedPending.mrp,
      });
      shouldClearPendingPackInput = true;
    }

    const seenPackSizes = new Set<string>();
    const validatedRows: { packSize: string; price: number; mrp: number }[] = [];

    for (const row of candidatePackRows) {
      const size = normalizePackSizeLabel(row.packSize);
      if (!size) {
        reportFormError('Every pack size row must have a size label (e.g. 50g).');
        return;
      }
      if (seenPackSizes.has(size.toLowerCase())) {
        reportFormError(`Duplicate pack size "${size}" found.`);
        return;
      }
      seenPackSizes.add(size.toLowerCase());

      const price = Number(row.price);
      const mrpRaw = row.mrp.trim() ? Number(row.mrp) : price;
      if (!Number.isFinite(price) || price <= 0) {
        reportFormError(`Enter a valid Selling Price for ${size}.`);
        return;
      }
      if (!Number.isFinite(mrpRaw) || mrpRaw <= 0) {
        reportFormError(`Enter a valid MRP for ${size}.`);
        return;
      }
      validatedRows.push({
        packSize: size,
        price,
        mrp: Math.max(price, mrpRaw),
      });
    }

    if (validatedRows.length === 0) {
      reportFormError('Add at least one pack size with selling price and MRP.');
      return;
    }

    const sortedRows = [...validatedRows].sort((a, b) =>
      comparePackSizes(a.packSize, b.packSize)
    );
    const normalizedFormDefault = normalizePackSizeLabel(formState.defaultSize).toLowerCase();
    const resolvedDefaultSize =
      sortedRows.find((r) => r.packSize.toLowerCase() === normalizedFormDefault)?.packSize ??
      sortedRows[0].packSize;

    const imageKey = formState.image.trim() || 'brand-makhana-bowl';
    const galleryKeys = [
      imageKey,
      ...formState.gallery.filter((g) => g && g !== imageKey),
    ].slice(0, MAX_PRODUCT_IMAGES);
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
          subcategory,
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
          nutrition: parsedNutrition,
          variants: variantsPayload,
        });

        const rawCreated = res.product;
        onRawMediaUpdate(rawCreated.id, rawCreated.image, rawCreated.gallery);
        onProductsChange((prev) => [hydrateBackendProduct(rawCreated), ...prev]);
        showToast(`Added product "${rawCreated.name}"`);
      } else if (formMode === 'edit' && editingProduct) {
        const pricesPatch: Record<PackSize, { price: number; mrp: number }> = {};
        const nextSizeSetLower = new Set(sortedRows.map((r) => r.packSize.toLowerCase()));
        for (const r of sortedRows) {
          pricesPatch[r.packSize] = { price: r.price, mrp: r.mrp };
        }
        const existingAllSizes = Array.from(
          new Set([
            ...editingProduct.availableSizes,
            ...Object.keys(editingProduct.prices).filter(
              (s) => editingProduct.variantAvailability?.[s] !== false
            ),
          ])
        );
        const removePackSizes = existingAllSizes.filter(
          (oldSize) => !nextSizeSetLower.has(normalizePackSizeLabel(oldSize).toLowerCase())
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
          nutrition: parsedNutrition,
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

      if (shouldClearPendingPackInput) {
        setNewPackSizeInput('');
      }
      closeProductForm();
      onCatalogMutated();
    } catch (err) {
      reportFormError(err instanceof Error ? err.message : 'Unable to save product.');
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
          err instanceof Error ? err.message : 'Unable to delete product.'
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
            <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] text-center sm:text-left">
              Product &amp; Categories
            </h2>

            {/* Two-row Header Bar matching Sketch 1 */}
            <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-3">
              {/* Row 1: Category & Subcategory count on left + Action Buttons on right */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  <span>
                    Category{' '}
                    <span className="font-bold text-[#3a6b35] dark:text-[#8FE09F]">{categories.length}</span>
                  </span>
                  <span className="text-neutral-300 dark:text-[#666F79]" aria-hidden="true">
                    ·
                  </span>
                  <span>
                    Subcategory{' '}
                    <span className="font-bold text-[#3a6b35] dark:text-[#8FE09F]">{totalSubcategoriesCount}</span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSubView('categories')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-[#1D3F1E] dark:text-[#F4F6F4] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Category &amp; Subcategory</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => openCreateForm(e.currentTarget)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Product</span>
                  </button>
                </div>
              </div>

              {/* Row 2: Quantity count on left + All Categories & Search product on right */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#EAE6DC] dark:border-[#353A41]">
                <div className="text-xs sm:text-sm font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  Quantity{' '}
                  <span className="font-bold text-[#3a6b35] dark:text-[#8FE09F]">
                    {filteredProducts.length}
                    {filteredProducts.length !== products.length ? ` of ${products.length}` : ''}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <select
                    aria-label="Filter products by category"
                    value={productCategoryFilter}
                    onChange={(e) => setProductCategoryFilter(e.target.value)}
                    className="px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl text-[#1D3F1E] dark:text-[#F4F6F4] font-medium focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                  >
                    <option value="All">All Categories</option>
                    {availableCategoryNames.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>

                  <div className="relative flex-1 sm:w-72">
                    <Search className="w-3.5 h-3.5 text-neutral-400 dark:text-[#7E8791] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      role="searchbox"
                      aria-label="Search product by name, flavor, or category"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && productSearch) {
                          e.preventDefault();
                          setProductSearch('');
                        }
                      }}
                      placeholder="Search name, flavor, category..."
                      className="w-full pl-8 pr-8 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl text-[#1D3F1E] dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#7E8791] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                    />
                    {productSearch && (
                      <button
                        type="button"
                        onClick={() => setProductSearch('')}
                        aria-label="Clear product search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-neutral-400 dark:text-[#7E8791] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] hover:bg-[#EAE5D9]/60 dark:hover:bg-[#353A41]/70 cursor-pointer transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {searchOutcome.hasFuzzyOnlyResults && productSearch.trim() && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 text-xs text-neutral-600 dark:text-[#B8C0C8]">
                  <span>
                    Showing closest matches for{' '}
                    <strong className="text-[#1D3F1E] dark:text-[#F4F6F4]">“{productSearch.trim()}”</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setProductSearch('')}
                    className="font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:underline cursor-pointer"
                  >
                    Clear search
                  </button>
                </div>
              )}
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-white dark:bg-[#262A2F] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Products</span>
              </button>
              <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Add Categories &amp; Subcategory
              </h2>
            </div>
          </div>

          {/* Top Form Card: Category name * + Subcategory */}
          <form
            onSubmit={(e) => void handleCreateCategoryOrSubcategory(e)}
            className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-5">
                <label
                  htmlFor="admin-category-name-input"
                  className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] mb-1"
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
                  className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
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
                  className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] mb-1"
                >
                  Subcategory
                </label>
                <input
                  id="admin-subcategory-name-input"
                  type="text"
                  value={newCategorySubs}
                  onChange={(e) => setNewCategorySubs(e.target.value)}
                  placeholder="e.g. Peri Peri, Cream & Onion"
                  className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                />
              </div>

              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={creatingCategory}
                  className="w-full py-2 px-4 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  {creatingCategory ? 'Saving...' : 'Add'}
                </button>
              </div>
            </div>
            <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
              Enter a new category name, or choose an existing category above and enter a subcategory name to add under it.
            </p>
          </form>

          {/* List of Category & Subcategory */}
          <div className="space-y-3">
            <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] px-1">
              List of category &amp; subcategory
            </h3>

            {categories.length === 0 ? (
              <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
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
                      className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3"
                    >
                      {/* Category Header Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#EAE6DC] dark:border-[#353A41]">
                        {isEditingCat ? (
                          <div className="flex items-center gap-2 flex-1">
                            <input
                              type="text"
                              value={editCategoryName}
                              onChange={(e) => setEditCategoryName(e.target.value)}
                              className="flex-1 max-w-sm px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#3a6b35] dark:border-[#6DD184] rounded-lg focus:outline-none"
                              autoFocus
                            />
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRenameCategory(cat)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#3a6b35] dark:bg-[#38A169] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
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
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-neutral-100 dark:bg-[#2B3036] text-neutral-700 dark:text-[#D5DCE2] text-xs font-semibold cursor-pointer"
                              aria-label="Cancel rename"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Cancel</span>
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-baseline gap-2">
                            <h4 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                              {cat.name}
                            </h4>
                            <span className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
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
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap cursor-pointer"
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
                                  className="px-2.5 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8] cursor-pointer"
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
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/80 text-xs font-semibold text-red-700 dark:text-red-300 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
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
                        <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">(Subcategory)</p>

                        {cat.subcategories.length === 0 ? (
                          <p className="text-xs text-neutral-400 dark:text-[#7E8791] italic">
                            No subcategories added yet.
                          </p>
                        ) : (
                          <div className="divide-y divide-[#EAE6DC]/70 dark:divide-[#353A41]/70">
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
                                        className="flex-1 max-w-xs px-2.5 py-1 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#3a6b35] dark:border-[#6DD184] rounded-lg focus:outline-none"
                                        autoFocus
                                      />
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleRenameSubcategory(cat.id, sub)}
                                        className="px-2.5 py-1 rounded-lg bg-[#3a6b35] dark:bg-[#38A169] text-white text-xs font-semibold cursor-pointer"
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
                                        className="px-2.5 py-1 rounded-lg bg-neutral-100 dark:bg-[#2B3036] text-neutral-700 dark:text-[#D5DCE2] text-xs font-semibold cursor-pointer"
                                        aria-label="Cancel subcategory edit"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      <span className="text-sm font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">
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
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap cursor-pointer"
                                          aria-label={`Edit ${sub}`}
                                        >
                                          <Edit3 className="w-3 h-3" />
                                          <span>Edit</span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleDeleteSubcategory(cat.id, sub)}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/80 text-xs font-semibold text-red-700 dark:text-red-300 whitespace-nowrap cursor-pointer"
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
      {/* ADD NEW PRODUCT FORM & PRODUCT LIST                                 */}
      {/* =================================================================== */}
      {subView === 'products' && (() => {
        const renderProductFormFields = () => (
          <>
            {/* Hidden file inputs (accepts all image formats, compressed automatically) */}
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

            {/* Section 1: Product Media (1:1 Storefront Cards + Built-In Image Editor) */}
            <section className="space-y-3.5 pb-4 border-b border-[#EAE6DC] dark:border-[#353A41]">
              <div className="flex flex-wrap items-center gap-4">
                {/* Main Product Image Square */}
                <div className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-2xl bg-white dark:bg-[#262A2F] border border-neutral-200 dark:border-[#353A41] shrink-0 flex flex-col items-center justify-center text-center overflow-hidden">
                  {formState.image.trim() ? (
                    <>
                      <ProductImage
                        src={resolveCatalogImage(formState.image, editingProduct?.id)}
                        alt={formState.name || 'Main product image'}
                        className="w-full h-full object-contain object-center"
                      />
                      <button
                        type="button"
                        onClick={handleRemoveMainImage}
                        className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                        aria-label="Remove main product image"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={handleOpenEditorForExistingMain}
                        className="absolute bottom-1.5 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/95 dark:bg-[#262A2F]/95 hover:bg-white dark:hover:bg-[#31363D] border border-[#D8E3CA] dark:border-[#3A5A46] text-[10px] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] shadow-xs whitespace-nowrap cursor-pointer"
                        aria-label="Edit main product image"
                      >
                        <Crop className="w-3 h-3 text-[#3a6b35] dark:text-[#8FE09F]" />
                        <span>Edit</span>
                      </button>
                    </>
                  ) : (
                    <div className="space-y-1 px-1">
                      <ImagePlus className="w-5 h-5 text-[#3a6b35]/60 dark:text-[#8FE09F]/70 mx-auto" />
                      <p className="text-[11px] font-medium text-neutral-600 dark:text-[#B8C0C8] leading-tight">
                        Main image
                      </p>
                    </div>
                  )}
                </div>

                {/* Upload Image / File Button + Limit Info */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={uploadingPrimary}
                      onClick={() => primaryFileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/40 dark:focus-visible:ring-[#6DD184]/40"
                    >
                      {uploadingPrimary ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {uploadingPrimary
                          ? 'Saving...'
                          : formState.image.trim()
                            ? 'Replace & edit image'
                            : 'Upload & edit image'}
                      </span>
                    </button>

                    <span className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
                      {totalUploadedImagesCount} / {MAX_PRODUCT_IMAGES} images
                    </span>
                  </div>

                  <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] max-w-md">
                    Opens the 1:1 image editor automatically to crop, zoom, rotate, and preview on
                    the storefront card. Max {MAX_PRODUCT_IMAGES} images per product.
                  </p>

                  {uploadStatsLabel && (
                    <p className="text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F] tabular-nums">
                      {uploadStatsLabel}
                    </p>
                  )}
                </div>
              </div>

              {/* + Add more image row & extra thumbnails */}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={
                    uploadingGallery || totalUploadedImagesCount >= MAX_PRODUCT_IMAGES
                  }
                  onClick={() => galleryFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/35 dark:focus-visible:ring-[#6DD184]/35"
                >
                  {uploadingGallery ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {totalUploadedImagesCount >= MAX_PRODUCT_IMAGES
                      ? `Max ${MAX_PRODUCT_IMAGES} images added`
                      : uploadingGallery
                        ? 'Saving...'
                        : 'Add more image'}
                  </span>
                </button>

                {formState.gallery.map((gImg, idx) => (
                  <div
                    key={`${gImg}-${idx}`}
                    className="relative flex items-center gap-2 pr-2 pl-1.5 py-1.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41]"
                  >
                    <div className="w-11 h-11 rounded-lg bg-white dark:bg-[#262A2F] border border-neutral-200 dark:border-[#353A41] shrink-0 overflow-hidden">
                      <ProductImage
                        src={resolveCatalogImage(gImg, editingProduct?.id)}
                        alt={`Product photo ${idx + 2}`}
                        className="w-full h-full object-contain object-center"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenEditorForExistingGallery(idx)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] hover:text-[#3a6b35] dark:hover:text-[#8FE09F] whitespace-nowrap cursor-pointer"
                        aria-label={`Edit product photo ${idx + 2}`}
                      >
                        <Crop className="w-3 h-3 text-[#3a6b35] dark:text-[#8FE09F]" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePromoteGalleryImageToMain(idx)}
                        className="text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Set main
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveGalleryImage(idx)}
                      className="w-5 h-5 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center cursor-pointer"
                      aria-label={`Remove additional image ${idx + 1}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* Section 2: Product Identity & Status */}
            <section className="space-y-3.5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                <div>
                  <label
                    htmlFor="product-name-input"
                    className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] mb-1.5"
                  >
                    Product name *
                  </label>
                  <input
                    id="product-name-input"
                    type="text"
                    required
                    value={formState.name}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, name: e.target.value }))
                    }
                    placeholder="e.g. Makhana – Peri Peri"
                    className="w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] focus-visible:ring-2 focus-visible:ring-[#3a6b35]/20 dark:focus-visible:ring-[#6DD184]/25"
                  />
                </div>

                <div>
                  <label
                    htmlFor="product-category-select"
                    className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] mb-1.5"
                  >
                    Category *
                  </label>
                  <select
                    id="product-category-select"
                    required
                    value={formState.category}
                    onChange={(e) => {
                      const nextCatName = e.target.value;
                      const matchCat = categories.find(
                        (c) =>
                          c.name.trim().toLowerCase() === nextCatName.trim().toLowerCase()
                      );
                      setFormState((p) => ({
                        ...p,
                        category: nextCatName,
                        subcategory: '',
                      }));
                      setCustomSubcategoryMode((matchCat?.subcategories.length ?? 0) === 0);
                    }}
                    className="w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] focus-visible:ring-2 focus-visible:ring-[#3a6b35]/20 dark:focus-visible:ring-[#6DD184]/25"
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
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="product-subcategory-field"
                      className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]"
                    >
                      Subcategory *
                    </label>
                    {customSubcategoryMode &&
                      subcategoriesForSelectedCategory.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setCustomSubcategoryMode(false)}
                          className="text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:underline cursor-pointer"
                        >
                          Choose from list
                        </button>
                      )}
                  </div>

                  {!customSubcategoryMode && subcategoriesForSelectedCategory.length > 0 ? (
                    <select
                      id="product-subcategory-field"
                      required
                      value={formState.subcategory}
                      onChange={(e) => {
                        if (e.target.value === '__custom__') {
                          setCustomSubcategoryMode(true);
                          setFormState((p) => ({ ...p, subcategory: '' }));
                        } else {
                          setFormState((p) => ({ ...p, subcategory: e.target.value }));
                        }
                      }}
                      className="w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] focus-visible:ring-2 focus-visible:ring-[#3a6b35]/20 dark:focus-visible:ring-[#6DD184]/25"
                    >
                      <option value="">Select subcategory</option>
                      {subcategoriesForSelectedCategory.map((sub) => (
                        <option key={sub} value={sub}>
                          {sub}
                        </option>
                      ))}
                      <option value="__custom__">+ Type new subcategory...</option>
                    </select>
                  ) : (
                    <input
                      id="product-subcategory-field"
                      type="text"
                      required
                      value={formState.subcategory}
                      onChange={(e) =>
                        setFormState((p) => ({ ...p, subcategory: e.target.value }))
                      }
                      placeholder="e.g. Peri Peri, Cream & Onion"
                      className="w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] focus-visible:ring-2 focus-visible:ring-[#3a6b35]/20 dark:focus-visible:ring-[#6DD184]/25"
                    />
                  )}
                </div>
              </div>

              {/* Short Description * + Product Status */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 items-start">
                <div className="md:col-span-2">
                  <label
                    htmlFor="product-short-desc-input"
                    className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] mb-1.5"
                  >
                    Short Description *
                  </label>
                  <input
                    id="product-short-desc-input"
                    type="text"
                    required
                    value={formState.shortDescription}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, shortDescription: e.target.value }))
                    }
                    placeholder="Crisp roasted lotus seeds tossed in bold peri peri spice."
                    className="w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] focus-visible:ring-2 focus-visible:ring-[#3a6b35]/20 dark:focus-visible:ring-[#6DD184]/25"
                  />
                </div>

                <div>
                  <label
                    htmlFor="product-status-select"
                    className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] mb-1.5"
                  >
                    Product Status
                  </label>
                  <select
                    id="product-status-select"
                    value={formState.isActive ? 'active' : 'inactive'}
                    onChange={(e) =>
                      setFormState((p) => ({ ...p, isActive: e.target.value === 'active' }))
                    }
                    className="w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] focus-visible:ring-2 focus-visible:ring-[#3a6b35]/20 dark:focus-visible:ring-[#6DD184]/25"
                  >
                    <option value="active">Active (Visible on Storefront)</option>
                    <option value="inactive">Inactive (Hidden from Storefront)</option>
                  </select>
                </div>
              </div>
            </section>

            {/* Section 3: Nutrition info * */}
            <section>
              <label
                htmlFor="product-nutrition-input"
                className="block text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] mb-1.5"
              >
                Nutrition info *
              </label>
              <textarea
                id="product-nutrition-input"
                rows={4}
                required
                value={formState.nutritionText}
                onChange={(e) =>
                  setFormState((p) => ({ ...p, nutritionText: e.target.value }))
                }
                placeholder={`Energy: 410 kcal\nProtein: 9.5 g\nTotal Fat: 11 g\nCarbohydrates: 68 g`}
                className="w-full px-3 py-2.5 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184] focus-visible:ring-2 focus-visible:ring-[#3a6b35]/20 dark:focus-visible:ring-[#6DD184]/25 resize-y leading-relaxed"
              />
              <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] mt-1">
                Enter each nutritional value on a new line (press Enter for the next line) or separate with commas.
              </p>
            </section>

            {/* Section 4: Pack Size & Price * */}
            <section className="rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-3">
              <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Pack size &amp; Price *
              </p>

              <div className="space-y-2">
                {formState.packRows.map((row) => {
                  const isDefault =
                    formState.defaultSize === row.packSize ||
                    (normalizePackSizeLabel(formState.defaultSize) !== '' &&
                      normalizePackSizeLabel(formState.defaultSize).toLowerCase() ===
                        normalizePackSizeLabel(row.packSize).toLowerCase());
                  return (
                    <div
                      key={row.id}
                      className="grid grid-cols-12 gap-2 items-center bg-white dark:bg-[#262A2F] rounded-xl border border-[#EAE5D9] dark:border-[#353A41] p-2.5"
                    >
                      <div className="col-span-4 sm:col-span-3">
                        <input
                          type="text"
                          required
                          aria-label="Pack size"
                          value={row.packSize}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            setFormState((prev) => ({
                              ...prev,
                              defaultSize:
                                prev.defaultSize.trim().toLowerCase() ===
                                row.packSize.trim().toLowerCase()
                                  ? nextVal
                                  : prev.defaultSize,
                              packRows: prev.packRows.map((r) =>
                                r.id === row.id ? { ...r, packSize: nextVal } : r
                              ),
                            }));
                          }}
                          placeholder="50g"
                          className="w-full min-h-[38px] px-2.5 py-1.5 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                        />
                      </div>

                      <div className="col-span-4 sm:col-span-3">
                        <input
                          type="number"
                          min="1"
                          step="1"
                          required
                          aria-label={`Selling Price for ${row.packSize || 'pack'}`}
                          value={row.price}
                          onChange={(e) =>
                            setFormState((prev) => ({
                              ...prev,
                              packRows: prev.packRows.map((r) =>
                                r.id === row.id ? { ...r, price: e.target.value } : r
                              ),
                            }))
                          }
                          placeholder="Selling Price"
                          className="w-full min-h-[38px] px-2.5 py-1.5 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                        />
                      </div>

                      <div className="col-span-4 sm:col-span-3">
                        <input
                          type="number"
                          min="1"
                          step="1"
                          aria-label={`MRP for ${row.packSize || 'pack'}`}
                          value={row.mrp}
                          onChange={(e) =>
                            setFormState((prev) => ({
                              ...prev,
                              packRows: prev.packRows.map((r) =>
                                r.id === row.id ? { ...r, mrp: e.target.value } : r
                              ),
                            }))
                          }
                          placeholder="MRP"
                          className="w-full min-h-[38px] px-2.5 py-1.5 text-xs sm:text-sm bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums text-neutral-700 dark:text-[#D5DCE2] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                        />
                      </div>

                      <div className="col-span-12 sm:col-span-3 flex items-center justify-between sm:justify-end gap-3 pt-1 sm:pt-0">
                        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer whitespace-nowrap min-h-[36px]">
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
                          className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/80 text-xs font-semibold text-red-700 dark:text-red-300 whitespace-nowrap cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add Size & Prices row */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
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
                  placeholder="Size & Prices (e.g. 200g or 200g 185 230)"
                  className="flex-1 min-w-[200px] sm:max-w-xs min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                />
                <button
                  type="button"
                  onClick={() => addPackSizeRow()}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-white dark:bg-[#262A2F] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-[#1D3F1E] dark:text-[#F4F6F4] text-xs font-semibold whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Pack size</span>
                </button>
              </div>
            </section>
          </>
        );

        const previewDefaultRow =
          formState.packRows.find(
            (r) =>
              normalizePackSizeLabel(r.packSize).toLowerCase() ===
              normalizePackSizeLabel(formState.defaultSize).toLowerCase()
          ) ?? formState.packRows[0];

        const productModalNode =
          typeof document !== 'undefined'
            ? createPortal(
                <AnimatePresence>
                  {isProductModalOpen && (
                    <div
                      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
                      role="presentation"
                    >
                      {/* Semi-transparent Dimmed Backdrop keeping catalog visible behind */}
                      <motion.div
                        aria-hidden="true"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: prefersReducedMotion ? 0 : 0.2 }}
                        onClick={handleBackdropDismiss}
                        className="fixed inset-0 bg-black/50 backdrop-blur-[4px]"
                      />

                      {/* Centered Add / Edit Product Modal */}
                      <motion.div
                        ref={editModalRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="product-modal-title"
                        tabIndex={-1}
                        initial={
                          prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }
                        }
                        animate={
                          prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }
                        }
                        exit={
                          prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }
                        }
                        transition={{
                          duration: prefersReducedMotion ? 0.08 : 0.22,
                          ease: EASE_OUT_EXPO,
                        }}
                        className="relative z-10 w-full max-w-3xl max-h-[90dvh] bg-white dark:bg-[#262A2F] rounded-2xl border border-[#D8E3CA] dark:border-[#3A5A46] shadow-2xl flex flex-col overflow-hidden focus:outline-none"
                      >
                        <form
                          id={
                            formMode === 'create'
                              ? 'create-product-modal-form'
                              : 'edit-product-modal-form'
                          }
                          noValidate
                          onSubmit={(e) => void handleSaveProductForm(e)}
                          className="flex flex-col flex-1 min-h-0"
                        >
                          {/* Fixed Modal Header */}
                          <header className="shrink-0 flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-[#EAE6DC] dark:border-[#353A41] bg-white dark:bg-[#262A2F]">
                            <div className="min-w-0 space-y-0.5">
                              <h3
                                id="product-modal-title"
                                className="font-display text-lg sm:text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4] leading-snug break-words"
                              >
                                {formMode === 'create'
                                  ? 'Add New Product'
                                  : `Edit Product – ${editingProduct?.name ?? ''}`}
                              </h3>
                              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
                                {formMode === 'create'
                                  ? 'Create a new catalog item, frame square product images, and set pack pricing.'
                                  : `${editingProduct?.category ?? ''}${
                                      editingProduct?.subcategory
                                        ? ` · ${editingProduct.subcategory}`
                                        : ''
                                    } · Update product details, nutrition, and pack pricing`}
                              </p>
                            </div>

                            <button
                              type="button"
                              onClick={handleBackdropDismiss}
                              aria-label={
                                formMode === 'create'
                                  ? 'Close add product modal'
                                  : 'Close edit product modal'
                              }
                              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] min-w-[40px] px-3 py-2 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/40 dark:focus-visible:ring-[#6DD184]/40"
                            >
                              <span className="hidden sm:inline">Close</span>
                              <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </header>

                          {/* Scrollable Modal Body */}
                          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5 space-y-5">
                            {renderProductFormFields()}
                          </div>

                          {/* Sticky Modal Footer */}
                          <footer className="shrink-0 border-t border-[#EAE6DC] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] px-5 sm:px-6 py-3.5 space-y-2.5">
                            {formError && (
                              <p
                                role="alert"
                                className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 px-3.5 py-2 text-xs font-semibold text-red-700 dark:text-red-300"
                              >
                                {formError}
                              </p>
                            )}

                            {showDiscardPrompt && (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/45 px-3.5 py-2 text-xs text-amber-950 dark:text-amber-200">
                                <span className="font-semibold">
                                  You have unsaved changes. Discard them?
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setShowDiscardPrompt(false)}
                                    className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700/70 bg-white dark:bg-[#262A2F] hover:bg-amber-100/60 dark:hover:bg-amber-950/70 font-semibold text-amber-950 dark:text-amber-200 cursor-pointer"
                                  >
                                    Keep Editing
                                  </button>
                                  <button
                                    type="button"
                                    onClick={closeProductForm}
                                    className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer"
                                  >
                                    Discard Changes
                                  </button>
                                </div>
                              </div>
                            )}

                            <div className="flex items-center justify-end gap-2.5">
                              <button
                                type="button"
                                disabled={savingForm}
                                onClick={handleBackdropDismiss}
                                className="min-h-[40px] px-4 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-white dark:bg-[#262A2F] hover:border-neutral-400 dark:hover:border-[#59616C] text-xs sm:text-sm font-semibold text-neutral-700 dark:text-[#D5DCE2] whitespace-nowrap cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400/40"
                              >
                                Cancel
                              </button>
                              <button
                                type="submit"
                                disabled={savingForm || uploadingPrimary || uploadingGallery}
                                className="min-h-[40px] px-5 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs sm:text-sm font-semibold whitespace-nowrap cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/40 dark:focus-visible:ring-[#6DD184]/40"
                              >
                                {formMode === 'create'
                                  ? savingForm
                                    ? 'Creating Product...'
                                    : 'Create Product'
                                  : savingForm
                                    ? 'Saving Changes...'
                                    : 'Save Changes'}
                              </button>
                            </div>
                          </footer>
                        </form>
                      </motion.div>
                    </div>
                  )}
                </AnimatePresence>,
                document.body
              )
            : null;

        return (
          <div className="space-y-4">
            {productModalNode}

            <ProductImageEditorModal
              open={isImageEditorOpen}
              sourceUrl={activeEditorItem?.sourceUrl ?? null}
              originalBytes={activeEditorItem?.originalBytes ?? 0}
              slotLabel={activeEditorItem?.label ?? 'Product Image'}
              queueBadge={
                imageEditorTotalInBatch > 1
                  ? `Image ${imageEditorCompletedInBatch + 1} of ${imageEditorTotalInBatch}`
                  : undefined
              }
              previewMeta={{
                name: formState.name,
                category: formState.category,
                packSizeLabel: previewDefaultRow?.packSize,
                price: previewDefaultRow ? Number(previewDefaultRow.price) : undefined,
                mrp: previewDefaultRow ? Number(previewDefaultRow.mrp) : undefined,
              }}
              onCancel={handleCancelActiveImageEdit}
              onApply={handleApplyEditedImage}
            />

          {/* Product Catalog Cards (Purely Catalog & Pricing — NO Stock Numbers!) */}
          {filteredProducts.length === 0 ? (
            <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center space-y-3">
              <p className="text-sm font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {productSearch.trim()
                  ? `No products match “${productSearch.trim()}”`
                  : 'No products match the current filter.'}
              </p>
              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
                Try searching by snack name, flavor, category, or pack size, or reset your filters.
              </p>
              {(productSearch.trim() || productCategoryFilter !== 'All') && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {productSearch.trim() && (
                    <button
                      type="button"
                      onClick={() => setProductSearch('')}
                      className="px-3.5 py-1.5 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold cursor-pointer"
                    >
                      Clear Search
                    </button>
                  )}
                  {productCategoryFilter !== 'All' && (
                    <button
                      type="button"
                      onClick={() => setProductCategoryFilter('All')}
                      className="px-3.5 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer"
                    >
                      Show All Categories
                    </button>
                  )}
                </div>
              )}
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
                    className={`bg-white dark:bg-[#262A2F] rounded-2xl border p-4 sm:p-5 space-y-3 ${
                      isActive ? 'border-[#EAE5D9] dark:border-[#353A41]' : 'border-neutral-200 dark:border-[#353A41] bg-neutral-50/70'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        <div className="w-16 h-16 aspect-square rounded-xl bg-white dark:bg-[#262A2F] shrink-0 flex items-center justify-center overflow-hidden">
                          <ProductImage
                            src={product.image}
                            alt={product.name}
                            className="w-full h-full object-contain object-center"
                          />
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                              {product.name}
                            </h3>
                            <span className="text-xs text-[#3a6b35] dark:text-[#8FE09F] font-medium">
                              {product.category}
                              {product.subcategory ? ` · ${product.subcategory}` : ''}
                              {!isActive ? ' · Inactive' : ''}
                            </span>
                          </div>

                          <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] line-clamp-2 max-w-2xl">
                            {product.shortDescription}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={(e) => openEditForm(product, e.currentTarget)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap cursor-pointer"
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
                              className="px-2.5 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8] whitespace-nowrap cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteProductId(product.id)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/80 text-xs font-semibold text-red-700 dark:text-red-300 whitespace-nowrap cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Pack Size & Pricing Summary Strip (NO stock quantity) */}
                    <div className="pt-2.5 border-t border-[#EAE6DC] dark:border-[#353A41] flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8] mr-1">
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
                                ? 'bg-[#FBF9F4] dark:bg-[#212529] border-[#3a6b35]/50 dark:border-[#6DD184]/50'
                                : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41]'
                            }`}
                          >
                            <span className="font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">{size}</span>
                            <span className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                              ₹{pricing.price}
                            </span>
                            {pricing.mrp > pricing.price && (
                              <span className="text-neutral-400 dark:text-[#7E8791] line-through">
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
        );
      })()}
    </div>
  );
};
