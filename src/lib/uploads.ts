// Photos go to Cloudinary. The admin panel uploads straight from the browser with a short-lived
// signature from here, so large files never pass through the API.
import { v2 as cloudinary } from 'cloudinary';
import { env, missingKeys } from '../config/env';
import { HttpError, logger } from './core';

if (!missingKeys.uploads.length) {
  cloudinary.config({ cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET, secure: true });
}

export function signUpload(subfolder: 'library' | 'customers') {
  if (missingKeys.uploads.length) throw new HttpError(503, 'Photo uploads are not set up yet. Add the Cloudinary keys to the server settings.');
  const timestamp = Math.round(Date.now() / 1000);
  const folder = `${env.CLOUDINARY_FOLDER}/${subfolder}`;
  const signature = cloudinary.utils.api_sign_request({ timestamp, folder }, env.CLOUDINARY_API_SECRET!);
  return { url: `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/image/upload`, apiKey: env.CLOUDINARY_API_KEY, timestamp, folder, signature };
}

/** Stores a customer's photo (a data URL from the browser). Without Cloudinary it stays in the record. */
export async function storeCustomerPhoto(dataUrl: string | undefined): Promise<string | undefined> {
  if (!dataUrl) return undefined;
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl)) throw new HttpError(400, 'The photo must be a JPG, PNG or WebP image.');
  if (dataUrl.length > 2_800_000) throw new HttpError(413, 'The photo is too large. Please choose a smaller one.');
  if (missingKeys.uploads.length) return dataUrl;
  try {
    const r = await cloudinary.uploader.upload(dataUrl, { folder: `${env.CLOUDINARY_FOLDER}/customers`, resource_type: 'image' });
    return r.secure_url;
  } catch (err) {
    logger.error({ err }, 'Customer photo upload failed; keeping it in the record');
    return dataUrl;
  }
}

/** Deletes library photos from Cloudinary when the owner removes them. */
export async function deletePhotos(publicIds: string[]): Promise<void> {
  if (missingKeys.uploads.length || !publicIds.length) return;
  await Promise.all(publicIds.map((id) => cloudinary.uploader.destroy(id).catch((err) => logger.warn({ err, id }, 'Could not delete photo'))));
}
