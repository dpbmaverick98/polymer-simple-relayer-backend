import { ExecutorService } from './ExecutorService.js';
import { ExecutionServiceTron } from './ExecutorServiceTron.js';
import type { ChainConfigUnion, TronChainConfig, EthereumChainConfig } from '../types/index.js';
import { logger } from '../utils/logger.js';

export class ExecutorServiceFactory {
  /**
   * Create the appropriate executor service based on chain configuration type
   */
  static create(chainName: string, config: ChainConfigUnion): ExecutorService | ExecutionServiceTron {
    logger.debug(`Creating executor service for ${chainName}`, {
      chainType: config.type || 'ethereum',
      chainId: config.chainId
    });

    if (config.type === 'tron') {
      return new ExecutionServiceTron(chainName, config as TronChainConfig);
    }
    
    // Default to Ethereum/EVM executor for all other cases
    return new ExecutorService(chainName, config as EthereumChainConfig);
  }

  /**
   * Check if a chain configuration is for TRON
   */
  static isTronChain(config: ChainConfigUnion): config is TronChainConfig {
    return config.type === 'tron';
  }

  /**
   * Check if a chain configuration is for Ethereum/EVM
   */
  static isEthereumChain(config: ChainConfigUnion): config is EthereumChainConfig {
    return !config.type || config.type === 'ethereum' || config.type === 'evm';
  }

  /**
   * Get the chain type as a string for logging/display purposes
   */
  static getChainType(config: ChainConfigUnion): string {
    if (config.type === 'tron') {
      return 'TRON';
    }
    return config.type || 'Ethereum';
  }
} 