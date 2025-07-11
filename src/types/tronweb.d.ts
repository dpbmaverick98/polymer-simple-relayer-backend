declare module 'tronweb' {
  export interface TronWebConfig {
    fullHost?: string;
    solidityNode?: string;
    eventServer?: string;
    privateKey?: string;
  }

  export class TronWeb {
    constructor(
      fullNode: string,
      solidityNode: string,
      eventServer: string,
      privateKey?: string
    );
    constructor(config: TronWebConfig);

    static utils: {
      address: {
        isAddress(address: string): boolean;
        toHex(address: string): string;
        fromHex(address: string): string;
      };
    };

    utils: {
      address: {
        isAddress(address: string): boolean;
        toHex(address: string): string;
        fromHex(address: string): string;
      };
    };

    defaultAddress: {
      base58: string;
    };

    trx: {
      getCurrentBlock(): Promise<any>;
      getBlockByNumber(blockNumber: number): Promise<any>;
      getAccount(address: string): Promise<any>;
      getTransactionInfo(txId: string): Promise<any>;
      sign(transaction: any): Promise<any>;
      sendRawTransaction(signedTx: any): Promise<any>;
    };

    transactionBuilder: {
      triggerSmartContract(
        contractAddress: string,
        functionSelector: string,
        options: any,
        parameters: any,
        issuerAddress: string
      ): Promise<any>;
      triggerConstantContract(
        contractAddress: string,
        functionSelector: string,
        options: any,
        parameters: any,
        issuerAddress: string
      ): Promise<any>;
    };

    event: {
      getEventsByContractAddress(contractAddress: string, options?: any): Promise<any>;
    };

    setPrivateKey(privateKey: string): void;
    toUtf8(hex: string): string;
  }

  export = TronWeb;
} 