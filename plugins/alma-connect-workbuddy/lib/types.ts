export type WorkBuddyRegion = 'cn' | 'global';

export interface WorkBuddyCredential {
  accountId: string;
  region: WorkBuddyRegion;
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  refreshExpiresAtMs?: number;
  lastRefreshAtMs?: number;
  domain: string;
  uid: string;
  nickname: string;
  enterpriseId?: string;
  sourcePath: string;
}

export interface WorkBuddyModel {
  id: string;
  name: string;
  description?: string;
  contextWindow: number;
  maxOutputTokens: number;
  vision?: boolean;
  reasoning?: boolean;
  creditMultiplier?: number;
}

export interface VaultAuthDoc {
  version?: number;
  accountId?: string;
  auth?: Record<string, unknown>;
  account?: Record<string, unknown>;
}
