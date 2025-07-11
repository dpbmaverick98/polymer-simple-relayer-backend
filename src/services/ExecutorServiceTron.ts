import TronWeb from 'tronweb';
import type { ChainConfig, ExecutionParams } from '../types/index.js';
import { logger } from '../utils/logger.js';
import { metrics, measureTime } from '../utils/metrics.js';

// TRON-specific configuration interface
interface TronChainConfig extends ChainConfig {
  solidityNode?: string;
  eventServer?: string;
  energyPrice?: number; // SUN per energy unit
  defaultBandwidth?: number;
  defaultEnergy?: number;
  feeMultiplier?: number;
}

interface TronParameter {
  type: string;
  value: any;
}

interface TronResourceEstimate {
  energy: number;
  bandwidth: number;
  feeLimitSun: number;
  timestamp: number;
}

export class ExecutionServiceTron {
  private tronWeb: TronWeb;
  private wallet?: string; // TRON address in base58
  private isPlaceholderKey: boolean = false;
  private resourceCache = new Map<string, TronResourceEstimate>();
  private readonly CACHE_TTL_MS = 60 * 1000; // 1 minute
  private readonly DEFAULT_ENERGY_PRICE = 420; // SUN per energy unit
  private readonly DEFAULT_BANDWIDTH = 350;
  private readonly DEFAULT_ENERGY = 150000;

  constructor(
    private chainName: string,
    private config: TronChainConfig
  ) {
    // Initialize TronWeb with full node, solidity node, and event server
    const fullNode = config.rpc;
    const solidityNode = config.solidityNode || config.rpc;
    const eventServer = config.eventServer || config.rpc;

    // Check if private key is placeholder
    this.isPlaceholderKey = !config.privateKey || 
      config.privateKey === 'YOUR_TRON_PRIVATE_KEY_HERE' ||
      config.privateKey.length !== 64;

    const privateKey = this.isPlaceholderKey ? undefined : config.privateKey;

    this.tronWeb = new TronWeb(
      fullNode,
      solidityNode,
      eventServer,
      privateKey
    );

    if (!this.isPlaceholderKey && privateKey) {
      try {
        this.tronWeb.setPrivateKey(privateKey);
        this.wallet = this.tronWeb.defaultAddress.base58;
        logger.info(`TRON wallet initialized: ${this.wallet}`);
      } catch (error) {
        logger.error('Failed to initialize TRON wallet', error);
        this.isPlaceholderKey = true;
      }
    }

    if (this.isPlaceholderKey) {
      logger.warn('TRON private key is placeholder or invalid. Transactions will fail.');
    }

    logger.info(`ExecutionServiceTron initialized for ${this.chainName}`, {
      fullNode,
      solidityNode,
      eventServer,
      hasWallet: !this.isPlaceholderKey
    });
  }

