import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeVaultFs } from '../adapters/fs/node-vault-fs.js';
import { NodeVaultWriter } from '../adapters/fs/node-vault-writer.js';
import { ocrJournalPath, ocrPdf } from '../adapters/pdf/ocr.js';
import type { OcrEnvReport } from '../adapters/pdf/ocr-env.js';
import type { OcrModelReport } from '../adapters/pdf/ocr-model.js';
import type { EmbeddingEnvReport } from '../adapters/embeddings/embedding-env.js';
import { extractPdf } from '../adapters/pdf/pymupdf.js';
import type { PythonEnvReport } from '../adapters/pdf/python-env.js';
import { emptyIngestReport, runIngest } from '../application/kb-ingest.js';
import type { ExtractedBook, IngestEntry, IngestReport } from '../application/kb-ingest.js';
import { DomainError } from '../shared/result.js';
import { runEmbedPass } from './embed-runner.js';
import { refreshMapIfPresent } from './kb-map.tool.js';
import type { SchemaNode } from './definition.js';
import { defineTool } from './definition.js';

export interface KbIngestArgs {
  readonly vaultPath?: string;
  readonly limit?: number;
  readonly pathPrefix?: string;
  readonly paths?: readonly string[];
  readonly force?: boolean;
}

export interface KbIngestDeps {
  readonly resolveRoot: (explicit?: string) => string;
  readonly allowWrites: () => boolean;
  /** Probes the interpreter and, when needed, creates the venv and installs PyMuPDF. */
  readonly preparePython: () => Promise<PythonEnvReport>;
  readonly pythonLibPath: () => string;
  /** Root that owns .kb/ and temp/ (the OCR journal); not the vault itself. */
  readonly workspaceRoot: string;
  /** Resolves RapidOCR (installing it on first use); absent turns the OCR fallback off. */
  readonly prepareOcr?: () => Promise<OcrEnvReport>;
  /** Resolves the PP-OCRv4 recognizer; absent keeps RapidOCR's bundled v3 graph. */
  readonly prepareOcrModel?: () => Promise<OcrModelReport>;
  /** Resolves the e5 model; when present (and autoEmbed is not false) new books are embedded in the same call. */
  readonly prepareEmbedding?: () => Promise<EmbeddingEnvReport>;
  /** Set false to leave embedding to an explicit kb_embed call. */
  readonly autoEmbed?: (() => boolean) | boolean;
  /** Gate OCR at execution time so a settings-page toggle applies without a restart. */
  readonly ocrEnabled?: () => boolean;
  /** Gate auto-embedding at execution time, for the same reason. */
  readonly embedEnabled?: () => boolean;
  readonly ocrWorkers: number | (() => number);
  /** Page cap per book for the first OCR experiment; absent means the whole book. */
  readonly ocrMaxPages?: number;
}

/** dist/tools/*.js -> plugin root (one level up per directory); ocr_book.py ships in scripts/. */
const OCR_SCRIPT_PATH = fileURLToPath(new URL('../../scripts/ocr_book.py', import.meta.url));

function nativePath(root: string, relPath: string): string {
  return join(root, relPath.split('/').join(process.platform === 'win32' ? String.fromCharCode(92) : '/'));
}

const LINE_FEED = String.fromCharCode(10);

