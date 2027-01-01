/**
 * Alma Connect WorkBuddy
 *
 * Bridges local WorkBuddy credentials (shared vault with dsh-connect-workbuddy)
 * into Alma as OpenAI-compatible providers for CN + Global regions.
 *
 * Disclaimer: unofficial client path — uses your own WorkBuddy account quota.
 * Prefer the official WorkBuddy app when possible. Upstream may change anytime.
 */

import type { PluginContext, PluginActivation } from 'alma-plugin-api';
import {
  loadAllCredentials,
  pickCredential,
  resolveVaultRoot,
  listAccountChoices,
} from './lib/credentials';
import { FALLBACK_CN_MODELS, FALLBACK_GLOBAL_MODELS, toProviderModel } from './lib/models';
import { WorkBuddyClient, sdkBaseURL } from './lib/client';
import type { WorkBuddyCredential, WorkBuddyModel, WorkBuddyRegion } from './lib/types';

const DUMMY_KEY = 'workbuddy-local';

export async function activate(context: PluginContext): Promise<PluginActivation> {
  const { logger, storage, providers, commands, ui, settings } = context;

  logger.info('alma-connect-workbuddy activating…');

  let credentials: WorkBuddyCredential[] = [];
  const liveByRegion: Partial<Record<WorkBuddyRegion, WorkBuddyCredential>> = {};
  const modelCache: Partial<Record<WorkBuddyRegion, WorkBuddyModel[]>> = {};

  const vaultRootOf = () => resolveVaultRoot(String(settings.get('vaultRoot', '') || ''));
  const preferredId = (region: WorkBuddyRegion) =>
    String(settings.get(region === 'cn' ? 'cnAccountId' : 'globalAccountId', '') || '');
  const privateDataFlag = (): 'true' | 'false' =>
    String(settings.get('privateData', 'on') || 'on').toLowerCase() === 'off' ? 'false' : 'true';

  const reload = async (notify = false) => {
    const root = vaultRootOf();
    credentials = await loadAllCredentials(root);
    for (const region of ['cn', 'global'] as WorkBuddyRegion[]) {
      const picked = pickCredential(credentials, region, preferredId(region));
      if (picked) liveByRegion[region] = picked;
      else delete liveByRegion[region];
    }
    logger.info(
      `WorkBuddy vault ${root}: ${credentials.length} account(s); cn=${liveByRegion.cn ? 'yes' : 'no'} global=${liveByRegion.global ? 'yes' : 'no'}`,
    );
    if (notify) {
      ui.showNotification(
        `WorkBuddy 已重载：共 ${credentials.length} 个账号（CN ${liveByRegion.cn ? '✓' : '×'} / Global ${liveByRegion.global ? '✓' : '×'}）`,
        { type: credentials.length ? 'success' : 'warning' },
      );
    }
  };

  await reload(false);

  const makeClient = (region: WorkBuddyRegion) =>
    new WorkBuddyClient(
      () => liveByRegion[region] ?? null,
      (c) => {
        liveByRegion[region] = c;
        // keep list in sync
        const idx = credentials.findIndex((x) => x.accountId === c.accountId && x.region === region);
        if (idx >= 0) credentials[idx] = c;
      },
      privateDataFlag,
      logger,
    );

  const clients: Record<WorkBuddyRegion, WorkBuddyClient> = {
    cn: makeClient('cn'),
    global: makeClient('global'),
  };

  const MODELS_KEY = (region: WorkBuddyRegion) => `wb-models-${region}-v1`;

  const hydrateModels = async (region: WorkBuddyRegion) => {
    if (modelCache[region]?.length) return;
    try {
      const persisted = await storage.local.get<WorkBuddyModel[]>(MODELS_KEY(region));
      if (Array.isArray(persisted) && persisted.length) modelCache[region] = persisted;
    } catch {
      /* ignore */
    }
  };

  const persistModels = (region: WorkBuddyRegion, models: WorkBuddyModel[]) => {
    modelCache[region] = models;
    void storage.local.set(MODELS_KEY(region), models).catch(() => {});
  };

  const getModelsFor = async (region: WorkBuddyRegion) => {
    await hydrateModels(region);
    if (modelCache[region]?.length) return modelCache[region]!.map(toProviderModel);
    return (region === 'global' ? FALLBACK_GLOBAL_MODELS : FALLBACK_CN_MODELS).map(toProviderModel);
  };

  const fetchModelsFor = async (region: WorkBuddyRegion) => {
    if (!liveByRegion[region]) {
      logger.warn(`WorkBuddy ${region}: no credential, using fallback models`);
      return getModelsFor(region);
    }
    try {
      const models = await clients[region].fetchModels();
      persistModels(region, models);
      logger.info(`WorkBuddy ${region}: fetched ${models.length} models`);
      return models.map(toProviderModel);
    } catch (err) {
      logger.error(`WorkBuddy ${region} fetchModels failed`, err);
      return getModelsFor(region);
    }
  };

  const registerRegion = (region: WorkBuddyRegion, id: string, name: string) =>
    providers.register({
      id,
      name,
      description:
        region === 'cn'
          ? '本机 WorkBuddy 国内版登录态（copilot.tencent.com）'
          : '本机 WorkBuddy 国际版登录态（workbuddy.ai / codebuddy.ai）',
      authType: 'none',
      sdkType: 'openai-compatible',
      supportsMultiAccount: true,

      async initialize() {
        await hydrateModels(region);
        if (liveByRegion[region]) void fetchModelsFor(region);
      },

      async isAuthenticated() {
        return !!liveByRegion[region];
      },

      async getAccounts() {
        return credentials
          .filter((c) => c.region === region)
          .map((c) => ({
            id: c.accountId,
            label: c.nickname || c.accountId,
            email: undefined,
            isRateLimited: false,
          }));
      },

      async authenticate() {
        await reload(false);
        if (liveByRegion[region]) {
          void fetchModelsFor(region);
          ui.showNotification(`${name} 已从本地 vault 加载账号`, { type: 'success' });
          return { success: true };
        }
        const msg =
          '未找到凭据。请先在 WorkBuddy 桌面端登录，并用 dsh 安装 dsh-connect-workbuddy（会写入 ~/.dsh/workbuddy-vault）。';
        ui.showError(msg);
        return { success: false, error: msg };
      },

      async logout() {
        delete liveByRegion[region];
        ui.showNotification(`${name} 已从 Alma 会话卸载（未删除 vault 文件）`, { type: 'info' });
      },

      async getModels() {
        return getModelsFor(region);
      },

      async fetchModels() {
        return fetchModelsFor(region);
      },

      async getSDKConfig() {
        const cred = liveByRegion[region];
        if (!cred) {
          throw new Error(
            `WorkBuddy ${region} 未就绪：请确认 vault 有账号，或运行命令「WorkBuddy: Reload Credentials」`,
          );
        }
        // refresh opportunistically before handing SDK config
        try {
          await clients[region].ensureFreshToken();
        } catch (err) {
          logger.warn('token ensure failed', err);
        }
        const latest = liveByRegion[region]!;
        return {
          apiKey: DUMMY_KEY,
          baseURL: sdkBaseURL(region, latest.domain),
          fetch: clients[region].createFetch(),
        };
      },
    });

  const providerCn = registerRegion('cn', 'workbuddy', 'WorkBuddy (CN)');
  // 国际版默认不注册：设置 enableGlobal=true 才启用
  const enableGlobal = settings.get('enableGlobal', false) === true;
  const providerGlobal = enableGlobal
    ? registerRegion('global', 'workbuddy-global', 'WorkBuddy (Global)')
    : null;

  const cmdReload = commands.register('reload', {
    title: 'WorkBuddy: Reload Credentials',
    handler: async () => {
      await reload(true);
      if (liveByRegion.cn) void fetchModelsFor('cn');
      if (liveByRegion.global) void fetchModelsFor('global');
      return { count: credentials.length };
    },
  });

  const cmdStatus = commands.register('status', {
    title: 'WorkBuddy: Status',
    handler: async () => {
      const cn = liveByRegion.cn;
      const g = liveByRegion.global;
      const lines = [
        `vault: ${vaultRootOf()}`,
        `accounts: ${credentials.length}`,
        `CN: ${cn ? `${cn.nickname} (${cn.accountId.slice(0, 8)}…)` : '—'}`,
        `Global: ${g ? `${g.nickname} (${g.accountId.slice(0, 8)}…)` : '—'}`,
      ];
      ui.showNotification(lines.join(' · '), { type: cn || g ? 'success' : 'warning' });
      return { cn: !!cn, global: !!g, count: credentials.length };
    },
  });

  const pick = async (region: WorkBuddyRegion) => {
    await reload(false);
    const choices = listAccountChoices(credentials, region);
    if (!choices.length) {
      ui.showError(`没有 ${region === 'cn' ? '国内' : '国际'} 区账号。先登录 WorkBuddy / 运行 dsh-connect-workbuddy。`);
      return;
    }
    const picked = await ui.showQuickPick(choices, {
      title: region === 'cn' ? '选择 WorkBuddy 国内账号' : '选择 WorkBuddy 国际账号',
      placeholder: 'account',
    });
    if (picked === undefined) return;
    const id = Array.isArray(picked) ? picked[0] : picked;
    await settings.update(region === 'cn' ? 'cnAccountId' : 'globalAccountId', id);
    await reload(true);
    void fetchModelsFor(region);
  };

  const cmdPickCn = commands.register('pick-cn', {
    title: 'WorkBuddy: Pick CN Account',
    handler: async () => pick('cn'),
  });
  const cmdPickGlobal = commands.register('pick-global', {
    title: 'WorkBuddy: Pick Global Account',
    handler: async () => pick('global'),
  });

  // background catalog warm-up
  if (liveByRegion.cn) void fetchModelsFor('cn');
  if (liveByRegion.global) void fetchModelsFor('global');

  logger.info('alma-connect-workbuddy activated');

  return {
    dispose() {
      providerCn.dispose();
      providerGlobal?.dispose();
      cmdReload.dispose();
      cmdStatus.dispose();
      cmdPickCn.dispose();
      cmdPickGlobal.dispose();
      logger.info('alma-connect-workbuddy deactivated');
    },
  };
}
