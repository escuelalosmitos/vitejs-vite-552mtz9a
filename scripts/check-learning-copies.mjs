import { googleLearningHandler } from '../server/learningFollowupGoogle.mjs';

if (process.env.VERCEL_ENV === 'production' && process.env.LEARNING_CLASS_MIGRATION) {
  const checkCopies = googleLearningHandler(process.env, { checkCopies: true });
  if (!checkCopies) {
    console.warn('Copias de Mi seguimiento: configuración no válida');
  } else {
    const results = await checkCopies();
    results.forEach((result, index) => {
      const label = `Copia ${index + 1} de Mi seguimiento`;
      if (result.status === 'fulfilled') console.log(label, 'verificada', result.value);
      else console.warn(label, 'rechazada', result.reason?.status || result.reason?.code || result.reason?.name || 'error');
    });
  }
}