const OUTPUT_SCHEMA: SchemaNode = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', required: true },
    error: {
      type: 'object',
      additionalProperties: false,
      properties: { code: { type: 'string', required: true }, message: { type: 'string', required: true } },
    },
    vaultRoot: { type: 'string', required: true },
    python: {
      type: 'object',
      additionalProperties: false,
      properties: {
        pythonPath: { type: 'string', required: true },
        source: { type: 'string', required: true },
        venvPath: { type: 'string', required: true },
        bootstrapped: { type: 'boolean', required: true },
      },
    },
    ocr: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean', required: true },
        pythonPath: { type: 'string', required: true },
        rapidocrVersion: { type: 'string', required: true },
        installed: { type: 'boolean', required: true },
        model: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true },
            downloaded: { type: 'boolean', required: true },
          },
        },
      },
    },
    glossary: {
      type: 'object',
      additionalProperties: false,
      properties: {
        entries: { type: 'integer', required: true },
        added: { type: 'integer', required: true },
      },
    },
    embed: {
      type: 'object',
      additionalProperties: false,
      properties: {
        books: { type: 'integer', required: true },
        chunks: { type: 'integer', required: true },
        upToDate: { type: 'integer', required: true },
        elapsedMs: { type: 'integer', required: true },
        error: { type: 'string' },
      },
    },
    map: {
      type: 'object',
      additionalProperties: false,
      properties: {
        docs: { type: 'integer', required: true },
        entities: { type: 'integer', required: true },
        error: { type: 'string' },
      },
    },
    books: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        required: true,
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          sha256: { type: 'string', required: true },
          pages: { type: 'integer', required: true },
          chunks: { type: 'integer', required: true },
          tokens: { type: 'integer', required: true },
          skipped: { type: 'boolean', required: true },
          ocrUsed: { type: 'boolean' },
          error: { type: 'string' },
        },
      },
    },
    totals: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        books: { type: 'integer', required: true },
        pages: { type: 'integer', required: true },
        chunks: { type: 'integer', required: true },
        tokens: { type: 'integer', required: true },
      },
    },
    elapsedMs: { type: 'integer', required: true },
  },
};

function renderReport(report: IngestReport): string {
  if (!report.ok) return 'kb_ingest FAILED ' + (report.error?.code ?? 'unknown') + ': ' + (report.error?.message ?? '');
  const lines: string[] = [];
  if (report.python !== undefined) {
    lines.push('python: ' + report.python.pythonPath + ' (' + report.python.source + (report.python.bootstrapped ? ', installed just now' : '') + ')');
  }
  if (report.ocr !== undefined) {
    lines.push('ocr: RapidOCR ' + report.ocr.rapidocrVersion + ' via ' + report.ocr.pythonPath + (report.ocr.installed ? ' (installed just now)' : ''));
    if (report.ocr.model !== undefined) {
      lines.push('ocr model: PP-OCRv4 ' + report.ocr.model.path + (report.ocr.model.downloaded ? ' (downloaded just now)' : ''));
    }
  }
  if (report.glossary !== undefined) {
    lines.push('glossary: ' + report.glossary.entries + ' term pair(s), ' + report.glossary.added + ' new');
  }
  if (report.embed !== undefined) {
    lines.push('embed: ' + report.embed.books + ' book(s), ' + report.embed.chunks + ' chunk(s) in ' + report.embed.elapsedMs + ' ms'
      + (report.embed.error === undefined ? '' : ' — ' + report.embed.error));
  }
  if (report.map !== undefined) {
    lines.push('map: ' + report.map.docs + ' doc(s), ' + report.map.entities + ' entities'
      + (report.map.error === undefined ? '' : ' — ' + report.map.error));
  }
  lines.push('ingested ' + report.totals.books + ' book(s): ' + report.totals.pages + ' pages, ' + report.totals.chunks + ' chunks, ~' + report.totals.tokens + ' tokens');
  for (const book of report.books.slice(0, 10)) {
    if (book.error !== undefined) lines.push('FAILED ' + book.path + ': ' + book.error);
    else if (book.skipped) lines.push('skip (indexed) ' + book.path);
    else lines.push('ok ' + book.path + ' -> ' + book.pages + 'p/' + book.chunks + ' chunks' + (book.ocrUsed === true ? ' [OCR]' : ''));
  }
  if (report.books.length > 10) lines.push('... ' + (report.books.length - 10) + ' more');
  lines.push('elapsed: ' + report.elapsedMs + ' ms');
  return lines.join(LINE_FEED);
}

