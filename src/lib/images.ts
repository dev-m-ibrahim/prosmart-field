/**
 * تصغير الصور قبل الرفع: أقصى طول/عرض 1600 بكسل وضغط JPEG 80%.
 * ده أكبر توفير في مساحة التخزين — صورة الموبايل 3 ميجا بتنزل لحوالي 250 كيلو من غير ما تبان مختلفة على الشاشة.
 * لو حصل أي خطأ في القراءة (مثلًا HEIC مش مدعوم)، بنرفع الملف زي ما هو.
 */
export const IMG_MAX = 1600;
export const IMG_QUALITY = 0.8;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
}

export async function shrinkImage(file: File, max = IMG_MAX, quality = IMG_QUALITY): Promise<File> {
  if (!file.type.startsWith('image/')) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) return file;
    const scale = Math.min(1, max / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#fff'; // الصور الشفافة بتطلع بخلفية بيضا في JPEG
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, 'image/jpeg', quality));
    if (!blob || blob.size >= file.size) return file; // مش هيوفر: سيب الأصل
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** يحول صورة base64 لصورة أصغر (JPEG) — للتوقيع: لو الصورة أكبر من الحد، بنصغرها. */
export async function shrinkDataUrl(dataUrl: string, max = 600, quality = 0.75): Promise<string> {
  try {
    const img = await loadImage(dataUrl);
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    const scale = Math.min(1, max / Math.max(w0, h0));
    if (scale >= 1 && dataUrl.length < 60000) return dataUrl;
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w0 * scale));
    cv.height = Math.max(1, Math.round(h0 * scale));
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', quality);
  } catch {
    return dataUrl;
  }
}
