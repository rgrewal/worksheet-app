import sharp from 'sharp'

/**
 * Makes an uploaded picture safe to hand to PDFKit and to our pixel code:
 *   - phone photos are often stored sideways with an EXIF "turn me" tag, which not
 *     every reader follows, so the turn is applied to the pixels
 *   - PDFKit only reads PNG and JPEG, so WEBP is converted
 * Pictures that need neither are returned untouched.
 */
export async function normaliseUploadedImage(
  buffer: Buffer,
  mimeType: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const { format, orientation = 1, hasAlpha } = await sharp(buffer).metadata()
  const readable = format === 'png' || format === 'jpeg'
  if (readable && orientation === 1) return { buffer, mimeType }

  const upright = sharp(buffer).rotate()
  return hasAlpha
    ? { buffer: await upright.png().toBuffer(), mimeType: 'image/png' }
    : { buffer: await upright.jpeg({ quality: 92 }).toBuffer(), mimeType: 'image/jpeg' }
}
