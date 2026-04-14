export type SendTxRequest = {
  to: string;
  data?: string;
  value?: string;
  gasLimit?: string;
  chainId?: number;
};

export type SendTxResponse = {
  hash: string;
};

/**
 * Minimal signer surface the SDK needs for execution.
 * This allows plugging in CDP server wallets without requiring an ethers.Wallet.
 */
export interface EvmSigner {
  getAddress(): Promise<string>;
  sendTransaction(tx: SendTxRequest): Promise<SendTxResponse>;
}

export function isEvmSigner(value: unknown): value is EvmSigner {
  return (
    typeof value === "object" &&
    value !== null &&
    "getAddress" in value &&
    "sendTransaction" in value
  );
}

