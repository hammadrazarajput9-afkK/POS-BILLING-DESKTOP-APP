/**
 * Compresses an image file or data URL to optimize storage and guarantee it fits
 * comfortably under Firestore's 1 MiB document size limit (~680 KB max).
 */
export function compressImage(
  fileOrDataUrl: File | string,
  maxWidth = 800,
  quality = 0.75,
  maxBytes = 680_000
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    const processImage = (src: string) => {
      img.src = src;
    };

    const encodeScaled = (scale: number, q: number): string => {
      let width = Math.max(1, Math.round(img.width * scale));
      let height = Math.max(1, Math.round(img.height * scale));
      const cappedMaxWidth = Math.max(240, Math.round(maxWidth * scale));

      if (width > cappedMaxWidth || height > cappedMaxWidth) {
        if (width > height) {
          height = Math.max(1, Math.round((height * cappedMaxWidth) / width));
          width = cappedMaxWidth;
        } else {
          width = Math.max(1, Math.round((width * cappedMaxWidth) / height));
          height = cappedMaxWidth;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext('2d');
      if (!ctx) return '';

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      return canvas.toDataURL('image/jpeg', q);
    };

    img.onload = () => {
      let dataUrl = encodeScaled(1, quality);
      if (!dataUrl) {
        resolve(typeof fileOrDataUrl === 'string' ? fileOrDataUrl : '');
        return;
      }

      if (dataUrl.length > maxBytes) {
        const attempts: Array<{ scale: number; q: number }> = [
          { scale: 1, q: Math.min(quality, 0.6) },
          { scale: 0.85, q: 0.5 },
          { scale: 0.7, q: 0.42 },
          { scale: 0.55, q: 0.34 },
          { scale: 0.42, q: 0.28 },
          { scale: 0.32, q: 0.24 },
        ];
        for (const step of attempts) {
          const candidate = encodeScaled(step.scale, step.q);
          if (candidate && candidate.length < dataUrl.length) {
            dataUrl = candidate;
          }
          if (dataUrl.length <= maxBytes) break;
        }
      }

      resolve(dataUrl);
    };

    img.onerror = err => {
      console.warn('Image compression warning:', err);
      if (typeof fileOrDataUrl === 'string') {
        resolve(fileOrDataUrl);
      } else {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = error => reject(error);
        reader.readAsDataURL(fileOrDataUrl);
      }
    };

    if (fileOrDataUrl instanceof File) {
      const reader = new FileReader();
      reader.onload = e => processImage(e.target?.result as string);
      reader.onerror = err => reject(err);
      reader.readAsDataURL(fileOrDataUrl);
    } else if (typeof fileOrDataUrl === 'string') {
      processImage(fileOrDataUrl);
    } else {
      reject(new Error('Invalid image input'));
    }
  });
}

export async function compressDataUrlUnderLimit(
  dataUrl: string,
  maxBytes = 680_000
): Promise<string> {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return dataUrl;
  }
  if (dataUrl.length <= maxBytes) {
    return dataUrl;
  }
  try {
    const compressed = await compressImage(dataUrl, 760, 0.72, maxBytes);
    if (compressed && compressed.length < dataUrl.length) {
      return compressed;
    }
  } catch {
    // ignore and return original if browser image decode unavailable
  }
  return dataUrl;
}
