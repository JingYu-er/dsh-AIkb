import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import * as nodePath from 'node:path';
import { ensureEmbeddingEnv } from './adapters/embeddings/embedding-env.js';
import type { EmbeddingEnvReport } from './adapters/embeddings/embedding-env.js';
import { ensureRerankEnv } from './adapters/embeddings/rerank-env.js';
import type { RerankEnvReport } from './adapters/embeddings/rerank-env.js';
import { ensureOcrEnv } from './adapters/pdf/ocr-env.js';
import type { OcrEnvReport } from './adapters/pdf/ocr-env.js';
import { ensureOcrModel } from './adapters/pdf/ocr-model.js';
import type { OcrModelReport } from './adapters/pdf/ocr-model.js';
import { ensurePythonEnv } from './adapters/pdf/python-env.js';
import type { PythonEnvReport } from './adapters/pdf/python-env.js';
import { configFilePath, configMtime, loadConfig, resolveVaultPath, toolchainPaths, vaultGate } from './application/config-store.js';
import type { KbConfig, KbConfigOverrides } from './application/config-store.js';
import { handleChatApi, type ChatApiDeps } from './application/chat-api.js';
import { handleSettingsApi, SETTINGS_ROUTE_PREFIX, type SettingsApiDeps } from './application/settings-api.js';
import { cacheUntilOk } from './application/provision-cache.js';
import { registerTool } from './tools/definition.js';
import { createKbDoctorTool } from './tools/kb-doctor.tool.js';
import { createKbEmbedTool } from './tools/kb-embed.tool.js';
import { createKbExportPackTool } from './tools/kb-export-pack.tool.js';
import { createKbFactsTool } from './tools/kb-facts.tool.js';
import { createKbInitTool } from './tools/kb-init.tool.js';
import { createKbJobsTool } from './tools/kb-jobs.tool.js';
import { createKbFeedbackTool } from './tools/kb-feedback.tool.js';
import { createKbHistoryTool } from './tools/kb-history.tool.js';
import { createKbCompileTool } from './tools/kb-compile.tool.js';
import { createKbIngestTool } from './tools/kb-ingest.tool.js';
import { createKbIndexTool } from './tools/kb-index.tool.js';
import { createKbInventoryTool } from './tools/kb-inventory.tool.js';
import { createKbLinkApplyTool } from './tools/kb-link-apply.tool.js';
import { createKbLinkReviewTool } from './tools/kb-link-review.tool.js';
import { createKbMapTool } from './tools/kb-map.tool.js';
import { createKbMemoryTool } from './tools/kb-memory.tool.js';
import { createKbLintTool } from './tools/kb-lint.tool.js';
import { createKbPromoteTool } from './tools/kb-promote.tool.js';
import { createKbQueryTool } from './tools/kb-query.tool.js';
import { createKbReviewTool } from './tools/kb-review.tool.js';
import { createKbSuggestLinksTool } from './tools/kb-suggest-links.tool.js';

/** Stable cordis plugin identity. */
export const name = 'dsh-aikb';

/**
 * Cordis services this plugin needs before apply() runs. Declaring "tools" is what
 * makes ctx.tools exist: a plugin that reads it without injecting it is applied too
 * early and throws, and the whole bundle silently disappears from the tool list.
 */
export const inject = ['tools'];

