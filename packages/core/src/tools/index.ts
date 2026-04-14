import type { ethers } from "ethers";
import { z } from "zod";
import {
  LI_FI_ANONYMOUS_QUOTE_FROM_ADDRESS,
  type LifiClient,
} from "../lifi.client";
import type { EvmSigner } from "../wallets/evmSigner";
import { CdpClient } from "@coinbase/cdp-sdk";
import { formatUnits, parseEther, parseUnits, type Address } from "viem";

type CdpListTokenBalancesOptions = Parameters<
  CdpClient["evm"]["listTokenBalances"]
>[0];
type CdpEvmTokenBalance = Awaited<
  ReturnType<CdpClient["evm"]["listTokenBalances"]>
>["balances"][number];

export interface ToolContext {
  lifi: LifiClient;
  signer?: EvmSigner;
  walletAddress?: string;
  /** Optional stable end-user identifier (used for CDP per-user wallets). */
  userId?: string;
  onConfirmation?: (summary: DepositSummary) => Promise<boolean>;
}

export interface DepositSummary {
  action: "Deposit" | "Withdraw";
  fromSymbol: string;
  toSymbol: string;
  amount: string;
  estimatedOut: string;
  gasUSD: string;
  durationSeconds: number;
  protocol: string;
}

export interface ToolResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  summary: string;
  txHash?: string;
  explorerUrl?: string;
}

export interface ToolDefinition<TInput, TOutput> {
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput>;
  execute: (
    input: TInput,
    context: ToolContext,
  ) => Promise<ToolResult<TOutput>>;
}

// INPUT SCHEMAS
// "deposit 100 USDC into that vault" -> agent fills vaultAddress + chain from find_vaults results
const DepositInputSchema = z.object({
  vaultAddress: z
    .string()
    .describe("The vault contract address (0x...) from find_vaults"),
  chain: z.string().describe("Chain the vault is on e.g. base, arbitrum"),
  amount: z
    .string()
    .describe("Human-readable amount to deposit e.g. '100' for 100 USDC"),
  fromAddress: z
    .string()
    .optional()
    .describe(
      "Optional. If set, LI.FI quotes as this sender; omit for a generic preview (no wallet needed). Execution still uses the connected signer.",
    ),
});

// "withdraw from my 'Aave' position" -> looks up position from get_yield_positions
const WithdrawInputSchema = z.object({
  vaultAddress: z
    .string()
    .describe(
      "Vault contract address (0x...). In production, load from your DB/Redis (saved when the user deposited).",
    ),
  chain: z
    .string()
    .describe(
      "Chain the vault is on (e.g. base). In production, load from your DB/Redis together with vaultAddress.",
    ),
  amount: z
    .string()
    .describe(
      "Numeric underlying amount to withdraw in human units as a string (e.g. '1' for 1 USDC) — typically the value your UI/DB stored at deposit time. Optional full exit keywords: 'all', 'max', '100%' (requires wallet session for share balance).",
    ),
});

const FindVaultsInputSchema = z.object({
  asset: z
    .string()
    .describe("Token symbol to find vaults for e.g USDC, ETH, WBTC")
    .optional(),
  chain: z
    .string()
    .describe(
      "Chain name e.g. base, arbitrum, polygon - or omit for all chains",
    )
    .optional(),
  minApy: z
    .number()
    .describe("Minimum APY as a percentage - e.g. 4 means 4% APY minimum")
    .optional(),
  minTvlUsd: z
    .number()
    .describe("Minimum vault in TVL in USD - e.g. 1000000 for $1M minimum")
    .optional(),
  sortBy: z
    .enum(["apy", "tvl"])
    .describe("Sort by highest APY or highest TVL")
    .default("apy"),
  limit: z.number().describe("Max number of vaults to return").default(5),
});

const GetVaultInputSchema = z.object({
  vaultAddress: z.string().describe("The vault contract address (0x...)"),
  chain: z.string().describe("Chain the vault is on e.g. base, arbitrum"),
});

const YieldPositionsInputSchema = z.object({
  address: z
    .string()
    .optional()
    .describe(
      "Optional wallet address to check yield positions for. If omitted, uses the active session wallet (signer/walletAddress).",
    ),
});

const BalanceInputSchema = z.object({
  address: z.string().describe("Wallet address to check"),
  chain: z.string().describe("Chain name e.g. base, arbitrum").optional(),
  token: z
    .string()
    .describe("Token symbol to filter by - or omit for all")
    .optional(),
});

const WalletAddressInputSchema = z.object({
  // Intentionally empty: the wallet is derived from context.userId (CDP) or context.signer.
});

const WalletBalancesInputSchema = z.object({
  chain: z
    .string()
    .optional()
    .describe("Chain/network to query (e.g. base, arbitrum). Defaults to base."),
  token: z
    .string()
    .optional()
    .describe("Optional token symbol or contract address filter (e.g. usdc)."),
  limit: z
    .number()
    .optional()
    .describe("Max number of balances to return. Defaults to 20."),
});

