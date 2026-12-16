import { productionContactSyncHandler } from '../server/contactSyncHandler.mjs';

export const config = { maxDuration: 60 };
export const POST = productionContactSyncHandler(process.env) || (() => Response.json({
  error: 'La agenda de Google aún no está configurada.'
}, { status: 503, headers: { 'Cache-Control': 'private, no-store' } }));
