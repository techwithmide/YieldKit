import type { ethers } from "ethers";
import type { EvmSigner, SendTxRequest, SendTxResponse } from "./evmSigner";

export class EthersWalletSigner implements EvmSigner {
  constructor(private readonly wallet: ethers.Wallet) {}

  async getAddress(): Promise<string> {
    return this.wallet.getAddress();
  }

  async sendTransaction(tx: SendTxRequest): Promise<SendTxResponse> {
    const resp = await this.wallet.sendTransaction({
      to: tx.to,
      data: tx.data,
      value: tx.value,
      gasLimit: tx.gasLimit,
      chainId: tx.chainId,
    });
    return { hash: resp.hash };
  }
}

