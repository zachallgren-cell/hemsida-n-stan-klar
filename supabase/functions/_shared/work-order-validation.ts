export const PHOTO_LIMIT = 5 * 1024 * 1024;
export function validatePhoto(bytes: Uint8Array, mime: string) {
  if (!bytes.length || bytes.length > PHOTO_LIMIT) throw new Error('Bilden måste vara mellan 1 byte och 5 MB.');
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const png = [137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v);
  const webp = String.fromCharCode(...bytes.slice(0,4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8,12)) === 'WEBP';
  if (!(mime === 'image/jpeg' && jpeg || mime === 'image/png' && png || mime === 'image/webp' && webp)) throw new Error('Välj en JPEG-, PNG- eller WebP-bild med giltigt filinnehåll.');
}
export function validatePractical(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Ogiltiga praktiska uppgifter.');
  const choices: Record<string,string[]> = {opens_inside:['yes','no','unknown'],outdoor_water:['yes','no','unknown'],access:['customer_home','contact_required','accessible','unknown'],home:['yes','no','unknown']};
  const result: Record<string,string> = {};
  for (const [key, answer] of Object.entries(value)) {
    if (!choices[key]?.includes(String(answer))) throw new Error('Ogiltiga praktiska uppgifter.');
    result[key] = String(answer);
  }
  return result;
}