const TransferAssetInputSchema = z.object({
  chain: z.string().describe("Chain/network (e.g. base, arbitrum)"),
  to: z.string().describe("Recipient address (0x...)"),
  token: z
    .string()
    .describe('Token symbol like "eth" or "usdc", or token contract address (0x...)'),
  amount: z
    .string()
    .describe('Human amount, e.g. "0.01" ETH or "10" USDC'),
  decimals: z
    .number()
    .optional()
    .describe(
      "Required if token is a contract address or a non-standard symbol. Example: USDC is 6.",
    ),
});

export type DepositInput = z.infer<typeof DepositInputSchema>;
export type WithdrawInput = z.infer<typeof WithdrawInputSchema>;
export type FindVaultsInput = z.infer<typeof FindVaultsInputSchema>;

const CrossChainDepositInputSchema = z.object({
  fromChain: z
    .string()
    .describe("Source chain (where the user funds are), e.g. base"),
  toChain: z
    .string()
    .describe("Destination chain (where the vault lives), e.g. polygon"),
  fromToken: z
    .string()
    .describe('Token the user is paying with on the source chain, e.g. "USDC" or 0x...'),
  amount: z
    .string()
    .describe("Human-readable amount of fromToken to deposit, e.g. '1'"),
  vaultAddress: z
    .string()
    .describe("Destination vault contract address (0x...)"),
  fromTokenDecimals: z
    .number()
    .optional()
    .describe(
      "Optional. Required only if fromToken is an unknown 0x address not in LI.FI token list.",
    ),
});

export type CrossChainDepositInput = z.infer<typeof CrossChainDepositInputSchema>;

const EXPLORERS: Record<string, string> = {
  ethereum: "https://etherscan.io/tx/",
  arbitrum: "https://arbiscan.io/tx/",
  optimism: "https://optimistic.etherscan.io/tx/",
  base: "https://basescan.org/tx/",
  polygon: "https://polygonscan.com/tx/",
  bsc: "https://bscscan.com/tx/",
  scroll: "https://scrollscan.com/tx/",
};

