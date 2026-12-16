# Despliegue seguro de la separación por roles

Este proyecto mantiene la interfaz y los recursos originales. El despliegue se
hace por fases para que la plataforma en producción no se quede sin servicio.

## 1. Copia de seguridad

1. Trabaja en una rama distinta de `main`.
2. En Firebase Console, abre **Firestore Database > Rules** y guarda una copia
   del contenido actualmente publicado.
3. No borres ningún índice existente durante el proceso.
4. Comprueba en Vercel que la versión actual de `main` sigue marcada como
   **Production** y que la rama de seguridad aparece únicamente como **Preview**.

## 2. Instalar y compilar

Desde la raíz del proyecto:

```bash
npm ci
npm run build
npm run test:security
```

Los tres comandos deben terminar correctamente. `test:security` arranca un
Firestore local y comprueba operaciones reales por rol; no usa la base de datos
de producción. En Windows se puede seguir `PRUEBA_SEGURIDAD_WINDOWS.md`.

No continúes con los pasos siguientes mientras exista un test fallido.

## 3. Preparar los datos privados antes de cambiar las reglas

Abre el despliegue **Preview** de la rama de seguridad en Vercel e inicia sesión
como administrador. Como alternativa, arranca temporalmente la versión nueva en
el ordenador:

```bash
npm run dev
```

Abre la dirección local que indique Vite e inicia sesión como administrador.
Espera a que el portal termine de cargar. Este acceso prepara automáticamente:

- `artifacts/default-app-id/staffAccess`
- `artifacts/default-app-id/roleData/studentSettings`
- `artifacts/default-app-id/roleData/studentClassCatalog`
- el campo `studentIds` de las clases que todavía no lo tuvieran
- el campo normalizado `studentEmail` de los tickets antiguos

En Firebase Console comprueba que existen esos documentos y que los campos
`settings/global.studentClassIndexVersion` y
`settings/global.studentTicketEmailIndexVersion` valen `1`. Si utilizaste Vite,
detén el proceso con `Ctrl+C`.

## 4. Publicar

Autentica Firebase si todavía no lo has hecho:

```bash
npx firebase-tools login
```

Publica primero el índice. Si Firebase pregunta si debe borrar otros índices ya
existentes, responde **No**:

```bash
npx firebase-tools deploy --project escuela-musica-app --only firestore:indexes
```

Cuando el índice esté habilitado, incorpora la rama probada a `main`. La
integración Git de Vercel creará automáticamente el despliegue **Production**.
Espera a que Vercel indique **Ready** y comprueba que Administración carga y que
el cierre de sesión vuelve a la pantalla de acceso.

La aplicación está alojada en Vercel. El archivo `firebase.json` configura los servicios de datos y el emulador.

Finalmente publica las reglas:

```bash
npx firebase-tools deploy --project escuela-musica-app --only firestore:rules
```

Esta secuencia corresponde al despliegue de reglas. La integración con Google Contactos se activa por separado con los pasos de la sección siguiente.

## 5. Verificación posterior

Comprueba en una ventana privada del navegador:

1. La consulta pública de plazas continúa funcionando sin iniciar sesión.
2. Un alumno accede únicamente a su perfil, sus clases y sus gestiones.
3. Un profesor accede al portal docente y a su propia información de nómina.
4. Administración mantiene acceso completo.
5. Al cerrar sesión se muestra de nuevo la pantalla de acceso.

Si falla la web, restaura la versión **Production** anterior desde el historial
de despliegues de Vercel. Si fallan los permisos, vuelve a publicar la copia
anterior de las reglas que guardaste en el primer paso y después investiga el
rol afectado antes de intentarlo de nuevo.

## Activación de Google Contactos

