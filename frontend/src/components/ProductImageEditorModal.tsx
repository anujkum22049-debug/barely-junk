import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Eye,
  Grid3x3,
  Loader2,
  Maximize2,
  Minimize2,
  Move,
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

/**
 * Square crop box stored in image-pixel coordinates relative to the displayed stage.
 * `x`, `y` = top-left in rotated image space [0..effW, 0..effH]
 * `size` = side length in rotated image space [minSize..Math.min(effW, effH)]
 * Keeping this independent of zoom, spacing, and cornerRadius guarantees changing
 * one control never shrinks, resets, or clips the others.
 */
interface SquareCrop {
  x: number;
  y: number;
  size: number;
}

type DragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

const OUTPUT_CANVAS_SIZE = 900;
const PREVIEW_CANVAS_RES = 480;
const STAGE_MAX_PX = 420;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const DEFAULT_CORNER_RADIUS_PX = 16;
const DEFAULT_OUTER_SPACING_PX = 0;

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

function getDefaultCrop(effW: number, effH: number): SquareCrop {
  const size = Math.min(effW, effH);
  return {
    x: (effW - size) / 2,
    y: (effH - size) / 2,
    size,
  };
}

function clampCrop(crop: SquareCrop, effW: number, effH: number): SquareCrop {
  const maxSize = Math.min(effW, effH);
  if (maxSize <= 0) return { x: 0, y: 0, size: 1 };
  const minSize = Math.min(maxSize * 0.2, maxSize);
  const size = Math.max(minSize, Math.min(maxSize, crop.size));
  const x = Math.max(0, Math.min(effW - size, crop.x));
  const y = Math.max(0, Math.min(effH - size, crop.y));
  return { x, y, size };
}

function computeStageDisplaySize(effW: number, effH: number): { width: number; height: number } {
  if (!effW || !effH) return { width: STAGE_MAX_PX, height: STAGE_MAX_PX };
  const scale = Math.min(STAGE_MAX_PX / effW, STAGE_MAX_PX / effH);
  return {
    width: Math.max(180, Math.round(effW * scale)),
    height: Math.max(180, Math.round(effH * scale)),
  };
}

function computeDraggedCrop(
  origin: SquareCrop,
  handle: DragHandle,
  dxEff: number,
  dyEff: number,
  effW: number,
  effH: number
): SquareCrop {
  const maxSize = Math.min(effW, effH);
  const minSize = Math.min(maxSize * 0.2, maxSize);

  if (handle === 'move') {
    return {
      x: Math.max(0, Math.min(effW - origin.size, origin.x + dxEff)),
      y: Math.max(0, Math.min(effH - origin.size, origin.y + dyEff)),
      size: origin.size,
    };
  }

  const originRight = origin.x + origin.size;
  const originBottom = origin.y + origin.size;
  const centerX = origin.x + origin.size / 2;
  const centerY = origin.y + origin.size / 2;

  // Corner handles anchor the opposite corner and keep a locked 1:1 square
  if (handle === 'se') {
    const desired = Math.max(origin.size + dxEff, origin.size + dyEff);
    const limit = Math.min(effW - origin.x, effH - origin.y);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: origin.x, y: origin.y, size };
  }

  if (handle === 'sw') {
    const desired = Math.max(origin.size - dxEff, origin.size + dyEff);
    const limit = Math.min(originRight, effH - origin.y);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: originRight - size, y: origin.y, size };
  }

  if (handle === 'ne') {
    const desired = Math.max(origin.size + dxEff, origin.size - dyEff);
    const limit = Math.min(effW - origin.x, originBottom);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: origin.x, y: originBottom - size, size };
  }

  if (handle === 'nw') {
    const desired = Math.max(origin.size - dxEff, origin.size - dyEff);
    const limit = Math.min(originRight, originBottom);
    const size = Math.max(minSize, Math.min(limit, desired));
    return { x: originRight - size, y: originBottom - size, size };
  }

  // Middle edge pill handles anchor the opposite edge and keep a locked 1:1 square
  if (handle === 'n') {
    const desired = origin.size - dyEff;
    const limit = Math.min(originBottom, effW);
    const size = Math.max(minSize, Math.min(limit, desired));
    const x = Math.max(0, Math.min(effW - size, centerX - size / 2));
    return { x, y: originBottom - size, size };
  }

  if (handle === 's') {
    const desired = origin.size + dyEff;
    const limit = Math.min(effH - origin.y, effW);
    const size = Math.max(minSize, Math.min(limit, desired));
    const x = Math.max(0, Math.min(effW - size, centerX - size / 2));
    return { x, y: origin.y, size };
  }

  if (handle === 'w') {
    const desired = origin.size - dxEff;
    const limit = Math.min(originRight, effH);
    const size = Math.max(minSize, Math.min(limit, desired));
    const y = Math.max(0, Math.min(effH - size, centerY - size / 2));
    return { x: originRight - size, y, size };
  }

  // handle === 'e'
  const desired = origin.size + dxEff;
  const limit = Math.min(effW - origin.x, effH);
  const size = Math.max(minSize, Math.min(limit, desired));
  const y = Math.max(0, Math.min(effH - size, centerY - size / 2));
  return { x: origin.x, y, size };
}

