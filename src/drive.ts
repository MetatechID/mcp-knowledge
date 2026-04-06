/**
 * Google Drive client for Knowledge Base operations.
 * Reads and writes wiki pages in the KB folder structure.
 */

import { google, type drive_v3, type docs_v1 } from 'googleapis';
import { readFileSync } from 'fs';

const KB_FOLDER_ID = process.env.KB_FOLDER_ID || '1PHhtQiunVTyolY0eUIDuCx0sbVTyDmxa';

// Special doc IDs
const INDEX_DOC_ID = process.env.KB_INDEX_DOC_ID || '12dagxXKDidShKfEy3vEg3x4qfs7d_FLwxBKPDLrUkhI';
const LOG_DOC_ID = process.env.KB_LOG_DOC_ID || '1Y_IEQ1WF1ZYNrm8s94ojF-jQZgDipoGKV8ApbrfLEEI';
const SCHEMA_DOC_ID = process.env.KB_SCHEMA_DOC_ID || '1RDuJNd07uxTjPn5Dz8DLeFcrxgtwcIRGv0xNxZFGpC0';

function getAuth() {
  // Support two modes:
  // 1. GOOGLE_CREDENTIALS_PATH + GOOGLE_TOKEN_PATH (like mcp-google-workspace)
  // 2. GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET + GOOGLE_REFRESH_TOKEN (env vars)
  const credPath = process.env.GOOGLE_CREDENTIALS_PATH;
  const tokenPath = process.env.GOOGLE_TOKEN_PATH;

  if (credPath && tokenPath) {
    const creds = JSON.parse(readFileSync(credPath, 'utf-8'));
    const token = JSON.parse(readFileSync(tokenPath, 'utf-8'));
    const { client_id, client_secret } = creds.installed || creds.web || creds;
    const oauth = new google.auth.OAuth2(client_id, client_secret);
    oauth.setCredentials({
      access_token: token.token,
      refresh_token: token.refresh_token,
      token_type: 'Bearer',
    });
    return oauth;
  }

  const oauth = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  );
  oauth.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
  return oauth;
}

function getDrive(): drive_v3.Drive {
  return google.drive({ version: 'v3', auth: getAuth() as any });
}

function getDocs(): docs_v1.Docs {
  return google.docs({ version: 'v1', auth: getAuth() as any });
}

export interface WikiPage {
  id: string;
  name: string;
  content?: string;
  folder?: string;
  modifiedTime?: string;
}

export interface WikiFolder {
  id: string;
  name: string;
  pages: Array<{ id: string; name: string; modifiedTime?: string }>;
}

/**
 * List all folders and their pages in the KB
 */
export async function listWiki(): Promise<{ folders: WikiFolder[]; rootDocs: Array<{ id: string; name: string }> }> {
  const drive = getDrive();
  const res = await drive.files.list({
    q: `'${KB_FOLDER_ID}' in parents and trashed=false`,
    fields: 'files(id,name,mimeType,modifiedTime)',
    orderBy: 'name',
    pageSize: 100,
  });

  const folders: WikiFolder[] = [];
  const rootDocs: Array<{ id: string; name: string }> = [];

  for (const item of res.data.files || []) {
    if (item.mimeType === 'application/vnd.google-apps.folder') {
      const children = await drive.files.list({
        q: `'${item.id}' in parents and trashed=false and mimeType='application/vnd.google-apps.document'`,
        fields: 'files(id,name,modifiedTime)',
        orderBy: 'name',
        pageSize: 100,
      });
      folders.push({
        id: item.id!,
        name: item.name!,
        pages: (children.data.files || []).map(f => ({
          id: f.id!, name: f.name!, modifiedTime: f.modifiedTime || undefined,
        })),
      });
    } else if (item.mimeType === 'application/vnd.google-apps.document') {
      rootDocs.push({ id: item.id!, name: item.name! });
    }
  }

  return { folders, rootDocs };
}

/**
 * List pages in a specific folder
 */
