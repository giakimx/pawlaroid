import { readFile } from 'node:fs/promises';
import { JWT } from 'google-auth-library';

async function checkDrive() {
  const folderId = process.env.PAWLAROID_DRIVE_FOLDER_ID;
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!folderId || !credentialsPath) {
    throw new Error('Set PAWLAROID_DRIVE_FOLDER_ID and GOOGLE_APPLICATION_CREDENTIALS before checking Drive.');
  }

  let key;
  try {
    key = JSON.parse(await readFile(credentialsPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('The Google service account JSON file is missing at ' + credentialsPath);
    throw new Error('Could not read the Google service account JSON file.');
  }
  if (key?.type !== 'service_account' || !key.client_email || !key.private_key) {
    throw new Error('Choose the JSON key downloaded from the Google Cloud service account’s Keys tab.');
  }

  const client = new JWT({
    email: key.client_email,
    key: key.private_key,
    scopes: ['https://www.googleapis.com/auth/drive'],
  });
  const url = new URL('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(folderId));
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('fields', 'name,mimeType,driveId,capabilities(canAddChildren),trashed');

  let folder;
  try {
    ({ data: folder } = await client.request({ url: url.href, timeout: 15000 }));
  } catch (error) {
    const status = error.response?.status;
    if (status === 403 || status === 404) {
      throw new Error('Google Drive denied access. Check that the Drive API is enabled and the service account can access the destination folder.');
    }
    throw new Error('Google authentication or the Drive request failed. Check that the key is active and try again.');
  }
  if (folder.trashed || folder.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('The configured destination is not an active Drive folder.');
  }
  if (!folder.driveId) {
    throw new Error('The destination is in My Drive. This service account setup needs a folder in a Workspace Shared Drive.');
  }
  if (!folder.capabilities?.canAddChildren) {
    throw new Error('The service account can see the folder but cannot add files. Grant it Contributor access.');
  }
  console.log('Drive connection verified. The service account can add files to the selected Shared Drive folder.');
}

try {
  await checkDrive();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
