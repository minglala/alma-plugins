import { randomUUID } from 'node:crypto';
import type { WorkBuddyCredential, WorkBuddyModel, WorkBuddyRegion } from './types';
import { FALLBACK_CN_MODELS, FALLBACK_GLOBAL_MODELS, parseUpstreamModels } from './models';
import { isExpiringSoon, writeRefreshedCredential } from './credentials';

const CN_CHAT_BASE = 'https://copilot.tencent.com';
const CN_ORIGIN = 'https://www.codebuddy.cn';
const GLOBAL_BASE = 'https://www.workbuddy.ai';
const CLIENT_UA = 'CLI/2.63.2 CodeBuddy/2.63.2';
const PRODUCT_UA = 'WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0';
const FALLBACK_SYSTEM = 'You are a helpful assistant.';

export function chatBase(region: WorkBuddyRegion, domain?: string): string {
  if (region === 'global') {
    const d = (domain ?? '').toLowerCase();
    if (d === 'codebuddy.ai' || d.endsWith('.codebuddy.ai')) return 'https://www.codebuddy.ai';
    return GLOBAL_BASE;
  }
  return CN_CHAT_BASE;
}

export function originOf(region: WorkBuddyRegion, domain?: string): string {
  if (region === 'global') return chatBase(region, domain);
  return CN_ORIGIN;
}

function productConfigBase(region: WorkBuddyRegion, domain?: string): string {
  // CN product config is also served from copilot host; global uses www host.
  return chatBase(region, domain);
}

function legacyHeaders(cred: WorkBuddyCredential): Record<string, string> {
  const origin = originOf(cred.region, cred.domain);
  return {
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: origin,
    Referer: `${origin}/`,
    'User-Agent': CLIENT_UA,
  };
}

function conversationHeaders(): Record<string, string> {
  const messageId = randomUUID();
  const requestId = randomUUID();
  const conversationId = randomUUID();
  return {
    'X-Conversation-ID': conversationId,
    'X-Conversation-Request-ID': requestId,
    'X-Conversation-Message-ID': messageId,
  };
}

