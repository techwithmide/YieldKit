import { CdpClient } from "@coinbase/cdp-sdk";
import type { EvmSigner, SendTxRequest, SendTxResponse } from "./evmSigner";
import { SUPPORTED_CHAINS } from "../types";

export type CdpSignerConfig = {
  /**
   * A stable end-user identifier in the integrator’s system.
   * Used to name and retrieve the CDP account deterministically.
   */
  userId: string;
  /**
   * CDP network identifier, e.g. "base", "ethereum", "arbitrum", "optimism".
   * (Testnets like "base-sepolia" also work.)
   */
  network: string;
  /**
   * Optional prefix to avoid collisions across apps.
   * Must still fit CDP naming constraints after sanitization.
   */
  accountNamePrefix?: string;
};

function sanitizeAccountName(raw: string): string {
  // CDP docs: 2-36 chars, alphanumeric + hyphen. Keep it deterministic.
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  if (cleaned.length >= 2 && cleaned.length <= 36) return cleaned;

  // If too long/short, fold into a fixed length with a cheap hash.
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(16).slice(0, 8);
  const base = cleaned.length >= 2 ? cleaned : "user";
  const trimmed = base.slice(0, Math.max(2, 36 - (suffix.length + 1)));
  return `${trimmed}-${suffix}`.slice(0, 36);
}

export class CdpEvmAccountSigner implements EvmSigner {
  private readonly cdp: CdpClient;
  private readonly network: string;
  private readonly accountName: string;

  constructor(config: CdpSignerConfig) {
    this.cdp = new CdpClient();
    this.network = config.network;
    const prefix = config.accountNamePrefix ?? "yieldkit";
    this.accountName = sanitizeAccountName(`${prefix}-${config.userId}`);
  }

  private async getAccount() {
    // Deterministic per-user server wallet in the integrator’s CDP project.
    return await this.cdp.evm.getOrCreateAccount({ name: this.accountName });
  }

  async getAddress(): Promise<string> {
    const account = await this.getAccount();
    return account.address;
  }

  async sendTransaction(tx: SendTxRequest): Promise<SendTxResponse> {
    const account = await this.getAccount();

    // Prefer network-scoped account (handles RPC + nonce + gas internally).
    // If a quote specifies a chainId, route the transaction to the matching CDP network.
    // This enables cross-chain quotes (e.g. Base -> Polygon) where the txRequest chain differs.
    const chainIdToNetwork: Record<number, string> = Object.fromEntries(
      Object.entries(SUPPORTED_CHAINS).map(([name, id]) => [id, name]),
    );
    const targetNetwork =
      (tx.chainId ? chainIdToNetwork[tx.chainId] : undefined) ?? this.network;

    const scoped = await account.useNetwork(targetNetwork as any);
    const value = tx.value ? BigInt(tx.value) : 0n;

    const result = await (scoped as any).sendTransaction({
      transaction: {
        to: tx.to as `0x${string}`,
        value,
        data: tx.data as `0x${string}` | undefined,
      },
    });

    return { hash: result.transactionHash as string };
  }
}