export function createKbIngestTool(deps: KbIngestDeps) {
  return defineTool<KbIngestArgs, IngestReport>({
    name: 'kb_ingest',
    description:
      'Compile selected PDF sources into the search index: prepare the private Python environment (create .kb/venv and install PyMuPDF on first use), extract page text, cut page-scoped chunks (never crossing a page), and write .wiki/index/<sha256>.jsonl plus the catalog. Scanned books fall back to local OCR (RapidOCR, no tokens, installed on first use) when the text layer is too thin. Incremental by content hash; requires writes enabled. Sources are cited by path + page, never copied into notes.',
    parameters: {
      vaultPath: { type: 'string', description: 'Absolute vault path. Defaults to the plugin config, then vault discovery.' },
      limit: { type: 'integer', description: 'Ingest at most this many sources from the manifest.' },
      pathPrefix: { type: 'string', description: 'Only sources whose vault-relative path starts with this prefix.' },
      paths: { type: 'array', description: 'Exact vault-relative source paths to ingest.', items: { type: 'string' } },
      force: { type: 'boolean', description: 'Re-extract even when a chunk file for the same content hash exists.' },
    },
    output: { schema: OUTPUT_SCHEMA, render: (_args, report) => [{ type: 'text', text: renderReport(report) }] },
    async execute(args) {
      let root = '(unresolved)';
      try {
        root = deps.resolveRoot(args.vaultPath);
        if (!deps.allowWrites()) throw new DomainError('kb.writes-disabled', 'enable allowWrites in the plugin config to write the index');
        const python = await deps.preparePython();
        if (!python.ok) {
          throw new DomainError(
            'pdf.python-missing',
            'no Python with PyMuPDF and the automatic setup failed: ' + (python.errors.join(' | ') || 'unknown reason'),
          );
        }
        let ocrInfo: IngestReport['ocr'];
        let ocr: ((entry: IngestEntry) => Promise<ExtractedBook | undefined>) | undefined;
        const ocrWanted = deps.ocrEnabled === undefined || deps.ocrEnabled();
        if (ocrWanted && deps.prepareOcr !== undefined) {
          const ocrEnv = await deps.prepareOcr();
          ocrInfo = {
            ok: ocrEnv.ok,
            pythonPath: ocrEnv.pythonPath,
            rapidocrVersion: ocrEnv.rapidocrVersion,
            installed: ocrEnv.installed,
          };
          if (!ocrEnv.ok) {
            throw new DomainError('pdf.ocr-unavailable', 'RapidOCR is unavailable and the automatic setup failed: ' + (ocrEnv.errors.join(' | ') || 'unknown reason'));
          }
          let recModelPath = '';
          if (deps.prepareOcrModel !== undefined) {
            const model = await deps.prepareOcrModel();
            ocrInfo = { ...ocrInfo, model: { path: model.path, downloaded: model.downloaded } };
            if (model.ok) recModelPath = model.path;
          }
          const pythonPath = ocrEnv.pythonPath;
          const configuredWorkers = typeof deps.ocrWorkers === 'function' ? deps.ocrWorkers() : deps.ocrWorkers;
          const workers = configuredWorkers > 0 ? configuredWorkers : 4;
          const maxPages = deps.ocrMaxPages;
          ocr = async (entry: IngestEntry): Promise<ExtractedBook> => {
            const outcome = await ocrPdf({
              pythonPath,
              workspaceRoot: deps.workspaceRoot,
              scriptPath: OCR_SCRIPT_PATH,
              pdfPath: nativePath(root, entry.path),
              journalPath: ocrJournalPath(deps.workspaceRoot, entry.sha256),
              workers,
              ...(recModelPath !== '' ? { recModelPath } : {}),
              ...(maxPages !== undefined && maxPages > 0 ? { lastPage: maxPages } : {}),
            });
            if (!outcome.ok) throw new DomainError('pdf.ocr-failed', entry.path + ': ' + outcome.error + ' | ' + outcome.stderr.slice(-500));
            return {
              pages: outcome.result.pages.map((page) => ({ page: page.page, width: 0, height: 0, blocks: page.blocks })),
              toc: [],
              textChars: outcome.result.textChars,
            };
          };
        }
        const vaultFs = new NodeVaultFs(root);
        const writer = new NodeVaultWriter(root);
        const fs = {
          root,
          exists: (relPath: string) => vaultFs.exists(relPath),
          readText: (relPath: string) => vaultFs.readText(relPath),
          writeText: (relPath: string, content: string) => writer.writeText(relPath, content),
          remove: async (relPath: string) => {
            if (!relPath.startsWith('.wiki/index/')) throw new DomainError('vault.write-denied', 'refusing to remove outside .wiki/index: ' + relPath);
            await rm(nativePath(root, relPath), { force: true });
          },
        };
        const report = await runIngest(
          fs,
          (entry) => extractPdf(nativePath(root, entry.path), {
            pythonPath: python.pythonPath,
            pythonLibPath: deps.pythonLibPath(),
          }),
          {
            limit: args.limit,
            pathPrefix: args.pathPrefix,
            paths: args.paths,
            force: args.force,
            ...(ocr !== undefined ? { ocr } : {}),
          },
        );
        let embed: IngestReport['embed'];
        const fresh = report.books.some((book) => book.error === undefined && !book.skipped);
        const autoEmbed = typeof deps.autoEmbed === 'function' ? deps.autoEmbed() : deps.autoEmbed !== false;
        const embeddingWanted = deps.embedEnabled === undefined || deps.embedEnabled();
        if (deps.prepareEmbedding !== undefined && autoEmbed && embeddingWanted && report.ok && fresh) {
          try {
            const pass = await runEmbedPass(
              {
                resolveRoot: deps.resolveRoot,
                workspaceRoot: () => deps.workspaceRoot,
                allowWrites: () => deps.allowWrites(),
                prepareEmbedding: deps.prepareEmbedding,
              },
              { vaultPath: root, onlyShas: report.books.filter((book) => book.error === undefined && !book.skipped).map((book) => book.sha256) },
            );
            embed = {
              books: pass.totals.books,
              chunks: pass.totals.chunks,
              upToDate: pass.totals.upToDate,
              elapsedMs: pass.elapsedMs,
              ...(pass.ok ? {} : { error: pass.error?.message ?? 'embedding failed' }),
            };
          } catch (error) {
            // A failed embed pass must not fail the ingest: the text index is already written.
            embed = { books: 0, chunks: 0, upToDate: 0, elapsedMs: 0, error: error instanceof Error ? error.message : String(error) };
          }
        }
        let map: IngestReport['map'];
        if (report.ok && fresh) {
          try {
            const rebuilt = await refreshMapIfPresent(root);
            if (rebuilt !== undefined && rebuilt.ok) map = { docs: rebuilt.docCount ?? 0, entities: rebuilt.entityCount ?? 0 };
            else if (rebuilt !== undefined) map = { docs: 0, entities: 0, error: rebuilt.error?.message ?? 'map rebuild failed' };
          } catch (error) {
            // The text index is already written; a stale map is recoverable with kb_map build.
            map = { docs: 0, entities: 0, error: error instanceof Error ? error.message : String(error) };
          }
        }
        return {
          ...report,
          python: { pythonPath: python.pythonPath, source: python.source, venvPath: python.venvPath, bootstrapped: python.bootstrapped },
          ...(ocrInfo !== undefined ? { ocr: ocrInfo } : {}),
          ...(embed !== undefined ? { embed } : {}),
          ...(map !== undefined ? { map } : {}),
        };
      } catch (error) {
        return emptyIngestReport(root, error);
      }
    },
  });
}
