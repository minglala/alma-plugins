/**
 * Alma port of dsh-jev-verify.
 * Vendored decision libraries live in ./vendor; this file only registers tools.
 */
import type { PluginContext, PluginActivation } from 'alma-plugin-api';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createEngine } from './vendor/engine.mjs';

const SECRET_KEY = 'apiKey';
const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15v-3M12 15V8M17 15v-5"/></svg>';

const PAGE = `
<style>
  body { margin: 0; font: 13px/1.5 var(--alma-font, sans-serif); color: var(--alma-foreground); background: var(--alma-background); }
  main { padding: 16px 18px 28px; max-width: 720px; }
  h1 { font-size: 15px; font-weight: 600; margin: 0 0 4px; }
  .sub { color: var(--alma-muted-foreground); font-size: 12px; margin-bottom: 14px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 14px; }
  .card { border: 1px solid var(--alma-border); background: var(--alma-card); border-radius: 8px; padding: 10px 12px; }
  .k { color: var(--alma-muted-foreground); font-size: 11px; }
  .v { font-size: 18px; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 6px 4px; border-bottom: 1px solid var(--alma-border); }
  .bar { display: flex; align-items: flex-end; gap: 3px; height: 48px; margin: 8px 0 16px; }
  .bar i { flex: 1; background: var(--alma-primary); opacity: 0.75; min-height: 2px; border-radius: 2px 2px 0 0; }
  button { margin-top: 8px; }
  .path { word-break: break-all; color: var(--alma-muted-foreground); font-size: 11px; }
</style>
<main>
  <h1>Jev 看板</h1>
  <div class="sub" id="sub">Alma 自己的账本，不读 dsh。</div>
  <div class="grid" id="stats"></div>
  <div class="k">近 14 天</div>
  <div class="bar" id="bars"></div>
  <table><thead><tr><th>窗口</th><th>调用</th><th>中位</th><th>p95</th></tr></thead><tbody id="wins"></tbody></table>
  <p class="path" id="path"></p>
  <button id="refresh" type="button">刷新</button>
</main>
<script>
  const labels = { today: '今日', d7: '近 7 天', d30: '近 30 天', all: '累计', session: '本次' };
  function n(v) { return v == null ? '—' : String(v); }
  function render(s) {
    const w = (s && s.windows) || {};
    const today = w.today || {};
    const session = w.session || {};
    document.getElementById('stats').innerHTML = [
      ['今日调用', n(today.calls)],
      ['中位延迟', today.medianLatencyMs == null ? '—' : today.medianLatencyMs + ' ms'],
      ['本次调用', n(session.calls)],
    ].map(([k, v]) => '<div class="card"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>').join('');
    const hist = (s.history || []).slice(-14);
    const max = Math.max(1, ...hist.map((h) => h.calls || 0));
    document.getElementById('bars').innerHTML = hist.map((h) => '<i title="' + h.day + ' ' + h.calls + '" style="height:' + Math.max(2, Math.round((h.calls / max) * 48)) + 'px"></i>').join('');
    document.getElementById('wins').innerHTML = ['today','d7','d30','all','session'].map((k) => {
      const row = w[k] || {};
      return '<tr><td>' + labels[k] + '</td><td>' + n(row.calls) + '</td><td>' + n(row.medianLatencyMs) + '</td><td>' + n(row.p95LatencyMs) + '</td></tr>';
    }).join('');
    const file = s.persistence && s.persistence.file;
    document.getElementById('path').textContent = file ? ('账本 ' + file) : '仅内存';
    document.getElementById('sub').textContent = (s.providerNote || 'Alma 账本') + (s.asOf ? ' · ' + s.asOf.slice(11, 19) : '');
  }
  document.getElementById('refresh').addEventListener('click', () => alma.postMessage({ type: 'refresh' }));
  alma.onMessage(render);
  alma.postMessage({ type: 'ready' });
</script>`;

export async function activate(context: PluginContext): Promise<PluginActivation> {
  const { logger, tools, commands, ui, settings, storage } = context;
  logger.info('alma-jev-verify activating…');

  mkdirSync(context.storagePath, { recursive: true });
  const usageFile = join(context.storagePath, 'jev-usage.json');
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
  function boardPayload() {
    const snap = engine.usageSnapshot('today').snapshot;
    return {
      windows: snap?.windows ?? {},
      history: Array.isArray(snap?.history) ? snap.history.slice(-14) : [],
      persistence: snap?.persistence ?? null,
      asOf: snap?.asOf ?? null,
      providerNote: 'Alma 独立账本，不读 dsh',
    };
  }

  const panel = ui.createPanel({ id: 'board', title: 'Jev', icon: ICON, html: PAGE });
  const panelSub = panel.onMessage(() => {
    panel.postMessage(boardPayload());
  });
  const boardButton = ui.createToolbarButton({
    id: 'jev-board',
    icon: ICON,
    tooltip: 'Jev 看板',
    onClick: () => panel.toggle(),
  });
  disposables.push(panelSub, boardButton, panel);

  disposables.push(commands.register('board', {
    title: 'Jev: Dashboard',
    handler: async () => {
      panel.show();
      panel.postMessage(boardPayload());
      return boardPayload();
    },
  }));

  logger.info('alma-jev-verify activated, ledger ' + usageFile);
  return {
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
