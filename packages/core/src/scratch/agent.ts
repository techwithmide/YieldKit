import { createYieldAgent } from "../agent";
import { CdpEvmAccountSigner } from "../wallets/cdpSigner";
import dotenv from "dotenv";
import readline from "readline";

dotenv.config();

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  throw new Error("OPENAI_API_KEY is required (set it in .env or the environment)");
}

/**
 * Same rule as production integrators (e.g. Telegram): one stable id per end user.
 * This CLI uses USER_ID from env to simulate that; a bot would pass msg.from.id (or similar).
 */
const userId = process.env.USER_ID?.trim() || "";

const cdpReady =
  Boolean(process.env.CDP_API_KEY_ID) &&
  Boolean(process.env.CDP_API_KEY_SECRET) &&
  Boolean(process.env.CDP_WALLET_SECRET);

const mode = cdpReady ? "server_wallet" : "readonly";

if (mode === "server_wallet" && !userId) {
  throw new Error(
    "USER_ID is required when CDP credentials are set (server_wallet). " +
      "Use a stable per-user id as you would from Telegram/WhatsApp (set USER_ID in .env for this CLI).",
  );
}

const agent = createYieldAgent({
  mode,
  provider: "openai",
  model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
  apiKey,
  lifiApiKey: process.env.LIFI_API_KEY,
  maxSlippageBps: Number(process.env.MAX_SLIPPAGE_BPS ?? 50),
  wallet: {
    defaultChain: "base",
    ...(mode === "server_wallet"
      ? {
          userId,
          signer: new CdpEvmAccountSigner({
            userId,
            // Default RPC/network for CDP sendTransaction; tools like transfer_asset still pass their own chain.
            network: process.env.CDP_NETWORK ?? "base",
            accountNamePrefix: process.env.CDP_ACCOUNT_PREFIX ?? "yieldkit",
          }),
        }
      : {}),
  },
});

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    if ((rl as any).closed) return resolve("exit");
    rl.question(question, (answer) => resolve(answer));
  });
}

async function main() {
  console.log(
    `Yield Agent CLI (${
      mode === "server_wallet" ? "server_wallet + CDP" : "readonly (discovery/previews only)"
    }). Type 'exit' to quit.\n`,
  );

  while (true) {
    const message = await ask("You: ");

    if (!message || message.toLowerCase() === "exit") {
      console.log("Goodbye!");
      rl.close();
      break;
    }

    console.log("-".repeat(60));

    try {
      const reply = await agent.run(message);
      console.log(`Agent: ${reply}`);
    } catch (err) {
      console.error("Error:", err);
    }

    console.log("-".repeat(60));
  }
}

main();
