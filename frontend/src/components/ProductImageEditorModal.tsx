import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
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

const OUTPUT_CANVAS_SIZE = 900;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const DEFAULT_FIT_PADDING_PCT = 6;
const DEFAULT_FILL_PADDING_PCT = 0;

function normalizeRotation(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function drawEditedImageToCanvas(params: {
  canvas: HTMLCanvasElement;
  image: HTMLImageElement;
  fitMode: ImageFitMode;
  zoom: number;
  rotation: number;
  offsetX: number; // normalized fraction of output size (-0.5..0.5)
  offsetY: number; // normalized fraction of output size (-0.5..0.5)
  paddingPct: number;
}) {
  const { canvas, image, fitMode, zoom, rotation, offsetX, offsetY, paddingPct } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const size = canvas.width;
  const srcW = image.naturalWidth || image.width;
  const srcH = image.naturalHeight || image.height;
  if (!srcW || !srcH || !size) return;

  ctx.clearRect(0, 0, size, size);
  // Standardized pure white canvas blends seamlessly with mix-blend-multiply on #ECF2E3 cards
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, size, size);

  const normalizedRot = normalizeRotation(rotation);
  const swapDims = normalizedRot === 90 || normalizedRot === 270;
  const effectiveW = swapDims ? srcH : srcW;
  const effectiveH = swapDims ? srcW : srcH;

  const safePadding = fitMode === 'fit' ? Math.max(0, Math.min(22, paddingPct)) / 100 : 0;
  const availableSize = size * (1 - safePadding * 2);

  const baseScale =
    fitMode === 'fill'
      ? Math.max(availableSize / effectiveW, availableSize / effectiveH)
      : Math.min(availableSize / effectiveW, availableSize / effectiveH);

  const finalScale = baseScale * zoom;

  ctx.save();
  ctx.translate(size / 2 + offsetX * size, size / 2 + offsetY * size);
  ctx.rotate((normalizedRot * Math.PI) / 180);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    image,
    (-srcW * finalScale) / 2,
    (-srcH * finalScale) / 2,
    srcW * finalScale,
    srcH * finalScale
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
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originOffsetX: number;
    originOffsetY: number;
  } | null>(null);

  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');

  // Image adjustment state
  const [fitMode, setFitMode] = useState<ImageFitMode>('fit');
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [paddingPct, setPaddingPct] = useState(DEFAULT_FIT_PADDING_PCT);
  const [showGrid, setShowGrid] = useState(true);
  const [isDragging, setIsDragging] = useState(false);

  const resetAdjustments = useCallback((mode: ImageFitMode = 'fit') => {
    setFitMode(mode);
    setZoom(1);
    setRotation(0);
    setOffsetX(0);
    setOffsetY(0);
    setPaddingPct(mode === 'fit' ? DEFAULT_FIT_PADDING_PCT : DEFAULT_FILL_PADDING_PCT);
    setApplyError('');
  }, []);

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
    resetAdjustments('fit');

    loadImageSourceForEditor(sourceUrl)
      .then((img) => {
        if (cancelled) return;
        setLoadedImage(img);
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
  }, [open, resetAdjustments, sourceUrl]);

  // Redraw both the interactive editor canvas and the live storefront card preview canvas
  useEffect(() => {
    if (!open || loadingImage || !loadedImage) return;

    if (stageCanvasRef.current) {
      drawEditedImageToCanvas({
        canvas: stageCanvasRef.current,
        image: loadedImage,
        fitMode,
        zoom,
        rotation,
        offsetX,
        offsetY,
        paddingPct,
      });
    }
    if (previewCanvasRef.current) {
      drawEditedImageToCanvas({
        canvas: previewCanvasRef.current,
        image: loadedImage,
        fitMode,
        zoom,
        rotation,
        offsetX,
        offsetY,
        paddingPct,
      });
    }
  }, [fitMode, loadedImage, loadingImage, offsetX, offsetY, open, paddingPct, rotation, zoom]);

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

  const handleModeChange = (nextMode: ImageFitMode) => {
    setFitMode(nextMode);
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setPaddingPct(nextMode === 'fit' ? DEFAULT_FIT_PADDING_PCT : DEFAULT_FILL_PADDING_PCT);
  };

  const handleZoomChange = (nextZoom: number) => {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(nextZoom * 100) / 100));
    setZoom(clamped);
  };

  const handleRotate = (delta: number) => {
    setRotation((prev) => normalizeRotation(prev + delta));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!loadedImage || applying) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originOffsetX: offsetX,
      originOffsetY: offsetY,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    setOffsetX(Math.max(-0.85, Math.min(0.85, drag.originOffsetX + dx)));
    setOffsetY(Math.max(-0.85, Math.min(0.85, drag.originOffsetY + dy)));
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStateRef.current = null;
    setIsDragging(false);
  };

  // Attach a non-passive wheel listener so scroll-to-zoom prevents modal scrolling cleanly
  useEffect(() => {
    const canvas = stageCanvasRef.current;
    if (!canvas || !open || loadingImage || !loadedImage || applying) return;

    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      setZoom((prev) =>
        Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round((prev + delta) * 100) / 100))
      );
    };

    canvas.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onNativeWheel);
    };
  }, [applying, loadedImage, loadingImage, open]);

  const handleApplyAndSave = async () => {
    if (!loadedImage || applying) return;
    setApplying(true);
    setApplyError('');
    try {
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = OUTPUT_CANVAS_SIZE;
      exportCanvas.height = OUTPUT_CANVAS_SIZE;
      drawEditedImageToCanvas({
        canvas: exportCanvas,
        image: loadedImage,
        fitMode,
        zoom,
        rotation,
        offsetX,
        offsetY,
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
                  Drag to reposition, scroll or slide to zoom, and frame inside a crisp 1:1 square
                  canvas{imageDimensionsLabel ? ` · Original ${imageDimensionsLabel}` : ''}.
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
                  {/* Left: Interactive 1:1 Crop Canvas & Controls */}
                  <div className="lg:col-span-7 space-y-4">
                    <div className="relative mx-auto w-full max-w-[420px] aspect-square rounded-2xl bg-[#ECF2E3] border border-[#D8E3CA] overflow-hidden shadow-xs select-none touch-none">
                      <canvas
                        ref={stageCanvasRef}
                        width={600}
                        height={600}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUpOrCancel}
                        onPointerCancel={handlePointerUpOrCancel}
                        aria-label="Interactive product image crop canvas"
                        className={`w-full h-full block ${
                          isDragging ? 'cursor-grabbing' : 'cursor-grab'
                        }`}
                      />

                      {/* Rule-of-thirds & safe margin guides */}
                      {showGrid && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0"
                        >
                          <div className="absolute inset-0 grid grid-cols-3 grid-rows-3">
                            <div className="border-r border-b border-[#1D3F1E]/18" />
                            <div className="border-r border-b border-[#1D3F1E]/18" />
                            <div className="border-b border-[#1D3F1E]/18" />
                            <div className="border-r border-b border-[#1D3F1E]/18" />
                            <div className="border-r border-b border-[#1D3F1E]/18" />
                            <div className="border-b border-[#1D3F1E]/18" />
                            <div className="border-r border-[#1D3F1E]/18" />
                            <div className="border-r border-[#1D3F1E]/18" />
                            <div />
                          </div>
                          {/* Center crosshair dot for effortless packaging alignment */}
                          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5">
                            <span className="absolute left-1/2 top-0 bottom-0 w-px -translate-x-1/2 bg-[#08482D]/35" />
                            <span className="absolute top-1/2 left-0 right-0 h-px -translate-y-1/2 bg-[#08482D]/35" />
                          </div>
                          {/* Safe breathing frame for product packaging */}
                          <div className="absolute inset-[6%] rounded-xl border border-dashed border-[#08482D]/30" />
                        </div>
                      )}

                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute bottom-2.5 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/90 border border-[#D8E3CA] text-[11px] font-medium text-[#1D3F1E] shadow-xs"
                      >
                        <Move className="w-3 h-3 text-[#3a6b35]" />
                        <span>Drag to reposition</span>
                      </div>
                    </div>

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
                            onClick={() => resetAdjustments('fit')}
                            className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-xl bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-xs font-semibold text-[#1D3F1E] whitespace-nowrap cursor-pointer"
                          >
                            Reset
                          </button>
                        </div>
                      </div>

                      {/* Row 2: Zoom Slider */}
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
                            onClick={() => handleZoomChange(zoom - 0.1)}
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
                            onChange={(e) => handleZoomChange(Number(e.target.value))}
                            className="flex-1 accent-[#1D3F1E] cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => handleZoomChange(zoom + 0.1)}
                            aria-label="Zoom in"
                            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-xl bg-white border border-[#EAE5D9] hover:border-[#3a6b35] text-[#1D3F1E] cursor-pointer"
                          >
                            <ZoomIn className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Row 3: Packaging Spacing / Padding (Fit mode only) */}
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
                          <p className="text-[11px] text-neutral-500">
                            Keeps product packaging centered with balanced breathing room so nothing
                            gets cut off on storefront cards.
                          </p>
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
                        1:1 square · object-contain
                      </span>
                    </div>

                    {/* Replica of Barely Junk Customer-Facing ProductCard */}
                    <div className="w-full max-w-[290px] mx-auto rounded-[22px] border border-[#D8E3CA] bg-white p-3.5 shadow-[0_14px_30px_-20px_rgba(8,72,45,0.22)]">
                      <div className="relative w-full aspect-square rounded-[12px] bg-[#ECF2E3] overflow-hidden flex items-center justify-center p-3 mb-2.5">
                        <canvas
                          ref={previewCanvasRef}
                          width={420}
                          height={420}
                          aria-label="Live customer storefront card preview"
                          className="w-full h-full object-contain object-center mix-blend-multiply"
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
                        Saved on a standardized <strong className="font-semibold">900 × 900</strong>{' '}
                        white square canvas and compressed automatically for fast loading across the
                        storefront.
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
