// Vercel runs the API as one serverless function; vercel.json sends every /api/* request here.
import { createApp } from '../src/app';

export default createApp();