async function executeVaultAction(
  params: {
    fromTokenAddress: string;
    toTokenAddress: string;
    chainId: number;
    chain: string;
    amount: string;
    decimals: number;
    action: "Deposit" | "Withdraw";
    protocol: string;
    /** When set (withdrawals), used as LI.FI `fromAmount` instead of encoding `amount` + `decimals`. */
    fromAmountRaw?: string;
    /** Human-readable label for confirmation (e.g. "1 USDC" or "all shares"). */
    amountLabel?: string;
  },
  { lifi, signer, onConfirmation }: ToolContext,
): Promise<ToolResult<unknown>> {
  if (!signer) {
    return {
      success: false,
      summary:
        "A connected wallet is required. Please connect your wallet first.",
    };
  }

  try {
    const walletAddress = await signer.getAddress();
    const rawAmount =
      params.fromAmountRaw ??
      lifi.toRawAmount(params.amount, params.decimals);
    const amountLabel = params.amountLabel ?? params.amount;

    const quote = await lifi.getQuote({
      fromToken: params.fromTokenAddress,
      toToken: params.toTokenAddress,
      fromAmount: rawAmount,
      fromChain: params.chainId,
      toChain: params.chainId,
      fromAddress: walletAddress,
    });

    const outDecimals = quote.action.toToken.decimals;
    const estimatedOut = lifi.formatAmount(
      quote.estimate.toAmount,
      outDecimals,
    );
    const gasUSD = quote.estimate.gasCosts[0]?.amountUSD ?? "?";
    const duration = Math.round(quote.estimate.executionDuration);

    // Best-effort: if we're using a CDP-backed server wallet, pre-check token balance
    // on the target network so we can surface a clear “you don’t have WPOL/apxUSD”
    // message instead of a vague “failed to estimate gas”.
    try {
      const cdp = new CdpClient();
      const result = await cdp.evm.listTokenBalances({
        address: walletAddress as Address,
        network: params.chain.toLowerCase() as CdpListTokenBalancesOptions["network"],
        pageSize: 200,
      });
      const balances: CdpEvmTokenBalance[] = result?.balances ?? [];

      const want = quote.action.fromToken.address.toLowerCase();
      const row = balances.find(
        (b) => b.token.contractAddress.toLowerCase() === want,
      );

      const have = row?.amount?.amount ?? 0n;
      const need = BigInt(quote.action.fromAmount);

      if (have < need) {
        const haveHuman = row
          ? formatUnits(row.amount.amount, row.amount.decimals)
          : "0";
        const needHuman = formatUnits(need, quote.action.fromToken.decimals);

        return {
          success: false,
          summary: [
            `${params.action} blocked: insufficient ${quote.action.fromToken.symbol} on ${params.chain}.`,
            `Needed: ${needHuman} ${quote.action.fromToken.symbol}`,
            `You have: ${haveHuman} ${quote.action.fromToken.symbol}`,
            ``,
            `This usually happens when you pick a vault whose underlying token is different from what you hold (e.g. vault wants WPOL/apxUSD but you only have USDC).`,
            `Choose a vault whose underlying matches your token, or swap/bridge into ${quote.action.fromToken.symbol} first.`,
          ].join("\n"),
        };
      }
    } catch {
      // If CDP balance lookup isn't available for this network or signer, continue.
    }

    if (onConfirmation) {
      const confirmed = await onConfirmation({
        action: params.action,
        fromSymbol: quote.action.fromToken.symbol,
        toSymbol: quote.action.toToken.symbol,
        amount: amountLabel,
        estimatedOut,
        gasUSD,
        durationSeconds: duration,
        protocol: params.protocol,
      });

      if (!confirmed) {
        return { success: false, summary: "Transaction cancelled by user." };
      }
    }

    let txHash: string | undefined;
    await lifi.executeQuote(quote, signer, (hash) => {
      txHash = hash;
    });

    const explorerUrl = txHash
      ? `${EXPLORERS[params.chain] ?? ""}${txHash}`
      : undefined;

    return {
      success: true,
      txHash,
      explorerUrl,
      summary: [
        `✓ ${params.action} successful!`,
        `${params.action === "Deposit" ? "Deposited" : "Withdrew"}: ${amountLabel} (${quote.action.fromToken.symbol} → ${quote.action.toToken.symbol})`,
        `Estimated receive: ~${estimatedOut} ${quote.action.toToken.symbol}`,
        `Protocol: ${params.protocol}`,
        txHash ? `TX: ${txHash}` : "",
        explorerUrl ? `Explorer: ${explorerUrl}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  } catch (err) {
    return {
      success: false,
      error: String(err),
      summary: `${params.action} failed: ${err}`,
    };
  }
}

export const findVaultsTool: ToolDefinition<FindVaultsInput, unknown> = {
  name: "find_vaults",
  description: `
  Find yield vaults available via LI.FI Earn.
  Always call this first when a user wants to earn yield.
  Returns vaults name, protocol, APY, TVL, and vault address.
  The agent uses the vault address from results to then call deposit_to_vault.

  Infer parameters from what the user says:
  -"yield on Base"             -> chain: "base"
  -"USDC vaults"               -> asset: "USDC"
  -"above 4% APY"              -> minApy: 4
  -"TVL over $10M"             -> minTvlUsd: 1000000
  -"safest pools"              -> sortBy: "tvl"
  -"best APY for USDC on Base" -> asset "USDC", chain: "base", sortBy: "apy"

  Examples: "Find me yield for USDC on Base",
            "What are the best ETH vaults on Arbitrum?",
            "Show me pools with APY above 5%",
            "Safest USDC vaults with TVL over $5M"
  `.trim(),
  inputSchema: FindVaultsInputSchema,

  async execute(input, { lifi }) {
    try {
      const chainId = input.chain
        ? lifi.resolveChainId(input.chain)
        : undefined;

      const vaults = await lifi.getVaults({
        chainId,
        asset: input.asset,
        sortBy: input.sortBy,
        minTvlUsd: input.minTvlUsd,
        minApy: input.minApy,
        limit: input.limit,
      });

      if (!vaults.length) {
        const filters = [
          input.asset ? `asset: ${input.asset}` : "",
          input.chain ? `chain: ${input.chain}` : "",
          input.minApy ? `min APY: ${input.minApy}%` : "",
          input.minTvlUsd
            ? `min TVL: $${(input.minTvlUsd / 1_000_000).toFixed(0)}M`
            : "",
        ]
          .filter(Boolean)
          .join(", ");

        return {
          success: true,
          data: [],
          summary: `No vaults found${filters ? `  with filters: ${filters}` : ""}. Try relaxing the filters.`,
        };
      }

      const lines = vaults.map((v, i) => {
        const apy = v.analytics.apy.total.toFixed(2);
        const tvlM = (parseFloat(v.analytics.tvl.usd) / 1_000_000).toFixed(2);
        const asset = v.underlyingTokens.map((t) => t.symbol).join(", ");
        const flag = v.isTransactional ? "" : " ⚠ view-only";
        return [
          `${i + 1}. ${v.name} [${asset}]`,
          `   Protocol: ${v.protocol.name} on ${v.network}`,
          `   APY: ${apy}% | TVL: $${tvlM}M${flag}`,
          `   Address: ${v.address}`,
        ].join("\n");
      });

      const viewOnlyCount = vaults.filter((v) => !v.isTransactional).length;

      return {
        success: true,
        data: vaults,
        summary: [
          `Found ${vaults.length} vault(s)${input.asset ? ` for ${input.asset}` : ""}${input.chain ? ` on ${input.chain}` : ""}:\n`,
          lines.join("\n\n"),
          "",
          viewOnlyCount > 0
            ? `Note: ${viewOnlyCount} vault(s) marked ⚠ view-only cannot be deposited via LI.FI.`
            : "",
          `\nTo deposit, say: "deposit [amount] into vault [number or name]"`,
        ]
          .filter(Boolean)
          .join("\n"),
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not fetch vaults: ${err}`,
      };
    }
  },
};