/**
 * Computes the exact source rectangle (in rotated image coords) currently visible
 * inside the full-bleed editing stage under the selected square crop box.
 */
function getSourceCropRect(
  crop: SquareCrop,
  effW: number,
  effH: number,
  zoom: number
): SquareCrop {
  const safeZoom = Math.max(MIN_ZOOM, zoom);
  const visW = effW / safeZoom;
  const visH = effH / safeZoom;
  const visX = (effW - visW) / 2;
  const visY = (effH - visH) / 2;

  return {
    x: visX + crop.x / safeZoom,
    y: visY + crop.y / safeZoom,
    size: crop.size / safeZoom,
  };
}

/**
 * Renders the stationary uploaded image filling 100% of the stage canvas edge-to-edge,
 * scaled solely by `zoom` (completely independent of outer spacing & crop frame radius).
 */
function drawStageImageCanvas(params: {
  canvas: HTMLCanvasElement;
  image: HTMLImageElement;
  rotation: number;
  zoom: number;
}) {
  const { canvas, image, rotation, zoom } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { w: effW, h: effH } = getEffectiveImageDims(image, rotation);
  const srcW = image.naturalWidth || image.width;
  const srcH = image.naturalHeight || image.height;
  if (!srcW || !srcH || !effW || !effH) return;

  const cw = canvas.width;
  const ch = canvas.height;
  const normalizedRot = normalizeRotation(rotation);
  const scaleX = (cw / effW) * zoom;
  const scaleY = (ch / effH) * zoom;
  const scale = Math.min(scaleX, scaleY);

  ctx.clearRect(0, 0, cw, ch);
  ctx.save();
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate((normalizedRot * Math.PI) / 180);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, (-srcW * scale) / 2, (-srcH * scale) / 2, srcW * scale, srcH * scale);
  ctx.restore();
}

/**
 * Renders strictly the selected 1:1 square crop onto the target canvas with zero
 * artificial padding, zero unwanted background, and sharp square edges so the
 * exported file matches the preview pixel-for-pixel.
 */
