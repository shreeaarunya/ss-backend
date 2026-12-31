// What works right now: for how messages go out, the website's wording and the admin panel.
import { missingKeys } from '../config/env';
import { whatsappLive } from './whatsapp';

export const features = () => ({ whatsapp: whatsappLive(), email: !missingKeys.email.length, uploads: !missingKeys.uploads.length });