function chatHeaders(cred: WorkBuddyCredential, privateData: 'true' | 'false'): Record<string, string> {
  const headers: Record<string, string> = {
    ...legacyHeaders(cred),
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cred.accessToken}`,
    'X-Private-Data': privateData,
    'X-Product': 'SaaS',
    ...conversationHeaders(),
  };

  if (cred.uid) headers['X-User-Id'] = cred.uid;
  else headers['X-No-User-Id'] = '1';

  if (cred.enterpriseId) headers['X-Enterprise-Id'] = cred.enterpriseId;
  else headers['X-No-Enterprise-Id'] = '1';

  if (cred.domain) headers['X-Domain'] = cred.domain;
  else headers['X-No-Department-Info'] = '1';

  return headers;
}

function ensureSystemHead(body: Record<string, unknown>): void {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return;
  const head = messages[0];
  if (!head || typeof head !== 'object' || Array.isArray(head)) return;
  const role = String((head as any).role ?? '')
    .trim()
    .toLowerCase();
  if (role === 'system') return;
  messages.unshift({ role: 'system', content: FALLBACK_SYSTEM });
}

function prepareChatBody(source: string): string {
  let body: any;
  try {
    body = JSON.parse(source);
  } catch {
    return source;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return source;

  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (msg && typeof msg === 'object' && msg.role === 'developer') msg.role = 'system';
    }
  }
  ensureSystemHead(body);
  // WorkBuddy chat path is SSE-oriented; keep stream flag if caller set it.
  if (body.stream === undefined) body.stream = true;
  return JSON.stringify(body);
}

type Logger = { info: (...a: any[]) => void; warn: (...a: any[]) => void; error: (...a: any[]) => void };

export class WorkBuddyClient {
  private refreshInflight: Promise<void> | null = null;

  constructor(
    private getCredential: () => WorkBuddyCredential | null,
    private setCredential: (c: WorkBuddyCredential) => void,
    private privateData: () => 'true' | 'false',
    private logger: Logger,
  ) {}

  async ensureFreshToken(): Promise<WorkBuddyCredential> {
    const cred = this.getCredential();
    if (!cred) throw new Error('WorkBuddy: no credential loaded. Install/login WorkBuddy and ensure dsh vault exists.');
    if (!isExpiringSoon(cred) || !cred.refreshToken) return cred;
    await this.refresh(cred);
    const next = this.getCredential();
    if (!next) throw new Error('WorkBuddy: credential lost during refresh');
    return next;
  }

  async refresh(cred: WorkBuddyCredential): Promise<void> {
    if (this.refreshInflight) return this.refreshInflight;
    this.refreshInflight = (async () => {
      const url = `${chatBase(cred.region, cred.domain)}/v2/plugin/auth/token/refresh`;
      const headers = {
        ...legacyHeaders(cred),
        'X-Refresh-Token': cred.refreshToken,
        'X-Auth-Refresh-Source': 'workbuddy',
        ...(cred.enterpriseId ? { 'X-Enterprise-Id': cred.enterpriseId } : {}),
      };
      const res = await fetch(url, { method: 'POST', headers });
      const json = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || (json?.code !== undefined && json.code !== 0)) {
        throw new Error(`WorkBuddy token refresh failed: HTTP ${res.status} ${JSON.stringify(json).slice(0, 200)}`);
      }
      const data = json?.data && typeof json.data === 'object' ? json.data : json;
      const accessToken = typeof data.accessToken === 'string' ? data.accessToken : '';
      if (!accessToken) throw new Error('WorkBuddy token refresh returned empty accessToken');
      const next: WorkBuddyCredential = {
        ...cred,
        accessToken,
        refreshToken: typeof data.refreshToken === 'string' && data.refreshToken ? data.refreshToken : cred.refreshToken,
        expiresAtMs:
          typeof data.expiresAt === 'number'
            ? data.expiresAt > 1e12
              ? data.expiresAt
              : data.expiresAt * 1000
            : cred.expiresAtMs,
        lastRefreshAtMs: Date.now(),
      };
      this.setCredential(next);
      await writeRefreshedCredential(next);
      this.logger.info(`WorkBuddy token refreshed for ${cred.accountId.slice(0, 8)}…`);
    })().finally(() => {
      this.refreshInflight = null;
    });
    return this.refreshInflight;
  }

  async fetchModels(): Promise<WorkBuddyModel[]> {
    const cred = await this.ensureFreshToken();
    const base = productConfigBase(cred.region, cred.domain);
    const origin = originOf(cred.region, cred.domain);
    const headers = {
      Authorization: `Bearer ${cred.accessToken}`,
      Accept: 'application/json, text/plain, */*',
      'User-Agent': PRODUCT_UA,
      'X-Requested-With': 'XMLHttpRequest',
      Origin: origin,
      Referer: `${origin}/`,
    };
    const res = await fetch(`${base}/v3/config`, { headers });
    if (!res.ok) {
      this.logger.warn(`WorkBuddy /v3/config => ${res.status}`);
      return cred.region === 'global' ? FALLBACK_GLOBAL_MODELS : FALLBACK_CN_MODELS;
    }
    const json = await res.json();
    const models = parseUpstreamModels(json);
    if (models.length === 0) {
      return cred.region === 'global' ? FALLBACK_GLOBAL_MODELS : FALLBACK_CN_MODELS;
    }
    return models;
  }

  /** Custom fetch for Alma openai-compatible SDK. */
  createFetch(): typeof globalThis.fetch {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      let cred = await this.ensureFreshToken();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      // Rewrite models list probes to /v3/config
      if (/\/models\/?(\?|$)/i.test(url) && method === 'GET') {
        const base = productConfigBase(cred.region, cred.domain);
        const origin = originOf(cred.region, cred.domain);
        const headers = new Headers({
          Authorization: `Bearer ${cred.accessToken}`,
          Accept: 'application/json, text/plain, */*',
          'User-Agent': PRODUCT_UA,
          'X-Requested-With': 'XMLHttpRequest',
          Origin: origin,
          Referer: `${origin}/`,
        });
        const res = await fetch(`${base}/v3/config`, { headers });
        if (!res.ok) return res;
        const json = await res.json();
        const models = parseUpstreamModels(json).map((m) => ({ id: m.id, object: 'model', owned_by: 'workbuddy' }));
        return new Response(JSON.stringify({ object: 'list', data: models }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Chat completions: inject headers + prepare body
      const isChat = /\/chat\/completions\/?(\?|$)/i.test(url);
      const headers = new Headers(init?.headers ?? {});
      // Drop dummy api key headers Alma may set
      headers.delete('x-api-key');
      headers.delete('X-Api-Key');

      let body = init?.body;
      if (isChat && typeof body === 'string') {
        body = prepareChatBody(body);
      }

      const wbHeaders = chatHeaders(cred, this.privateData());
      for (const [k, v] of Object.entries(wbHeaders)) headers.set(k, v);

      let response = await fetch(url, { ...init, headers, body });

      if (response.status === 401 && cred.refreshToken) {
        try {
          await this.refresh(cred);
          cred = (await this.ensureFreshToken()) as WorkBuddyCredential;
          const retryHeaders = new Headers(headers);
          for (const [k, v] of Object.entries(chatHeaders(cred, this.privateData()))) {
            retryHeaders.set(k, v);
          }
          response = await fetch(url, { ...init, headers: retryHeaders, body });
        } catch (err) {
          this.logger.warn('WorkBuddy 401 refresh failed', err);
        }
      }

      return response;
    };
  }
}

export function sdkBaseURL(region: WorkBuddyRegion, domain?: string): string {
  // Alma openai-compatible client appends `/chat/completions`
  return `${chatBase(region, domain)}/v2`;
}