export interface KbPluginConfig {
  /** Absolute path of the Obsidian vault. Unset: discover from the working directory. */
  readonly vaultPath?: string;
  /** Off by default; enabling it only allows inbox/ and .wiki/ to change. */
  readonly allowWrites?: boolean;
  /** Base interpreter used to create the private venv (must exist). Default "python". */
  readonly pythonPath?: string;
  /** Extra directory on PYTHONPATH when PyMuPDF is installed outside the interpreter. */
  readonly pythonLibPath?: string;
  /** Private venv the plugin prepares for itself. Default <workspaceRoot>/.kb/venv. */
  readonly venvPath?: string;
  /** Directory the venv is anchored to; defaults to the host working directory. */
  readonly workspaceRoot?: string;
  /** pip index for the one-time PyMuPDF install. Default: Tsinghua mirror. */
  readonly pythonMirror?: string;
  /** Local OCR for scanned PDFs. On by default; set false to skip image-only books. */
  readonly ocrEnabled?: boolean;
  /** OCR worker processes. Default 4. */
  readonly ocrWorkers?: number;
  /** OCR only the first N pages of each scanned book (a cheap first experiment). */
  readonly ocrMaxPages?: number;
  /** Directory holding the PP-OCRv4 recognizer. Default <workspaceRoot>/.kb/models/ocr. */
  readonly ocrModelDir?: string;
  /** Base URL the PP-OCRv4 graph is fetched from on first OCR use. Default: hf-mirror. */
  readonly ocrModelUrl?: string;
  /** Local embeddings for hybrid search. On by default; kb_embed builds them on demand. */
  readonly embedEnabled?: boolean;
  /** Embed newly ingested books in the same kb_ingest call. Default true; false leaves it to kb_embed. */
  readonly embedOnIngest?: boolean;
  /** Directory holding tokenizer.json + model_quantized.onnx. Default <workspaceRoot>/.kb/models/multilingual-e5-small. */
  readonly embedModelDir?: string;
  /** Base URL the ONNX files are fetched from on first use. Default: hf-mirror. */
  readonly embedModelUrl?: string;
  /**
   * Rerank every query with the local cross-encoder. Off by default: ~1-3 s per query and a
   * 279 MB model on first use. A single kb_query call can still pass rerank:true.
   */
  readonly rerankEnabled?: boolean;
  /** Search markdown notes alongside books on every query. On unless explicitly false. */
  readonly notesLayer?: boolean;
  /** Directory holding the reranker files. Default <workspaceRoot>/.kb/models/bge-reranker-base. */
  readonly rerankModelDir?: string;
  /** Base URL the reranker files are fetched from on first use. Default: hf-mirror. */
  readonly rerankModelUrl?: string;
  /**
   * Widen queries with bilingual pairs harvested from this vault's books. On by default: only
   * pairs corroborated by two different books pass the gate, which measured neutral on the
   * 26-question set while recovering 运算放大器 -> operational amplifier. Set false to disable.
   */
  readonly glossaryExpansion?: boolean;
  /** Vault-relative folder kb_promote writes into. Unset disables promotion. */
  readonly promoteDir?: string;
  /** Where kb_export_pack writes; unset: keep the value from ~/.dsh-aikb/config.json. */
  readonly packDir?: string;
  /** Shared root for venv, OCR graph and ONNX models; unset: keep the configured toolchain. */
  readonly toolchainDir?: string;
}

interface ToolsRegistry {
  register(definition: unknown): void;
}

interface PluginContext {
  readonly tools: ToolsRegistry;
}

function nearestVault(start: string, maxDepth = 6): string | undefined {
  let current = nodePath.resolve(start);
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    if (existsSync(nodePath.join(current, '.obsidian'))) return current;
    const parent = nodePath.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
  return undefined;
}

export function resolveVaultRoot(config: KbPluginConfig, explicit?: string, cwd: string = process.cwd()): string {
  const fromArgs = explicit !== undefined && explicit.trim() !== '' ? explicit.trim() : undefined;
  const fromConfig = typeof config.vaultPath === 'string' && config.vaultPath.trim() !== '' ? config.vaultPath.trim() : undefined;
  const root = fromArgs ?? fromConfig ?? nearestVault(cwd);
  if (root === undefined) {
    throw new Error('kb.vault.not-found: set vaultPath in the dsh-AIkb plugin config, pass vaultPath, or start DSH inside an Obsidian vault.');
  }
  return nodePath.resolve(root);
}

/** Best-effort boot trace: a failed write must never break plugin loading. */
function logBoot(workspaceRoot: string, event: string, detail: string): void {
  try {
    const dir = nodePath.join(workspaceRoot, '.kb', 'logs');
    mkdirSync(dir, { recursive: true });
    appendFileSync(nodePath.join(dir, 'boot.log'), new Date().toISOString() + ' ' + event + ' ' + detail + String.fromCharCode(10), 'utf8');
  } catch {
    // diagnostics only
  }
}

