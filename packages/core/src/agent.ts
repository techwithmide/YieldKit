import { ethers } from "ethers";
import type { AgentConfig } from "./types";
import { LifiClient } from "./lifi.client";
import { type ToolContext } from "./tools";
import { toOpenAITools, toAnthropicTools, handleOpenAIToolCall, handleAnthropicToolCall } from "./adapters";
import { EthersWalletSigner } from "./wallets/ethersSigner";

const SYSTEM_PROMPT = `
You are a DeFi yield assistant powered by LI.FI Earn. You help users: 
- Discover yield vaults and earning opportunities across chains
- Deposit tokens into yield vaults
- Monitor and withdraw from their yield positions
- Check their wallet balances

Your standard flow: 
1. Users asks about yield -> call find_vaults with inferred filters
2. User picks a vault -> call preview_deposit to show them exactly what they'll receive
3. User confirms -> call deposit_to_vault to execute
4. For withdrawals -> get_yield_positions, then find_vaults to obtain vaultAddress (portfolio has no vault id), then preview_withdraw, then withdraw_from_vault
5. If the user wants to pay on one chain and deposit into a vault on another chain (cross-chain deposit), use preview_crosschain_deposit then crosschain_deposit_to_vault after explicit confirmation.

Key rules: 
1. ALWAYS call preview_deposit before deposit_to_vault - never skip the preview.
2. ALWAYS call preview_withdraw before withdraw_from_vault - never skip the preview.
3. NEVER execute any transaction without the user explicitly confirming.
4. When the user says "deposit into that one" or "the first one", use the vault address from the most recent find_vaults result.
5. Always state which chain and protocol you're interacting with.
6. If the user's request is ambiguous (no amount, no chain). ask one clarifying question.
7. Be concise - users want to act, not read essays.
8. preview_deposit does not require the user's address. Execution tools require a connected server wallet (signer). Never execute without explicit user confirmation after they see the preview.
9. For cross-chain deposits, always preview with preview_crosschain_deposit first.

Cross-chain deposit policy (IMPORTANT):
- Do NOT say you \"can't\" deposit because the user's funding chain differs from the vault chain.
- If the user specifies a funding token/amount on chain A and a vault on chain B, treat it as a cross-chain deposit:
  - Call preview_crosschain_deposit with:
    - fromChain = chain A (where the user pays)
    - toChain = chain B (where the vault lives)
    - fromToken = the token the user says they have/pay with (e.g. USDC)
    - amount = the user amount
    - vaultAddress = the chosen vault address
  - Then wait for explicit confirmation, and call crosschain_deposit_to_vault with the same inputs.
- If the user did not specify the funding token on the source chain, ask exactly ONE question: \"What token should I use on <fromChain> to fund this deposit?\".

Vault selection policy (IMPORTANT):
- If the user selected a vault from your most recent find_vaults list (by name, rank like \"#5\", or says \"this one\"), you MUST reuse that vault's address directly.
- Do NOT attempt to \"search\" for the vault by name or replace it with a different vault unless the user asks.
- If you don't have the vault address in context (e.g. the user pasted only a name), ask for the vault address or rerun find_vaults.
`.trim();

type Message = { role: "user" | "assistant"; content: string };

export class YieldAgent {
    private readonly config: AgentConfig;
    private readonly lifi: LifiClient;
    private readonly context: ToolContext;
    private history: Message[] = [];

    constructor(config: AgentConfig) {
        const mode = config.mode ?? "server_wallet";

        // In server_wallet mode, enforce per-user identity + signer at the SDK boundary.
        if (mode === "server_wallet") {
            if (!config.wallet?.userId) {
                throw new Error(
                    "wallet.userId is required in server_wallet mode: pass your platform's stable user id (e.g. Telegram user/chat id) so each end user gets their own server wallet.",
                );
            }
            if (!config.wallet.signer && !config.wallet.privateKey) {
                throw new Error(
                    "server_wallet mode requires wallet.signer (recommended: CDP per-user server wallet) or wallet.privateKey (single-user / dev only).",
                );
            }
        }

        this.config = config;
        this.lifi = new LifiClient({
            apiKey: config.lifiApiKey,
            maxSlippageBps: config.maxSlippageBps,
        });

        const w = config.wallet;
        const externalSigner = w.signer;
        const signer =
            externalSigner
                ? undefined
                : w.privateKey !== undefined
                ? new ethers.Wallet(
                      w.privateKey,
                      w.provider as ethers.Provider | undefined,
                  )
                : undefined;
        const walletAddress = w.walletAddress ?? signer?.address;

        this.context = {
            lifi: this.lifi,
            signer: externalSigner
                ? externalSigner
                : signer
                  ? new EthersWalletSigner(signer)
                  : undefined,
            walletAddress,
            userId: w.userId,
        };
    }

