import { ethers } from "ethers";
import axios from "axios";
import { createPublicClient, http } from "viem";
import {
  arbitrum,
  base,
  bsc,
  mainnet,
  optimism,
  polygon,
  scroll,
} from "viem/chains";
import {
  SUPPORTED_CHAINS,
  type ChainName,
  type Vault,
  type VaultListParams,
  type YieldBalance,
} from "./types";
import type { EvmSigner } from "./wallets/evmSigner";
const API_URL = "https://li.quest/v1";

/**
 * LI.FI quote requests require a `fromAddress`. For previews, the route is usually
 * independent of sender; this is a well-known EOA, not the user's wallet.
 */
export const LI_FI_ANONYMOUS_QUOTE_FROM_ADDRESS = ethers.getAddress(
  "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
);

const VIEM_CHAIN_BY_ID = {
  [mainnet.id]: mainnet,
  [arbitrum.id]: arbitrum,
  [base.id]: base,
  [bsc.id]: bsc,
  [polygon.id]: polygon,
  [optimism.id]: optimism,
  [scroll.id]: scroll,
} as const;

const ERC20_BALANCE_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const ERC4626_CONVERT_ABI = [
  {
    type: "function",
    name: "convertToShares",
    stateMutability: "view",
    inputs: [{ name: "assets", type: "uint256" }],
    outputs: [{ name: "shares", type: "uint256" }],
  },
] as const;

const ERC20_ABI = [
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
] as const;