export const getVaultTool: ToolDefinition<
  { vaultAddress: string; chain: string },
  unknown
> = {
  name: "get_vault_detail",
  description: `
  Get detailed information about a specific vault by its address.
  Use after find_vaults when the user wants more info before depositing.
  Examples: "Tell me more about the Morpho vault",
            "What's the APY on vault 0x7BfA..."
  `.trim(),
  inputSchema: GetVaultInputSchema,

  async execute(input, { lifi }) {
    try {
      const details = await lifi.getSingleVaultDetails(
        input.chain,
        input.vaultAddress,
      );
      const tvlM = (parseFloat(String(details.tvl)) / 1_000_000).toFixed(2);
      const asset =
        details.underlyingTokens?.map((t: any) => t.symbol).join(", ") ??
        "unknown";

      return {
        success: true,
        data: details,
        summary: [
          `${details.vaultName}`,
          `Asset: ${asset}`,
          `APY: ${Number(details.apy).toFixed(2)}%`,
          `TVL: $${tvlM}M`,
          `Depositable via LI.FI: ${details.depositable ? "Yes" : "No - view only"}`,
          `Protocol: ${details.url}`,
        ].join("\n"),
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not fetch vault: ${err}`,
      };
    }
  },
};

export const previewDepositTool: ToolDefinition<DepositInput, unknown> = {
  name: "preview_deposit",
  description: `
  Preview a deposit - show how many vault tokens the user will receive,
  estimated gas cost, and duration BEFORE they confirm.
  Does not require the user's wallet address (LI.FI uses an anonymous sender for routing).
  Optional fromAddress only if you want the quote tagged to a specific 0x.
  Always call this before deposit_to_vault.
  Examples: "How many vault tokens will i get for 100 USDC?",
            "Show me the deposit details before i confirm"
  `.trim(),
  inputSchema: DepositInputSchema,

  async execute(input, { lifi }) {
    try {
      const fromAddress =
        input.fromAddress?.trim() || LI_FI_ANONYMOUS_QUOTE_FROM_ADDRESS;

      const vault = await lifi.getSingleVaultDetails(
        input.chain,
        input.vaultAddress,
      );
      if (!vault.depositable) {
        return {
          success: false,
          summary: `This vault is view-only and cannot be deposited into a LI.FI.`,
        };
      }

      const underlyingToken = vault.underlyingTokens?.[0];
      if (!underlyingToken) {
        return {
          success: false,
          summary: "Could not determine vault's underlying token.",
        };
      }

      const chainId = lifi.resolveChainId(input.chain);
      const rawAmount = lifi.toRawAmount(
        input.amount,
        underlyingToken.decimals,
      );
      const quote = await lifi.getQuote({
        fromToken: underlyingToken.address,
        toToken: input.vaultAddress,
        fromAmount: rawAmount,
        fromChain: chainId,
        toChain: chainId,
        fromAddress,
      });

      const outDecimals = quote.action.toToken.decimals;
      const estimatedOut = lifi.formatAmount(
        quote.estimate.toAmount,
        outDecimals,
      );
      const outMin = lifi.formatAmount(quote.estimate.toAmountMin, outDecimals);
      const gasUSD = quote.estimate.gasCosts[0]?.amountUSD ?? "?";
      const duration = Math.round(quote.estimate.executionDuration);

      return {
        success: true,
        data: quote,
        summary: [
          `Deposit preview (generic quote; amounts are typical for this route):`,
          `  You send:      ${input.amount} ${underlyingToken.symbol}`,
          `  You receive:   ~${estimatedOut} ${quote.action.toToken.symbol}`,
          `  Minimum out:   ${outMin} ${quote.action.toToken.symbol}`,
          `  Gas:           ~$${gasUSD}`,
          `  Duration:      ~${duration}s`,
          `  Protocol:      ${vault.vaultName}`,
          ``,
          `Reply "confirm deposit" to proceed.`,
        ].join("\n"),
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not preview deposit: ${err}`,
      };
    }
  },
};

export const previewCrossChainDepositTool: ToolDefinition<
  CrossChainDepositInput,
  unknown
