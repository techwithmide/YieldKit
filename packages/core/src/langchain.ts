import { DynamicStructuredTool } from "@langchain/core/tools";
import { ALL_TOOLS } from "./tools";
import { LifiClient } from "./lifi.client";
import type { ToolContext } from "./tools";
import type { EvmSigner } from "./wallets/evmSigner";

export interface YieldToolConfig {
    lifiApiKey?: string;
    maxSlippageBps?: number;
    signer?: EvmSigner;
    walletAddress?: string;
    onConfirmation?: ToolContext["onConfirmation"];
}

export function createYieldTools(config: YieldToolConfig = {}) {
    const lifi = new LifiClient({
        apiKey: config.lifiApiKey,
        maxSlippageBps: config.maxSlippageBps,
    });

    const context: ToolContext = {
        lifi,
        signer: config.signer,
        walletAddress: config.walletAddress,
        onConfirmation: config.onConfirmation,
    };


    return ALL_TOOLS.map((tool) => new DynamicStructuredTool({
        name: tool.name,
        description: tool.description,
        schema: tool.inputSchema as never,
        func: async (input) => {
            const result = await tool.execute(input as never, context);
            return result.summary;
        }
    }))
}