const ERC20_ALLOWANCE_ABI = [
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export interface LifiClientConfig {
  apiKey?: string;
  maxSlippageBps?: number;
}

export class LifiClient {
  private readonly slippage: number;
  private readonly apiKey?: string;
  private tokensCacheByChain = new Map<number, Array<{ address: string; symbol: string; decimals: number; name?: string }>>();

  constructor(config: LifiClientConfig = {}) {
    this.slippage = (config.maxSlippageBps ?? 50) / 10000;
    this.apiKey = config.apiKey;
  }

  // Chain resolution
  resolveChainId(chainName: string): number {
    const id = SUPPORTED_CHAINS[chainName.toLowerCase() as ChainName];
    if (!id) {
      const supported = Object.keys(SUPPORTED_CHAINS).join(", ");
      throw new Error(`Unknown chain: "${chainName}". supported: ${supported}`);
    }
    return id;
  }

  /** Narrow viem `PublicClient` typing is omitted to avoid duplicate-viem DTS issues in monorepos. */
  getPublicClient(chainId: number): {
    readContract: (args: {
      address: `0x${string}`;
      abi: readonly unknown[];
      functionName: string;
      args?: readonly unknown[];
    }) => Promise<bigint>;
  } {
    const chain = VIEM_CHAIN_BY_ID[chainId as keyof typeof VIEM_CHAIN_BY_ID];
    if (!chain) {
      throw new Error(
        `Chain id ${chainId} is not supported for on-chain reads. Supported: ${Object.keys(VIEM_CHAIN_BY_ID).join(", ")}`,
      );
    }
    return createPublicClient({ chain, transport: http() }) as {
      readContract: (args: {
        address: `0x${string}`;
        abi: readonly unknown[];
        functionName: string;
        args?: readonly unknown[];
      }) => Promise<bigint>;
    };
  }

  /**
   * Raw `fromAmount` (vault shares) for a LI.FI withdraw quote — mirror of deposit encoding:
   * deposit sends underlying→vault; withdraw sends vault→underlying. Partial exits use
   * `convertToShares(assets)` on the vault (no wallet). Full exit uses one `balanceOf(wallet)`.
   */
  async computeWithdrawShareAmountRaw(params: {
    vaultAddress: string;
    chainId: number;
    /** Required only for full exit ("all" / "100%" / …) to read share balance. */
    wallet?: `0x${string}`;
    amount: string;
    underlyingDecimals: number;
  }): Promise<string> {
    const client = this.getPublicClient(params.chainId);
    const vault = params.vaultAddress as `0x${string}`;
    const amt = params.amount.trim().toLowerCase();
    const isFull =
      amt === "all" ||
      amt === "max" ||
      amt === "100%" ||
      amt === "100 %" ||
      amt === "full" ||
      amt === "everything";

    const readWithRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
      let last: unknown;
      for (let i = 0; i < 4; i++) {
        try {
          return await fn();
        } catch (e) {
          last = e;
          await new Promise((r) => setTimeout(r, 250 * (i + 1)));
        }
      }
      throw last;
    };

    if (isFull) {
      if (!params.wallet) {
        throw new Error(
          "Full withdrawal needs the session wallet (one balanceOf on the vault).",
        );
      }
      const shares = await readWithRetry(() =>
        client.readContract({
          address: vault,
          abi: ERC20_BALANCE_ABI,
          functionName: "balanceOf",
          args: [params.wallet],
        }),
      );
      if (shares === 0n) {
        throw new Error("No vault shares found for this wallet on this vault.");
      }
      return shares.toString();
    }

    const assetsRaw = BigInt(
      this.toRawAmount(params.amount.trim(), params.underlyingDecimals),
    );
    const shares = await readWithRetry(() =>
      client.readContract({
        address: vault,
        abi: ERC4626_CONVERT_ABI,
        functionName: "convertToShares",
        args: [assetsRaw],
      }),
    );
    if (shares === 0n) {
      throw new Error("Withdraw amount rounds to zero vault shares.");
    }
    return shares.toString();
  }

  // YIELD BALANCE
  async getYieldBalance(walletAddress: `0x${string}`): Promise<YieldBalance[]> {
    const result = await axios.get(
      `https://earn.li.fi/v1/earn/portfolio/${walletAddress}/positions`,
    );
    const positions = result.data.positions;
    return positions.map((pos: any) => ({
      protocol: pos.protocolName,
      chainId: pos.chainId,
      symbol: pos.asset?.symbol,
      balanceUsd: Number(pos.balanceUsd),
      balanceNative: Number(pos.balanceNative),
    }));
  }

  // Get A Single Vault Details
  async getSingleVaultDetails(chainName: string, vaultAddress: string) {
    const chainId = this.resolveChainId(chainName);
    try {
      const response = await axios.get(
        `https://earn.li.fi/v1/earn/vaults/${chainId}/${vaultAddress}`,
      );
      const vault = await response.data;
      return {
        vaultName: vault.name,
        apy: vault.analytics.apy.total,
        tvl: vault.analytics.tvl.usd,
        depositable: vault.isTransactional,
        redeemable: Boolean(vault.isRedeemable),
        underlyingTokens: vault.underlyingTokens,
        url: vault.protocol.url,
      };
    } catch (err: any) {
      // Empirically, some vaults returned by the list endpoint may 404 on the detail
      // endpoint (likely provider/backfill inconsistencies). For execution/previews,
      // we can fall back to the list result for the exact address.
      const status = err?.response?.status;
      if (status !== 404) throw err;

      const headers: Record<string, string> = {};
      if (this.apiKey) headers["x-api-key"] = this.apiKey;

      const res = await axios.get(`https://earn.li.fi/v1/earn/vaults`, {
        headers,
        params: { chainId: String(chainId), limit: "100" },
      });

      const vaults: any[] = res.data?.data ?? res.data?.vaults ?? res.data ?? [];
      const match = vaults.find(
        (v) => String(v.address ?? "").toLowerCase() === vaultAddress.toLowerCase(),
      );
      if (!match) {
        throw err;
      }

      return {
        vaultName: match.name,
        apy: match.analytics?.apy?.total,
        tvl: match.analytics?.tvl?.usd,
        depositable: match.isTransactional,
        redeemable: Boolean(match.isRedeemable),
        underlyingTokens: match.underlyingTokens,
        url: match.protocol?.url,
      };
    }
  }

  async getVaults(params: VaultListParams): Promise<Vault[]> {
    const query: Record<string, string> = {};

    if (params.chainId) query.chainId = String(params.chainId);
    if (params.sortBy) query.sortBy = params.sortBy;
    if (params.minTvlUsd) query.minTvlUsd = String(params.minTvlUsd);

    if (params.limit)
      query.limit = String(Math.min((params.limit ?? 5) * 4, 100));

    const headers: Record<string, string> = {};
    if (this.apiKey) headers["x-api-key"] = this.apiKey;

    const res = await axios.get(`https://earn.li.fi/v1/earn/vaults`, {
      headers,
      params: query,
    });

    let vaults: Vault[] = res.data?.data ?? res.data?.vaults ?? res.data ?? [];

    if (params.asset) {
      const symbol = params.asset.toUpperCase();
      vaults = vaults.filter((v) =>
        v.underlyingTokens.some((t) => t.symbol.toUpperCase() === symbol),
      );
    }

    if (params.minApy !== undefined) {
      vaults = vaults.filter((v) => v.analytics.apy.total >= params.minApy!);
    }

    return vaults.slice(0, params.limit ?? 5);
  }

  /**
   * Fetch LI.FI-known tokens for a chain and cache them in-memory.
   * This is used to resolve symbols like "USDC" into a concrete address+decimals for quoting.
   */
  async getTokens(chainId: number): Promise<
    Array<{ address: string; symbol: string; decimals: number; name?: string }>
  > {
    const cached = this.tokensCacheByChain.get(chainId);
    if (cached) return cached;

    const headers: Record<string, string> = {};
    if (this.apiKey) headers["x-lifi-api-key"] = this.apiKey;

    const res = await axios.get(`${API_URL}/tokens`, {
      headers,
      params: { chains: String(chainId) },
    });

    // LI.FI returns tokens grouped by chainId.
    const byChain = (res.data?.tokens ?? res.data) as
      | Record<string, Array<{ address: string; symbol: string; decimals: number; name?: string }>>
      | undefined;
    const list =
      (byChain?.[String(chainId)] as Array<{
        address: string;
        symbol: string;
        decimals: number;
        name?: string;
      }>) ?? [];

    this.tokensCacheByChain.set(chainId, list);
    return list;
  }

  /**
   * Resolve a user-provided token identifier into address+decimals:
   * - If `token` is a 0x address, we return it (and require `fallbackDecimals` unless LI.FI knows it).
   * - If `token` is a symbol (e.g. "USDC"), we look it up from `/v1/tokens?chains=<chainId>`.
   */
  async resolveToken(params: {
    chainId: number;
    token: string;
    fallbackDecimals?: number;
  }): Promise<{ address: string; symbol: string; decimals: number; name?: string }> {
    const raw = params.token.trim();
    if (!raw) throw new Error("Token is required.");

    if (raw.toLowerCase().startsWith("0x")) {
      // Best-effort: try to find it in LI.FI's token list to get decimals/symbol.
      const tokens = await this.getTokens(params.chainId);
      const found = tokens.find((t) => t.address.toLowerCase() === raw.toLowerCase());
      if (found) return found;
      if (params.fallbackDecimals === undefined) {
        throw new Error(
          `Unknown token address on chain ${params.chainId}. Provide decimals (fallbackDecimals) or use a known symbol.`,
        );
      }
      return { address: raw, symbol: raw, decimals: params.fallbackDecimals };
    }

    const symbol = raw.toUpperCase();
    const tokens = await this.getTokens(params.chainId);
    const found = tokens.find((t) => t.symbol.toUpperCase() === symbol);
    if (!found) {
      throw new Error(
        `Token "${raw}" not found on chain ${params.chainId} via LI.FI /tokens.`,
      );
    }
    return found;
  }

  // Approve tokens for LI.FI route execution
  async ensureAllowance(
    tokenAddress: string,
    approvalAddress: string,
    amount: string,
    signer: EvmSigner,
    params?: { owner?: `0x${string}`; chainId?: number },
  ): Promise<void> {
    // Native token route (no approval) - LI.FI sometimes encodes as 0x000.. or 0xEeee..
    const lower = tokenAddress.toLowerCase();
    if (
      lower === "0x0000000000000000000000000000000000000000" ||
      lower === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
    ) {
      return;
    }

    // Avoid sending an approval tx if already approved.
    // We use a public RPC read (via viem) so we don't require the signer to expose a provider.
    if (params?.owner && params.chainId) {
      try {
        const client = this.getPublicClient(params.chainId);
        const allowance = await client.readContract({
          address: tokenAddress as `0x${string}`,
          abi: ERC20_ALLOWANCE_ABI,
          functionName: "allowance",
          args: [params.owner, approvalAddress as `0x${string}`],
        });
        if (allowance >= BigInt(amount)) return;
      } catch {
        // If RPC read fails, fall back to approving (legacy behavior).
      }
    }

    const iface = new ethers.Interface(ERC20_ABI);
    const data = iface.encodeFunctionData("approve", [approvalAddress, amount]);

    // If we can't read allowance, approving is safe but costs gas.
    await signer.sendTransaction({
      to: tokenAddress,
      data,
      value: "0",
    });
  }

  // QUOTE
  async getQuote(params: {
    fromToken: string;
    toToken: string;
    fromAmount: string;
    fromChain: number;
    toChain: number;
    fromAddress: string;
    toAddress?: string;
  }) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) headers["x-lifi-api-key"] = this.apiKey;

    const result = await axios.get(`${API_URL}/quote`, {
      headers,
      params: {
        fromChain: params.fromChain,
        toChain: params.toChain,
        fromToken: params.fromToken,
        toToken: params.toToken,
        fromAmount: params.fromAmount,
        fromAddress: params.fromAddress,
        toAddress: params.toAddress ?? params.fromAddress,
        slippage: this.slippage,
      },
    });
    return result.data as {
      tool: string;
      action: {
        fromToken: { address: string; symbol: string; decimals: number };
        toToken: { address: string; symbol: string; decimals: number };
        fromAmount: string;
      };
      estimate: {
        toAmount: string;
        toAmountMin: string;
        approvalAddress: string;
        gasCosts: Array<{ amountUSD: string }>;
        feeCosts: Array<{ amountUSD: string }>;
        executionDuration: number;
      };
      transactionRequest: {
        to: string;
        data: string;
        value: string;
        gasLimit?: string;
        chainId: number;
      };
    };
  }

  // Execute a quote
  async executeQuote(
    quote: Awaited<ReturnType<typeof this.getQuote>>,
    signer: EvmSigner,
    onHash?: (hash: string) => void,
  ) {
    const owner = (await signer.getAddress()) as `0x${string}`;
    await this.ensureAllowance(
      quote.action.fromToken.address,
      quote.estimate.approvalAddress,
      quote.action.fromAmount,
      signer,
      { owner, chainId: quote.transactionRequest.chainId },
    );

    const { to, data, value, gasLimit, chainId } = quote.transactionRequest;
    const sent = await signer.sendTransaction({
      to,
      data,
      value,
      gasLimit,
      chainId,
    });
    onHash?.(sent.hash);
    return { hash: sent.hash };
  }

  toRawAmount(humanAmount: string, decimals: number): string {
    const [whole, frac = ""] = humanAmount.split(".");
    const fracPadded = frac.slice(0, decimals).padEnd(decimals, "0");
    const factor = BigInt(10) ** BigInt(decimals);
    return (BigInt(whole) * factor + BigInt(fracPadded)).toString();
  }

  formatAmount(rawAmount: string, decimals: number, precision = 4): string {
    return (Number(rawAmount) / 10 ** decimals).toFixed(precision);
  }
}