> = {
  name: "preview_crosschain_deposit",
  description: `
  Preview a cross-chain deposit into a vault (bridge/swap on fromChain, then deposit on toChain).
  Use this when the user says: "deposit USDC on Base into a vault on Polygon".
  Always call this before crosschain_deposit_to_vault.
  `.trim(),
  inputSchema: CrossChainDepositInputSchema,

  async execute(input, { lifi }) {
    try {
      const fromChain = input.fromChain.toLowerCase();
      const toChain = input.toChain.toLowerCase();

      const toVault = await lifi.getSingleVaultDetails(toChain, input.vaultAddress);
      if (!toVault.depositable) {
        return {
          success: false,
          summary: "This vault is view-only and cannot be deposited into via LI.FI.",
        };
      }

      const fromChainId = lifi.resolveChainId(fromChain);
      const toChainId = lifi.resolveChainId(toChain);

      const fromToken = await lifi.resolveToken({
        chainId: fromChainId,
        token: input.fromToken,
        fallbackDecimals: input.fromTokenDecimals,
      });

      const rawAmount = lifi.toRawAmount(input.amount, fromToken.decimals);

      const quote = await lifi.getQuote({
        fromToken: fromToken.address,
        toToken: input.vaultAddress,
        fromAmount: rawAmount,
        fromChain: fromChainId,
        toChain: toChainId,
        fromAddress: LI_FI_ANONYMOUS_QUOTE_FROM_ADDRESS,
      });

      const outDecimals = quote.action.toToken.decimals;
      const estimatedOut = lifi.formatAmount(quote.estimate.toAmount, outDecimals);
      const outMin = lifi.formatAmount(quote.estimate.toAmountMin, outDecimals);
      const gasUSD = quote.estimate.gasCosts[0]?.amountUSD ?? "?";
      const duration = Math.round(quote.estimate.executionDuration);

      return {
        success: true,
        data: quote,
        summary: [
          `Cross-chain deposit preview:`,
          `  Pay (source):   ${input.amount} ${fromToken.symbol} on ${fromChain}`,
          `  Receive:        ~${estimatedOut} ${quote.action.toToken.symbol} on ${toChain}`,
          `  Minimum out:    ${outMin} ${quote.action.toToken.symbol}`,
          `  Gas:            ~$${gasUSD}`,
          `  Duration:       ~${duration}s`,
          `  Vault:          ${toVault.vaultName} (${toChain})`,
          ``,
          `Reply "confirm deposit" to proceed.`,
        ].join("\n"),
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not preview cross-chain deposit: ${err}`,
      };
    }
  },
};

export const depositTool: ToolDefinition<DepositInput, unknown> = {
  name: "deposit_to_vault",
  description: `
  Execute a deposit into a yield vault after the user confirms the preview.
  Requires a connected wallet (privateKey/signer in session config); quotes alone need no address.
  Always call preview_deposit first so the user agrees to the terms before this runs.
  Integrators: persist vaultAddress, chain, and amount (or your position key) after a successful deposit so withdraw can reuse them without asking the user.
  Examples: "Deposit 100 USDC into that vault",
            "Put 500 into the Morpho USDC vault on Base"
  `.trim(),
  inputSchema: DepositInputSchema,

  async execute(input, context) {
    try {
      const { lifi, signer } = context;

      const vault = await lifi.getSingleVaultDetails(
        input.chain,
        input.vaultAddress,
      );
      if (!vault.depositable) {
        return {
          success: false,
          summary:
            "This vault is view-only and cannot be deposited into a LI.FI.",
        };
      }

      const underlyingToken = vault.underlyingTokens?.[0];
      if (!underlyingToken) {
        return {
          success: false,
          summary: "Could not determine vault's underlying token.",
        };
      }

      const chainId = lifi.resolveChainId(input.chain);

      return executeVaultAction(
        {
          fromTokenAddress: underlyingToken.address,
          toTokenAddress: input.vaultAddress,
          chainId,
          chain: input.chain,
          amount: input.amount,
          decimals: underlyingToken.decimals,
          action: "Deposit",
          protocol: vault.vaultName,
        },
        context,
      );
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Deposit failed: ${err}`,
      };
    }
  },
};

