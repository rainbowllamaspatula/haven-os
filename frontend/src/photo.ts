// Downscale on-device: canvas re-encode, longest edge ≤ maxEdge, webp with a
// jpeg fallback where webp encoding is unavailable. Throws an honest message
// when the file can't decode or is still over the cap after encoding. Shared
// by the Front Room's photo chips and the Gallery's one-off reference.
export async function downscalePhoto(
  file: File,
  maxEdge: number,
  maxBytes: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  let bitmap: ImageBitmap;
  try {
    // from-image honours EXIF orientation — a phone photo must not land sideways.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error("couldn't read that photo");
  }
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error("couldn't process that photo");
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const encode = (type: string) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85));
  let blob = await encode('image/webp');
  if (!blob || blob.type !== 'image/webp') blob = await encode('image/jpeg');
  if (!blob) throw new Error("couldn't encode that photo");
  if (blob.size > maxBytes) {
    const mb = (n: number) => (n / 1024 / 1024).toFixed(n % (1024 * 1024) ? 1 : 0);
    throw new Error(`still ${mb(blob.size)} MB after downscaling — ${mb(maxBytes)} MB is the cap`);
  }
  return { blob, width, height };
}
