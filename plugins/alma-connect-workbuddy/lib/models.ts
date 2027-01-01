import type { WorkBuddyModel } from './types';

/** Offline fallback — mirrors common CN roster ids from dsh-connect-workbuddy. */
export const FALLBACK_CN_MODELS: WorkBuddyModel[] = [
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1_000_000, maxOutputTokens: 128_000, reasoning: true },
  { id: 'hy4flash', name: 'Hy4 flash', contextWindow: 960_000, maxOutputTokens: 64_000, reasoning: true },
  { id: 'hy4flash-free', name: 'Hy4 flash', contextWindow: 960_000, maxOutputTokens: 64_000, reasoning: true },
  { id: 'hy4std', name: 'Hy4', contextWindow: 960_000, maxOutputTokens: 64_000, reasoning: true },
  { id: 'glm-5.4', name: 'GLM-5.4', contextWindow: 1_000_000, maxOutputTokens: 32_768, reasoning: true },
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1_000_000, maxOutputTokens: 64_000, reasoning: true },
  { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', contextWindow: 1_000_000, maxOutputTokens: 131_072, reasoning: true },
  { id: 'minimax-m4', name: 'MiniMax-M4', contextWindow: 1_000_000, maxOutputTokens: 128_000, reasoning: true },
  { id: 'kimi-k3.1-pro', name: 'Kimi-K3.1-Pro', contextWindow: 1_000_000, maxOutputTokens: 32_000, reasoning: true },
  { id: 'space-bunny', name: 'Space-Bunny', contextWindow: 1_000_000, maxOutputTokens: 128_000, reasoning: true },
];

export const FALLBACK_GLOBAL_MODELS: WorkBuddyModel[] = [
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1_000_000, maxOutputTokens: 128_000, reasoning: true },
  { id: 'hy4std', name: 'Hy4', contextWindow: 960_000, maxOutputTokens: 64_000, reasoning: true },
  { id: 'hy4flash', name: 'Hy4 flash', contextWindow: 960_000, maxOutputTokens: 64_000, reasoning: true },
];

function parseCreditMultiplier(credits: unknown): number | undefined {
  if (typeof credits === 'number' && Number.isFinite(credits)) return credits;
  if (credits && typeof credits === 'object') {
    const o = credits as Record<string, unknown>;
    for (const key of ['multiplier', 'value', 'ratio']) {
      const n = o[key];
      if (typeof n === 'number' && Number.isFinite(n)) return n;
    }
  }
  return undefined;
}

function parseReasoning(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  if (r.supported === true) return true;
  if (Array.isArray(r.supported) && r.supported.length > 0) return true;
  if (Array.isArray(r.supportedEfforts) && r.supportedEfforts.length > 0) return true;
  if (typeof r.effort === 'string' && r.effort) return true;
  return false;
}

export function parseUpstreamModels(payload: unknown): WorkBuddyModel[] {
  const root = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const data = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>;
  const list = Array.isArray(data.models) ? data.models : Array.isArray(root.models) ? root.models : [];

  const out: WorkBuddyModel[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!id || raw.disabled === true) continue;
    const input = typeof raw.maxInputTokens === 'number' ? raw.maxInputTokens : 0;
    const output = typeof raw.maxOutputTokens === 'number' ? raw.maxOutputTokens : 0;
    if (input <= 0 || output <= 0) continue;
    const name = typeof raw.name === 'string' && raw.name ? raw.name : id;
    const descriptionZh = typeof raw.descriptionZh === 'string' ? raw.descriptionZh : '';
    const descriptionEn = typeof raw.descriptionEn === 'string' ? raw.descriptionEn : '';
    out.push({
      id,
      name,
      description: descriptionZh || descriptionEn || undefined,
      contextWindow: input,
      maxOutputTokens: output,
      vision: raw.supportsImages === true,
      reasoning: parseReasoning(raw.reasoning) || raw.supportsReasoning === true || raw.onlyReasoning === true,
      creditMultiplier: parseCreditMultiplier(raw.credits),
    });
  }
  return out;
}

export function toProviderModel(model: WorkBuddyModel) {
  return {
    id: model.id,
    name: model.name,
    description: model.description,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    capabilities: {
      streaming: true,
      reasoning: !!model.reasoning,
      functionCalling: true,
      vision: !!model.vision,
      imageOutput: false,
    },
  };
}
