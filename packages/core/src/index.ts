export { YieldAgent, createYieldAgent } from "./agent";
export { LifiClient } from "./lifi.client";
export type { EvmSigner } from "./wallets/evmSigner";
export { CdpEvmAccountSigner } from "./wallets/cdpSigner";
export { EthersWalletSigner } from "./wallets/ethersSigner";

export {
    ALL_TOOLS,
    findVaultsTool,
    getVaultTool,
    previewDepositTool,
    depositTool,
    getYieldPositionsTool,
    type ToolDefinition,
    type ToolContext,
    type ToolResult,
    type DepositSummary,
} from "./tools";

export { toOpenAITools, toAnthropicTools, toGeminiTools, handleOpenAIToolCall, handleAnthropicToolCall, handleGeminiToolCall } from "./adapters";

export { createYieldTools } from "./langchain";

export type { AgentConfig, ModelProvider, WalletConfig, ChainName, ChainId, Token, Vault, VaultListParams, VaultAnalytics, UnderlyingToken, YieldBalance, TxResult } from "./types";

export { SUPPORTED_CHAINS } from "./types";