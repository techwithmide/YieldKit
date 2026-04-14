import {
  arbitrum,
  mainnet,
  base,
  bsc,
  polygon,
  optimism,
  scroll,
} from "viem/chains";
import { z } from "zod";
import type { EvmSigner } from "./wallets/evmSigner";

export const SUPPORTED_CHAINS = {
  ethereum: mainnet.id,
  arbitrum: arbitrum.id,
  base: base.id,
  bsc: bsc.id,
  polygon: polygon.id,
  optimism: optimism.id,
  scroll: scroll.id,
} as const;

export type ChainName = keyof typeof SUPPORTED_CHAINS;
export type ChainId = (typeof SUPPORTED_CHAINS)[ChainName];

export const TokenSchema = z.object({
  address: z.string(),
  symbol: z.string(),
  decimals: z.number(),
  chainId: z.number(),
  name: z.string().optional(),
  priceUsd: z.string().optional(),
  logoURI: z.string().optional(),
});

export type Token = z.infer<typeof TokenSchema>;

// AGENT CONFIG
export type ModelProvider = "openai" | "anthropic" | "google";

export interface WalletConfig {
  /**
   * Stable **end-user** id from *your* app (not the CDP project id).
   * Examples: Telegram `from.id` / chat id, WhatsApp sender id, your auth `sub`.
   * One id → one server wallet (e.g. CDP `getOrCreateAccount`) so thousands of users do not share a private key.
   */
  userId?: string;
  /** Optional default address for tools that need one (e.g. portfolio); not used for deposit previews. */
  walletAddress?: string;
  privateKey?: string;
  /**
   * RPC provider (ethers Provider) used when constructing an ethers Wallet signer.
   * Not required if you supply a server-wallet signer (e.g. CDP) via `signer`.
   */
  provider?: unknown;
  /**
   * Optional externally-managed signer (e.g. CDP server wallet adapter).
   * When set, execution tools use this signer instead of creating an ethers.Wallet.
   */
  signer?: EvmSigner;
  defaultChain?: ChainName;
}

export interface AgentConfig {
  /**
   * - `readonly`: vault discovery + quote previews only; no CDP keys or signer. Handy for demos or “browse first” UX.
   * - `server_wallet`: **typical for integrators** (Telegram/WhatsApp bots, etc.): each end user has `userId` + CDP-backed signer so deposits/withdrawals via prompt scale without per-user private keys.
   */
  mode?: "readonly" | "server_wallet";
  model: string;
  provider: ModelProvider;
  apiKey: string;
  wallet: WalletConfig;
  lifiApiKey?: string;
  maxSlippageBps?: number;
  // auto execute if set to false - always surfaces confirmation first.
  autoExecute?: boolean;
}

// TOOL INPUT SCHEMA
export const TokenInfoInputSchema = z.object({
  token: z.string().describe("Token name, symbol, or address"),
  chain: z.string().optional(),
});

// VAULT TYPES
export interface VaultAnalytics {
  apy: {
    total: number;
    base: number;
    reward: number;
  };
  tvl: {
    usd: string;
  };
  apy1d: number;
  apy7d: number;
  apy30d: number;
}

export interface UnderlyingToken {
  address: string;
  symbol: string;
  decimals: number;
}

export interface Vault {
  address: string;
  name: string;
  network: string;
  chainId: number;
  protocol: {
    name: string;
    url: string;
  };
  tags?: string[];
  isTransactional: boolean;
  isRedeemable: boolean;
  analytics: VaultAnalytics;
  underlyingTokens: UnderlyingToken[];
}

export interface VaultListParams {
  chainId?: number;
  asset?: string;
  sortBy?: "apy" | "tvl";
  minTvlUsd?: number;
  minApy?: number;
  limit?: number;
}

// YIELD PORTFOLIO POSITION
export interface YieldBalance {
  protocol: string;
  chainId: number;
  symbol: string;
  balanceUsd: number;
  balanceNative: number;
}

// TRANSACTION RESULT
export const TxResultSchema = z.object({
  hash: z.string(),
  chainId: z.number(),
  status: z.enum(["pending", "success", "failed"]),
  explorerUrl: z.string().optional(),
});

export type TxResult = z.infer<typeof TxResultSchema>;
