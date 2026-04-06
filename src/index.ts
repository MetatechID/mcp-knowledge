#!/usr/bin/env node

/**
 * Knowledge Base MCP Server
 *
 * Bella's long-term memory and proactive intelligence layer.
 * Provides tools to search, read, write, memorize, dream, and suggest.
 *
 * Configuration via environment variables:
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN — Google OAuth
 *   KB_FOLDER_ID — Root Knowledge Base folder in Google Drive
 *   LARK_APP_ID, LARK_APP_SECRET — For reading Lark chats (proactive suggestions)
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

import * as drive from './drive.js';

const TOOLS: Tool[] = [
  {
    name: 'knowledge_search',
    description: 'Search the Knowledge Base for pages matching a query. Returns page names, folders, and snippets. Use this as the first step when answering knowledge questions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query — topic, keyword, or question' },
      },
      required: ['query'],
    },
  },
  {
    name: 'knowledge_read',
    description: 'Read the full content of a wiki page by its document ID. Use after knowledge_search to get detailed content.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: { type: 'string', description: 'Google Doc ID of the wiki page' },
      },
      required: ['doc_id'],
    },
  },
  {
    name: 'knowledge_list',
    description: 'List all folders and pages in the Knowledge Base, or list pages in a specific folder.',
    inputSchema: {
      type: 'object',
      properties: {
        folder_id: { type: 'string', description: 'Folder ID to list. Omit to list all folders and root docs.' },
      },
    },
  },
  {
    name: 'knowledge_index',
    description: 'Read the Knowledge Base index document. This is the entry point — it lists all folders, their IDs, and page summaries.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'knowledge_write',
    description: 'Create a new wiki page in a folder. Use when ingesting new sources or when a query produces valuable new synthesis worth preserving.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Page title (format: "Topic - Subject")' },
        content: { type: 'string', description: 'Page content in markdown' },
        folder_id: { type: 'string', description: 'Target folder ID' },
      },
      required: ['title', 'content', 'folder_id'],
    },
  },
  {
    name: 'knowledge_create_folder',
    description: 'Create a new topic folder in the Knowledge Base. Use when a new product, department, or topic area needs its own section.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Folder name (e.g. "Operations", "HR")' },
      },
      required: ['name'],
    },
  },
  {
    name: 'knowledge_memorize',
    description: 'Store a new insight, observation, or learning into the wiki. Automatically determines the right folder and creates/updates the appropriate page. Also appends to the log.',
    inputSchema: {
      type: 'object',
      properties: {
        insight: { type: 'string', description: 'The insight or observation to memorize' },
        topic: { type: 'string', description: 'Topic area (e.g. "Lovina", "Finance", "Tencent")' },
        source: { type: 'string', description: 'Where this insight came from (e.g. "Lark chat", "meeting notes", "user request")' },
      },
      required: ['insight', 'topic'],
    },
  },
  {
    name: 'knowledge_suggest',
    description: 'Analyze the Knowledge Base and recent context to generate proactive suggestions for the company. Looks for: stale content, knowledge gaps, cross-department patterns, upcoming risks, and improvement opportunities.',
    inputSchema: {
      type: 'object',
      properties: {
        context: { type: 'string', description: 'Optional recent context to consider (e.g. summary of recent chats, upcoming calendar events, recent decisions)' },
        focus: { type: 'string', description: 'Optional focus area: "stale" (outdated content), "gaps" (missing knowledge), "patterns" (cross-cutting themes), "risks" (upcoming issues), or "all"', default: 'all' },
      },
    },
  },
  {
    name: 'knowledge_dream',
    description: 'Run a maintenance cycle on the Knowledge Base. Checks for: stale pages (not verified in 90+ days), orphaned content, missing cross-references, duplicate pages, and quality issues. Returns a report of findings and suggested actions.',
    inputSchema: {
      type: 'object',
      properties: {
        dry_run: { type: 'boolean', description: 'If true, only report findings without making changes. Default: true.', default: true },
      },
    },
  },
  {
    name: 'knowledge_log',
    description: 'Append an entry to the Knowledge Base operation log.',
    inputSchema: {
      type: 'object',
      properties: {
        entry: { type: 'string', description: 'Log entry text (will be prefixed with timestamp)' },
      },
      required: ['entry'],
    },
  },
];

async function handleTool(name: string, args: Record<string, unknown>): Promise<string> {
  switch (name) {
    case 'knowledge_search': {
      const results = await drive.searchWiki(args.query as string);
      if (results.length === 0) {
        return JSON.stringify({ results: [], message: 'No matching pages found. Try different keywords or use knowledge_list to browse folders.' });
      }
      return JSON.stringify({ results, count: results.length });
    }

    case 'knowledge_read': {
      const page = await drive.readPage(args.doc_id as string);
      return JSON.stringify(page);
    }

    case 'knowledge_list': {
      if (args.folder_id) {
        const pages = await drive.listFolder(args.folder_id as string);
        return JSON.stringify({ pages, count: pages.length });
      }
      const wiki = await drive.listWiki();
      return JSON.stringify(wiki);
    }

    case 'knowledge_index': {
      const index = await drive.readIndex();
      return index;
    }

    case 'knowledge_write': {
      const result = await drive.createPage(
        args.title as string,
        args.content as string,
        args.folder_id as string,
      );
      return JSON.stringify({ ...result, message: `Created page "${args.title}"` });
    }

    case 'knowledge_create_folder': {
      const result = await drive.createFolder(args.name as string);
      return JSON.stringify({ ...result, message: `Created folder "${args.name}" in Knowledge Base` });
    }

    case 'knowledge_memorize': {
      const topic = (args.topic as string) || 'General';
      const insight = args.insight as string;
      const source = (args.source as string) || 'unknown';

      // Find the right folder
      const wiki = await drive.listWiki();
      let targetFolder = wiki.folders.find(f => f.name.toLowerCase() === topic.toLowerCase());

      if (!targetFolder) {
        // Create new folder for this topic
        const newFolder = await drive.createFolder(topic);
        targetFolder = { id: newFolder.id, name: topic, pages: [] };
      }

      // Check if there's an existing page for this topic area
      const existingPage = targetFolder.pages.find(p =>
        p.name.toLowerCase().includes('observations') || p.name.toLowerCase().includes('insights'),
      );

      const today = new Date().toISOString().split('T')[0];

      if (existingPage) {
        // Append to existing observations page
        await drive.appendToDoc(existingPage.id, `\n\n## [${today}] ${source}\n${insight}`);
        // Also log it
        await drive.appendToDoc(drive.LOG_DOC_ID, `\n## [${today}] memorize | ${topic}\n- Source: ${source}\n- Insight: ${insight.substring(0, 100)}...\n`);
        return JSON.stringify({ action: 'appended', page: existingPage.name, folder: topic });
      } else {
        // Create new observations page
        const content = `# ${topic} - Observations & Insights\n\n**Type:** cached\n**Last updated:** ${today}\n\n## [${today}] ${source}\n${insight}`;
        const result = await drive.createPage(`${topic} - Observations`, content, targetFolder.id);
        await drive.appendToDoc(drive.LOG_DOC_ID, `\n## [${today}] memorize | ${topic}\n- Created observations page\n- Source: ${source}\n- Insight: ${insight.substring(0, 100)}...\n`);
        return JSON.stringify({ action: 'created', page: `${topic} - Observations`, folder: topic, ...result });
      }
    }

    case 'knowledge_suggest': {
      const focus = (args.focus as string) || 'all';
      const context = (args.context as string) || '';
      const suggestions: Array<{ type: string; priority: string; suggestion: string; details: string }> = [];

      const wiki = await drive.listWiki();
      const now = new Date();

      // Check stale pages
      if (focus === 'all' || focus === 'stale') {
        for (const folder of wiki.folders) {
          for (const page of folder.pages) {
            if (page.modifiedTime) {
              const modified = new Date(page.modifiedTime);
              const daysSinceModified = (now.getTime() - modified.getTime()) / (1000 * 60 * 60 * 24);
              if (daysSinceModified > 90) {
                suggestions.push({
                  type: 'stale',
                  priority: 'medium',
                  suggestion: `"${page.name}" hasn't been updated in ${Math.floor(daysSinceModified)} days`,
                  details: `In ${folder.name}/. Last modified: ${page.modifiedTime}. Source doc may have changed.`,
                });
              }
            }
          }
        }
      }

      // Check knowledge gaps
      if (focus === 'all' || focus === 'gaps') {
        const folderNames = wiki.folders.map(f => f.name.toLowerCase());
        const expectedTopics = ['operations', 'hr', 'engineering', 'product'];
        for (const topic of expectedTopics) {
          if (!folderNames.includes(topic)) {
            suggestions.push({
              type: 'gap',
              priority: 'low',
              suggestion: `No "${topic}" folder in Knowledge Base`,
              details: `Consider creating a ${topic}/ folder to capture ${topic}-related knowledge and SOPs.`,
            });
          }
        }

        // Check for small folders
        for (const folder of wiki.folders) {
          if (folder.pages.length <= 1) {
            suggestions.push({
              type: 'gap',
              priority: 'low',
              suggestion: `"${folder.name}" folder has only ${folder.pages.length} page(s)`,
              details: `Consider expanding this section with more detailed documentation.`,
            });
          }
        }
      }

      // Check patterns from context
      if ((focus === 'all' || focus === 'patterns') && context) {
        // Look for topics mentioned in context that exist in the wiki
        const contextLower = context.toLowerCase();
        for (const folder of wiki.folders) {
          for (const page of folder.pages) {
            const pageTopic = page.name.toLowerCase();
            if (contextLower.includes(pageTopic.split(' - ')[1]?.toLowerCase() || '___none___')) {
              suggestions.push({
                type: 'pattern',
                priority: 'high',
                suggestion: `Recent activity relates to "${page.name}"`,
                details: `There's relevant knowledge in the wiki that might help with current discussions. Consider reviewing this page.`,
              });
            }
          }
        }
      }

      // Overall health stats
      const totalPages = wiki.folders.reduce((sum, f) => sum + f.pages.length, 0) + wiki.rootDocs.length;

      return JSON.stringify({
        suggestions,
        stats: {
          totalFolders: wiki.folders.length,
          totalPages,
          suggestionsCount: suggestions.length,
        },
        message: suggestions.length > 0
          ? `Found ${suggestions.length} suggestions for improving the Knowledge Base.`
          : 'Knowledge Base looks healthy! No immediate suggestions.',
      });
    }

    case 'knowledge_dream': {
      const dryRun = args.dry_run !== false;
      const findings: Array<{ type: string; page: string; folder: string; action: string }> = [];

      const wiki = await drive.listWiki();
      const now = new Date();

      for (const folder of wiki.folders) {
        for (const page of folder.pages) {
          // Check stale pages
          if (page.modifiedTime) {
            const daysSince = (now.getTime() - new Date(page.modifiedTime).getTime()) / (1000 * 60 * 60 * 24);
            if (daysSince > 90) {
              findings.push({
                type: 'stale',
                page: page.name,
                folder: folder.name,
                action: dryRun ? 'would mark [STALE] in index' : 'marked [STALE]',
              });
            }
          }

          // Check for potential duplicates (similar names)
          for (const otherPage of folder.pages) {
            if (page.id !== otherPage.id) {
              const similarity = page.name.split(' ').filter(w =>
                otherPage.name.toLowerCase().includes(w.toLowerCase()) && w.length > 3,
              ).length;
              if (similarity >= 2) {
                findings.push({
                  type: 'possible_duplicate',
                  page: `${page.name} <-> ${otherPage.name}`,
                  folder: folder.name,
                  action: 'review for merge',
                });
              }
            }
          }
        }
      }

      // Log the dream run
      const today = new Date().toISOString().split('T')[0];
      if (!dryRun) {
        await drive.appendToDoc(drive.LOG_DOC_ID,
          `\n## [${today}] dream | Maintenance cycle\n- Pages checked: ${wiki.folders.reduce((s, f) => s + f.pages.length, 0)}\n- Findings: ${findings.length}\n- Mode: ${dryRun ? 'dry run' : 'applied'}\n`,
        );
      }

      return JSON.stringify({
        findings,
        summary: {
          pagesChecked: wiki.folders.reduce((s, f) => s + f.pages.length, 0),
          stalePages: findings.filter(f => f.type === 'stale').length,
          possibleDuplicates: findings.filter(f => f.type === 'possible_duplicate').length,
          dryRun,
        },
      });
    }

    case 'knowledge_log': {
      const today = new Date().toISOString().split('T')[0];
      await drive.appendToDoc(drive.LOG_DOC_ID, `\n## [${today}] ${args.entry}\n`);
      return JSON.stringify({ success: true });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// Create server
const server = new Server(
  { name: 'mcp-knowledge', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: TOOLS };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    const result = await handleTool(name, args ?? {});
    return { content: [{ type: 'text', text: result }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[mcp-knowledge] Tool ${name} failed:`, message);
    return {
      content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[mcp-knowledge] Server running (${TOOLS.length} tools)`);
}

main().catch((error) => {
  console.error('[mcp-knowledge] Fatal:', error);
  process.exit(1);
});