export const crossChainDepositTool: ToolDefinition<CrossChainDepositInput, unknown> =
  {
    name: "crosschain_deposit_to_vault",
    description: `
  Execute a cross-chain deposit after the user confirms the cross-chain preview.
  Requires a connected signer. The transaction is submitted on the quote's source chain.
  Always call preview_crosschain_deposit first.
  `.trim(),
    inputSchema: CrossChainDepositInputSchema,

    async execute(input, context) {
      try {
        const { lifi, signer } = context;
        if (!signer) {
          return {
            success: false,
            summary: "A connected wallet is required. Please connect your wallet first.",
          };
        }

        const fromChain = input.fromChain.toLowerCase();
        const toChain = input.toChain.toLowerCase();

        const toVault = await lifi.getSingleVaultDetails(
          toChain,
          input.vaultAddress,
        );
        if (!toVault.depositable) {
          return {
            success: false,
            summary:
              "This vault is view-only and cannot be deposited into via LI.FI.",
          };
        }

        const walletAddress = await signer.getAddress();
        const fromChainId = lifi.resolveChainId(fromChain);
        const toChainId = lifi.resolveChainId(toChain);

        const fromToken = await lifi.resolveToken({
          chainId: fromChainId,
          token: input.fromToken,
          fallbackDecimals: input.fromTokenDecimals,
        });
        const rawAmount = lifi.toRawAmount(input.amount, fromToken.decimals);

        const quote = await lifi.getQuote({
          fromToken: fromToken.address,
          toToken: input.vaultAddress,
          fromAmount: rawAmount,
          fromChain: fromChainId,
          toChain: toChainId,
          fromAddress: walletAddress,
        });

        let txHash: string | undefined;
        await lifi.executeQuote(quote, signer, (hash) => {
          txHash = hash;
        });

        const explorerUrl = txHash
          ? `${EXPLORERS[fromChain] ?? ""}${txHash}`
          : undefined;

        return {
          success: true,
          txHash,
          explorerUrl,
          summary: [
            `✓ Cross-chain deposit submitted!`,
            `Paid: ${input.amount} ${fromToken.symbol} on ${fromChain}`,
            `Vault: ${toVault.vaultName} on ${toChain}`,
            txHash ? `TX: ${txHash}` : "",
            explorerUrl ? `Explorer: ${explorerUrl}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        };
      } catch (err) {
        return {
          success: false,
          error: String(err),
          summary: `Cross-chain deposit failed: ${err}`,
        };
      }
    },
  };

async function buildWithdrawShareQuote(
  input: WithdrawInput,
  lifi: LifiClient,
  wallet: `0x${string}` | undefined,
): Promise<{
  details: Awaited<ReturnType<LifiClient["getSingleVaultDetails"]>>;
  underlying: { address: string; symbol: string; decimals: number };
  chainId: number;
  fromAmountRaw: string;
  amountLabel: string;
  quote: Awaited<ReturnType<LifiClient["getQuote"]>>;
}> {
  const details = await lifi.getSingleVaultDetails(
    input.chain,
    input.vaultAddress,
  );
  if (!details.redeemable) {
    throw new Error("This vault is not redeemable via LI.FI.");
  }
  const underlying = details.underlyingTokens?.[0];
  if (!underlying) {
    throw new Error("Could not determine vault underlying token.");
  }

  const chainId = lifi.resolveChainId(input.chain);
  const fromAmountRaw = await lifi.computeWithdrawShareAmountRaw({
    vaultAddress: input.vaultAddress,
    chainId,
    wallet,
    amount: input.amount,
    underlyingDecimals: underlying.decimals,
  });

  const amt = input.amount.trim().toLowerCase();
  const isFull =
    amt === "all" ||
    amt === "max" ||
    amt === "100%" ||
    amt === "100 %" ||
    amt === "full" ||
    amt === "everything";
  const amountLabel = isFull
    ? `all (${underlying.symbol})`
    : `${input.amount.trim()} ${underlying.symbol}`;

  const quote = await lifi.getQuote({
    fromToken: input.vaultAddress,
    toToken: underlying.address,
    fromAmount: fromAmountRaw,
    fromChain: chainId,
    toChain: chainId,
    fromAddress: LI_FI_ANONYMOUS_QUOTE_FROM_ADDRESS,
  });

  return { details, underlying, chainId, fromAmountRaw, amountLabel, quote };
}

export const previewWithdrawTool: ToolDefinition<WithdrawInput, unknown> = {
  name: "preview_withdraw",
  description: `
  Preview a vault withdrawal — same LI.FI quote as deposit but reversed: fromToken = vault, toToken = underlying.
  Typical integration: your backend stores vaultAddress + chain + deposit amount (or position id) in Redis/DB when the user deposits; at withdraw time you load those fields and pass a numeric amount here (no vault guessing).
  Full exit keywords: "all", "max", "100%" (needs wallet session). Always call before withdraw_from_vault.
  Examples: "Preview withdrawing 1 USDC from vault 0x… on base",
            "Preview withdraw everything from that vault"
  `.trim(),
  inputSchema: WithdrawInputSchema,

  async execute(input, { lifi, signer, walletAddress }) {
    try {
      const wallet =
        (signer ? await signer.getAddress() : walletAddress) as
          | `0x${string}`
          | undefined;

      const { details, underlying, quote, amountLabel } =
        await buildWithdrawShareQuote(input, lifi, wallet);

      const outDecimals = quote.action.toToken.decimals;
      const estimatedOut = lifi.formatAmount(
        quote.estimate.toAmount,
        outDecimals,
      );
      const outMin = lifi.formatAmount(quote.estimate.toAmountMin, outDecimals);
      const gasUSD = quote.estimate.gasCosts[0]?.amountUSD ?? "?";
      const duration = Math.round(quote.estimate.executionDuration);

      return {
        success: true,
        data: quote,
        summary: [
          `Withdraw preview for ${details.vaultName}:`,
          `  Redeem:     ${amountLabel} (vault shares via route)`,
          `  Receive:    ~${estimatedOut} ${underlying.symbol} (min ${outMin})`,
          `  Gas:        ~$${gasUSD}`,
          `  Duration:   ~${duration}s`,
          ``,
          `Reply confirming to execute withdraw_from_vault with the same vaultAddress, chain, and amount.`,
        ].join("\n"),
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not preview withdraw: ${err}`,
      };
    }
  },
};

export const withdrawFromVaultTool: ToolDefinition<WithdrawInput, unknown> = {
  name: "withdraw_from_vault",
  description: `
  Execute a vault withdrawal after the user confirms preview_withdraw.
  Requires a connected signer (server wallet). Use the same vaultAddress, chain, and amount as the preview — usually values loaded from your Redis/DB from when they deposited.
  Examples: "Withdraw 1 USDC from that Morpho vault",
            "Withdraw everything from my position"
  `.trim(),
  inputSchema: WithdrawInputSchema,

  async execute(input, context) {
    try {
      const { lifi, signer, walletAddress } = context;
      const wallet =
        (signer ? await signer.getAddress() : walletAddress) as
          | `0x${string}`
          | undefined;
      if (!wallet) {
        return {
          success: false,
          summary:
            "No wallet in session. Configure a signer to execute withdrawals.",
        };
      }

      const { details, underlying, chainId, fromAmountRaw, amountLabel } =
        await buildWithdrawShareQuote(input, lifi, wallet);

      return executeVaultAction(
        {
          fromTokenAddress: input.vaultAddress,
          toTokenAddress: underlying.address,
          chainId,
          chain: input.chain,
          amount: input.amount,
          decimals: underlying.decimals,
          action: "Withdraw",
          protocol: details.vaultName,
          fromAmountRaw,
          amountLabel,
        },
        context,
      );
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Withdraw failed: ${err}`,
      };
    }
  },
};

// GET YIELD POSITIONS
export const getYieldPositionsTool: ToolDefinition<
  { address?: string },
  unknown
> = {
  name: "get_yield_positions",
  description: `
  Show a user's active yield positions - what they currently have deposited.
  Returns protocol, assets symbol, and current USD value of each position.
  Earn portfolio does not include vault contract addresses — use find_vaults (asset + chain + protocol) to get vaultAddress for preview_withdraw.
  Examples:  "What yield positions do i have?",
             "Show me my active deposits",
             "How much do i have in Aave?"
  `.trim(),
  inputSchema: YieldPositionsInputSchema,

  async execute(input, { lifi, signer, walletAddress }) {
    try {
      const address =
        input.address ??
        (signer ? await signer.getAddress() : undefined) ??
        walletAddress;
      if (!address) {
        return {
          success: false,
          summary:
            "No wallet is configured for this session. Provide a server-wallet signer (e.g. CDP) or pass an address.",
        };
      }
      const positions = await lifi.getYieldBalance(
        address as `0x${string}`,
      );
      if (!positions.length) {
        return {
          success: true,
          data: [],
          summary: `No active yield positions found for ${address}.\n\nUse find_vaults to discover yield opportunities.`,
        };
      }

      const lines = positions.map((p, i) => {
        const usd = p.balanceUsd > 0 ? `$${p.balanceUsd.toFixed(2)}` : "N/A";
        return `  ${i + 1}. ${p.protocol} - ${p.symbol} - ${usd}`;
      });

      const total = positions.reduce((sum, p) => sum + p.balanceUsd, 0);

      return {
        success: true,
        data: positions,
        summary: [
          `Active yield positions for ${address}:`,
          ...lines,
          ``,
          `Total value: $${total.toFixed(2)}`,
          ``,
          `To withdraw: find_vaults to get vaultAddress, then preview_withdraw (same params shape as preview_deposit but reversed route) then withdraw_from_vault after confirmation.`,
        ].join("\n"),
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not fetch yield positions: ${err}`,
      };
    }
  },
};

