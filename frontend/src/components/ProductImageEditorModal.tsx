import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Grid3x3,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCcw,
  RotateCw,
  ShoppingCart,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { EASE_OUT_EXPO } from './MotionPrimitives';
import {
  compressCanvasForUpload,
  type CompressedImageResult,
  loadImageSourceForEditor,
} from '../utils/imageUpload';

export type ImageFitMode = 'fit' | 'fill';

export interface ImageEditorPreviewMeta {
  name: string;
  category: string;
  packSizeLabel?: string;
  price?: number;
  mrp?: number;
}

export interface ProductImageEditorModalProps {
  open: boolean;
  sourceUrl: string | null;
  originalBytes?: number;
  slotLabel: string;
  queueBadge?: string;
  previewMeta: ImageEditorPreviewMeta;
  onCancel: () => void;
  onApply: (compressed: CompressedImageResult) => Promise<void> | void;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CropBox {
  x: number;
  y: number;
  size: number;
}

type DragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

const OUTPUT_CANVAS_SIZE = 900;
const STAGE_CANVAS_RES = 720;
const PREVIEW_CANVAS_RES = 480;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const MIN_CROP_SIZE = 0.16;
const DEFAULT_FIT_PADDING_PCT = 0;

function normalizeRotation(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function getEffectiveImageDims(image: HTMLImageElement, rotation: number): { w: number; h: number } {
  const srcW = image.naturalWidth || image.width;
  const srcH = image.naturalHeight || image.height;
  const normalizedRot = normalizeRotation(rotation);
  const swapDims = normalizedRot === 90 || normalizedRot === 270;
  return swapDims ? { w: srcH, h: srcW } : { w: srcW, h: srcH };
}

/**
 * Returns the displayed image rectangle and clamped interactive bounds inside normalized [0, 1] stage coordinates.
 * The image remains stationary while the crop box drags/resizes within `bounds`.
 */
function computeStageLayout(
  image: HTMLImageElement,
  rotation: number,
  zoom: number
): { imgRect: Rect; bounds: Rect; fitScale: number; scale: number; effW: number; effH: number } {
  const { w: effW, h: effH } = getEffectiveImageDims(image, rotation);
  const fitScale = Math.min(1 / effW, 1 / effH);
  const scale = fitScale * zoom;
  const w = effW * scale;
  const h = effH * scale;
  const x = 0.5 - w / 2;
  const y = 0.5 - h / 2;

  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(1, x + w);
  const bottom = Math.min(1, y + h);

  return {
    imgRect: { x, y, w, h },
    bounds: { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) },
    fitScale,
    scale,
    effW,
    effH,
  };
}

function getDefaultCropForBounds(bounds: Rect): CropBox {
  const size = Math.min(bounds.w, bounds.h);
  return {
    x: bounds.x + (bounds.w - size) / 2,
    y: bounds.y + (bounds.h - size) / 2,
    size,
  };
}

function clampCropToBounds(crop: CropBox, bounds: Rect): CropBox {
  const maxSize = Math.min(bounds.w, bounds.h);
  if (maxSize <= 0) return { x: 0, y: 0, size: 1 };
  const minSize = Math.min(MIN_CROP_SIZE, maxSize);
  const size = Math.max(minSize, Math.min(maxSize, crop.size));
  const x = Math.max(bounds.x, Math.min(bounds.x + bounds.w - size, crop.x));
  const y = Math.max(bounds.y, Math.min(bounds.y + bounds.h - size, crop.y));
  return { x, y, size };
}

function getFillZoomForImage(image: HTMLImageElement, rotation: number): number {
  const { w: effW, h: effH } = getEffectiveImageDims(image, rotation);
  const minDim = Math.min(effW, effH);
  if (minDim <= 0) return 1;
  return Math.max(1, Math.min(MAX_ZOOM, Math.round((Math.max(effW, effH) / minDim) * 100) / 100));
}

function computeResizedCrop(
  origin: CropBox,
  handle: DragHandle,
  dx: number,
  dy: number,
  bounds: Rect
): CropBox {
  const maxSize = Math.min(bounds.w, bounds.h);
  const minSize = Math.min(MIN_CROP_SIZE, maxSize);

  if (handle === 'move') {
    return {
      x: Math.max(bounds.x, Math.min(bounds.x + bounds.w - origin.size, origin.x + dx)),
      y: Math.max(bounds.y, Math.min(bounds.y + bounds.h - origin.size, origin.y + dy)),
      size: origin.size,
    };
  }

  const originRight = origin.x + origin.size;
  const originBottom = origin.y + origin.size;
  const centerX = origin.x + origin.size / 2;
  const centerY = origin.y + origin.size / 2;

  // Corner handles anchor the opposite corner and keep a strict 1:1 square
  if (handle === 'se') {
    const rawW = origin.size + dx;
    const rawH = origin.size + dy;
    const desired = Math.max(rawW, rawH);
    const limit = Math.min(bounds.x + bounds.w - origin.x, bounds.y + bounds.h - origin.y);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: origin.x, y: origin.y, size };
  }

