/**
 * API Keys 视图的共享类型。
 */
export interface KeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  enabled: boolean;
  fingerprintMode: string;
  quotaEnabled: boolean;
  rateLimitPerMin: number;
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  allowedModels: string[];
  allowedProtocols: string[];
  usageToday: { requests: number; tokens: number };
}

export interface KeyForm {
  name: string;
  fingerprintMode: "claude_code" | "passthrough";
  quotaEnabled: boolean;
  rateLimitPerMin: number;
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  allowedModels: string[];
  allowedProtocols: string[];
}

export interface CatalogModel { id: string; label: string; family: string; hidden: boolean }
export interface Catalog { models?: CatalogModel[] }
