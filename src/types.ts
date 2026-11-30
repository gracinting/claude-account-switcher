export interface OauthAccount {
  accountUuid: string;
  emailAddress: string;
  organizationName?: string;
  displayName?: string;
  [k: string]: unknown;
}

export interface ClaudeAiOauth {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  [k: string]: unknown;
}

export interface KeychainBlob {
  claudeAiOauth?: ClaudeAiOauth;
  [k: string]: unknown;
}

export interface Profile {
  label: string;
  accountUuid: string;
  email: string;
  orgName?: string;
}

export interface SavedLogin {
  claudeAiOauth: ClaudeAiOauth;
  oauthAccount: OauthAccount;
}

export interface FolderRule {
  path: string;
  account: string;
}

export interface UsageWindow {
  name: string;
  /** 0–100 */
  utilization: number;
  resetsAt?: string;
}

export interface UsageSnapshot {
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
  extras: UsageWindow[];
  fetchedAt: number;
  stale: boolean;
}