export function apply(ctx: PluginContext, config: KbPluginConfig = {}): void {
  const bootRoot = config.workspaceRoot !== undefined && config.workspaceRoot.trim() !== ''
    ? nodePath.resolve(config.workspaceRoot.trim())
    : process.cwd();
  logBoot(bootRoot, 'apply', 'apply() entered');
  // The web panel is an iframe over the local UI server, so make sure it is up once per process.
  void (async () => {
    const port = process.env.KB_UI_PORT ?? '7341';
    try {
      const alive = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(800) });
      if (alive.ok) return;
    } catch {
      // not listening yet: start it below
    }
    try {
      // In-process, like the other plugin UIs: the server lives exactly as long as DSH.
      const { fileURLToPath, pathToFileURL } = await import('node:url');
      const script = fileURLToPath(new URL('../scripts/kb-ui.mjs', import.meta.url));
      // A bare Windows path is not a valid ESM specifier: hand the loader a file:// URL.
      const { startUiServer } = await import(pathToFileURL(script).href);
      const configuredVault = config.vaultPath !== undefined && config.vaultPath.trim() !== ''
        ? nodePath.resolve(config.vaultPath.trim())
        : process.env.KB_VAULT ?? '';
      // A port still held by a previous process must not leave the panel blank: retry briefly.
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        try {
          await startUiServer({
            port: Number(port),
            vault: configuredVault,
            promoteDir: (config as { promoteDir?: string }).promoteDir ?? '',
            configPath: configFilePath(),
          });
          logBoot(bootRoot, 'ui-start', 'in-process ' + script + ' attempt ' + attempt);
          return;
        } catch (error) {
          logBoot(bootRoot, 'ui-start-retry', attempt + ': ' + String(error));
          if (attempt === 5) throw error;
          await new Promise((done) => setTimeout(done, 1000));
        }
      }
    } catch (error) {
      logBoot(bootRoot, 'ui-start-failed', String(error));
    }
  })();
  if (ctx.tools === undefined || typeof ctx.tools.register !== 'function') {
    logBoot(bootRoot, 'apply-failed', 'tools service unavailable');
    throw new Error('dsh-AIkb: the tools service is unavailable; declare inject = ["tools"] (see src/index.ts)');
  }
  /**
   * Read the write gate per call, not at boot: the settings page flips allowWrites in the
   * config file, and a captured boolean makes the toggle look broken until DSH restarts.
   */
  const allowWrites = (): boolean => configNow().allowWrites;
  /**
   * The config file is the source of truth and may change while DSH runs (settings page, panel).
   * Reload on mtime instead of holding one snapshot: a stale vault list is how the panel ends up
   * pointing at a directory the user removed ten minutes ago.
   */
  const configOverrides: KbConfigOverrides = {
    ...(config.vaultPath !== undefined ? { vaultPath: config.vaultPath } : {}),
    ...(config.allowWrites !== undefined ? { allowWrites: config.allowWrites } : {}),
    ...(config.pythonPath !== undefined ? { pythonPath: config.pythonPath } : {}),
    ...(config.pythonLibPath !== undefined ? { pythonLibPath: config.pythonLibPath } : {}),
    ...(config.venvPath !== undefined ? { venvPath: config.venvPath } : {}),
    ...(config.workspaceRoot !== undefined ? { workspaceRoot: config.workspaceRoot } : {}),
    ...(config.pythonMirror !== undefined ? { pythonMirror: config.pythonMirror } : {}),
    ...(config.ocrEnabled !== undefined ? { ocrEnabled: config.ocrEnabled } : {}),
    ...(config.ocrWorkers !== undefined ? { ocrWorkers: config.ocrWorkers } : {}),
    ...(config.embedEnabled !== undefined ? { embedEnabled: config.embedEnabled } : {}),
    ...(config.embedOnIngest !== undefined ? { embedOnIngest: config.embedOnIngest } : {}),
    ...(config.rerankEnabled !== undefined ? { rerankEnabled: config.rerankEnabled } : {}),
    ...(config.notesLayer !== undefined ? { notesLayer: config.notesLayer } : {}),
    ...(config.promoteDir !== undefined ? { promoteDir: config.promoteDir } : {}),
  };
  let cachedConfig = loadConfig(configOverrides);
  let cachedMtime = configMtime();
  const configNow = (): KbConfig => {
    const mtime = configMtime();
    if (mtime !== cachedMtime) {
      cachedConfig = loadConfig(configOverrides);
      cachedMtime = mtime;
    }
    const current = cachedConfig.config;
    // A patch-level toolchainDir pins the root for this deployment; the file cannot move it.
    const pinned = config.toolchainDir !== undefined && config.toolchainDir.trim() !== ''
      ? nodePath.resolve(config.toolchainDir.trim())
      : '';
    return pinned === '' ? current : { ...current, toolchainDir: pinned };
  };
  const toolchain = () => toolchainPaths(configNow());
  const resolveRoot = (explicit?: string): string => {
    const current = configNow();
    // Discovery stays the fallback for a machine with no config file yet: an unconfigured
    // install must still work when DSH is started inside a vault.
    if (current.vaults.length === 0 && !existsSync(configFilePath())) return resolveVaultRoot(config, explicit);
    const gate = vaultGate(current, explicit);
    if (!gate.ok) {
      throw new Error('kb.not-ready: no usable knowledge base (' + gate.missing.join(', ') + '). Open the KB settings page and choose a vault, or pass vaultPath. Config: ' + configFilePath());
    }
    return resolveVaultPath(current, explicit);
  };
  const workspaceRoot = config.workspaceRoot !== undefined && config.workspaceRoot.trim() !== ''
    ? nodePath.resolve(config.workspaceRoot.trim())
    : process.cwd();
  /** One bootstrap per process, but a failed bootstrap must be retryable. */
  const pythonOptions = () => {
    const current = configNow();
    return {
      workspaceRoot,
      pythonPath: current.pythonPath,
      venvPath: config.venvPath ?? toolchain().venv,
      mirrorUrl: current.pythonMirror,
      bootstrap: true,
    };
  };
  const cachedPythonEnv = cacheUntilOk(() => ensurePythonEnv(pythonOptions()));
  const pythonEnv = (bootstrap: boolean): Promise<PythonEnvReport> =>
    bootstrap ? cachedPythonEnv() : ensurePythonEnv({ ...pythonOptions(), bootstrap: false });

  /** RapidOCR is resolved once per process, like PyMuPDF; a failure is retried next call. */
  const ocrOptions = () => {
    const current = configNow();
    return {
      workspaceRoot,
      pythonPath: current.pythonPath,
      venvPath: config.venvPath ?? toolchain().venv,
      mirrorUrl: current.pythonMirror,
      bootstrap: true,
    };
  };
  const ocrEnv = cacheUntilOk(() => ensureOcrEnv(ocrOptions()));

  /** One 10.8 MB graph; fetched on the first OCR run, then reused. Missing it keeps v3 working. */
  const cachedOcrModel = cacheUntilOk(() => ensureOcrModel({
    workspaceRoot,
    modelDir: config.ocrModelDir ?? toolchain().ocr,
    modelUrl: config.ocrModelUrl ?? '',
    bootstrap: true,
  }));
  const ocrModel = (): Promise<OcrModelReport> => cachedOcrModel();

  /** The e5-small model is downloaded once per machine, like the venv. */
  const embeddingOptions = () => {
    const current = configNow();
    return {
      workspaceRoot,
      pythonPath: current.pythonPath,
      venvPath: config.venvPath ?? toolchain().venv,
      mirrorUrl: current.pythonMirror,
      modelDir: config.embedModelDir ?? toolchain().embed,
      modelUrl: config.embedModelUrl ?? '',
      bootstrap: true,
    };
  };
  const embeddingEnv = cacheUntilOk(() => ensureEmbeddingEnv(embeddingOptions()));

  /** Fetched on first reranked query, not at boot: most queries do not ask for it. */
  const rerankOptions = () => {
    const current = configNow();
    return {
      workspaceRoot,
      pythonPath: current.pythonPath,
      venvPath: config.venvPath ?? toolchain().venv,
      mirrorUrl: current.pythonMirror,
      modelDir: config.rerankModelDir ?? toolchain().rerank,
      modelUrl: config.rerankModelUrl ?? '',
      bootstrap: true,
    };
  };
  const rerankEnv = cacheUntilOk(() => ensureRerankEnv(rerankOptions()));

  try {
    registerTool(ctx, createKbDoctorTool({ allowWrites, resolveRoot, inspectPython: () => pythonEnv(false) }));
    registerTool(ctx, createKbInventoryTool({ allowWrites, resolveRoot }));
    registerTool(ctx, createKbLintTool({ resolveRoot }));
    registerTool(ctx, createKbCompileTool({ resolveRoot, allowWrites }));
    registerTool(ctx, createKbPromoteTool({ resolveRoot, allowWrites, promoteDir: () => configNow().promoteDir }));
    registerTool(ctx, createKbSuggestLinksTool({ resolveRoot }));
    registerTool(ctx, createKbIndexTool({ allowWrites, resolveRoot }));
    registerTool(ctx, createKbLinkReviewTool({ allowWrites, resolveRoot }));
    registerTool(ctx, createKbLinkApplyTool({ allowWrites, resolveRoot }));
    registerTool(ctx, createKbReviewTool({ allowWrites, resolveRoot }));
    registerTool(ctx, createKbMapTool({ resolveRoot }));
    registerTool(ctx, createKbFactsTool({ allowWrites, resolveRoot }));
    registerTool(ctx, createKbMemoryTool({ resolveRoot }));
    registerTool(
      ctx,
      createKbIngestTool({
        allowWrites,
        resolveRoot,
        preparePython: () => pythonEnv(true),
        pythonLibPath: () => configNow().pythonLibPath,
        workspaceRoot,
        ocrWorkers: () => configNow().ocrWorkers,
        prepareOcr: () => ocrEnv(),
        prepareOcrModel: () => ocrModel(),
        ocrEnabled: () => configNow().ocrEnabled,
        ...(config.ocrMaxPages !== undefined ? { ocrMaxPages: config.ocrMaxPages } : {}),
        prepareEmbedding: () => embeddingEnv(),
        embedEnabled: () => configNow().embedEnabled,
        autoEmbed: () => configNow().embedOnIngest,
      }),
    );
    registerTool(
      ctx,
      createKbQueryTool({
        resolveRoot,
        workspaceRoot: () => workspaceRoot,
        embedEnabled: () => configNow().embedEnabled,
        glossaryExpansion: config.glossaryExpansion !== false,
        prepareEmbedding: () => embeddingEnv(),
        prepareRerank: () => rerankEnv(),
        rerankDefault: () => configNow().rerankEnabled,
        notesLayerDefault: () => configNow().notesLayer,
      }),
    );
    registerTool(
      ctx,
      createKbEmbedTool({
        resolveRoot,
        workspaceRoot: () => workspaceRoot,
        allowWrites,
        prepareEmbedding: () => embeddingEnv(),
      }),
    );
    registerTool(
      ctx,
      createKbExportPackTool({
        resolveRoot,
        allowWrites,
        // An explicit plugin config wins; otherwise the reloadable file config decides.
        packDir: () => (config.packDir !== undefined && config.packDir.trim() !== ''
          ? nodePath.resolve(config.packDir.trim())
          : configNow().packDir),
      }),
    );
    registerTool(ctx, createKbInitTool({ overrides: () => configOverrides, resolveRoot }));
    registerTool(
      ctx,
      createKbJobsTool({
        // The queue lives with the rest of the heavy state so one toolchain directory owns it.
        queueDir: () => nodePath.join(toolchain().root, 'jobs'),
      }),
    );
    registerTool(ctx, createKbHistoryTool({ resolveRoot, allowWrites }));
    registerTool(ctx, createKbFeedbackTool({ resolveRoot, allowWrites }));
  } catch (error) {
    logBoot(workspaceRoot, 'apply-failed', error instanceof Error ? error.message : String(error));
    throw error;
  }

  /**
   * The settings page runs inside the DSH web GUI, so it needs JSON routes on the host
   * server instead of tools. Registration is strictly best-effort: a host without a
   * webServer service (headless, older DSH) must keep every tool registered above, so a
   * failure here is logged and not thrown.
   */
  try {
    const settingsDeps: SettingsApiDeps = {
      overrides: () => configOverrides,
      allowWrites,
      // An empty address means the vault this session would use, same as the tools.
      vaultFor: (address) => (address !== '' ? resolveVaultPath(configNow(), address) : resolveRoot()),
      // The page queues jobs through the same directory the kb_jobs tool reads.
      jobsDir: () => nodePath.join(toolchain().root, 'jobs'),
    };
    type HostRequest = AsyncIterable<Uint8Array> & { method?: string; url?: string };
    type HostResponse = {
      writeHead: (status: number, headers: Record<string, string>) => void;
      end: (body: string) => void;
    };
    /**
     * The page's own chat input sends here. The live agent for a session is the only prompt path a
     * plugin can reach; a session without a mounted agent answers "unavailable" and the page keeps
     * the words instead of dropping them.
     *
     * The payload is the whole stored message, role included: the host validates `data.role` when it
     * reopens the session, and a record without one makes the log unreadable (not just unsent).
     */
    type ChatMessage = {
      role: 'user';
      content: { type: 'text'; text: string }[];
      source: { kind: string; form?: string };
    };
    type HostRegistry = { get?: (id: string) => unknown };
    /**
     * Host registries, resolved the way a cordis plugin resolves them.
     *
     * A service captured once through `inject` is only as good as the context it was captured from:
     * when that child had no `inject` of its own the capture silently never happened, and both
     * routes then answered "not open in this window" for a conversation that was open. Every lookup
     * goes through here instead, tries `get(name)` and the plain property, and keeps whatever it
     * finds; a real miss comes back with its own reason so the column can name the missing half.
     */
    const services: Record<string, HostRegistry | undefined> = {};
    let hostCtx: unknown = ctx;
    const rememberServices = (target: unknown): void => {
      if (target === undefined || target === null) return;
      const bag = target as { get?: (name: string) => unknown } & Record<string, unknown>;
      for (const name of ['sessions', 'agents'] as const) {
        if (typeof bag.get === 'function') {
          try {
            const found = bag.get(name);
            if (found !== undefined && found !== null) services[name] = found as HostRegistry;
          } catch {
            // A context that cannot resolve services keeps the previous binding.
          }
        }
        try {
          const direct = bag[name];
          if (direct !== undefined && direct !== null) services[name] = direct as HostRegistry;
        } catch {
          // Same: the property may throw before the service exists.
        }
      }
    };
    const serviceOf = (name: 'sessions' | 'agents'): HostRegistry | undefined => {
      if (services[name] !== undefined) return services[name];
      rememberServices(hostCtx);
      rememberServices(ctx);
      return services[name];
    };
    const bindServices = (target: unknown): void => {
      hostCtx = target;
      rememberServices(target);
      const node = target as { inject?: (names: string[], callback: (child: unknown) => void) => void };
      if (typeof node.inject !== 'function') return;
      try {
        node.inject(['sessions', 'agents'], (child) => rememberServices(child));
      } catch {
        // The chat column reports which half is missing; it never fails the whole plugin.
      }
    };
    /**
     * The same window writes session ids both bare and with a `session-` prefix, so both spellings
     * are tried. The id read from the DOM is the authority and goes first.
     */
    const idCandidates = (sessionId: string): string[] => [
      sessionId,
      sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : 'session-' + sessionId,
    ];
    const chatDeps: ChatApiDeps = {
      eventsFor: (sessionId) => {
        const sessions = serviceOf('sessions');
        if (sessions === undefined) {
          logBoot(bootRoot, 'chat-miss', 'no sessions service for ' + sessionId);
          return { miss: 'This build cannot reach the host session registry (no sessions service): restart DSH so the new host half loads.' };
        }
        for (const id of idCandidates(sessionId)) {
          try {
            const live = sessions.get?.(id);
            const log = live as { snapshotEvents?: () => unknown[] } | undefined;
            if (log === undefined || log === null) continue;
            if (typeof log.snapshotEvents !== 'function') {
              return { miss: 'The live session ' + id + ' exposes no event log: restart DSH so the new host half loads.' };
            }
            return log.snapshotEvents();
          } catch {
            // Try the other spelling before giving up on this id.
          }
        }
        logBoot(bootRoot, 'chat-miss', 'no live session for ' + sessionId);
        return { miss: 'No live conversation matches ' + sessionId + ' in this window: open it once, then send again.' };
      },
      promptFor: (sessionId) => {
        const agents = serviceOf('agents');
        if (agents === undefined) {
          logBoot(bootRoot, 'chat-miss', 'no agents service for ' + sessionId);
          return { miss: 'This build cannot reach the host agent registry (no agents service): restart DSH so the new host half loads.' };
        }
        for (const id of idCandidates(sessionId)) {
          let found: { followup?: (input: ChatMessage) => void } | undefined;
          try {
            found = agents.get?.(id) as typeof found;
          } catch {
            found = undefined;
          }
          if (found === undefined || found === null) continue;
          const followup = found.followup;
          if (typeof followup !== 'function') continue;
          const send = followup.bind(found);
          return {
            send: async (text: string) => {
              try {
                // `kind: 'user'` is what makes the host draw a user bubble: every other source kind is projected
                // as a context row instead, which is how this message reached the log without showing up in the
                // transcript (temp/asar/chat.js input-message classification).
                // A complete message, role included: the store validates data.role on the next load and
                // refuses the whole session when it is missing (that is how one sent word made this
                // conversation unreadable after a restart).
                send({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } });
                return { ok: true };
              } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : String(error) };
              }
            },
          };
        }
        logBoot(bootRoot, 'chat-miss', 'no mounted agent for ' + sessionId);
        return { miss: 'No mounted agent for ' + sessionId + ' in this window: open that conversation once, then send again.' };
      },
    };
    const readBody = async (req: HostRequest): Promise<{ text: string; tooLarge: boolean }> => {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.byteLength;
        // Cap at 1 MiB: a settings patch is a few KiB, anything bigger is not ours.
        if (size > 1024 * 1024) return { text: '', tooLarge: true };
        chunks.push(chunk);
      }
      return { text: Buffer.concat(chunks).toString('utf8'), tooLarge: false };
    };
    const handler = async (req: HostRequest, res: HostResponse): Promise<void> => {
      const url = req.url ?? SETTINGS_ROUTE_PREFIX;
      const queryAt = url.indexOf('?');
      const fullPath = queryAt < 0 ? url : url.slice(0, queryAt);
      const search = queryAt < 0 ? '' : url.slice(queryAt);
      // The prefix route sees the whole URL; the API contract matches on what follows.
      const rest = fullPath.startsWith(SETTINGS_ROUTE_PREFIX) ? fullPath.slice(SETTINGS_ROUTE_PREFIX.length) : fullPath;
      const pathname = rest === '' ? '/' : rest;
      let body = '';
      let tooLarge = false;
      try {
        const read = await readBody(req);
        body = read.text;
        tooLarge = read.tooLarge;
      } catch {
        // A client that dies mid-body is a bad request, not a crash.
      }
      const result = tooLarge
        ? { status: 413, body: { ok: false, error: { code: 'kb.api.too-large', message: 'The request body exceeds 1 MiB.' } } }
        : pathname.startsWith('/chat/')
          ? await handleChatApi({ method: req.method ?? 'GET', pathname: pathname.slice('/chat'.length), query: search }, body, chatDeps)
          : await handleSettingsApi({ method: req.method ?? 'GET', pathname, search, body }, settingsDeps);
      res.writeHead(result.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(result.body));
    };
    const anyCtx = ctx as unknown as {
      webServer?: { register: (options: unknown) => unknown };
      inject?: (names: string[], callback: (child: unknown) => void) => void;
    };
    const options = { kind: 'prefix', path: SETTINGS_ROUTE_PREFIX, handler };
    const install = (target: typeof anyCtx): void => {
      bindServices(target);
      if (target.webServer === undefined) return;
      target.webServer.register(options);
      logBoot(bootRoot, 'settings-api', 'registered ' + SETTINGS_ROUTE_PREFIX);
    };
    // The root context is the one that certainly has `inject`; binding here is what makes the
    // registries reachable even when the webServer child cannot inject anything itself.
    bindServices(anyCtx);
    if (typeof anyCtx.inject === 'function') {
      anyCtx.inject(['webServer'], (child) => {
        install(child as typeof anyCtx);
      });
    } else {
      install(anyCtx);
    }
  } catch (error) {
    logBoot(bootRoot, 'settings-api-failed', error instanceof Error ? error.message : String(error));
  }

  logBoot(workspaceRoot, 'apply', 'registered kb_doctor kb_inventory kb_lint kb_compile kb_promote kb_suggest_links kb_index kb_link_review kb_link_apply kb_ingest kb_query kb_embed kb_export_pack kb_init kb_jobs kb_history kb_feedback');
}
