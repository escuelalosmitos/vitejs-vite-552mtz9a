const ID_PATTERN = /^[\w-]{1,128}$/;
const VERSION_PATTERN = /^[1-9]\d{0,29}$/;

function doPost(event) {
  const reply = (status, data) => ContentService.createTextOutput(JSON.stringify({ status, ...data }))
    .setMimeType(ContentService.MimeType.JSON);
  try {
    const body = event?.postData?.contents || '';
    if (!body || body.length > 700) return reply('denied');
    const { fileId, issuedAt, signature } = JSON.parse(body);
    const settings = PropertiesService.getScriptProperties();
    const secret = settings.getProperty('VERIFIER_SECRET');
    const folderId = settings.getProperty('RESOURCES_FOLDER');
    if (!secret || !ID_PATTERN.test(folderId || '') || typeof fileId !== 'string' || !ID_PATTERN.test(fileId)
      || !Number.isSafeInteger(issuedAt) || Math.abs(Date.now() - issuedAt) > 60000
      || typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return reply('denied');
    const expected = Utilities.computeHmacSha256Signature(`${issuedAt}.${fileId}`, secret)
      .map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
    let difference = 0;
    for (let index = 0; index < expected.length; index++) difference |= expected.charCodeAt(index) ^ signature.charCodeAt(index);
    if (difference) return reply('denied');

    const owner = (settings.getProperty('DRIVE_OWNER') || '').toLowerCase();
    const reader = (settings.getProperty('DRIVE_READER') || '').toLowerCase();
    if (!owner || !reader || owner === reader) return reply('unavailable');
    const file = readItem(fileId);
    const sharedDriveId = settings.getProperty('RESOURCES_SHARED_DRIVE');
    if (sharedDriveId && file.driveId === sharedDriveId) {
      if (file.trashed || !privateSharedFile(fileId)) return reply('sharing');
      if (!VERSION_PATTERN.test(file.version) || readItem(fileId).version !== file.version) return reply('unavailable');
      return reply('ok', { fileId, sharedDriveId, fileVersion: file.version, mimeType: file.mimeType });
    }
    if (file.trashed || !file.parents?.includes(folderId)) return reply('folder');
    const folder = readItem(folderId);
    if (folder.trashed || folder.mimeType !== 'application/vnd.google-apps.folder' || folder.driveId) return reply('folder');
    if (![folder, file].every(item => item.owners?.length === 1 && item.owners[0].emailAddress?.toLowerCase() === owner)
      || !privateItem(folderId, owner, reader) || !privateItem(fileId, owner, reader)) return reply('sharing');

    // Permission and parent changes must not arrive between the metadata and the ACL checks.
    if (!VERSION_PATTERN.test(file.version) || !VERSION_PATTERN.test(folder.version)
      || readItem(fileId).version !== file.version || readItem(folderId).version !== folder.version) return reply('unavailable');
    return reply('ok', { fileId, fileVersion: file.version, folderVersion: folder.version, mimeType: file.mimeType });
  } catch {
    return reply('unavailable');
  }
}

function readItem(id) {
  return Drive.Files.get(id, { fields: 'parents,trashed,mimeType,version,driveId,owners(emailAddress)', supportsAllDrives: true });
}

function privateSharedFile(id) {
  let seen = false;
  let pageToken;
  do {
    const page = Drive.Permissions.list(id, {
      fields: 'nextPageToken,permissions(type,deleted,view)', supportsAllDrives: true,
      includePermissionsForView: 'published', ...(pageToken && { pageToken })
    });
    if (!Array.isArray(page.permissions)) return false;
    for (const permission of page.permissions) {
      if (permission.deleted) continue;
      if (permission.view || !['user', 'group'].includes(permission.type)) return false;
      seen = true;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return seen;
}

function privateItem(id, owner, reader) {
  const seen = new Set();
  let pageToken;
  do {
    const result = Drive.Permissions.list(id, {
      fields: 'nextPageToken,permissions(type,role,emailAddress,deleted,view,expirationTime)',
      includePermissionsForView: 'published', supportsAllDrives: true, ...(pageToken && { pageToken })
    });
    if (!Array.isArray(result.permissions)) return false;
    for (const permission of result.permissions) {
      if (permission.deleted) continue;
      if (permission.type !== 'user' || permission.view || permission.expirationTime) return false;
      const email = permission.emailAddress?.toLowerCase();
      if ((email === owner && permission.role === 'owner') || (email === reader && permission.role === 'reader')) seen.add(email);
      else return false;
    }
    pageToken = result.nextPageToken;
  } while (pageToken);
  return seen.has(owner) && seen.has(reader);
}