export const getWalletAddressTool: ToolDefinition<{}, unknown> = {
  name: "get_wallet_address",
  description: `
  Get the active server wallet address for this user/session.
  Use this to show the wallet the SDK is operating with (CDP server wallet or configured signer).
  `.trim(),
  inputSchema: WalletAddressInputSchema,

  async execute(_input, { signer, walletAddress, userId }) {
    try {
      const addr = signer
        ? await signer.getAddress()
        : walletAddress
          ? walletAddress
          : undefined;

      if (!addr) {
        return {
          success: false,
          summary:
            "No wallet is configured for this session. Provide a server-wallet signer (e.g. CDP) or a privateKey signer.",
        };
      }

      return {
        success: true,
        data: { address: addr, userId },
        summary: `Wallet address: ${addr}`,
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not resolve wallet address: ${err}`,
      };
    }
  },
};

export const getWalletBalancesTool: ToolDefinition<
  { chain?: string; token?: string; limit?: number },
  unknown
> = {
  name: "get_wallet_balances",
  description: `
  Fetch token balances for the active wallet using CDP token balance APIs.
  Useful for showing what the user has available before deposits/transfers.
  `.trim(),
  inputSchema: WalletBalancesInputSchema,

  async execute(input, { signer, walletAddress }) {
    try {
      const address = signer ? await signer.getAddress() : walletAddress;
      if (!address) {
        return {
          success: false,
          summary:
            "Wallet not available. Configure a CDP signer or a wallet address.",
        };
      }

      const chain = (input.chain ?? "base").toLowerCase();
      const pageSize = Math.min(Math.max(input.limit ?? 20, 1), 100);
      const tokenFilter = input.token?.trim().toLowerCase();

      const cdp = new CdpClient();

      // CDP SDK: listTokenBalances({ address, network, pageSize }) — not `limit`.
      // Response balances: { token: { symbol, contractAddress, ... }, amount: { amount, decimals } }
      const result = await cdp.evm.listTokenBalances({
        address: address as Address,
        network: chain as CdpListTokenBalancesOptions["network"],
        pageSize,
      });

      const balances: CdpEvmTokenBalance[] = result?.balances ?? [];

      const matchesFilter = (b: CdpEvmTokenBalance): boolean => {
        if (!tokenFilter) return true;
        const sym = String(b.token.symbol ?? "").toLowerCase();
        const addr = String(b.token.contractAddress ?? "").toLowerCase();
        return sym === tokenFilter || addr === tokenFilter;
      };

      const filtered = balances.filter(matchesFilter);

      const formatLine = (b: CdpEvmTokenBalance): string => {
        const { token, amount: amt } = b;
        const symbol = token.symbol ?? "?";
        const raw = amt.amount;
        const decimals = amt.decimals;

        let amountStr: string;
        try {
          amountStr = formatUnits(raw, decimals);
        } catch {
          amountStr = String(raw);
        }

        const tokenAddr = token.contractAddress;
        return tokenAddr
          ? `- ${symbol}: ${amountStr} (${tokenAddr})`
          : `- ${symbol}: ${amountStr}`;
      };

      const lines = filtered.slice(0, pageSize).map(formatLine);

      return {
        success: true,
        data: filtered.slice(0, pageSize),
        summary:
          lines.length > 0
            ? [`Balances on ${chain} for ${address}:`, ...lines].join("\n")
            : `No balances found on ${chain} for ${address}.`,
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Could not fetch wallet balances: ${err}`,
      };
    }
  },
};

