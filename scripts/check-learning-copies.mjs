import { googleLearningHandler } from '../server/learningFollowupGoogle.mjs';
import { LearningError } from '../server/learningFollowup.mjs';

if (process.env.VERCEL_ENV === 'production' && process.env.LEARNING_CLASS_MIGRATION) {
  const strict = process.env.LEARNING_VERIFY_PILOT_ON_DEPLOY === 'true';
  const checkCopies = googleLearningHandler(process.env, { checkCopies: true });
  if (!checkCopies) {
    console.warn('Copias de Mi seguimiento: configuración no válida');
    if (strict) process.exitCode = 1;
  } else {
    const results = await checkCopies();
    results.forEach((result, index) => {
      const label = `Copia ${index + 1} de Mi seguimiento`;
      if (result.status === 'fulfilled') {
        if (result.value.verified) console.log(label, 'verificada', result.value.verified,
          result.value.checkedSharing ? 'permisos confirmados' : '');
        else console.log(label, 'versión', result.value.version, 'carpeta', result.value.folderVersion);
      }
      else if (strict && result.reason instanceof LearningError) console.warn(label, 'rechazada', result.reason.message);
      else console.warn(label, 'rechazada', result.reason?.status || result.reason?.code || result.reason?.name || 'error');
    });
    if (strict && results.some(result => result.status !== 'fulfilled')) process.exitCode = 1;
  }
}
