import { readFileSync } from 'fs';
import type { RelayerConfig, TronChainConfig, EthereumChainConfig } from '../types/index.js';
import { logger } from './logger.js';

/**
 * Load and parse configuration with environment variable substitution
 */
export function loadConfig(configPath: string = './src/config/relayer.config.json'): RelayerConfig {
  try {
    const configContent = readFileSync(configPath, 'utf-8');
    const processedContent = substituteEnvironmentVariables(configContent);
    const config = JSON.parse(processedContent) as RelayerConfig;
    
    // Process private key with the same logic as Hardhat config
    processPrivateKeys(config);
    
    logger.info('Configuration loaded successfully', {
      chains: Object.keys(config.chains).length,
      contracts: Object.keys(config.contracts).length,
      eventMappings: config.eventMappings.length
    });
    
    return config;
  } catch (error) {
    logger.error('Failed to load configuration', error);
    throw new Error(`Configuration loading failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Substitute environment variables in configuration
 * Supports patterns like:
 * - ${VAR_NAME} - required variable
 * - ${VAR_NAME:default_value} - variable with default
 */
function substituteEnvironmentVariables(content: string): string {
  return content.replace(/\$\{([^}]+)\}/g, (match, varExpression) => {
    const [varName, defaultValue] = varExpression.split(':');
    const envValue = process.env[varName];
    
    if (envValue !== undefined) {
      return envValue;
    }
    
    if (defaultValue !== undefined) {
      return defaultValue;
    }
    
    // For required variables without defaults, use empty string and log warning
    logger.warn(`Environment variable ${varName} not found and no default provided`);
    return '';
  });
}

/**
 * Process private keys for both Ethereum and TRON chains
 */
function processPrivateKeys(config: RelayerConfig): void {
  const ETH_PRIVATE_KEY = process.env.PRIVATE_KEY
    ? process.env.PRIVATE_KEY.startsWith('0x') 
      ? process.env.PRIVATE_KEY 
      : `0x${process.env.PRIVATE_KEY}`
    : "0000000000000000000000000000000000000000000000000000000000000000";

  const TRON_PRIVATE_KEY = process.env.TRON_PRIVATE_KEY || 
    (process.env.PRIVATE_KEY ? process.env.PRIVATE_KEY.replace('0x', '') : '')
    || "0000000000000000000000000000000000000000000000000000000000000000";

  // Replace placeholders with processed private keys
  Object.values(config.chains).forEach(chainConfig => {
    if (chainConfig.privateKey === '${PRIVATE_KEY}' || chainConfig.privateKey === '') {
      if (chainConfig.type === 'tron') {
        chainConfig.privateKey = TRON_PRIVATE_KEY;
      } else {
        chainConfig.privateKey = ETH_PRIVATE_KEY;
      }
    } else if (chainConfig.privateKey === '${TRON_PRIVATE_KEY}') {
      chainConfig.privateKey = TRON_PRIVATE_KEY;
    }
  });
  
  if (ETH_PRIVATE_KEY === "0000000000000000000000000000000000000000000000000000000000000000") {
    logger.warn('Using default Ethereum private key - set PRIVATE_KEY environment variable for production');
  }
  
  if (TRON_PRIVATE_KEY === "0000000000000000000000000000000000000000000000000000000000000000") {
    const hasTronChains = Object.values(config.chains).some(chain => chain.type === 'tron');
    if (hasTronChains) {
      logger.warn('Using default TRON private key - set TRON_PRIVATE_KEY environment variable for production');
    }
  }
}

/**
 * Validate configuration after loading
 */
export function validateConfig(config: RelayerConfig): string[] {
  const errors: string[] = [];
  
  // Validate chains have required fields
  Object.entries(config.chains).forEach(([chainName, chainConfig]) => {
    // Common validation
    if (!chainConfig.rpc) {
      errors.push(`Chain ${chainName}: RPC URL is required`);
    }
    if (!chainConfig.chainId) {
      errors.push(`Chain ${chainName}: Chain ID is required`);
    }
    
    // Chain-specific validation
    if (chainConfig.type === 'tron') {
      // TRON-specific validation
      const tronConfig = chainConfig as TronChainConfig;
      
      if (!tronConfig.privateKey || tronConfig.privateKey === "0000000000000000000000000000000000000000000000000000000000000000") {
        errors.push(`Chain ${chainName}: Valid TRON private key is required`);
      } else if (tronConfig.privateKey.startsWith('0x')) {
        errors.push(`Chain ${chainName}: TRON private key should not start with 0x`);
      } else if (!/^[0-9a-fA-F]{64}$/.test(tronConfig.privateKey)) {
        errors.push(`Chain ${chainName}: TRON private key must be 64 hex characters`);
      }
      
      if (tronConfig.energyPrice !== undefined && tronConfig.energyPrice < 1) {
        errors.push(`Chain ${chainName}: TRON energy price must be >= 1 SUN`);
      }
      
      if (tronConfig.defaultEnergy !== undefined && tronConfig.defaultEnergy < 1000) {
        errors.push(`Chain ${chainName}: TRON default energy must be >= 1000`);
      }
      
      if (tronConfig.defaultBandwidth !== undefined && tronConfig.defaultBandwidth < 100) {
        errors.push(`Chain ${chainName}: TRON default bandwidth must be >= 100`);
      }
      
      // Validate TRON chain IDs
      const validTronChainIds = [728126428, 2494104990, 1001]; // mainnet, shasta, nile
      if (!validTronChainIds.includes(tronConfig.chainId)) {
        logger.warn(`Chain ${chainName}: Unrecognized TRON chain ID ${tronConfig.chainId}`);
      }
    } else {
      // Ethereum/EVM-specific validation
      const ethConfig = chainConfig as EthereumChainConfig;
      
      if (!ethConfig.privateKey || ethConfig.privateKey === "0000000000000000000000000000000000000000000000000000000000000000") {
        errors.push(`Chain ${chainName}: Valid Ethereum private key is required`);
      } else if (!ethConfig.privateKey.startsWith('0x')) {
        errors.push(`Chain ${chainName}: Ethereum private key should start with 0x`);
      } else if (!/^0x[0-9a-fA-F]{64}$/.test(ethConfig.privateKey)) {
        errors.push(`Chain ${chainName}: Ethereum private key must be 0x followed by 64 hex characters`);
      }
      
      if (ethConfig.gasMultiplier !== undefined && ethConfig.gasMultiplier <= 0) {
        errors.push(`Chain ${chainName}: Gas multiplier must be > 0`);
      }
    }
    
    // Common validation for all chain types
    if (chainConfig.pollingInterval < 1000) {
      errors.push(`Chain ${chainName}: Polling interval must be >= 1000ms`);
    }
    
    if (chainConfig.blockConfirmations < 0) {
      errors.push(`Chain ${chainName}: Block confirmations must be >= 0`);
    }
  });
  
  // Validate contracts exist on chains
  config.eventMappings.forEach(mapping => {
    const sourceContract = config.contracts[mapping.sourceEvent.contractName];
    if (!sourceContract) {
      errors.push(`Mapping '${mapping.name}': Source contract '${mapping.sourceEvent.contractName}' not found`);
      return;
    }
    
    const destContract = config.contracts[mapping.destinationCall.contractName];
    if (!destContract) {
      errors.push(`Mapping '${mapping.name}': Destination contract '${mapping.destinationCall.contractName}' not found`);
      return;
    }
    
    // Check if contracts are deployed on at least one chain
    const sourceChains = Object.keys(sourceContract);
    const destChains = Object.keys(destContract);
    
    if (sourceChains.length === 0) {
      errors.push(`Mapping '${mapping.name}': Source contract has no deployments`);
    }
    if (destChains.length === 0) {
      errors.push(`Mapping '${mapping.name}': Destination contract has no deployments`);
    }
  });
  
  return errors;
} 