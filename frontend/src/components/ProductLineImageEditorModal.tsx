import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Loader2,
  Move,
  RotateCcw,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  PRODUCT_LINE_CARD_HEIGHT,
  PRODUCT_LINE_CARD_WIDTH,
} from '../../../shared/catalogInterleave.ts';
import type { Product } from '../types';
import {
  compressCanvasForUpload,
  loadImageSourceForEditor,
  readFileAsDataUrl,
} from '../utils/imageUpload';
import { EASE_OUT_EXPO } from './MotionPrimitives';

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const MAX_SOURCE_FILE_BYTES = 20 * 1024 * 1024;
const OUTPUT_WIDTH = PRODUCT_LINE_CARD_WIDTH * 3; // 528px (3x Retina)
const OUTPUT_HEIGHT = PRODUCT_LINE_CARD_HEIGHT * 3; // 726px (exact 176:242 moving line ratio)
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const STAGE_WIDTH = 264;
const STAGE_HEIGHT = Math.round((STAGE_WIDTH * PRODUCT_LINE_CARD_HEIGHT) / PRODUCT_LINE_CARD_WIDTH); // 363px

export interface ProductLineImageEditorModalProps {
  open: boolean;
  product: Product | null;
  saving?: boolean;
  onCancel: () => void;
  onSaveUpload: (payload: { mimeType: 'image/webp' | 'image/jpeg'; dataBase64: string }) => Promise<void>;
  onRemoveSpecialImage: () => Promise<void>;
}

interface PanOffset {
  x: number;
  y: number;
}

function computeCoverLayout(
  imgW: number,
  imgH: number,
  frameW: number,
  frameH: number,
  zoom: number
): { drawW: number; drawH: number; maxPanX: number; maxPanY: number } {
  if (imgW <= 0 || imgH <= 0) {
    return { drawW: frameW, drawH: frameH, maxPanX: 0, maxPanY: 0 };
  }
  const baseScale = Math.max(frameW / imgW, frameH / imgH);
  const scale = baseScale * Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  return {
    drawW,
    drawH,
    maxPanX: Math.max(0, (drawW - frameW) / 2),
    maxPanY: Math.max(0, (drawH - frameH) / 2),
  };
}

function clampPan(pan: PanOffset, maxPanX: number, maxPanY: number): PanOffset {
  return {
    x: Math.max(-maxPanX, Math.min(maxPanX, pan.x)),
    y: Math.max(-maxPanY, Math.min(maxPanY, pan.y)),
  };
}