  async executeTransaction(params: ExecutionParams): Promise<string> {
    return measureTime(`execution_${this.chainName}`, async () => {
      if (this.isPlaceholderKey || !this.wallet) {
        throw new Error(`No valid wallet configured for TRON chain ${this.chainName}`);
      }

      logger.info(`Executing TRON transaction: ${params.method} on ${this.chainName}`, {
        contract: params.contractAddress,
        wallet: this.wallet
      });

      // Convert parameters to TRON format
      const tronParameters = this.prepareTronParameters(params);
      
      // Build method selector from signature or infer from parameters
      const methodSelector = this.buildMethodSelector(params.method, params.methodSignature, tronParameters);
      
      // Estimate resources
      const resources = await this.estimateResources(
        params.contractAddress,
        methodSelector,
        tronParameters
      );

      // Calculate final fee limit - use higher of estimated or user-provided
      let feeLimitToUse = resources.feeLimitSun;
      
      // If user provided gasLimit (feeLimit in SUN) is higher, prefer that
      if (this.config.gasLimit) {
        const userProvidedFeeLimit = Number(this.config.gasLimit.toString());
        if (userProvidedFeeLimit > feeLimitToUse) {
          logger.info(`User provided gasLimit (${userProvidedFeeLimit} SUN) is higher than estimated feeLimit (${feeLimitToUse} SUN). Using user's value.`);
          feeLimitToUse = userProvidedFeeLimit;
        } else {
          logger.info(`Estimated feeLimit (${feeLimitToUse} SUN) will be used. User provided gasLimit (${userProvidedFeeLimit} SUN) is not higher.`);
        }
      }

      // Apply fee multiplier if configured
      if (this.config.feeMultiplier) {
        feeLimitToUse = Math.floor(feeLimitToUse * this.config.feeMultiplier);
      }

      logger.info(`Final feeLimit for TRON transaction: ${feeLimitToUse} SUN (Energy: ${resources.energy})`);

      // Prepare transaction options
      const txOptions = {
        feeLimit: feeLimitToUse,
        callValue: (params as any).value ? Number((params as any).value.toString()) : 0
      };

      logger.debug('TRON Transaction parameters', {
        methodSelector,
        parametersCount: tronParameters.length,
        estimatedEnergy: resources.energy,
        feeLimit: feeLimitToUse,
        callValue: txOptions.callValue
      });

      try {
        // Trigger smart contract
        const triggeredTx = await this.tronWeb.transactionBuilder.triggerSmartContract(
          params.contractAddress,
          methodSelector,
          txOptions,
          tronParameters,
          this.wallet
        );

        // Validate trigger result
        if (!triggeredTx?.result?.result) {
          const errorMessage = triggeredTx?.result?.message 
            ? this.tronWeb.toUtf8(triggeredTx.result.message)
            : 'triggerSmartContract failed';
          throw new Error(`Contract trigger failed: ${errorMessage}`);
        }

        if (!triggeredTx.transaction) {
          throw new Error('No transaction object returned from triggerSmartContract');
        }

        // Sign transaction
        logger.debug('Signing TRON transaction...');
        const signedTx = await this.tronWeb.trx.sign(triggeredTx.transaction);

        // Broadcast transaction
        logger.debug('Broadcasting TRON transaction...');
        const broadcastResult = await this.tronWeb.trx.sendRawTransaction(signedTx);

        if (!broadcastResult.txid) {
          throw new Error('No transaction ID returned from broadcast');
        }

        // Check broadcast success
        const success = this.validateBroadcastResult(broadcastResult);
        if (!success) {
          const message = broadcastResult.message 
            ? this.tronWeb.toUtf8(broadcastResult.message)
            : 'Unknown broadcast error';
          throw new Error(`Broadcast failed: ${message}`);
        }

        logger.info('TRON transaction confirmed', {
          txHash: broadcastResult.txid,
          method: params.method,
          contract: params.contractAddress
        });

        // Wait for confirmations if configured
        if (this.config.blockConfirmations && this.config.blockConfirmations > 0) {
          await this.waitForConfirmations(broadcastResult.txid, this.config.blockConfirmations);
        }

        metrics.increment(`executions_success_${this.chainName}`);
        return broadcastResult.txid;

      } catch (error) {
        logger.error('TRON transaction failed', {
          error: error instanceof Error ? error.message : String(error),
          method: params.method,
          contract: params.contractAddress
        });
        metrics.increment(`executions_failed_${this.chainName}`);
        throw error;
      }
    });
  }

  private prepareTronParameters(params: ExecutionParams): TronParameter[] {
    if (params.methodSignature) {
      // Use method signature to guide parameter preparation
      return this.encodeParametersFromSignature(params);
    }

    // Fallback: try to infer parameters from event data and proof
    const parameters: TronParameter[] = [];

    // Add event data if available
    if (params.eventData) {
      if (typeof params.eventData === 'object' && params.eventData.args) {
        // Extract parameters from event args
        Object.entries(params.eventData.args).forEach(([key, value]) => {
          parameters.push({
            type: this.inferTronType(value),
            value: value
          });
        });
      } else {
        // Treat entire event data as bytes
        parameters.push({
          type: 'bytes',
          value: typeof params.eventData === 'string' 
            ? params.eventData 
            : JSON.stringify(params.eventData)
        });
      }
    }

    // Add proof data if available
    if (params.proofData) {
      const proofValue = typeof params.proofData === 'object' && params.proofData.proof
        ? params.proofData.proof
        : params.proofData;
      
      parameters.push({
        type: 'bytes',
        value: proofValue
      });
    }

    return parameters;
  }

