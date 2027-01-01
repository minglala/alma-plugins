/**
 * Alma adapter over the vendored dsh-jev-verify libraries.
 * The decision logic is unchanged; only the host wiring is Alma-specific.
 */
import { createProviderModule, PROVIDER_IDS, PROVIDER_PRESETS, CONFIDENCE_KIND } from './providers.js';
import { createCounselModule } from './counsel.js';
import { createBatchModule } from './batch.js';
import { createUsageModule, formatUsage } from './usage.js';
import { createGuardModule } from './guard.js';
import { VERIFY_CASES } from './cases.js';

const USER_AGENT = 'alma-jev-verify/1.0.0';
const INPUT_PRICE = 0.042;

export function createEngine({ timeoutMs = 20000, usageFile } = {}) {
  const providers = createProviderModule({ defaultTimeoutMs: timeoutMs, userAgent: USER_AGENT });
  const usage = createUsageModule({ inputPriceUsdPerMTok: INPUT_PRICE, filePath: usageFile });
  usage.configure({ persist: true, historyDays: 30, filePath: usageFile });

  async function requestSystemOne(options, body, signal) {
    const outcome = await providers.decide({
      options: { ...options, timeoutMs: options.timeoutMs ?? timeoutMs },
      body,
      signal,
    });
    return outcome;
  }

  const counsel = createCounselModule({ requestSystemOne });
  const batch = createBatchModule({ requestSystemOne, inputPriceUsdPerMTok: INPUT_PRICE });
  const guard = createGuardModule({ requestSystemOne });

  function optionsFrom(config, extra = {}) {
    return {
      provider: extra.provider || config.provider || 'systemone',
      baseURL: config.baseURL,
      model: extra.model || config.model,
      apiKey: config.apiKey,
      apiKeyEnv: config.apiKeyEnv,
      timeoutMs: config.timeoutMs ?? timeoutMs,
      providerSettings: config.providerSettings ?? {},
      cascade: config.cascade ?? [],
      inputPriceUsdPerMTok: INPUT_PRICE,
    };
  }

  function meter(kind, tool, outcome) {
    const usageBlock = outcome?.body?.usage ?? {};
    usage.record({
      kind,
      tool,
      provider: outcome?.provider ?? 'systemone',
      latencyMs: outcome?.latencyMs ?? null,
      inputTokens: usageBlock.input_tokens ?? outcome?.inputTokens ?? 0,
      outputTokens: usageBlock.output_tokens ?? outcome?.outputTokens ?? 0,
      calls: outcome?.requests ?? outcome?.requestCount ?? 1,
    });
  }

  function validateQuestions(questions, maxQuestions) {
    if (!Array.isArray(questions) || questions.length === 0) {
      throw new Error('questions must be a non-empty array of {name, type, instructions, criteria?}');
    }
    if (questions.length > maxQuestions) {
      throw new Error(`at most ${maxQuestions} questions per call (got ${questions.length})`);
    }
    const seen = new Set();
    const wire = {};
    for (const q of questions) {
      if (!q || typeof q !== 'object') throw new Error('every question must be an object');
      if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(q.name ?? '')) {
        throw new Error(`question name ${JSON.stringify(q.name)} is invalid`);
      }
      if (seen.has(q.name)) throw new Error(`duplicate question name ${q.name}`);
      seen.add(q.name);
      if (typeof q.instructions !== 'string' || !q.instructions.trim()) {
        throw new Error(`question ${q.name} needs instructions`);
      }
      if (q.type === 'noul') wire[q.name] = { type: 'noul', instructions: q.instructions };
      else if (q.type === 'choice') {
        if (!q.criteria || typeof q.criteria !== 'object' || Array.isArray(q.criteria) || Object.keys(q.criteria).length < 2) {
          throw new Error(`question ${q.name} choice needs object criteria with >=2 options`);
        }
        wire[q.name] = { type: 'choice', instructions: q.instructions, criteria: q.criteria };
      } else if (q.type === 'score') {
        if (!Array.isArray(q.criteria) || q.criteria.length < 2) {
          throw new Error(`question ${q.name} score needs array criteria with >=2 levels`);
        }
        wire[q.name] = { type: 'score', instructions: q.instructions, criteria: q.criteria };
      } else {
        throw new Error(`unsupported type ${q.type}`);
      }
    }
    return wire;
  }

  async function decision(config, args, signal) {
    const state = typeof args.state === 'string' ? args.state.trim() : '';
    if (!state) throw new Error('jev_decision: state must be a non-empty string');
    const questions = validateQuestions(args.questions, config.maxQuestions ?? 25);
    const opts = optionsFrom(config, { model: args.model, provider: args.provider });
    const outcome = await requestSystemOne(opts, { state, model: opts.model, questions }, signal);
    meter('decision', 'jev_decision', outcome);
    const cost = outcome.provider === 'systemone'
      ? ((outcome.body?.usage?.input_tokens ?? 0) * INPUT_PRICE) / 1e6
      : null;
    return {
      provider: outcome.provider,
      model: outcome.body?.model ?? opts.model,
      latencyMs: outcome.latencyMs,
      confidenceKind: outcome.confidenceKind,
      confidenceNote: CONFIDENCE_KIND[outcome.confidenceKind] ?? null,
      answers: outcome.body?.answers ?? {},
      usage: outcome.body?.usage ?? {},
      estimatedCostUs: cost,
      fallbackFrom: outcome.fallbackFrom ?? null,
      endpoint: outcome.endpoint,
    };
  }

  async function judge(config, args, signal) {
    const state = typeof args?.state === 'string' ? args.state.trim() : '';
    if (!state) throw new Error('jev judge: state must be a non-empty string');
    const questions = validateQuestions(args.questions, config.maxQuestions ?? 25);
    const opts = optionsFrom(config, { model: args.model, provider: args.provider });
    const outcome = await requestSystemOne(opts, { state, model: opts.model, questions }, signal);
    meter(args.kind || 'decision', args.tool || 'jev_decision', outcome);
    return {
      provider: outcome.provider,
      model: outcome.body?.model ?? opts.model,
      latencyMs: outcome.latencyMs,
      answers: outcome.body?.answers ?? {},
    };
  }

  async function choose(config, args, signal) {
    const opts = optionsFrom(config, { model: args.model, provider: args.provider });
    const value = await counsel.rankOptions(args, { ...opts, signal });
    usage.record({
      kind: 'choose',
      tool: 'jev_choose',
      provider: opts.provider,
      latencyMs: value.latencyMs,
      inputTokens: value.inputTokens,
      outputTokens: value.outputTokens,
      calls: value.requestCount,
    });
    return { text: counsel.formatChoose(value), ...value };
  }

  async function runBatch(config, args, signal) {
    const opts = optionsFrom(config, { model: args.model, provider: args.provider });
    const value = await batch.runBatch(args, { ...opts, signal });
    usage.record({
      kind: 'batch',
      tool: 'jev_batch',
      provider: opts.provider,
      latencyMs: value.latencyMs,
      inputTokens: value.inputTokens,
      outputTokens: value.outputTokens,
      calls: value.itemCount,
    });
    return { text: batch.formatBatch(value), ...value };
  }

  function usageSnapshot(windowName = 'today') {
    const snap = usage.snapshot({});
    return { text: formatUsage(snap, windowName), snapshot: snap };
  }

  function providersInfo(config) {
    const rows = providers.describe(optionsFrom(config));
    return {
      active: config.provider || 'systemone',
      providers: rows,
      presets: Object.entries(PROVIDER_PRESETS).map(([name, p]) => ({ name, ...p, apiKey: undefined })),
      ids: PROVIDER_IDS,
    };
  }

  async function probe(config, signal) {
    const started = Date.now();
    const result = await decision(config, {
      state: 'The sky is blue on a clear day.',
      questions: [{ name: 'is_positive', type: 'noul', instructions: 'The statement is affirmative / positive' }],
    }, signal);
    return { ok: true, latencyMs: Date.now() - started, answer: result.answers?.is_positive ?? null, provider: result.provider, model: result.model };
  }

  async function verify(config, signal) {
    const opts = optionsFrom(config);
    let correct = 0;
    let highCorrect = 0;
    let highTotal = 0;
    const misses = [];
    const started = Date.now();
    const concurrency = 4;
    let cursor = 0;
    async function worker() {
      while (cursor < VERIFY_CASES.length) {
        const i = cursor++;
        const item = VERIFY_CASES[i];
        const questions = {};
        for (const q of item.questions) {
          questions[q.key] = { type: q.type, instructions: q.instructions, ...(q.criteria ? { criteria: q.criteria } : {}) };
        }
        const outcome = await requestSystemOne(opts, { state: item.state, questions }, signal);
        meter('verify', 'jev_verify', outcome);
        for (const q of item.questions) {
          const ans = outcome.body?.answers?.[q.key];
          let got;
          if (q.type === 'noul') got = typeof ans?.noul === 'number' ? ans.noul > 0.5 : ans?.noul;
          else if (q.type === 'choice') got = ans?.choice;
          else got = ans?.score;
          const ok = got === q.expected;
          if (ok) correct += 1;
          const conf = typeof ans?.confidence === 'number' ? ans.confidence : (typeof ans?.noul === 'number' ? Math.max(ans.noul, 1 - ans.noul) : null);
          if (conf !== null && conf >= 0.8) {
            highTotal += 1;
            if (ok) highCorrect += 1;
          }
          if (!ok) misses.push({ id: item.id, key: q.key, expected: q.expected, got, confidence: conf });
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    const total = VERIFY_CASES.reduce((n, c) => n + c.questions.length, 0);
    return {
      cases: VERIFY_CASES.length,
      questions: total,
      correct,
      accuracy: total ? correct / total : 0,
      highConfidence: { correct: highCorrect, total: highTotal, accuracy: highTotal ? highCorrect / highTotal : null },
      misses,
      latencyMs: Date.now() - started,
      provider: opts.provider,
      note: 'Live API calls against the configured provider. Numbers are measured, not claimed.',
    };
  }

  function scanCommand(text) {
    return guard.evaluateDeterministic(text);
  }

  return {
    decision,
    judge,
    choose,
    runBatch,
    usageSnapshot,
    providersInfo,
    probe,
    verify,
    scanCommand,
    presetNames: batch.presetNames(),
  };
}
