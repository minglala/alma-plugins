/**
 * Alma port of dsh-jev-verify.
 * Vendored decision libraries live in ./vendor; this file only registers tools.
 */
import type { PluginContext, PluginActivation } from 'alma-plugin-api';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from './vendor/engine.mjs';

const SECRET_KEY = 'apiKey';

export async function activate(context: PluginContext): Promise<PluginActivation> {
  const { logger, tools, commands, ui, settings, storage } = context;
  logger.info('alma-jev-verify activating…');

  const usageFile = join(homedir(), '.dsh', 'jev-usage.json');
  const engine = createEngine({
    timeoutMs: Number(settings.get('timeoutMs', 20000)) || 20000,
    usageFile,
  });

  // 本机 dsh 实际用的是 Google Decisions。旧默认 systemone 的 TYPESAFE key 已 401，自动切过去。
  if (String(settings.get('provider', '')) === 'systemone' && process.env.GEMINI_API_KEY) {
    await settings.update('provider', 'google-decisions');
    await settings.update('baseURL', 'https://generativelanguage.googleapis.com/v1beta');
    await settings.update('model', 'gemini-decision-2');
    await settings.update('apiKeyEnv', 'GEMINI_API_KEY');
    logger.info('migrated jev provider from systemone to google-decisions');
  }
  async function config() {
    const stored = await storage.secrets.get(SECRET_KEY);
    const provider = String(settings.get('provider', 'google-decisions') || 'google-decisions');
    const envName = String(
      settings.get('apiKeyEnv', provider === 'google-decisions' ? 'GEMINI_API_KEY' : 'TYPESAFE_API_KEY') || '',
    );
    const fromEnv = envName ? process.env[envName] : '';
    const apiKey = stored || fromEnv || '';
    const baseURL = String(
      settings.get(
        'baseURL',
        provider === 'google-decisions'
          ? 'https://generativelanguage.googleapis.com/v1beta'
          : 'https://api.typesafe.ai/v1',
      ) || '',
    );
    const model = String(settings.get('model', provider === 'google-decisions' ? 'gemini-decision-2' : 'jev-latest') || '');
    return {
      provider,
      baseURL,
      model,
      apiKey,
      apiKeyEnv: envName,
      timeoutMs: Number(settings.get('timeoutMs', 20000)) || 20000,
      maxQuestions: Number(settings.get('maxQuestions', 25)) || 25,
      providerSettings: {
        [provider]: {
          baseURL,
          model,
          apiKey,
          apiKeyEnv: envName,
          ...(provider === 'google-decisions' ? { path: '/decisions' } : {}),
        },
      },
    };
  }

  const disposables: { dispose(): void }[] = [];

  disposables.push(tools.register('jev_decision', {
    description: 'Typed parallel decision (choice/score/noul) over one state. Use for classification, routing, scoring — not for writing prose. Merge related questions into one call.',
    parameters: {
      type: 'object',
      properties: {
        state: { type: 'string', description: 'Unstructured input to judge' },
        questions: {
          type: 'array',
          description: '1-25 questions: {name, type: noul|choice|score, instructions, criteria?}',
          items: { type: 'object' },
        },
        model: { type: 'string' },
        provider: { type: 'string' },
      },
      required: ['state', 'questions'],
    },
    execute: async (params: any) => engine.decision(await config(), params),
  }));

  disposables.push(tools.register('jev_choose', {
    description: 'Rank 2-10 candidate options. Returns calibrated fit/risk scores, not explanations.',
    parameters: {
      type: 'object',
      properties: {
        options: { type: 'array', items: { type: 'string' }, description: '2-10 candidate strings' },
        context: { type: 'string' },
        model: { type: 'string' },
        provider: { type: 'string' },
      },
      required: ['options'],
    },
    execute: async (params: any) => engine.choose(await config(), params),
  }));

  disposables.push(tools.register('jev_batch', {
    description: 'Run the same 1-5 judgments over 1-20 texts. One real call per text. Built-in presets: sentiment, priority, intent, pii, spam.',
    parameters: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'string' } },
        preset: { type: 'string', description: 'sentiment|priority|intent|pii|spam' },
        questions: { type: 'array', items: { type: 'object' } },
        context: { type: 'string' },
        sort: { type: 'string' },
        model: { type: 'string' },
        provider: { type: 'string' },
      },
      required: ['items'],
    },
    execute: async (params: any) => engine.runBatch(await config(), params),
  }));

  disposables.push(tools.register('jev_usage', {
    description: 'Local measured Jev usage. Does not call the API and never invents a provider balance.',
    parameters: {
      type: 'object',
      properties: { window: { type: 'string', description: 'today|d7|d30|all|session' } },
    },
    execute: async (params: any) => engine.usageSnapshot(params?.window || 'today'),
  }));

  disposables.push(tools.register('jev_providers', {
    description: 'List decision backends and whether this install has configured them.',
    parameters: { type: 'object', properties: {} },
    execute: async () => engine.providersInfo(await config()),
  }));

  disposables.push(tools.register('jev_verify', {
    description: 'Run the frozen labeled benchmark against the live API. Costs real calls. Do not use routinely.',
    parameters: { type: 'object', properties: {} },
    execute: async () => engine.verify(await config()),
  }));

  disposables.push(tools.register('jev_guard_scan', {
    description: 'Deterministic scan of a shell command or text for destructive patterns (rm -rf /, format, credential leak, force-push). Does not call the API.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    execute: async (params: any) => engine.scanCommand(String(params?.text ?? '')),
  }));

  disposables.push(commands.register('status', {
    title: 'Jev: Status',
    handler: async () => {
      const cfg = await config();
      const info = engine.providersInfo(cfg);
      ui.showNotification(
        `Jev ${cfg.provider} · key ${cfg.apiKey ? 'yes' : 'no'} · ${cfg.baseURL}`,
        { type: cfg.apiKey ? 'success' : 'warning' },
      );
      return { provider: cfg.provider, hasKey: Boolean(cfg.apiKey), baseURL: cfg.baseURL, model: cfg.model, providers: info.providers };
    },
  }));

  disposables.push(commands.register('probe', {
    title: 'Jev: Probe',
    handler: async () => {
      const cfg = await config();
      if (!cfg.apiKey && cfg.provider === 'systemone') {
        ui.showError('没有 API key。设置 TYPESAFE_API_KEY，或在插件密钥里写入 apiKey。');
        return { ok: false };
      }
      const result = await engine.probe(cfg);
      ui.showNotification(`Jev probe OK · ${result.latencyMs} ms`, { type: 'success' });
      return result;
    },
  }));

  logger.info('alma-jev-verify activated');
  return {
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