  if (handle === 'sw') {
    const rawW = origin.size - dx;
    const rawH = origin.size + dy;
    const desired = Math.max(rawW, rawH);
    const limit = Math.min(originRight - bounds.x, bounds.y + bounds.h - origin.y);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: originRight - size, y: origin.y, size };
  }

  if (handle === 'ne') {
    const rawW = origin.size + dx;
    const rawH = origin.size - dy;
    const desired = Math.max(rawW, rawH);
    const limit = Math.min(bounds.x + bounds.w - origin.x, originBottom - bounds.y);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: origin.x, y: originBottom - size, size };
  }

  if (handle === 'nw') {
    const rawW = origin.size - dx;
    const rawH = origin.size - dy;
    const desired = Math.max(rawW, rawH);
    const limit = Math.min(originRight - bounds.x, originBottom - bounds.y);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: originRight - size, y: originBottom - size, size };
  }

  // Edge pill handles anchor the opposite edge and keep a strict 1:1 square
  if (handle === 'n') {
    const desired = origin.size - dy;
    const limit = Math.min(originBottom - bounds.y, bounds.w);
    const size = Math.max(minSize, Math.min(limit, desired));
    const x = Math.max(bounds.x, Math.min(bounds.x + bounds.w - size, centerX - size / 2));
    return { x, y: originBottom - size, size };
  }

  if (handle === 's') {
    const desired = origin.size + dy;
    const limit = Math.min(bounds.y + bounds.h - origin.y, bounds.w);
    const size = Math.max(minSize, Math.min(limit, desired));
    const x = Math.max(bounds.x, Math.min(bounds.x + bounds.w - size, centerX - size / 2));
    return { x, y: origin.y, size };
  }

  if (handle === 'w') {
    const desired = origin.size - dx;
    const limit = Math.min(originRight - bounds.x, bounds.h);
    const size = Math.max(minSize, Math.min(limit, desired));
    const y = Math.max(bounds.y, Math.min(bounds.y + bounds.h - size, centerY - size / 2));
    return { x: originRight - size, y, size };
  }

  // handle === 'e'
  const desired = origin.size + dx;
  const limit = Math.min(bounds.x + bounds.w - origin.x, bounds.h);
  const size = Math.max(minSize, Math.min(limit, desired));
  const y = Math.max(bounds.y, Math.min(bounds.y + bounds.h - size, centerY - size / 2));
  return { x: origin.x, y, size };
}