export const ProductLineImageEditorModal: React.FC<ProductLineImageEditorModalProps> = ({
  open,
  product,
  saving = false,
  onCancel,
  onSaveUpload,
  onRemoveSpecialImage,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
  }>({ active: false, pointerId: -1, startX: 0, startY: 0, startPanX: 0, startPanY: 0 });

  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [sourceBytes, setSourceBytes] = useState<number>(0);
  const [hasNewFile, setHasNewFile] = useState(false);
  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [imageError, setImageError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<PanOffset>({ x: 0, y: 0 });

  const hasSpecialImage = Boolean(product?.productLineImage?.trim());

  // Initialize editor source when modal opens for a product
  useEffect(() => {
    if (!open || !product) return;
    setImageError('');
    setHasNewFile(false);
    setSourceBytes(0);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    const initialUrl = product.productLineImage?.trim() || product.image;
    setSourceUrl(initialUrl || null);
  }, [open, product]);

  // Decode image for interactive canvas crop/pan/export
  useEffect(() => {
    if (!open || !sourceUrl) {
      setLoadedImage(null);
      return;
    }
    let cancelled = false;
    setLoadingImage(true);
    setImageError('');

    loadImageSourceForEditor(sourceUrl)
      .then((img) => {
        if (cancelled) return;
        setLoadedImage(img);
        setLoadingImage(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadedImage(null);
        setLoadingImage(false);
        setImageError(
          err instanceof Error
            ? err.message
            : 'Unable to load this image for cropping. Please upload a new image file.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [open, sourceUrl]);

  // Close with Escape key
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel, saving]);

  const stageLayout = useMemo(() => {
    if (!loadedImage) {
      return { drawW: STAGE_WIDTH, drawH: STAGE_HEIGHT, maxPanX: 0, maxPanY: 0 };
    }
    return computeCoverLayout(
      loadedImage.naturalWidth || loadedImage.width,
      loadedImage.naturalHeight || loadedImage.height,
      STAGE_WIDTH,
      STAGE_HEIGHT,
      zoom
    );
  }, [loadedImage, zoom]);

  const clampedPan = useMemo(
    () => clampPan(pan, stageLayout.maxPanX, stageLayout.maxPanY),
    [pan, stageLayout.maxPanX, stageLayout.maxPanY]
  );

  // Render interactive crop canvas + live moving-product-line card preview
  useEffect(() => {
    const drawToCanvas = (canvas: HTMLCanvasElement | null, width: number, height: number) => {
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#E4ECDA';
      ctx.fillRect(0, 0, width, height);
      if (!loadedImage) return;

      const scaleRatioX = width / STAGE_WIDTH;
      const scaleRatioY = height / STAGE_HEIGHT;
      const drawW = stageLayout.drawW * scaleRatioX;
      const drawH = stageLayout.drawH * scaleRatioY;
      const x = (width - drawW) / 2 + clampedPan.x * scaleRatioX;
      const y = (height - drawH) / 2 + clampedPan.y * scaleRatioY;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(loadedImage, x, y, drawW, drawH);
    };

    drawToCanvas(stageCanvasRef.current, STAGE_WIDTH, STAGE_HEIGHT);
    drawToCanvas(previewCanvasRef.current, PRODUCT_LINE_CARD_WIDTH * 2, PRODUCT_LINE_CARD_HEIGHT * 2);
  }, [loadedImage, stageLayout, clampedPan]);

  const handleFileSelected = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type.toLowerCase())) {
      setImageError('Please choose a PNG, JPG, JPEG, WebP, GIF, or AVIF image.');
      return;
    }
    if (file.size === 0) {
      setImageError('Selected image file is empty.');
      return;
    }
    if (file.size > MAX_SOURCE_FILE_BYTES) {
      setImageError('Image file is larger than 20 MB. Please choose a smaller image.');
      return;
    }

    try {
      const dataUrl = await readFileAsDataUrl(file);
      setImageError('');
      setHasNewFile(true);
      setSourceBytes(file.size);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setSourceUrl(dataUrl);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Unable to read selected image file.');
    }
  }, []);

  const handleZoomChange = useCallback(
    (nextZoomRaw: number) => {
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomRaw.toFixed(2))));
      setZoom(nextZoom);
      if (loadedImage) {
        const nextLayout = computeCoverLayout(
          loadedImage.naturalWidth || loadedImage.width,
          loadedImage.naturalHeight || loadedImage.height,
          STAGE_WIDTH,
          STAGE_HEIGHT,
          nextZoom
        );
        setPan((prev) => clampPan(prev, nextLayout.maxPanX, nextLayout.maxPanY));
      }
    },
    [loadedImage]
  );

  const handleResetTransform = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!loadedImage || saving) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: clampedPan.x,
        startPanY: clampedPan.y,
      };
    },
    [loadedImage, saving, clampedPan.x, clampedPan.y]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const state = dragRef.current;
      if (!state.active || state.pointerId !== e.pointerId) return;
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      setPan(
        clampPan(
          { x: state.startPanX + dx, y: state.startPanY + dy },
          stageLayout.maxPanX,
          stageLayout.maxPanY
        )
      );
    },
    [stageLayout.maxPanX, stageLayout.maxPanY]
  );

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.pointerId === e.pointerId) {
      dragRef.current.active = false;
      dragRef.current.pointerId = -1;
    }
  }, []);

  const handleSave = useCallback(async () => {
    if (!loadedImage || saving) return;
    setImageError('');
    try {
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = OUTPUT_WIDTH;
      exportCanvas.height = OUTPUT_HEIGHT;
      const ctx = exportCanvas.getContext('2d');
      if (!ctx) {
        throw new Error('Browser image processing is unavailable.');
      }

      ctx.fillStyle = '#E4ECDA';
      ctx.fillRect(0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
      const scaleRatioX = OUTPUT_WIDTH / STAGE_WIDTH;
      const scaleRatioY = OUTPUT_HEIGHT / STAGE_HEIGHT;
      const drawW = stageLayout.drawW * scaleRatioX;
      const drawH = stageLayout.drawH * scaleRatioY;
      const x = (OUTPUT_WIDTH - drawW) / 2 + clampedPan.x * scaleRatioX;
      const y = (OUTPUT_HEIGHT - drawH) / 2 + clampedPan.y * scaleRatioY;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(loadedImage, x, y, drawW, drawH);

      const compressed = await compressCanvasForUpload(
        exportCanvas,
        sourceBytes > 0 ? sourceBytes : OUTPUT_WIDTH * OUTPUT_HEIGHT,
        { maxDimension: OUTPUT_HEIGHT, targetBytes: 180 * 1024 }
      );

      await onSaveUpload({
        mimeType: compressed.mimeType,
        dataBase64: compressed.dataBase64,
      });
    } catch (err) {
      setImageError(
        err instanceof Error ? err.message : 'Unable to save Product Line image. Please try again.'
      );
    }
  }, [loadedImage, saving, stageLayout, clampedPan, sourceBytes, onSaveUpload]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && product && (
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[120] bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-line-image-editor-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) onCancel();
          }}
        >
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.97, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
            transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
            className="w-full max-w-3xl bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] shadow-2xl overflow-hidden my-auto"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-[#EAE6DC] dark:border-[#353A41] flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h2
                  id="product-line-image-editor-title"
                  className="font-display text-base sm:text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate"
                >
                  Edit Product Line Image
                </h2>
                <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] truncate mt-0.5">
                  {product.name} · Shown only in the homepage moving product line ({PRODUCT_LINE_CARD_WIDTH}×{PRODUCT_LINE_CARD_HEIGHT} ratio)
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={onCancel}
                aria-label="Close image editor"
                className="w-9 h-9 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] text-neutral-600 dark:text-[#B8C0C8] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] hover:bg-[#FBF9F4] dark:hover:bg-[#2D3238] flex items-center justify-center cursor-pointer disabled:opacity-50 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Editor Body */}
            <div className="p-5 sm:p-6 grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
              {/* Left: Crop / Zoom / Pan Stage */}
              <div className="md:col-span-7 flex flex-col items-center">
                <div className="w-full flex flex-wrap items-center justify-between gap-2 mb-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                    onChange={handleFileSelected}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#255226] dark:hover:bg-[#287B4C] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{hasNewFile ? 'Choose Another Image' : 'Upload Special Image'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={saving || !loadedImage}
                    onClick={handleResetTransform}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F3EFE4] dark:hover:bg-[#31363D] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                </div>

                <div
                  className="relative rounded-2xl overflow-hidden border border-[#D8E3CA] dark:border-[#3A5A46] bg-[#E4ECDA] dark:bg-[#2C3530] shadow-xs select-none"
                  style={{ width: `${STAGE_WIDTH}px`, height: `${STAGE_HEIGHT}px`, maxWidth: '100%' }}
                >
                  <canvas
                    ref={stageCanvasRef}
                    width={STAGE_WIDTH}
                    height={STAGE_HEIGHT}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    className={`w-full h-full block touch-none ${
                      loadedImage ? 'cursor-grab active:cursor-grabbing' : ''
                    }`}
                  />

                  {/* Subtle rule-of-thirds crop guide */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 border border-white/60 rounded-2xl"
                  >
                    <div className="absolute inset-x-0 top-1/3 border-t border-white/25" />
                    <div className="absolute inset-x-0 top-2/3 border-t border-white/25" />
                    <div className="absolute inset-y-0 left-1/3 border-l border-white/25" />
                    <div className="absolute inset-y-0 left-2/3 border-l border-white/25" />
                  </div>

                  {loadingImage && (
                    <div className="absolute inset-0 bg-white/75 dark:bg-[#262A2F]/80 flex flex-col items-center justify-center gap-2 text-xs text-neutral-700 dark:text-[#D5DCE2] font-medium">
                      <Loader2 className="w-5 h-5 animate-spin text-[#1D3F1E] dark:text-[#F4F6F4]" />
                      <span>Loading image…</span>
                    </div>
                  )}
                </div>

                <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-neutral-600 dark:text-[#B8C0C8]">
                  <Move className="w-3.5 h-3.5 text-neutral-500 dark:text-[#9AA3AD]" />
                  <span>Drag inside the frame to reposition</span>
                </p>

                {/* Zoom Controls */}
                <div className="w-full max-w-[300px] mt-4 flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={saving || !loadedImage || zoom <= MIN_ZOOM}
                    onClick={() => handleZoomChange(zoom - 0.15)}
                    aria-label="Zoom out"
                    className="w-9 h-9 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F3EFE4] dark:hover:bg-[#31363D] flex items-center justify-center text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-40 shrink-0"
                  >
                    <ZoomOut className="w-4 h-4" />
                  </button>
                  <input
                    type="range"
                    min={MIN_ZOOM}
                    max={MAX_ZOOM}
                    step={0.05}
                    value={zoom}
                    disabled={saving || !loadedImage}
                    aria-label="Zoom level"
                    onChange={(e) => handleZoomChange(Number(e.target.value))}
                    className="flex-1 accent-[#1D3F1E] cursor-pointer disabled:opacity-40"
                  />
                  <button
                    type="button"
                    disabled={saving || !loadedImage || zoom >= MAX_ZOOM}
                    onClick={() => handleZoomChange(zoom + 0.15)}
                    aria-label="Zoom in"
                    className="w-9 h-9 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F3EFE4] dark:hover:bg-[#31363D] flex items-center justify-center text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-40 shrink-0"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>
                  <span className="w-11 text-right text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] tabular-nums shrink-0">
                    {zoom.toFixed(1)}×
                  </span>
                </div>

                {imageError && (
                  <div
                    role="alert"
                    className="mt-3 w-full p-3 rounded-xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-300"
                  >
                    {imageError}
                  </div>
                )}
              </div>

              {/* Right: Exact Moving Product Line Card Preview */}
              <div className="md:col-span-5 flex flex-col items-center md:border-l md:border-[#EAE6DC] md:pl-6">
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-neutral-500 dark:text-[#9AA3AD] mb-3 self-start md:self-center">
                  Moving Line Preview
                </p>

                <div
                  className="relative rounded-[16px] bg-[#E4ECDA] dark:bg-[#2C3530] overflow-hidden shadow-[0_16px_34px_-16px_rgba(8,72,45,0.34)]"
                  style={{ width: `${PRODUCT_LINE_CARD_WIDTH}px`, height: `${PRODUCT_LINE_CARD_HEIGHT}px` }}
                >
                  <canvas
                    ref={previewCanvasRef}
                    width={PRODUCT_LINE_CARD_WIDTH * 2}
                    height={PRODUCT_LINE_CARD_HEIGHT * 2}
                    className="w-full h-full block object-cover"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[30%] bg-gradient-to-t from-[#062C1C]/88 via-[#08482D]/36 to-transparent"
                  />
                  <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center justify-between gap-2">
                    <p className="font-display text-[14px] font-bold tracking-tight text-white leading-tight truncate">
                      {product.shortName || product.name}
                    </p>
                    <span
                      aria-hidden="true"
                      className="w-6 h-6 rounded-full bg-white/24 backdrop-blur-md border border-white/35 text-white flex items-center justify-center shrink-0"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>

                <p className="mt-4 text-xs text-neutral-600 dark:text-[#B8C0C8] text-center leading-relaxed max-w-[240px]">
                  Your original product image on the Shop, Categories, and Product Detail pages will not be changed.
                </p>

                {hasSpecialImage && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void onRemoveSpecialImage()}
                    className="mt-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/80 text-xs font-semibold text-red-700 dark:text-red-300 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Use Original Image</span>
                  </button>
                )}
              </div>
            </div>

            {/* Footer */}
            <div className="px-5 py-4 border-t border-[#EAE6DC] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={saving}
                onClick={onCancel}
                className="px-4 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-white dark:bg-[#262A2F] hover:bg-neutral-50 dark:hover:bg-[#31363D] text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || !loadedImage || loadingImage}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#255226] dark:hover:bg-[#287B4C] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{saving ? 'Saving…' : 'Save Image'}</span>
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};