La sincronización se ejecuta en el proyecto Vercel del portal de alumnos al pulsar el botón del CRM. Cada pulsación usa las cuotas y las tarifas vigentes de Vercel y de Firestore. La configuración de Firebase conserva el mismo alcance de servicios. [Uso y precios de Vercel Functions](https://vercel.com/docs/functions/usage-and-pricing)

1. Con la autorización de Paco, habilita People API en el proyecto. Configura la pantalla de consentimiento para la organización si la cuenta del móvil pertenece al Workspace de la escuela. Si la cuenta es externa, configura el consentimiento según lo que solicite Google. En modo externo **En pruebas**, el token de renovación del permiso de Contactos caduca a los siete días. Crea un cliente OAuth de tipo **Aplicación de escritorio** y descarga su JSON a una carpeta privada fuera del repositorio. [OAuth de escritorio](https://developers.google.com/identity/protocols/oauth2/native-app) · [Caducidad del token](https://developers.google.com/identity/protocols/oauth2#expiration)
2. Desde este proyecto, ejecuta el asistente local con el correo de la cuenta que sincroniza Contactos en el móvil. Abre su enlace en el mismo ordenador y concede el permiso en Google. El asistente verifica la cuenta y escribe el secreto en un archivo nuevo con extensión `.local`. El permiso de Contactos se usa para consultar coincidencias y guardar teléfonos. OpenID y el correo verifican qué cuenta ha autorizado el acceso.

   ```powershell
   node scripts/authorize-google-contacts.mjs "C:\ruta-privada\cliente-google.json" "correo-de-la-agenda" "C:\ruta-privada\google-contacts.local"
   ```

3. En las variables de **Production** del proyecto Vercel del portal, guarda ese JSON como secreto `GOOGLE_CONTACTS_OAUTH` y establece `GOOGLE_CONTACTS_SYNC_ENABLED=true` cuando se autorice la activación. La API solo arranca en Production. Conserva el archivo en la ubicación privada mientras sea necesario para la carga. El cliente web usa el token de Firebase de la sesión de Admin. [Secretos de Vercel](https://vercel.com/docs/environment-variables/sensitive-environment-variables)

   La API accede a Firestore con la federación OIDC que ya utiliza Seguimiento en Vercel. Comprueba que la cuenta técnica de `LEARNING_SERVICE_ACCOUNT` puede leer y escribir en Firestore. Si se usa otra cuenta técnica autorizada por el mismo proveedor federado, indica su dirección en `GOOGLE_CONTACTS_FIRESTORE_ACCOUNT`. OAuth de la agenda usa por separado la cuenta de Google del móvil. [Federación de Vercel con Google Cloud](https://vercel.com/docs/oidc/gcp)

4. Prepara las dependencias con `npm ci`. Valida `npm run build`, `npm run test:security` y `npm run test:contacts` con Java 21 y el emulador local. Haz copia de las reglas activas y verifica el cambio antes de publicar las reglas. Publica después por Git y Vercel y comprueba que la API responde solo a Admin.

   ```powershell
   node node_modules/firebase-tools/lib/bin/firebase.js deploy --project escuela-musica-app --only firestore:rules
   ```

5. Crea una ficha piloto con un número de prueba autorizado. Pulsa **Sincronizar con Google Contactos** en Alumnos CRM y verifica que haya una sola entrada en la agenda de la cuenta. Activa la sincronización de Contactos en el móvil. Comprueba que aparece allí y, si el número usa WhatsApp y la app tiene permiso para leer la agenda, que puedes localizarlo en WhatsApp sin iniciar una conversación. Corrige el número de la ficha con otro autorizado, pulsa el botón de nuevo y comprueba que sigue siendo el mismo contacto. [Sincronización móvil de Contactos](https://support.google.com/contacts/answer/2753077)

Una pulsación posterior puede repetir los fallos transitorios tras el intervalo indicado. El estado de revisión se muestra en la ficha. Una corrección real del teléfono vuelve a evaluar las coincidencias. Para desactivar la API, pon `GOOGLE_CONTACTS_SYNC_ENABLED=false` en Vercel y publica de nuevo el portal.