  private encodeParametersFromSignature(params: ExecutionParams): TronParameter[] {
    if (!params.methodSignature) {
      throw new Error('Method signature required for parameter encoding');
    }

    const parsedSignature = this.parseMethodSignature(params.methodSignature);
    const parameters: TronParameter[] = [];

    for (const input of parsedSignature.inputs) {
      let value: any;

      // Special handling for known parameter types
      if (input.name === 'proof' && input.type === 'bytes') {
        if (params.proofData) {
          value = typeof params.proofData === 'object' && params.proofData.proof
            ? params.proofData.proof
            : params.proofData;
        } else {
          throw new Error('Proof data required for proof parameter');
        }
      } else if (params.eventData?.args?.[input.name] !== undefined) {
        value = params.eventData.args[input.name];
      } else if (params.eventData?.args) {
        // Try to find by position
        const argValues = Object.values(params.eventData.args);
        const paramIndex = parsedSignature.inputs.indexOf(input);
        value = argValues[paramIndex];
      }

      if (value === undefined) {
        value = this.getDefaultTronValue(input.type);
        logger.warn(`Parameter ${input.name} not found, using default value`, {
          parameterName: input.name,
          parameterType: input.type,
          defaultValue: value
        });
      }

      parameters.push({
        type: input.type,
        value: value
      });
    }

    return parameters;
  }

  private parseMethodSignature(signature: string): { name: string; inputs: Array<{ name: string; type: string }> } {
    const match = signature.match(/^(\w+)\(([^)]*)\)$/);
    if (!match) {
      throw new Error(`Invalid method signature: ${signature}`);
    }

    const [, methodName, paramsStr] = match;
    const inputs = paramsStr.trim() ? paramsStr.split(',').map((param, index) => {
      const parts = param.trim().split(/\s+/);
      const type = parts[0];
      const name = parts[1] || `param${index}`;

      return {
        type: type.trim(),
        name: name.trim()
      };
    }) : [];

