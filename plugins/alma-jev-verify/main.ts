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
const TRIAGE_MARKER = '[Jev 自动预判';
const TRIAGE_GUIDANCE = '\n\n[Jev] 若用户消息末尾有「[Jev 自动预判」建议，先按其中的工具取得判定再作答；没有这段就不要为了预判去调用 Jev。';
const TRIAGE_QUESTIONS = [
  {
    name: 'intent',
    type: 'choice',
    instructions: 'The primary intent of this user request',
    criteria: {
      implement: 'Write or modify code, config or files',
      debug: 'Diagnose and fix a failure or unexpected behavior',
      research: 'Search, retrieve or compare external information',
      explain: 'Explain how something works or what something means',
      author: 'Produce prose, copy or a document',
      operate: 'Run commands, deploy, or handle data/ops',
      chat: 'Small talk, acknowledgement or a bare instruction like continue',
    },
  },
  {
    name: 'needs_judgment',
    type: 'noul',
    instructions: 'This request contains at least one atomic judgment (classification, routing, priority/severity/satisfaction scoring, truth or compliance verification, or structured extraction from text) that a dedicated decision model would settle faster or more consistently than free-form reasoning',
  },
  {
    name: 'judgment_kind',
    type: 'choice',
    instructions: 'The kind of atomic judgment this request needs most; pick none when there is no judgment to make',
    criteria: {
      classify: 'Classify, label, tag or route content',
      rank: 'Score or order by priority, severity, satisfaction or urgency',
      verify: 'Check truthfulness, compliance or risk',
      extract: 'Extract structured tags or fields from free text',
      choose: 'Pick the best of several viable options or implementation routes',
      none: 'No atomic judgment is involved (pure generation, chat or a single fact lookup)',
    },
  },
  {
    name: 'recommended_tool',
    type: 'choice',
    instructions: 'The single Jev tool this request should call first, or none when no Jev tool is warranted',
    criteria: {
      jev_decision: 'One parallel batch of atomic judgments (classification, scoring, truth check, extraction)',
      jev_choose: 'Score and rank 2-10 candidate options before deciding',
      jev_batch: 'Apply the same judgments to many separate texts',
      jev_usage: 'Report this machine measured usage, cost or the locally configured budget',
      none: 'No Jev tool is needed for this request',
    },
  },
];
const TOOL_LABELS: Record<string, string> = {
  jev_decision: 'jev_decision（一次并行原子判定）',
  jev_choose: 'jev_choose（多方案打分择优）',
  jev_batch: 'jev_batch（多段文本同一判定）',
  jev_usage: 'jev_usage（本机用量）',
};

function userTextForTriage(raw: string): string {
  return raw.replace(/<system-notice>[\s\S]*?<\/system-notice>/g, ' ').replace(/\s+/g, ' ').trim();
}

function compressState(text: string, maxChars = 1400): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, 600) + '\n...[中间省略]...\n' + text.slice(-(maxChars - 630));
}