function drawStageImageCanvas(params: {
  canvas: HTMLCanvasElement;
  image: HTMLImageElement;
  rotation: number;
  zoom: number;
}) {
  const { canvas, image, rotation, zoom } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const size = canvas.width;
  const srcW = image.naturalWidth || image.width;
  const srcH = image.naturalHeight || image.height;
  if (!srcW || !srcH || !size) return;

  const { scale } = computeStageLayout(image, rotation, zoom);
  const normalizedRot = normalizeRotation(rotation);

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.rotate((normalizedRot * Math.PI) / 180);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const drawW = srcW * scale * size;
  const drawH = srcH * scale * size;
  ctx.drawImage(image, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

/**
 * Draws strictly the cropped square region (sharp square corners, transparent canvas)
 * for both the live storefront preview and the final 900x900 exported image.
 */
function drawCroppedOutputCanvas(params: {
  canvas: HTMLCanvasElement;
  image: HTMLImageElement;
  rotation: number;
  zoom: number;
  crop: CropBox;
  fitMode: ImageFitMode;
  paddingPct: number;
}) {
  const { canvas, image, rotation, zoom, crop, fitMode, paddingPct } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const outSize = canvas.width;
  const srcW = image.naturalWidth || image.width;
  const srcH = image.naturalHeight || image.height;
  if (!srcW || !srcH || !outSize || crop.size <= 0) return;

  const { scale } = computeStageLayout(image, rotation, zoom);
  const normalizedRot = normalizeRotation(rotation);
  const safePadding = fitMode === 'fit' ? Math.max(0, Math.min(20, paddingPct)) / 100 : 0;
  const avail = outSize * (1 - safePadding * 2);
  const outPerStage = avail / crop.size;

  const outCenterX = outSize * safePadding + (0.5 - crop.x) * outPerStage;
  const outCenterY = outSize * safePadding + (0.5 - crop.y) * outPerStage;
  const drawScale = scale * outPerStage;

  ctx.clearRect(0, 0, outSize, outSize);
  ctx.save();
  // Clip strictly to sharp square bounds so rounded editor UI corners are never exported
  ctx.beginPath();
  ctx.rect(outSize * safePadding, outSize * safePadding, avail, avail);
  ctx.clip();

  ctx.translate(outCenterX, outCenterY);
  ctx.rotate((normalizedRot * Math.PI) / 180);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    image,
    (-srcW * drawScale) / 2,
    (-srcH * drawScale) / 2,
    srcW * drawScale,
    srcH * drawScale
  );
  ctx.restore();
}

export const ProductImageEditorModal: React.FC<ProductImageEditorModalProps> = ({
  open,
  sourceUrl,
  originalBytes = 0,
  slotLabel,
  queueBadge,
  previewMeta,
  onCancel,
  onApply,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    handle: DragHandle;
    startX: number;
    startY: number;
    originCrop: CropBox;
  } | null>(null);

  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');

  // Editor state: stationary image + draggable/resizable rounded 1:1 crop frame
  const [fitMode, setFitMode] = useState<ImageFitMode>('fit');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [paddingPct, setPaddingPct] = useState(DEFAULT_FIT_PADDING_PCT);
  const [showGrid, setShowGrid] = useState(true);
  const [crop, setCrop] = useState<CropBox>({ x: 0, y: 0, size: 1 });
  const [activeHandle, setActiveHandle] = useState<DragHandle | null>(null);

  const initializeForImage = useCallback(
    (img: HTMLImageElement, mode: ImageFitMode = 'fit', nextRotation = 0) => {
      const nextZoom = mode === 'fill' ? getFillZoomForImage(img, nextRotation) : 1;
      const { bounds } = computeStageLayout(img, nextRotation, nextZoom);
      setFitMode(mode);
      setZoom(nextZoom);
      setRotation(normalizeRotation(nextRotation));
      setPaddingPct(DEFAULT_FIT_PADDING_PCT);
      setCrop(getDefaultCropForBounds(bounds));
      setApplyError('');
    },
    []
  );

  // Load image whenever modal opens with a new source
  useEffect(() => {
    if (!open || !sourceUrl) {
      setLoadedImage(null);
      setLoadError('');
      setApplyError('');
      return;
    }

    let cancelled = false;
    setLoadingImage(true);
    setLoadError('');
    setApplyError('');

    loadImageSourceForEditor(sourceUrl)
      .then((img) => {
        if (cancelled) return;
        setLoadedImage(img);
        initializeForImage(img, 'fit', 0);
        setLoadingImage(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadedImage(null);
        setLoadError(
          err instanceof Error ? err.message : 'Unable to decode selected image.'
        );
        setLoadingImage(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initializeForImage, open, sourceUrl]);

  // Draw the stationary image underneath and the exact cropped live storefront preview
  useEffect(() => {
    if (!open || loadingImage || !loadedImage) return;

    if (stageCanvasRef.current) {
      drawStageImageCanvas({
        canvas: stageCanvasRef.current,
        image: loadedImage,
        rotation,
        zoom,
      });
    }

    if (previewCanvasRef.current) {
      drawCroppedOutputCanvas({
        canvas: previewCanvasRef.current,
        image: loadedImage,
        rotation,
        zoom,
        crop,
        fitMode,
        paddingPct,
      });
    }
  }, [crop, fitMode, loadedImage, loadingImage, open, paddingPct, rotation, zoom]);

  // Intercept Escape so closing the image editor never closes the underlying Product modal
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!applying) {
          onCancel();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [applying, onCancel, open]);

  const applyZoom = useCallback(
    (nextZoomRaw: number) => {
      if (!loadedImage) return;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(nextZoomRaw * 100) / 100));
      const { bounds } = computeStageLayout(loadedImage, rotation, nextZoom);
      setZoom(nextZoom);
      setCrop((prev) => clampCropToBounds(prev, bounds));
    },
    [loadedImage, rotation]
  );

  // Non-passive wheel listener to zoom the image smoothly beneath the crop frame
  useEffect(() => {
    const stageEl = stageContainerRef.current;
    if (!stageEl || !open || loadingImage || !loadedImage || applying) return;

    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      applyZoom(zoom + delta);
    };

    stageEl.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', onNativeWheel);
    };
  }, [applyZoom, applying, loadedImage, loadingImage, open, zoom]);

  const handleModeChange = (nextMode: ImageFitMode) => {
    if (!loadedImage) return;
    initializeForImage(loadedImage, nextMode, rotation);
  };

  const handleRotate = (delta: number) => {
    if (!loadedImage) return;
    const nextRot = normalizeRotation(rotation + delta);
    const nextZoom = fitMode === 'fill' ? getFillZoomForImage(loadedImage, nextRot) : zoom;
    const { bounds } = computeStageLayout(loadedImage, nextRot, nextZoom);
    setRotation(nextRot);
    setZoom(nextZoom);
    setCrop(getDefaultCropForBounds(bounds));
  };

  const handleReset = () => {
    if (!loadedImage) return;
    initializeForImage(loadedImage, 'fit', 0);
  };

  const handleCropPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    handle: DragHandle
  ) => {
    if (!loadedImage || applying) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      originCrop: crop,
    };
    setActiveHandle(handle);
  };

  const handleCropPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    const stageEl = stageContainerRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !stageEl || !loadedImage) return;

    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    const { bounds } = computeStageLayout(loadedImage, rotation, zoom);
    setCrop(computeResizedCrop(drag.originCrop, drag.handle, dx, dy, bounds));
  };

  const handleCropPointerUpOrCancel = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStateRef.current = null;
    setActiveHandle(null);
  };

  const handleApplyAndSave = async () => {
    if (!loadedImage || applying) return;
    setApplying(true);
    setApplyError('');
    try {
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = OUTPUT_CANVAS_SIZE;
      exportCanvas.height = OUTPUT_CANVAS_SIZE;
      drawCroppedOutputCanvas({
        canvas: exportCanvas,
        image: loadedImage,
        rotation,
        zoom,
        crop,
        fitMode,
        paddingPct,
      });

      const compressed = await compressCanvasForUpload(
        exportCanvas,
        originalBytes || OUTPUT_CANVAS_SIZE * OUTPUT_CANVAS_SIZE,
        {
          maxDimension: OUTPUT_CANVAS_SIZE,
          targetBytes: 140 * 1024,
        }
      );

      await onApply(compressed);
    } catch (err) {
      setApplyError(
        err instanceof Error
          ? err.message
          : 'Unable to apply edits and save this image. Please try again.'
      );
    } finally {
      setApplying(false);
    }
  };

  const imageDimensionsLabel = useMemo(() => {
    if (!loadedImage) return '';
    return `${loadedImage.naturalWidth || loadedImage.width} × ${
      loadedImage.naturalHeight || loadedImage.height
    } px`;
  }, [loadedImage]);

  const previewTitle = previewMeta.name.trim() || 'Makhana Chips (Sample)';
  const previewCategory = previewMeta.category.trim() || 'Snacks';
  const previewPackSize = previewMeta.packSizeLabel?.trim() || '100g';
  const previewPrice = previewMeta.price && previewMeta.price > 0 ? previewMeta.price : 99;
  const previewMrp =
    previewMeta.mrp && previewMeta.mrp > previewPrice ? previewMeta.mrp : 0;

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-2.5 sm:p-5"
          role="presentation"
        >
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.18 }}
            onClick={() => {
              if (!applying) onCancel();
            }}
            className="fixed inset-0 bg-black/60 backdrop-blur-[4px]"
          />

          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-image-editor-title"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            transition={{
              duration: prefersReducedMotion ? 0.08 : 0.2,
              ease: EASE_OUT_EXPO,
            }}
            className="relative z-10 w-full max-w-5xl max-h-[92dvh] bg-white rounded-2xl border border-[#D8E3CA] shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Header */}
            <header className="shrink-0 flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-[#EAE6DC] bg-white">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    id="product-image-editor-title"
                    className="font-display text-lg sm:text-xl font-bold text-[#1D3F1E] leading-snug"
                  >
                    Edit {slotLabel}
                  </h3>
                  {queueBadge && (
                    <span className="text-xs font-semibold text-[#3a6b35] tabular-nums">
                      · {queueBadge}
                    </span>
                  )}
                </div>
                <p className="text-xs text-neutral-500">
                  Drag the rounded crop frame to pick the exact area, resize with the corner or
                  edge handles, and zoom independently
                  {imageDimensionsLabel ? ` · Original ${imageDimensionsLabel}` : ''}.
                </p>
              </div>

              <button
                type="button"
                disabled={applying}
                onClick={onCancel}
                aria-label="Close image editor"
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] min-w-[40px] px-3 py-2 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                <span className="hidden sm:inline">Close</span>
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </header>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5">
              {loadingImage ? (
                <div className="min-h-[340px] flex flex-col items-center justify-center gap-2.5 text-sm text-[#1D3F1E]">
                  <Loader2 className="w-6 h-6 animate-spin text-[#3a6b35]" />
                  <span className="font-medium">Preparing image canvas...</span>
                </div>
              ) : loadError ? (
                <div className="min-h-[260px] flex flex-col items-center justify-center text-center gap-3 p-6 rounded-2xl border border-red-200 bg-red-50">
                  <p className="text-sm font-semibold text-red-800 max-w-md">{loadError}</p>
                  <button
                    type="button"
                    onClick={onCancel}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-white border border-red-200 text-xs font-semibold text-red-700 hover:bg-red-100/50 cursor-pointer"
                  >
                    Close Editor
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Left: Stationary Image + Draggable Rounded Crop Selection */}
                  <div className="lg:col-span-7 space-y-3.5">
                    <div className="relative mx-auto w-full max-w-[444px] p-3 sm:p-4 select-none touch-none">
                      <div
                        ref={stageContainerRef}
                        className="relative w-full aspect-square rounded-2xl bg-neutral-100 border border-neutral-200"
                      >
                        {/* Clipped layer: stationary image + darkened cutout mask outside the rounded crop frame */}
                        <div className="absolute inset-0 rounded-2xl overflow-hidden pointer-events-none">
                          <canvas
                            ref={stageCanvasRef}
                            width={STAGE_CANVAS_RES}
                            height={STAGE_CANVAS_RES}
                            aria-label="Uploaded product image crop stage"
                            className="w-full h-full block"
                          />
                          <div
                            aria-hidden="true"
                            style={{
                              left: `${crop.x * 100}%`,
                              top: `${crop.y * 100}%`,
                              width: `${crop.size * 100}%`,
                              height: `${crop.size * 100}%`,
                              boxShadow: '0 0 0 9999px rgba(15, 23, 20, 0.54)',
                            }}
                            className="absolute rounded-[16px]"
                          />
                        </div>

                        {/* Unclipped interactive layer: draggable rounded border, thirds grid, circular corner handles & pill side handles */}
                        <div
                          role="region"
                          aria-label="Draggable 1:1 crop selection frame"
                          onPointerDown={(e) => handleCropPointerDown(e, 'move')}
                          onPointerMove={handleCropPointerMove}
                          onPointerUp={handleCropPointerUpOrCancel}
                          onPointerCancel={handleCropPointerUpOrCancel}
                          style={{
                            left: `${crop.x * 100}%`,
                            top: `${crop.y * 100}%`,
                            width: `${crop.size * 100}%`,
                            height: `${crop.size * 100}%`,
                          }}
                          className={`absolute rounded-[16px] border-2 border-white shadow-[0_0_0_1px_rgba(29,63,30,0.22)] touch-none ${
                            activeHandle === 'move' ? 'cursor-grabbing' : 'cursor-move'
                          }`}
                        >
                          {/* Subtle Rule-of-Thirds Alignment Grid */}
                          {showGrid && (
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 rounded-[14px] overflow-hidden grid grid-cols-3 grid-rows-3"
                            >
                              <div className="border-r border-b border-white/50" />
                              <div className="border-r border-b border-white/50" />
                              <div className="border-b border-white/50" />
                              <div className="border-r border-b border-white/50" />
                              <div className="border-r border-b border-white/50" />
                              <div className="border-b border-white/50" />
                              <div className="border-r border-white/50" />
                              <div className="border-r border-white/50" />
                              <div />
                            </div>
                          )}

                          {/* 4 Circular White Corner Handles (never clipped, generous touch area) */}
                          <button
                            type="button"
                            aria-label="Resize crop top-left corner"
                            onPointerDown={(e) => handleCropPointerDown(e, 'nw')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute -top-4 -left-4 w-8 h-8 flex items-center justify-center cursor-nwse-resize touch-none z-20"
                          >
                            <span className="w-4 h-4 rounded-full bg-white border-2 border-[#1D3F1E] shadow-md pointer-events-none" />
                          </button>

                          <button
                            type="button"
                            aria-label="Resize crop top-right corner"
                            onPointerDown={(e) => handleCropPointerDown(e, 'ne')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute -top-4 -right-4 w-8 h-8 flex items-center justify-center cursor-nesw-resize touch-none z-20"
                          >
                            <span className="w-4 h-4 rounded-full bg-white border-2 border-[#1D3F1E] shadow-md pointer-events-none" />
                          </button>

                          <button
                            type="button"
                            aria-label="Resize crop bottom-left corner"
                            onPointerDown={(e) => handleCropPointerDown(e, 'sw')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute -bottom-4 -left-4 w-8 h-8 flex items-center justify-center cursor-nesw-resize touch-none z-20"
                          >
                            <span className="w-4 h-4 rounded-full bg-white border-2 border-[#1D3F1E] shadow-md pointer-events-none" />
                          </button>

                          <button
                            type="button"
                            aria-label="Resize crop bottom-right corner"
                            onPointerDown={(e) => handleCropPointerDown(e, 'se')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute -bottom-4 -right-4 w-8 h-8 flex items-center justify-center cursor-nwse-resize touch-none z-20"
                          >
                            <span className="w-4 h-4 rounded-full bg-white border-2 border-[#1D3F1E] shadow-md pointer-events-none" />
                          </button>

                          {/* 4 Rounded Pill-Shaped Middle Edge Handles */}
                          <button
                            type="button"
                            aria-label="Resize crop top edge"
                            onPointerDown={(e) => handleCropPointerDown(e, 'n')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute -top-3.5 left-1/2 -translate-x-1/2 w-11 h-7 flex items-center justify-center cursor-ns-resize touch-none z-10"
                          >
                            <span className="w-7 h-2 rounded-full bg-white border border-[#1D3F1E]/85 shadow-sm pointer-events-none" />
                          </button>

                          <button
                            type="button"
                            aria-label="Resize crop bottom edge"
                            onPointerDown={(e) => handleCropPointerDown(e, 's')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute -bottom-3.5 left-1/2 -translate-x-1/2 w-11 h-7 flex items-center justify-center cursor-ns-resize touch-none z-10"
                          >
                            <span className="w-7 h-2 rounded-full bg-white border border-[#1D3F1E]/85 shadow-sm pointer-events-none" />
                          </button>

                          <button
                            type="button"
                            aria-label="Resize crop left edge"
                            onPointerDown={(e) => handleCropPointerDown(e, 'w')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute top-1/2 -left-3.5 -translate-y-1/2 w-7 h-11 flex items-center justify-center cursor-ew-resize touch-none z-10"
                          >
                            <span className="w-2 h-7 rounded-full bg-white border border-[#1D3F1E]/85 shadow-sm pointer-events-none" />
                          </button>

                          <button
                            type="button"
                            aria-label="Resize crop right edge"
                            onPointerDown={(e) => handleCropPointerDown(e, 'e')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            className="absolute top-1/2 -right-3.5 -translate-y-1/2 w-7 h-11 flex items-center justify-center cursor-ew-resize touch-none z-10"
                          >
                            <span className="w-2 h-7 rounded-full bg-white border border-[#1D3F1E]/85 shadow-sm pointer-events-none" />
                          </button>
                        </div>
                      </div>
                    </div>

                    <p className="text-center text-[11px] text-neutral-500">
                      Drag inside the rounded frame to move the crop box · Drag any corner or side
                      handle to resize (1:1 locked).
                    </p>

                    {/* Controls Bar */}
                    <div className="space-y-4 rounded-2xl bg-[#FBF9F4] border border-[#EAE5D9] p-4">
                      {/* Row 1: Fit / Fill, Rotate, Grid, Reset */}
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <div
                          role="group"
                          aria-label="Image framing mode"
                          className="inline-flex items-center p-1 rounded-xl bg-white border border-[#EAE5D9]"
                        >
                          <button
                            type="button"
                            onClick={() => handleModeChange('fit')}
                            aria-pressed={fitMode === 'fit'}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                              fitMode === 'fit'
                                ? 'bg-[#1D3F1E] text-white'
                                : 'text-[#1D3F1E] hover:bg-[#ECF2E3]'
                            }`}
                          >
                            <Minimize2 className="w-3.5 h-3.5" />
                            <span>Fit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleModeChange('fill')}
                            aria-pressed={fitMode === 'fill'}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                              fitMode === 'fill'
                                ? 'bg-[#1D3F1E] text-white'
                                : 'text-[#1D3F1E] hover:bg-[#ECF2E3]'
                            }`}
                          >
                            <Maximize2 className="w-3.5 h-3.5" />
                            <span>Fill</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleRotate(-90)}
                            aria-label="Rotate left 90 degrees"
                            title="Rotate left 90°"
                            className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] px-2.5 rounded-xl bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRotate(90)}
                            aria-label="Rotate right 90 degrees"
                            title="Rotate right 90°"
                            className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] px-2.5 rounded-xl bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] cursor-pointer"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowGrid((g) => !g)}
                            aria-pressed={showGrid}
                            aria-label="Toggle alignment grid"
                            title="Toggle alignment grid"
                            className={`inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                              showGrid
                                ? 'bg-[#ECF2E3] border-[#BFD3A7] text-[#1D3F1E]'
                                : 'bg-white border-[#EAE5D9] text-neutral-600 hover:border-[#3a6b35]'
                            }`}
                          >
                            <Grid3x3 className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Grid</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleReset}
                            className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-xl bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap cursor-pointer"
                          >
                            Reset
                          </button>
                        </div>
                      </div>

                      {/* Row 2: Independent Zoom Slider */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-semibold text-[#1D3F1E]">
                          <label htmlFor="image-editor-zoom">Zoom image</label>
                          <span className="tabular-nums text-[#3a6b35]">
                            {Math.round(zoom * 100)}%
                            {rotation !== 0 ? ` · ${rotation}°` : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => applyZoom(zoom - 0.1)}
                            aria-label="Zoom out"
                            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-xl bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-[#1D3F1E] cursor-pointer"
                          >
                            <ZoomOut className="w-4 h-4" />
                          </button>
                          <input
                            id="image-editor-zoom"
                            type="range"
                            min={MIN_ZOOM}
                            max={MAX_ZOOM}
                            step={0.02}
                            value={zoom}
                            onChange={(e) => applyZoom(Number(e.target.value))}
                            className="flex-1 accent-[#1D3F1E] cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => applyZoom(zoom + 0.1)}
                            aria-label="Zoom in"
                            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-xl bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-[#1D3F1E] cursor-pointer"
                          >
                            <ZoomIn className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Row 3: Outer Spacing (Fit mode only) */}
                      {fitMode === 'fit' && (
                        <div className="space-y-1.5 pt-1 border-t border-[#EAE6DC]">
                          <div className="flex items-center justify-between text-xs font-semibold text-[#1D3F1E]">
                            <label htmlFor="image-editor-padding">Outer spacing</label>
                            <span className="tabular-nums text-neutral-600">{paddingPct}%</span>
                          </div>
                          <input
                            id="image-editor-padding"
                            type="range"
                            min={0}
                            max={20}
                            step={1}
                            value={paddingPct}
                            onChange={(e) => setPaddingPct(Number(e.target.value))}
                            className="w-full accent-[#3a6b35] cursor-pointer"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right: Live Storefront Product Card Preview */}
                  <div className="lg:col-span-5 flex flex-col items-center lg:items-stretch space-y-3">
                    <div className="w-full flex items-baseline justify-between">
                      <h4 className="font-display text-sm font-bold text-[#1D3F1E]">
                        Live storefront preview
                      </h4>
                      <span className="text-[11px] font-medium text-neutral-500">
                        1:1 square · exact crop
                      </span>
                    </div>

                    {/* Exact Replica of Barely Junk Customer-Facing ProductCard */}
                    <div className="w-full max-w-[290px] mx-auto rounded-[22px] border border-[#D8E3CA] bg-white p-3.5 shadow-[0_14px_30px_-20px_rgba(8,72,45,0.22)]">
                      <div className="relative w-full aspect-square rounded-[12px] bg-white overflow-hidden flex items-center justify-center mb-2.5">
                        <canvas
                          ref={previewCanvasRef}
                          width={PREVIEW_CANVAS_RES}
                          height={PREVIEW_CANVAS_RES}
                          aria-label="Live customer storefront card preview"
                          className="w-full h-full object-contain object-center"
                        />
                      </div>

                      <p className="text-[12px] font-medium text-[#5E5E61] truncate">
                        {previewCategory}
                      </p>
                      <h5 className="mt-0.5 font-display text-[15px] font-bold text-[#101410] leading-[1.28] line-clamp-2 min-h-[2.4rem]">
                        {previewTitle}
                      </h5>

                      <div className="mt-2 inline-flex items-center px-2.5 py-1 rounded-[9px] border border-[#08482D] bg-[#ECF2E3] text-[#08482D] text-[11.5px] font-bold leading-none tabular-nums">
                        {previewPackSize}
                      </div>

                      <div className="pt-3 mt-3 border-t border-[#E6ECD9] flex items-center justify-between gap-2">
                        <div className="flex items-baseline gap-1.5 tabular-nums">
                          <span className="font-display text-[16px] font-bold text-[#101410]">
                            ₹{previewPrice}
                          </span>
                          {previewMrp > 0 && (
                            <span className="text-[12px] text-[#5E5E61] line-through">
                              ₹{previewMrp}
                            </span>
                          )}
                        </div>
                        <span className="h-8 px-3.5 rounded-full bg-[#08482D] text-white text-[12px] font-semibold inline-flex items-center gap-1.5">
                          <ShoppingCart className="w-3.5 h-3.5" />
                          <span>Cart</span>
                        </span>
                      </div>
                    </div>

                    <div className="w-full max-w-[290px] mx-auto rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] px-3.5 py-2.5 text-[11px] text-neutral-600 leading-relaxed space-y-1">
                      <p className="font-semibold text-[#1D3F1E]">Output specification</p>
                      <p>
                        Exports only the selected{' '}
                        <strong className="font-semibold">900 × 900</strong> square crop with sharp
                        corners and original colors — no rounded cutout or extra background added.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Sticky Footer */}
            <footer className="shrink-0 border-t border-[#EAE6DC] bg-[#FBF9F4] px-5 sm:px-6 py-3.5 space-y-2.5">
              {applyError && (
                <p
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700"
                >
                  {applyError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={applying}
                  onClick={onCancel}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-[#EAE5D9] bg-white hover:border-neutral-400 text-xs sm:text-sm font-semibold text-neutral-700 whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={loadingImage || Boolean(loadError) || !loadedImage || applying}
                  onClick={() => void handleApplyAndSave()}
                  className="inline-flex items-center justify-center gap-2 min-h-[40px] px-5 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs sm:text-sm font-semibold whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  {applying && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{applying ? 'Saving Image...' : 'Apply & Save'}</span>
                </button>
              </div>
            </footer>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};