    return { name: methodName, inputs };
  }

  private buildMethodSelector(
    methodName: string, 
    methodSignature?: string, 
    parameters?: TronParameter[]
  ): string {
    if (methodSignature) {
      return methodSignature;
    }

    // Build from parameters
    if (parameters) {
      const types = parameters.map(param => param.type);
      return `${methodName}(${types.join(',')})`;
    }

    // Default fallback
    return `${methodName}()`;
  }

  private inferTronType(value: any): string {
    if (value === null || value === undefined) {
      return 'bytes';
    }

    const valueType = typeof value;
    
    switch (valueType) {
      case 'string':
        if (value.startsWith('T') && value.length === 34 && this.tronWeb.utils.address.isAddress(value)) {
          return 'address';
        }
        if (value.startsWith('0x')) {
          const hexLength = value.substring(2).length;
          if (hexLength === 40) return 'address';
          if (hexLength === 64) return 'bytes32';
          return 'bytes';
        }
        return 'string';
      
      case 'number':
      case 'bigint':
        return BigInt(value) >= 0 ? 'uint256' : 'int256';
      
      case 'boolean':
        return 'bool';
      
      case 'object':
        if (Array.isArray(value)) {
          if (value.length === 0) return 'bytes[]';
          const elementType = this.inferTronType(value[0]);
          return `${elementType}[]`;
        }
        return 'bytes';
      
      default:
        return 'bytes';
    }
  }

  private getDefaultTronValue(type: string): any {
    if (type.startsWith('uint') || type.startsWith('int')) {
      return 0;
    } else if (type === 'address') {
      return 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'; // Null address equivalent
    } else if (type === 'bool') {
      return false;
    } else if (type === 'bytes' || type.startsWith('bytes')) {
      return '0x';
    } else if (type === 'string') {
      return '';
    } else {
      return '0x';
    }
  }

  private async estimateResources(
    contractAddress: string,
    methodSelector: string,
    parameters: TronParameter[]
  ): Promise<TronResourceEstimate> {
    const cacheKey = `${contractAddress}-${methodSelector}-${JSON.stringify(parameters)}`;
    const cached = this.resourceCache.get(cacheKey);
    
    if (cached && (Date.now() - cached.timestamp < this.CACHE_TTL_MS)) {
      logger.debug('Using cached resource estimate');
      return cached;
    }

    logger.debug('Estimating TRON resources...', {
      contract: contractAddress,
      method: methodSelector
    });

    if (!this.wallet) {
      logger.error('Cannot estimate resources: TRON default address is not set');
      const energyPrice = this.config.energyPrice || this.DEFAULT_ENERGY_PRICE;
      const feeLimitSun = this.DEFAULT_ENERGY * energyPrice;
      return {
        energy: this.DEFAULT_ENERGY,
        bandwidth: this.DEFAULT_BANDWIDTH,
        feeLimitSun,
        timestamp: Date.now()
      };
    }

    try {
      const estimateResult = await this.tronWeb.transactionBuilder.triggerConstantContract(
        contractAddress,
        methodSelector,
        { callValue: 0 },
        parameters,
        this.wallet
      );

      // Follow the original logic: use estimated energy if > 0, otherwise use default
      const estimatedEnergy = estimateResult?.energy_used || 0;
      const energyToUse = estimatedEnergy > 0 ? estimatedEnergy : this.DEFAULT_ENERGY;
      const energyPrice = this.config.energyPrice || this.DEFAULT_ENERGY_PRICE;
      
      logger.info(`Estimated energy: ${estimatedEnergy}, Using: ${energyToUse}`);
      
      const resources: TronResourceEstimate = {
        energy: energyToUse,
        bandwidth: this.config.defaultBandwidth || this.DEFAULT_BANDWIDTH,
        feeLimitSun: energyToUse * energyPrice,
        timestamp: Date.now()
      };

      this.resourceCache.set(cacheKey, resources);
      return resources;

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to estimate resources for ${methodSelector}: ${errorMessage}. Using default values.`);
      
      const energyPrice = this.config.energyPrice || this.DEFAULT_ENERGY_PRICE;
      const feeLimitSun = this.DEFAULT_ENERGY * energyPrice;
      return {
        energy: this.DEFAULT_ENERGY,
        bandwidth: this.DEFAULT_BANDWIDTH,
        feeLimitSun,
        timestamp: Date.now()
      };
    }
  }

  private validateBroadcastResult(result: any): boolean {
    if (result.result === true) return true;
    if (typeof result.result === 'object' && result.result?.result === true) return true;
    if (result.code && result.code.toUpperCase() === 'SUCCESS') return true;
    return false;
  }

  private async waitForConfirmations(txId: string, confirmations: number): Promise<void> {
    logger.debug(`Waiting for ${confirmations} confirmations for ${txId}`);
    
    let attempts = 0;
    const maxAttempts = confirmations * 3; // 3 attempts per confirmation

    while (attempts < maxAttempts) {
      try {
        const txInfo = await this.tronWeb.trx.getTransactionInfo(txId);
        if (txInfo && txInfo.blockNumber) {
          const currentBlock = await this.tronWeb.trx.getCurrentBlock();
          const confirmedBlocks = currentBlock.block_header.raw_data.number - txInfo.blockNumber;
          
          if (confirmedBlocks >= confirmations) {
            logger.debug(`Transaction ${txId} confirmed with ${confirmedBlocks} confirmations`);
            return;
          }
        }
      } catch (error) {
        logger.warn('Error checking transaction confirmations', { error, attempt: attempts });
      }
      
      attempts++;
      await new Promise(resolve => setTimeout(resolve, 3000)); // Wait 3 seconds
    }
    
    logger.warn(`Transaction ${txId} may not have enough confirmations after ${maxAttempts} attempts`);
  }

  async getChainInfo() {
    try {
      const [nodeInfo, accountInfo] = await Promise.all([
        this.tronWeb.trx.getCurrentBlock().catch(() => null),
        this.wallet ? this.tronWeb.trx.getAccount(this.wallet).catch(() => null) : Promise.resolve(null)
      ]);

      const blockNumber = nodeInfo?.block_header?.raw_data?.number || 0;
      const balance = accountInfo?.balance || 0;

      return {
        chainName: this.chainName,
        blockNumber,
        walletAddress: this.wallet,
        balance: (balance / 1_000_000).toString(), // Convert SUN to TRX
        feeMultiplier: this.config.feeMultiplier,
        blockConfirmations: this.config.blockConfirmations,
        energyPrice: this.config.energyPrice || this.DEFAULT_ENERGY_PRICE,
        network: this.config.rpc
      };
    } catch (error) {
      logger.error(`Failed to get TRON chain info for ${this.chainName}`, error);
      return null;
    }
  }

  // Cleanup method
  destroy(): void {
    this.resourceCache.clear();
    logger.info(`ExecutionServiceTron for ${this.chainName} destroyed`);
  }
}