import { googleLearningHandler } from '../server/learningFollowupGoogle.mjs';

const handler = googleLearningHandler(process.env);
const unavailable = () => Response.json({ error: 'El seguimiento individual todavía no está activado.' }, {
  status: 503,
  headers: { 'Cache-Control': 'private, no-store' }
});

export const GET = handler || unavailable;
export const POST = handler || unavailable;
