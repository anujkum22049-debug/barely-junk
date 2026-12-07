import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Package } from 'lucide-react';

interface ProductImageProps {
  src: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  fetchPriority?: 'high' | 'low' | 'auto';
  decoding?: 'sync' | 'async' | 'auto';
  width?: number;
  height?: number;
  sizes?: string;
}

export const ProductImage: React.FC<ProductImageProps> = ({
  src,
  alt,
  className = '',
  loading = 'lazy',
  fetchPriority,
  decoding = 'async',
  width,
  height,
  sizes,
}) => {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setFailed(false);
    setRetryCount(0);
    setLoaded(false);
  }, [src]);

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [src, retryCount]);

  useEffect(() => {
    if (!failed || retryCount >= 1 || !src) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const timer = window.setTimeout(() => {
      setFailed(false);
      setRetryCount((c) => c + 1);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [failed, retryCount, src]);

  if ((failed && retryCount >= 1) || !src) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-[#f3efe6] text-neutral-500 p-4 text-center ${className}`}
        role="img"
        aria-label={alt}
      >
        <Package className="w-8 h-8 mb-2 text-[#3a6b35]" />
        <span className="text-xs font-medium text-neutral-700 line-clamp-2">{alt}</span>
      </div>
    );
  }

  const effectiveSrc =
    retryCount > 0
      ? `${src}${src.includes('?') ? '&' : '?'}r=${retryCount}`
      : src;

  return (
    <div className="relative w-full h-full flex items-center justify-center">
      {!loaded && (
        <div
          aria-hidden="true"
          className="absolute inset-1 rounded-lg bg-[#F6F3EA] animate-pulse"
        />
      )}
      <img
        ref={imgRef}
        src={effectiveSrc}
        alt={alt}
        loading={loading}
        fetchPriority={fetchPriority}
        width={width}
        height={height}
        sizes={sizes}
        decoding={decoding}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className={`${className} transition-opacity duration-200 ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
};