function triageAdvice(answers: any, latencyMs: number | null): { text: string; inject: boolean; tool: string } {
  const intent = answers?.intent?.choice ?? '?';
  const kind = answers?.judgment_kind?.choice ?? '?';
  const tool = answers?.recommended_tool?.choice ?? 'none';
  const noul = typeof answers?.needs_judgment?.noul === 'number' ? answers.needs_judgment.noul : null;
  const label = TOOL_LABELS[tool] ?? '不需要';
  const parts = [
    `${TRIAGE_MARKER} · 插件建议] 本轮意图=${intent}；判定需求=${noul == null ? '?' : Math.round(noul * 100) + '%'}；判定类型=${kind}；建议工具=${label}。`,
  ];
  if (tool === 'jev_decision' || tool === 'jev_choose' || tool === 'jev_batch') {
    parts.push(`建议：先调用 ${tool} 取得量化判定，再基于它的答案组织回复；不要只用直觉下结论。`);
  } else if (tool === 'jev_usage') {
    parts.push('建议：按需调用 jev_usage，不要凭记忆估算用量。');
  } else {
    parts.push('本轮没有必须由 Jev 完成的原子判定，可直接作答。');
  }
  parts.push(`（本次预判是一次真实 Jev 调用，已计入本机用量${Number.isFinite(latencyMs) ? '，' + Math.round(latencyMs as number) + ' ms' : ''}；仅为建议，明显不适用可忽略。）`);
  return {
    text: parts.join(' '),
    inject: tool !== 'none' && (noul == null || noul >= 0.35),
    tool,
  };
}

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
  <div class="sub" id="sub">本机实测用量</div>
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
  const { logger, tools, commands, ui, settings, storage, events } = context;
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
      providerNote: '本机实测用量',
    };
  }

  let panel: ReturnType<typeof ui.createPanel> | null = null;
  function ensureBoard() {
    if (panel) return panel;
    panel = ui.createPanel({ id: 'board', title: 'Jev', icon: ICON, html: PAGE });
    const panelSub = panel.onMessage(() => {
      panel!.postMessage(boardPayload());
    });
    disposables.push(panelSub, panel);
    return panel;
  }

  // 默认不挂工具栏。设置 boardEnabled=true 后刷新插件才出现按钮。
  if (settings.get('boardEnabled', false) === true) {
    const board = ensureBoard();
    disposables.push(
      ui.createToolbarButton({
        id: 'jev-board',
        icon: ICON,
        tooltip: 'Jev 看板',
        onClick: () => board.toggle(),
      }),
    );
  }

  disposables.push(commands.register('board', {
    title: 'Jev: Dashboard',
    handler: async () => {
      const board = ensureBoard();
      board.show();
      board.postMessage(boardPayload());
      return boardPayload();
    },
  }));
  const seenTriage = new Map<string, number>();
  let triageCalls = 0;
  let lastTriage: Record<string, unknown> | null = null;

  function triageEnabled() {
    return settings.get('autoTriage', true) !== false;
  }

  async function runTriage(text: string) {
    const controller = new AbortController();
    const timeoutMs = Number(settings.get('autoTriageTimeoutMs', 4000)) || 4000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await engine.judge(await config(), {
        state: compressState(text),
        questions: TRIAGE_QUESTIONS,
        kind: 'triage',
        tool: 'auto-triage',
      }, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  disposables.push(events.on('chat.system.transform', async (input: any, output: any) => {
    const base = String(output?.systemPrompt ?? input?.systemPrompt ?? '');
    if (!base.includes('[Jev] 若用户消息末尾')) output.systemPrompt = base + TRIAGE_GUIDANCE;
  }));

  disposables.push(events.on('chat.message.willSend', async (input: any, output: any) => {
    try {
      if (!triageEnabled()) return;
      const text = userTextForTriage(String(input?.content ?? ''));
      const minChars = Number(settings.get('autoTriageMinChars', 12));
      if (text.length < (Number.isFinite(minChars) ? minChars : 12)) return;
      if (text.includes(TRIAGE_MARKER)) return;
      if (triageCalls >= 200) return;
      const key = `${input?.threadId ?? ''}\n${text.slice(0, 500)}`;
      if (seenTriage.has(key)) return;
      seenTriage.set(key, Date.now());
      if (seenTriage.size > 200) seenTriage.delete(seenTriage.keys().next().value as string);
      const result = await runTriage(text);
      triageCalls += 1;
      const advice = triageAdvice(result?.answers, result?.latencyMs ?? null);
      lastTriage = {
        at: new Date().toISOString(),
        threadId: input?.threadId ?? null,
        tool: advice.tool,
        inject: advice.inject,
        latencyMs: result?.latencyMs ?? null,
        head: text.slice(0, 80),
      };
      if (!advice.inject) return;
      const parts = Array.isArray(input?.parts) ? input.parts.slice() : [{ type: 'text', text }];
      parts.push({ type: 'text', text: advice.text });
      output.parts = parts;
    } catch (error) {
      logger.warn('auto-triage fail-open: ' + (error instanceof Error ? error.message : String(error)));
    }
  }));

  disposables.push(commands.register('last-triage', {
    title: 'Jev: Last triage',
    handler: async () => lastTriage ?? { none: true },
  }));

  logger.info('alma-jev-verify activated, ledger ' + usageFile);
  return {
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
