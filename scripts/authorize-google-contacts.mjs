import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { contactsScope, userInfoUrl } from '../server/googlePeopleContacts.mjs';

class SetupError extends Error {}

async function authorize() {
  const [desktopFile, expectedEmail, secretFile] = process.argv.slice(2);
  if (!desktopFile || !expectedEmail || !secretFile || !secretFile.endsWith('.local')) {
    throw new SetupError('Uso: node scripts/authorize-google-contacts.mjs <cliente-escritorio.json> <correo-agenda> <secreto.local>');
  }
  const { installed } = JSON.parse(await readFile(desktopFile, 'utf8'));
  if (!installed?.client_id || !installed?.client_secret) throw new SetupError('Se necesita un cliente OAuth de tipo Aplicación de escritorio.');

  const oauth = new OAuth2Client(installed.client_id, installed.client_secret);
  const state = randomBytes(32).toString('hex');
  const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const redirect = `http://127.0.0.1:${server.address().port}/`;
  try {
    const code = await new Promise((resolveCode, reject) => {
      const timer = setTimeout(() => reject(new SetupError('La autorización ha caducado. Vuelve a ejecutar el comando.')), 5 * 60_000);
      server.on('request', (req, res) => {
        const url = new URL(req.url, redirect);
        const returned = Buffer.from(url.searchParams.get('state') || '');
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        if (url.pathname !== '/' || returned.length !== state.length || !timingSafeEqual(returned, Buffer.from(state))) {
          res.writeHead(400).end('Solicitud inválida.');
          return;
        }
        clearTimeout(timer);
        const code = url.searchParams.get('code');
        res.end(code ? 'Autorización recibida. Vuelve a la terminal.' : 'Autorización cancelada.');
        if (code) resolveCode(code);
        else reject(new SetupError('Google no concedió el acceso.'));
      });
      const link = oauth.generateAuthUrl({
        access_type: 'offline', prompt: 'consent', scope: ['openid', 'email', contactsScope],
        login_hint: expectedEmail, state, redirect_uri: redirect, code_challenge_method: 'S256', code_challenge: codeChallenge
      });
      console.log('Abre este enlace en el navegador de este ordenador y elige la cuenta que sincroniza la agenda.');
      console.log(link);
    });
    const { tokens } = await oauth.getToken({ code, codeVerifier, redirect_uri: redirect });
    if (!tokens.refresh_token || !tokens.scope?.split(' ').includes(contactsScope)) {
      throw new SetupError('Google no emitió la autorización de Contactos para uso sin conexión.');
    }
    oauth.setCredentials(tokens);
    const { data: account } = await oauth.request({ url: userInfoUrl });
    if (!account?.sub || account.email_verified !== true || account.email?.toLowerCase() !== expectedEmail.toLowerCase()) {
      throw new SetupError('La cuenta elegida debe coincidir con la agenda indicada.');
    }
    await writeFile(resolve(secretFile), JSON.stringify({
      clientId: installed.client_id, clientSecret: installed.client_secret,
      refreshToken: tokens.refresh_token, accountSub: account.sub
    }), { flag: 'wx', mode: 0o600 });
    console.log('Autorización verificada. El archivo está listo para configurar el secreto de producción en Vercel.');
  } finally {
    server.close();
  }
}

authorize().catch(error => {
  // Los errores OAuth pueden incluir el código o la petición. No se imprimen.
  console.error(error instanceof SetupError ? error.message : 'No se pudo completar la autorización o guardar el archivo secreto.');
  process.exitCode = 1;
});
