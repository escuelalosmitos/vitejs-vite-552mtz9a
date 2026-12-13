import { previewFollowup, previewScenario } from '../server/previewEdea.mjs';

const disabled = () => new Response(null, { status: 404 });
export const GET = process.env.VERCEL_ENV === 'preview' ? previewFollowup : disabled;
export const POST = process.env.VERCEL_ENV === 'preview' ? previewFollowup : disabled;
export const PUT = process.env.VERCEL_ENV === 'preview' ? previewScenario : disabled;
