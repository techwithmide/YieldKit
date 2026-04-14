# YieldKit Core SDK

TypeScript SDK for building **DeFi yield assistants** on top of [LI.FI Earn](https://li.fi): discover vaults, preview deposits and withdrawals, read wallet balances (via [Coinbase CDP](https://docs.cdp.coinbase.com/)), and execute moves with an EVM signer—either a **per-user server wallet** (recommended for bots and backends) or a classic private-key wallet.

This package is published from the monorepo as **`core`** (see `package.json`). Wire it with your workspace tooling (`"core": "workspace:*"`) or install from your registry once published.

---

## Features

- **Conversational agent** — `createYieldAgent()` runs OpenAI or Anthropic chat with tool use, system prompt tuned for vault flows, and in-memory history (`run`, `loadHistory`, `getHistory`, `clearHistory`).
- **Yield tools** — Vault search, detail, deposit/withdraw previews and execution, portfolio positions, wallet address/balances, and optional asset transfer—all as typed `ToolDefinition`s with Zod input schemas.
- **Wallet adapters** — `CdpEvmAccountSigner` (deterministic CDP server account per `userId`) and `EthersWalletSigner` / `privateKey` for development.
- **Bring your own orchestration** — `toOpenAITools` / `toAnthropicTools` / `toGeminiTools` plus matching `handle*ToolCall` helpers, or **`core/langchain`** with `createYieldTools()` for LangChain agents.
- **`LifiClient`** — Direct access to LI.FI Earn–backed helpers used by the tools (quotes, vaults, execution) when you do not need the full agent.

---

## Requirements

| Capability | What you need |
|------------|----------------|
| LLM (built-in agent) | OpenAI or Anthropic API key (`AgentConfig.provider` + `apiKey`). |
| Vault data & previews | Optional `lifiApiKey` on `AgentConfig` / `LifiClient` for higher rate limits; anonymous usage may still work for some calls. |
| CDP server wallet & balances | Coinbase CDP API credentials as expected by `@coinbase/cdp-sdk` (e.g. `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, and wallet secret where applicable—see [CDP docs](https://docs.cdp.coinbase.com/)). |
| On-chain execution | `WalletConfig.signer` or `privateKey` + RPC `provider` for ethers-backed signing. |

Supported chain **names** for filtering and tools follow `SUPPORTED_CHAINS` in code: `ethereum`, `arbitrum`, `base`, `bsc`, `polygon`, `optimism`, `scroll`.

---

## Installation

From the repo root (workspace):

```json
{
  "dependencies": {
    "core": "workspace:*"
  }
}
```

Build the package before consumers typecheck against it:

```bash
npm run build -w core
```

Peer usage: Node 18+ recommended (native `fetch` for the agent). Dependencies include `@lifi/sdk`, `@coinbase/cdp-sdk`, `viem`, `ethers`, `zod`, and `@langchain/core` (for the optional LangChain entry).

---

## Quick start: CDP server wallet

Use a **stable end-user id** from your product (Telegram user id, auth `sub`, etc.) so each user maps to one CDP account name and address.

```ts
import { createYieldAgent, CdpEvmAccountSigner } from "@li-fi-agentkit/core";

const userId = "telegram:123456789";

const agent = createYieldAgent({
  provider: "openai",
  model: "gpt-4o-mini",
  apiKey: process.env.OPENAI_API_KEY!,
  mode: "server_wallet",
  lifiApiKey: process.env.LIFI_API_KEY,
  wallet: {
    userId,
    signer: new CdpEvmAccountSigner({
      userId,
      network: "base",
      accountNamePrefix: "myapp",
    }),
  },
});

const reply = await agent.run("Show my USDC and ETH balances on Base, then top USDC vaults by APY");
console.log(reply);
```

`server_wallet` mode **requires** `wallet.userId` and either `wallet.signer` (preferred) or `wallet.privateKey` (single-user / dev only).

---

## Readonly mode (no signer)

Discovery and **previews** only—no deposits, withdrawals, or transfers. Useful for marketing sites or “browse before connect” flows.

```ts
import { createYieldAgent } from "@li-fi-agentkit/core";

const agent = createYieldAgent({
  provider: "openai",
  model: "gpt-4o-mini",
  apiKey: process.env.OPENAI_API_KEY!,
  mode: "readonly",
  lifiApiKey: process.env.LIFI_API_KEY,
  wallet: {
    defaultChain: "base",
  },
});
```

---

## Development: Ethers private key

`server_wallet` still requires a **`userId`** (any stable dev string). Pair it with **`privateKey`** + optional ethers **`provider`** instead of `CdpEvmAccountSigner`:

```ts
import { createYieldAgent } from "@li-fi-agentkit/core";

const agent = createYieldAgent({
  provider: "anthropic",
  model: "claude-sonnet-4-20250514",
  apiKey: process.env.ANTHROPIC_API_KEY!,
  mode: "server_wallet",
  wallet: {
    userId: "dev-user-1",
    privateKey: process.env.PRIVATE_KEY!,
    provider: yourJsonRpcProvider,
  },
});
```

For browsing and quotes only, use **`mode: "readonly"`** and skip keys/signers.

---

## API overview

### `YieldAgent` / `createYieldAgent(config)`

- **`run(message: string): Promise<string>`** — One user turn; handles tool loops until the model returns text. Implemented for **`openai`** and **`anthropic`** only; use the Gemini adapters below if you call Google’s API yourself.
- **`getHistory()` / `loadHistory(messages)` / `clearHistory()`** — Chat persistence helpers (user/assistant text only).

`AgentConfig` (`types.ts`) includes:

- `provider`: `"openai"` \| `"anthropic"` for `YieldAgent.run` (the `ModelProvider` type also lists `"google"` for future use; wire Gemini via `toGeminiTools` / `handleGeminiToolCall` today).
- `model`, `apiKey`.
- `mode`: `"readonly"` \| `"server_wallet"`.
- `wallet`: `WalletConfig` (`userId`, `signer`, `privateKey`, `walletAddress`, `defaultChain`, `provider`).
- `lifiApiKey`, `maxSlippageBps`.
- `autoExecute` is reserved on the type surface; execution still follows tool-level checks and user confirmation in prompts—always preview before deposit/withdraw in production UX.

### `LifiClient`

Instantiate with `{ apiKey?, maxSlippageBps? }` for direct vault/quote/portfolio calls without the chat agent.

### Wallet signers

| Class | Role |
|-------|------|
| **`CdpEvmAccountSigner`** | `getOrCreateAccount` by sanitized `accountNamePrefix` + `userId`; `sendTransaction` via CDP network-scoped account. |
| **`EthersWalletSigner`** | Wraps an `ethers` `Signer` for `EvmSigner` interface compatibility. |

`EvmSigner` is the minimal interface (`getAddress`, `sendTransaction`) tools use for execution.

---

## Custom agents: tool adapters

Re-exported from **`core`**:

- **`toOpenAITools`**, **`handleOpenAIToolCall`**
- **`toAnthropicTools`**, **`handleAnthropicToolCall`**
- **`toGeminiTools`**, **`handleGeminiToolCall`**

Build your own message loop, construct a **`ToolContext`** (`lifi`, `signer`, `walletAddress`, `userId`, optional **`onConfirmation`** for deposit/withdraw gating), and dispatch tool calls through the `handle*` helpers.

Individual tools (e.g. `findVaultsTool.execute(input, context)`) return **`ToolResult`** with a human-readable **`summary`** string suitable for model context.

---

## LangChain (`core/langchain`)

```ts
import { createYieldTools } from "@li-fi-agentkit/core/langchain";
import { CdpEvmAccountSigner } from "@li-fi-agentkit/core";

const tools = createYieldTools({
  lifiApiKey: process.env.LIFI_API_KEY,
  signer: new CdpEvmAccountSigner({ userId: "u1", network: "base" }),
  onConfirmation: async (summary) => {
    // Return false to block deposit_to_vault / withdraw_from_vault
    return confirmInUi(summary);
  },
});
```

Each tool returns the **`summary`** string to the chain (see `langchain.ts`).

---

## Built-in tools

| Name | Purpose |
|------|---------|
| `find_vaults` | Search earn vaults by asset, chain, APY/TVL filters. |
| `get_vault_detail` | Single vault metadata. |
| `preview_deposit` | Quote / preview before deposit (safe to call without signer). |
| `preview_crosschain_deposit` | Preview paying `fromToken` on `fromChain` to deposit into a vault on `toChain`. |
| `deposit_to_vault` | Execute deposit (requires signer + user confirmation in product). |
| `crosschain_deposit_to_vault` | Execute the cross-chain deposit after preview (tx submitted on the source chain). |
| `preview_withdraw` | Quote withdrawal. |
| `withdraw_from_vault` | Execute withdrawal. |
| `get_yield_positions` | User’s yield balances (needs address context). |
| `get_wallet_address` | Resolved server or configured address. |
| `get_wallet_balances` | CDP `listTokenBalances` for the active address (native + ERC-20). |
| `transfer_asset` | CDP `transfer` from the user’s server account (requires **`wallet.userId`**); native `eth`, `usdc`, or `0x` contract + `decimals`. |

The packaged agent’s system prompt instructs the model to **always preview** before execute and not to move funds without explicit user confirmation.

---

## Exports (main entry)

From **`core`**:

- **Agent:** `YieldAgent`, `createYieldAgent`
- **Clients / wallets:** `LifiClient`, `CdpEvmAccountSigner`, `EthersWalletSigner`, types `EvmSigner`
- **Tools:** `ALL_TOOLS`, named `*Tool` exports, `ToolDefinition`, `ToolContext`, `ToolResult`, `DepositSummary`
- **Adapters:** OpenAI / Anthropic / Gemini tool JSON + handlers
- **Types:** `AgentConfig`, `WalletConfig`, `ModelProvider`, chain/token/vault/yield types, `SUPPORTED_CHAINS`

From **`core/langchain`:** `createYieldTools`

---

## Scripts

| Command | Description |
|---------|-------------|
| `npm run build -w core` | `tsup` → `dist/` (CJS, ESM, `.d.ts`) |
| `npm run dev -w core` | Watch build |
| `npm run typecheck -w core` | `tsc --noEmit` |

---

## Security & compliance

- Treat **`userId`** as PII where applicable; it deterministically names CDP accounts.
- Never log **private keys** or CDP secrets.
- **Previews do not spend gas**; execution tools spend real funds—gate them with your own **`onConfirmation`** when using tools outside the default agent, and enforce policy in your UI for the bundled agent.

---

## License

MIT — see `LICENSE` in this package.