function drawExactSquareCropCanvas(params: {
  canvas: HTMLCanvasElement;
  image: HTMLImageElement;
  rotation: number;
  zoom: number;
  crop: SquareCrop;
}) {
  const { canvas, image, rotation, zoom, crop } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const outSize = canvas.width;
  const srcW = image.naturalWidth || image.width;
  const srcH = image.naturalHeight || image.height;
  const { w: effW, h: effH } = getEffectiveImageDims(image, rotation);
  if (!srcW || !srcH || !effW || !effH || !outSize) return;

  const sourceRect = getSourceCropRect(crop, effW, effH, zoom);
  if (sourceRect.size <= 0) return;

  const normalizedRot = normalizeRotation(rotation);
  const drawScale = outSize / sourceRect.size;
  const outCenterX = (effW / 2 - sourceRect.x) * drawScale;
  const outCenterY = (effH / 2 - sourceRect.y) * drawScale;

  ctx.clearRect(0, 0, outSize, outSize);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, outSize, outSize);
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
  const dragStateRef = useRef<{
    pointerId: number;
    handle: DragHandle;
    startX: number;
    startY: number;
    originCrop: SquareCrop;
  } | null>(null);

  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');

  // Completely independent image editor controls
  const [fitMode, setFitMode] = useState<ImageFitMode>('fit');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [outerSpacingPx, setOuterSpacingPx] = useState(DEFAULT_OUTER_SPACING_PX);
  const [cornerRadiusPx, setCornerRadiusPx] = useState(DEFAULT_CORNER_RADIUS_PX);
  const [showGrid, setShowGrid] = useState(true);
  const [crop, setCrop] = useState<SquareCrop>({ x: 0, y: 0, size: 1 });
  const [activeHandle, setActiveHandle] = useState<DragHandle | null>(null);

  const effDims = useMemo(() => {
    if (!loadedImage) return { w: 1, h: 1 };
    return getEffectiveImageDims(loadedImage, rotation);
  }, [loadedImage, rotation]);

  const stageSize = useMemo(
    () => computeStageDisplaySize(effDims.w, effDims.h),
    [effDims.h, effDims.w]
  );

  // Full canvas backing resolution keeps image razor-sharp on retina displays
  const stageBackingSize = useMemo(() => {
    const scale = 2;
    return {
      width: Math.max(360, stageSize.width * scale),
      height: Math.max(360, stageSize.height * scale),
    };
  }, [stageSize.height, stageSize.width]);

  const initializeForImage = useCallback((img: HTMLImageElement, nextRotation = 0) => {
    const { w, h } = getEffectiveImageDims(img, nextRotation);
    setFitMode('fit');
    setZoom(1);
    setRotation(normalizeRotation(nextRotation));
    setOuterSpacingPx(DEFAULT_OUTER_SPACING_PX);
    setCornerRadiusPx(DEFAULT_CORNER_RADIUS_PX);
    setCrop(getDefaultCrop(w, h));
    setApplyError('');
  }, []);

  // Load selected image whenever modal opens with a new source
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
        initializeForImage(img, 0);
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

  // Draw full-area stationary image canvas whenever zoom, rotation, or image changes
  useEffect(() => {
    if (!open || loadingImage || !loadedImage || !stageCanvasRef.current) return;
    drawStageImageCanvas({
      canvas: stageCanvasRef.current,
      image: loadedImage,
      rotation,
      zoom,
    });
  }, [loadedImage, loadingImage, open, rotation, stageBackingSize, zoom]);

  // Draw exact square crop on live storefront preview (independent of outerSpacingPx & cornerRadiusPx)
  useEffect(() => {
    if (!open || loadingImage || !loadedImage || !previewCanvasRef.current) return;
    drawExactSquareCropCanvas({
      canvas: previewCanvasRef.current,
      image: loadedImage,
      rotation,
      zoom,
      crop,
    });
  }, [crop, loadedImage, loadingImage, open, rotation, zoom]);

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

  // Zoom only changes image magnification — never resets crop box, spacing, or corner radius
  const applyZoom = useCallback((nextZoomRaw: number) => {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(nextZoomRaw * 100) / 100));
    setZoom(clamped);
  }, []);

  // Non-passive wheel listener zooms the image smoothly underneath the crop frame
  useEffect(() => {
    const stageEl = stageContainerRef.current;
    if (!stageEl || !open || loadingImage || !loadedImage || applying) return;

    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      setZoom((prev) =>
        Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round((prev + delta) * 100) / 100))
      );
    };

    stageEl.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', onNativeWheel);
    };
  }, [applying, loadedImage, loadingImage, open]);

  const handleModeChange = (nextMode: ImageFitMode) => {
    if (!loadedImage) return;
    setFitMode(nextMode);
    if (nextMode === 'fit') {
      // Show full uploaded image at 100% magnification without resetting spacing or corner radius
      setZoom(1);
    } else {
      // Fill zoom magnifies the image underneath so the subject fills the crop nicely
      const { w, h } = getEffectiveImageDims(loadedImage, rotation);
      const fillRatio = Math.max(w, h) / Math.max(1, Math.min(w, h));
      setZoom(Math.max(1.25, Math.min(MAX_ZOOM, Math.round(fillRatio * 100) / 100)));
    }
  };

  const handleRotate = (delta: number) => {
    if (!loadedImage) return;
    const nextRot = normalizeRotation(rotation + delta);
    const { w, h } = getEffectiveImageDims(loadedImage, nextRot);
    setRotation(nextRot);
    setCrop((prev) => {
      const nextSize = Math.min(w, h, prev.size > 0 ? prev.size : Math.min(w, h));
      return clampCrop(
        { x: (w - nextSize) / 2, y: (h - nextSize) / 2, size: nextSize },
        w,
        h
      );
    });
  };

  const handleReset = () => {
    if (!loadedImage) return;
    initializeForImage(loadedImage, 0);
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

    const dxEff = ((e.clientX - drag.startX) / rect.width) * effDims.w;
    const dyEff = ((e.clientY - drag.startY) / rect.height) * effDims.h;
    setCrop(computeDraggedCrop(drag.originCrop, drag.handle, dxEff, dyEff, effDims.w, effDims.h));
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
      drawExactSquareCropCanvas({
        canvas: exportCanvas,
        image: loadedImage,
        rotation,
        zoom,
        crop,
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

  // Crop box CSS percentages relative to the full-bleed rotated image stage
  const cropBoxStyle = useMemo<React.CSSProperties>(() => {
    const leftPct = (crop.x / effDims.w) * 100;
    const topPct = (crop.y / effDims.h) * 100;
    const widthPct = (crop.size / effDims.w) * 100;
    const heightPct = (crop.size / effDims.h) * 100;
    return {
      left: `${leftPct}%`,
      top: `${topPct}%`,
      width: `${widthPct}%`,
      height: `${heightPct}%`,
      borderRadius: `${cornerRadiusPx}px`,
    };
  }, [cornerRadiusPx, crop.size, crop.x, crop.y, effDims.h, effDims.w]);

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
                  Drag the crop box to select the area you want, resize from corners or edges, or
                  use zoom independently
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
                  {/* Left: Full-Image Editing Area + Persistent Rounded Draggable Crop Frame */}
                  <div className="lg:col-span-7 space-y-4">
                    <div className="rounded-2xl border border-[#EAE6DC] bg-white p-4 sm:p-5">
                      <div className="flex items-center justify-center">
                        <div
                          ref={stageContainerRef}
                          style={{
                            width: `${stageSize.width}px`,
                            maxWidth: '100%',
                            aspectRatio: `${effDims.w} / ${effDims.h}`,
                          }}
                          className="relative select-none touch-none"
                        >
                          {/* Clipped full-bleed image stage + dimmed cutout mask outside the rounded crop frame */}
                          <div
                            className="absolute inset-0 overflow-hidden bg-neutral-100 pointer-events-none"
                            style={{ borderRadius: `${cornerRadiusPx}px` }}
                          >
                            <canvas
                              ref={stageCanvasRef}
                              width={stageBackingSize.width}
                              height={stageBackingSize.height}
                              aria-label="Uploaded product image full editing stage"
                              className="w-full h-full block"
                            />
                            <div
                              aria-hidden="true"
                              style={{
                                ...cropBoxStyle,
                                boxShadow: '0 0 0 9999px rgba(15, 23, 20, 0.45)',
                              }}
                              className="absolute"
                            />
                          </div>

                          {/* Floating helper pill at top center of the editing workspace */}
                          <div
                            aria-hidden="true"
                            className={`pointer-events-none absolute top-2.5 left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/95 border border-black/10 text-[11px] font-semibold text-[#101410] shadow-sm whitespace-nowrap transition-opacity duration-150 ${
                              activeHandle ? 'opacity-0' : 'opacity-100'
                            }`}
                          >
                            <Move className="w-3 h-3 text-[#1D3F1E]" />
                            <span>Drag to move crop area</span>
                          </div>

                          {/* Unclipped interactive rounded crop frame & circular/pill handles */}
                          <div
                            role="region"
                            aria-label="Draggable 1:1 crop selection frame"
                            onPointerDown={(e) => handleCropPointerDown(e, 'move')}
                            onPointerMove={handleCropPointerMove}
                            onPointerUp={handleCropPointerUpOrCancel}
                            onPointerCancel={handleCropPointerUpOrCancel}
                            style={cropBoxStyle}
                            className={`absolute border-2 border-white touch-none z-20 ${
                              activeHandle === 'move' ? 'cursor-grabbing' : 'cursor-move'
                            }`}
                          >
                            {/* Subtle dashed rule-of-thirds grid clipped to the same rounded radius */}
                            {showGrid && (
                              <div
                                aria-hidden="true"
                                style={{ borderRadius: `${Math.max(0, cornerRadiusPx - 2)}px` }}
                                className="pointer-events-none absolute inset-0 overflow-hidden grid grid-cols-3 grid-rows-3"
                              >
                                <div className="border-r border-b border-dashed border-white/60" />
                                <div className="border-r border-b border-dashed border-white/60" />
                                <div className="border-b border-dashed border-white/60" />
                                <div className="border-r border-b border-dashed border-white/60" />
                                <div className="border-r border-b border-dashed border-white/60" />
                                <div className="border-b border-dashed border-white/60" />
                                <div className="border-r border-dashed border-white/60" />
                                <div className="border-r border-dashed border-white/60" />
                                <div />
                              </div>
                            )}

                            {/* 4 Circular White Corner Handles (always visible, never clipped) */}
                            <button
                              type="button"
                              aria-label="Resize crop top-left corner"
                              onPointerDown={(e) => handleCropPointerDown(e, 'nw')}
                              onPointerMove={handleCropPointerMove}
                              onPointerUp={handleCropPointerUpOrCancel}
                              onPointerCancel={handleCropPointerUpOrCancel}
                              className="absolute -top-4 -left-4 w-8 h-8 flex items-center justify-center cursor-nwse-resize touch-none z-20"
                            >
                              <span className="w-5 h-5 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.28)] pointer-events-none" />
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
                              <span className="w-5 h-5 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.28)] pointer-events-none" />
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
                              <span className="w-5 h-5 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.28)] pointer-events-none" />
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
                              <span className="w-5 h-5 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.28)] pointer-events-none" />
                            </button>

                            {/* 4 Rounded Pill-Shaped Middle Edge Handles */}
                            <button
                              type="button"
                              aria-label="Resize crop top edge"
                              onPointerDown={(e) => handleCropPointerDown(e, 'n')}
                              onPointerMove={handleCropPointerMove}
                              onPointerUp={handleCropPointerUpOrCancel}
                              onPointerCancel={handleCropPointerUpOrCancel}
                              className="absolute -top-3.5 left-1/2 -translate-x-1/2 w-12 h-7 flex items-center justify-center cursor-ns-resize touch-none z-10"
                            >
                              <span className="w-8 h-2.5 rounded-full bg-white shadow-[0_1px_5px_rgba(0,0,0,0.26)] pointer-events-none" />
                            </button>

                            <button
                              type="button"
                              aria-label="Resize crop bottom edge"
                              onPointerDown={(e) => handleCropPointerDown(e, 's')}
                              onPointerMove={handleCropPointerMove}
                              onPointerUp={handleCropPointerUpOrCancel}
                              onPointerCancel={handleCropPointerUpOrCancel}
                              className="absolute -bottom-3.5 left-1/2 -translate-x-1/2 w-12 h-7 flex items-center justify-center cursor-ns-resize touch-none z-10"
                            >
                              <span className="w-8 h-2.5 rounded-full bg-white shadow-[0_1px_5px_rgba(0,0,0,0.26)] pointer-events-none" />
                            </button>

                            <button
                              type="button"
                              aria-label="Resize crop left edge"
                              onPointerDown={(e) => handleCropPointerDown(e, 'w')}
                              onPointerMove={handleCropPointerMove}
                              onPointerUp={handleCropPointerUpOrCancel}
                              onPointerCancel={handleCropPointerUpOrCancel}
                              className="absolute top-1/2 -left-3.5 -translate-y-1/2 w-7 h-12 flex items-center justify-center cursor-ew-resize touch-none z-10"
                            >
                              <span className="w-2.5 h-8 rounded-full bg-white shadow-[0_1px_5px_rgba(0,0,0,0.26)] pointer-events-none" />
                            </button>

                            <button
                              type="button"
                              aria-label="Resize crop right edge"
                              onPointerDown={(e) => handleCropPointerDown(e, 'e')}
                              onPointerMove={handleCropPointerMove}
                              onPointerUp={handleCropPointerUpOrCancel}
                              onPointerCancel={handleCropPointerUpOrCancel}
                              className="absolute top-1/2 -right-3.5 -translate-y-1/2 w-7 h-12 flex items-center justify-center cursor-ew-resize touch-none z-10"
                            >
                              <span className="w-2.5 h-8 rounded-full bg-white shadow-[0_1px_5px_rgba(0,0,0,0.26)] pointer-events-none" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Independent Controls Bar */}
                    <div className="space-y-4 rounded-2xl bg-[#FBF9F4] border border-[#EAE5D9] p-4">
                      {/* Zoom Slider (independent of outer spacing & crop frame radius) */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs font-semibold text-[#1D3F1E]">
                          <label htmlFor="image-editor-zoom">Zoom</label>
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
                            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-full bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-[#1D3F1E] cursor-pointer"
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
                            className="flex-1 accent-[#08482D] cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => applyZoom(zoom + 0.1)}
                            aria-label="Zoom in"
                            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-full bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-[#1D3F1E] cursor-pointer"
                          >
                            <ZoomIn className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Action Buttons: Fit, Fill, Rotate, Grid, Reset */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#EAE6DC]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleModeChange('fit')}
                            aria-pressed={fitMode === 'fit'}
                            className={`inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                              fitMode === 'fit'
                                ? 'bg-[#08482D] border-[#08482D] text-white'
                                : 'bg-white border-[#EAE5D9] text-[#1D3F1E] hover:border-[#3a6b35]'
                            }`}
                          >
                            <Minimize2 className="w-3.5 h-3.5" />
                            <span>Fit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleModeChange('fill')}
                            aria-pressed={fitMode === 'fill'}
                            className={`inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                              fitMode === 'fill'
                                ? 'bg-[#08482D] border-[#08482D] text-white'
                                : 'bg-white border-[#EAE5D9] text-[#1D3F1E] hover:border-[#3a6b35]'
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
                            className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] px-2.5 rounded-full bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRotate(90)}
                            aria-label="Rotate right 90 degrees"
                            title="Rotate right 90°"
                            className="inline-flex items-center justify-center min-h-[36px] min-w-[36px] px-2.5 rounded-full bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] cursor-pointer"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowGrid((g) => !g)}
                            aria-pressed={showGrid}
                            aria-label="Toggle alignment grid"
                            title="Toggle alignment grid"
                            className={`inline-flex items-center gap-1 min-h-[36px] px-3 rounded-full border text-xs font-semibold transition-colors cursor-pointer ${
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
                            className="inline-flex items-center gap-1 min-h-[36px] px-3.5 rounded-full bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap cursor-pointer"
                          >
                            Reset
                          </button>
                        </div>
                      </div>

                      {/* Independent Corner Radius & Outer Spacing Sliders */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#EAE6DC]">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs font-semibold text-[#1D3F1E]">
                            <label htmlFor="image-editor-radius">Corner radius</label>
                            <span className="tabular-nums text-neutral-600">{cornerRadiusPx}px</span>
                          </div>
                          <input
                            id="image-editor-radius"
                            type="range"
                            min={0}
                            max={28}
                            step={1}
                            value={cornerRadiusPx}
                            onChange={(e) => setCornerRadiusPx(Number(e.target.value))}
                            className="w-full accent-[#08482D] cursor-pointer"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs font-semibold text-[#1D3F1E]">
                            <label htmlFor="image-editor-spacing">Outer spacing</label>
                            <span className="tabular-nums text-neutral-600">{outerSpacingPx}px</span>
                          </div>
                          <input
                            id="image-editor-spacing"
                            type="range"
                            min={0}
                            max={20}
                            step={1}
                            value={outerSpacingPx}
                            onChange={(e) => setOuterSpacingPx(Number(e.target.value))}
                            className="w-full accent-[#3a6b35] cursor-pointer"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Right: Live Storefront Product Card Preview */}
                  <div className="lg:col-span-5 flex flex-col items-center lg:items-stretch space-y-3">
                    <div className="w-full flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Eye className="w-4 h-4 text-[#08482D]" aria-hidden="true" />
                        <h4 className="font-display text-sm font-bold text-[#1D3F1E]">
                          Live Storefront Preview
                        </h4>
                      </div>
                      <span className="text-[11px] font-medium text-neutral-500">
                        1:1 square · exact crop
                      </span>
                    </div>

                    {/* Replica of Barely Junk Customer-Facing ProductCard */}
                    <div
                      style={{ padding: `${14 + outerSpacingPx}px` }}
                      className="w-full max-w-[310px] mx-auto rounded-[22px] border border-[#D8E3CA] bg-white shadow-[0_14px_30px_-20px_rgba(8,72,45,0.2)] transition-[padding] duration-150"
                    >
                      <div
                        style={{ borderRadius: `${cornerRadiusPx}px` }}
                        className="relative w-full aspect-square bg-white overflow-hidden flex items-center justify-center mb-3"
                      >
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
                          <span>Add to Cart</span>
                        </span>
                      </div>
                    </div>

                    <div className="w-full max-w-[310px] mx-auto rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] px-3.5 py-2.5 text-[11px] text-neutral-600 leading-relaxed space-y-1">
                      <p className="font-semibold text-[#1D3F1E]">Output specification</p>
                      <p>
                        Exports only the selected{' '}
                        <strong className="font-semibold">900 × 900</strong> square crop with
                        original colors — outer spacing and corner radius never shrink or clip the
                        saved source image.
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