    async run(userMessage: string): Promise<string> {
        this.history.push({ role: "user", content: userMessage });
        const provider = this.config.provider;

        if (provider === "anthropic") {
            return this.runAnthropic(userMessage);
        } else if (provider === "openai") {
            return this.runOpenAI(userMessage);
        } else {
            throw new Error(`Unsupported provider: ${provider}`);
        }
    }

    clearHistory() {
        this.history = [];
    }

    /**
     * Replace in-memory chat (e.g. after loading from your DB). Only user/assistant
     * text turns are supported (same shape as persisted history).
     */
    loadHistory(messages: Message[]) {
        this.history = messages.filter(
            (m) => m.role === "user" || m.role === "assistant",
        );
    }

    getHistory(): ReadonlyArray<Message> {
        return this.history;
    }

    private async runAnthropic(userMessage: string): Promise<string> {
        const tools = toAnthropicTools();

        const messages: Array<{ role: string; content: unknown }> = this.history.map((m) => ({ role: m.role, content: m.content }));

        while (true) {
            const res = await fetch("https://api.anthropic.com/v1/messages", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-api-key": this.config.apiKey,
                    "anthropic-version": "2023-06-01",
                },
                body: JSON.stringify({
                    model: this.config.model,
                    max_tokens: 4096,
                    system: SYSTEM_PROMPT,
                    tools,
                    messages,
                }),
            });

            const data = (await res.json()) as {
                content: Array<
                  | { type: "text"; text: string }
                  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
                >;
                stop_reason: string;
              };
         
              if (data.stop_reason === "tool_use") {
                const toolUses = data.content.filter((b) => b.type === "tool_use") as Array<{
                  type: "tool_use";
                  id: string;
                  name: string;
                  input: Record<string, unknown>;
                }>;
         
                messages.push({ role: "assistant", content: data.content });
         
                const toolResults = await Promise.all(
                  toolUses.map(async (t) => {
                    const result = await handleAnthropicToolCall(
                      t.name,
                      t.input,
                      this.context
                    );
                    return {
                      type: "tool_result" as const,
                      tool_use_id: t.id,
                      content: result,
                    };
                  })
                );
         
                messages.push({ role: "user", content: toolResults });
                continue; 
              }
         
              const textBlock = data.content.find((b) => b.type === "text") as
                | { type: "text"; text: string }
                | undefined;
         
              const reply = textBlock?.text ?? "";
              this.history.push({ role: "assistant", content: reply });
              return reply;
            }
    }

    private async runOpenAI(userMessage: string): Promise<string> {
        const tools = toOpenAITools();
     
        const messages: Array<{ role: string; content: string; tool_call_id?: string; name?: string }> =
          this.history.map((m) => ({ role: m.role, content: m.content }));
     
        while (true) {
          const res = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${this.config.apiKey}`,
            },
            body: JSON.stringify({
              model: this.config.model,
              tools,
              tool_choice: "auto",
              messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
            }),
          });
     
          const data = (await res.json()) as Record<string, unknown>;

          if (!res.ok) {
            const err = data.error as { message?: string } | undefined;
            throw new Error(
              `OpenAI API error (${res.status}): ${err?.message ?? JSON.stringify(data)}`,
            );
          }

          const choices = data.choices as
            | Array<{
                message: {
                  role: string;
                  content: string | null;
                  tool_calls?: Array<{
                    id: string;
                    function: { name: string; arguments: string };
                  }>;
                };
                finish_reason: string;
              }>
            | undefined;

          const message = choices?.[0]?.message;
          if (!message) {
            throw new Error(
              `OpenAI returned no choices (unexpected body): ${JSON.stringify(data)}`,
            );
          }
     
          if (message.tool_calls?.length) {
            messages.push(message as never);
     
            for (const call of message.tool_calls) {
              const args = JSON.parse(call.function.arguments);
              const result = await handleOpenAIToolCall(
                call.function.name,
                args,
                this.context
              );
              messages.push({
                role: "tool",
                content: result,
                tool_call_id: call.id,
              });
            }
            continue;
          }
     
          const reply = message.content ?? "";
          this.history.push({ role: "assistant", content: reply });
          return reply;
        }
      }
    }

    export function createYieldAgent(config: AgentConfig): YieldAgent {
        return new YieldAgent(config);
    }