export const transferAssetTool: ToolDefinition<
  { chain: string; to: string; token: string; amount: string; decimals?: number },
  unknown
> = {
  name: "transfer_asset",
  description: `
  Transfer assets from the active wallet to another address using CDP Wallet transfer.
  Supports native ETH (token: "eth") and ERC-20 tokens (token: "usdc" or a contract address).
  `.trim(),
  inputSchema: TransferAssetInputSchema,

  async execute(input, { userId }) {
    try {
      if (!userId) {
        return {
          success: false,
          summary:
            "userId missing from context. For CDP server wallets, configure wallet.userId when creating the agent/session.",
        };
      }

      const chain = input.chain.toLowerCase();
      const token = input.token.trim().toLowerCase();
      const to = input.to.trim();
      const amountStr = input.amount.trim();

      const cdp = new CdpClient();

      // Use the same deterministic naming approach as the CDP signer.
      const sanitize = (raw: string): string => {
        const cleaned = raw
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/-+/g, "-")
          .replace(/^-|-$/g, "");

        if (cleaned.length >= 2 && cleaned.length <= 36) return cleaned;

        let hash = 2166136261;
        for (let i = 0; i < raw.length; i++) {
          hash ^= raw.charCodeAt(i);
          hash = Math.imul(hash, 16777619);
        }
        const suffix = (hash >>> 0).toString(16).slice(0, 8);
        const base = cleaned.length >= 2 ? cleaned : "user";
        const trimmed = base.slice(0, Math.max(2, 36 - (suffix.length + 1)));
        return `${trimmed}-${suffix}`.slice(0, 36);
      };

      const prefix = "yieldkit";
      const name = sanitize(`${prefix}-${userId}`);

      const sender = await cdp.evm.getOrCreateAccount({ name });

      const amount =
        token === "eth"
          ? parseEther(amountStr)
          : token === "usdc"
            ? parseUnits(amountStr, 6)
            : token.startsWith("0x")
              ? parseUnits(amountStr, input.decimals ?? 18)
              : parseUnits(amountStr, input.decimals ?? 18);

      const res = await (sender as any).transfer({
        to,
        amount,
        token,
        network: chain,
      });

      const hash = res?.transactionHash ?? res?.hash ?? res?.userOpHash;

      return {
        success: true,
        data: res,
        summary: hash
          ? `Transfer submitted on ${chain}. Hash: ${hash}`
          : `Transfer submitted on ${chain}.`,
        txHash: typeof hash === "string" ? hash : undefined,
      };
    } catch (err) {
      return {
        success: false,
        error: String(err),
        summary: `Transfer failed: ${err}`,
      };
    }
  },
};

export const ALL_TOOLS = [
  findVaultsTool,
  getVaultTool,
  previewDepositTool,
  previewCrossChainDepositTool,
  depositTool,
  crossChainDepositTool,
  previewWithdrawTool,
  withdrawFromVaultTool,
  getYieldPositionsTool,
  getWalletAddressTool,
  getWalletBalancesTool,
  transferAssetTool,
] as const;

export type ToolName = (typeof ALL_TOOLS)[number]["name"];