export async function listFolder(folderId: string): Promise<Array<{ id: string; name: string; modifiedTime?: string }>> {
  const drive = getDrive();
  const res = await drive.files.list({
    q: `'${folderId}' in parents and trashed=false and mimeType='application/vnd.google-apps.document'`,
    fields: 'files(id,name,modifiedTime)',
    orderBy: 'name',
    pageSize: 100,
  });
  return (res.data.files || []).map(f => ({ id: f.id!, name: f.name!, modifiedTime: f.modifiedTime || undefined }));
}

/**
 * Read a wiki page's content
 */
export async function readPage(docId: string): Promise<WikiPage> {
  const docs = getDocs();
  const doc = await docs.documents.get({ documentId: docId });

  let content = '';
  for (const element of doc.data.body?.content || []) {
    for (const para of element.paragraph?.elements || []) {
      content += para.textRun?.content || '';
    }
  }

  return {
    id: docId,
    name: doc.data.title || '',
    content,
  };
}

/**
 * Read the index document
 */
export async function readIndex(): Promise<string> {
  const page = await readPage(INDEX_DOC_ID);
  return page.content || '';
}

/**
 * Search wiki pages by keyword (searches index + folder listings)
 */
export async function searchWiki(query: string): Promise<Array<{ id: string; name: string; folder: string; snippet: string }>> {
  const wiki = await listWiki();
  const q = query.toLowerCase();
  const results: Array<{ id: string; name: string; folder: string; snippet: string }> = [];

  for (const folder of wiki.folders) {
    for (const page of folder.pages) {
      if (page.name.toLowerCase().includes(q)) {
        results.push({ id: page.id, name: page.name, folder: folder.name, snippet: `Page in ${folder.name}/` });
      }
    }
  }

  // If few results from title matching, read the index for content matching
  if (results.length < 3) {
    const indexContent = await readIndex();
    const lines = indexContent.split('\n');
    for (const line of lines) {
      if (line.toLowerCase().includes(q) && line.includes('—')) {
        const match = line.match(/^-\s+(.+?)\s+—\s+(.+)$/);
        if (match) {
          // Find the page ID from folder listings
          const pageName = match[1].trim();
          for (const folder of wiki.folders) {
            const page = folder.pages.find(p => p.name.includes(pageName));
            if (page && !results.find(r => r.id === page.id)) {
              results.push({ id: page.id, name: page.name, folder: folder.name, snippet: match[2].trim() });
            }
          }
        }
      }
    }
  }

  return results;
}

/**
 * Create a new wiki page in a folder
 */
export async function createPage(title: string, content: string, folderId: string): Promise<{ id: string; url: string }> {
  const docs = getDocs();
  const drive = getDrive();

  // Create the document
  const doc = await docs.documents.create({ requestBody: { title } });
  const docId = doc.data.documentId!;

  // Move to the KB folder
  await drive.files.update({
    fileId: docId,
    addParents: folderId,
    removeParents: (await drive.files.get({ fileId: docId, fields: 'parents' })).data.parents?.join(','),
  });

  // Insert content
  if (content) {
    await docs.documents.batchUpdate({
      documentId: docId,
      requestBody: {
        requests: [{
          insertText: { location: { index: 1 }, text: content },
        }],
      },
    });
  }

  return { id: docId, url: `https://docs.google.com/document/d/${docId}/edit` };
}

/**
 * Append text to a document (used for log entries)
 */
export async function appendToDoc(docId: string, text: string): Promise<void> {
  const docs = getDocs();
  const doc = await docs.documents.get({ documentId: docId });
  const endIndex = doc.data.body?.content?.at(-1)?.endIndex || 1;

  await docs.documents.batchUpdate({
    documentId: docId,
    requestBody: {
      requests: [{
        insertText: { location: { index: endIndex - 1 }, text },
      }],
    },
  });
}

/**
 * Create a new folder in the KB
 */
export async function createFolder(name: string): Promise<{ id: string }> {
  const drive = getDrive();
  const res = await drive.files.create({
    requestBody: {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [KB_FOLDER_ID],
    },
  });
  return { id: res.data.id! };
}

// Export doc IDs for reference
export { KB_FOLDER_ID, INDEX_DOC_ID, LOG_DOC_ID, SCHEMA_DOC_ID };
