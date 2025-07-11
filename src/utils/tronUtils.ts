import TronWeb from 'tronweb';
import { logger } from './logger.js';

export class TronUtils {
  /**
   * Get block timestamp by block number
   */
  static async getBlockTimestamp(tronWeb: TronWeb, blockNumber: number): Promise<number> {
    try {
      logger.debug(`Getting timestamp for TRON block ${blockNumber}`);
      
      const block = await tronWeb.trx.getBlockByNumber(blockNumber);
      
      if (!block?.block_header?.raw_data?.timestamp) {
        throw new Error(`Invalid block data returned for block ${blockNumber}`);
      }
      
      const timestamp = block.block_header.raw_data.timestamp;
      
      logger.debug(`Block ${blockNumber} timestamp: ${timestamp} (${new Date(timestamp).toISOString()})`);
      
      return timestamp;
    } catch (error) {
      logger.error(`Failed to get timestamp for TRON block ${blockNumber}`, error);
      throw new Error(`Could not retrieve timestamp for block ${blockNumber}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Validate a TRON base58 address
   */
  static validateAddress(address: string): boolean {
    try {
      return address.startsWith('T') && 
             address.length === 34 && 
             TronWeb.utils.address.isAddress(address);
    } catch (error) {
      logger.debug('Invalid TRON address validation', { address, error });
      return false;
    }
  }

  /**
   * Convert TRON base58 address to hex format
   */
  static convertToHex(base58Address: string): string {
    if (!this.validateAddress(base58Address)) {
      throw new Error(`Invalid TRON base58 address: ${base58Address}`);
    }
    
    try {
      return TronWeb.utils.address.toHex(base58Address);
    } catch (error) {
      throw new Error(`Failed to convert TRON address to hex: ${error}`);
    }
  }

  /**
   * Convert hex address to TRON base58 format
   */
  static convertToBase58(hexAddress: string): string {
    try {
      const result = TronWeb.utils.address.fromHex(hexAddress);
      if (!this.validateAddress(result)) {
        throw new Error(`Conversion resulted in invalid TRON address: ${result}`);
      }
      return result;
    } catch (error) {
      throw new Error(`Failed to convert hex to TRON address: ${error}`);
    }
  }

  /**
   * Parse TRON event result data into structured format
   */
  static parseTronEventData(result: any, resultType: any): any {
    const args: any = {};
    
    if (!result || !resultType) {
      logger.warn('Missing result or resultType data for TRON event parsing');
      return args;
    }
    
    try {
      for (const [key, value] of Object.entries(result)) {
        // Skip numeric indices (0, 1, 2...) as they're duplicates of named parameters
        if (!key.match(/^\d+$/)) {
          const type = resultType[key];
          if (type) {
            args[key] = this.convertTronValue(value, type);
          } else {
            // If no type info, store raw value
            args[key] = value;
          }
        }
      }
    } catch (error) {
      logger.error('Error parsing TRON event data', { error, result, resultType });
      // Return raw result as fallback
      return result;
    }
    
    return args;
  }

  /**
   * Convert TRON value based on its type
   */
  private static convertTronValue(value: any, type: string): any {
    if (value === null || value === undefined) {
      return value;
    }

    try {
      switch (type) {
        case 'address':
          // Convert hex address to TRON base58 format
          if (typeof value === 'string' && value.startsWith('0x')) {
            return this.convertToBase58(value);
          }
          return value;
          
        case 'uint256':
        case 'uint128':
        case 'uint64':
        case 'uint32':
        case 'uint16':
        case 'uint8':
          return BigInt(value);
          
        case 'int256':
        case 'int128':
        case 'int64':
        case 'int32':
        case 'int16':
        case 'int8':
          return BigInt(value);
          
        case 'bool':
          return Boolean(value);
          
        case 'bytes32':
        case 'bytes':
          // Ensure hex format
          if (typeof value === 'string' && !value.startsWith('0x')) {
            return '0x' + value;
          }
          return value;
          
        case 'string':
          return String(value);
          
        default:
          // For unknown types, return as-is but log for debugging
          logger.debug('Unknown TRON type encountered', { type, value });
          return value;
      }
    } catch (error) {
      logger.warn('Error converting TRON value', { type, value, error });
      return value; // Return original value as fallback
    }
  }

  /**
   * Format TRON transaction ID for display
   */
  static formatTxId(txId: string): string {
    if (!txId) return '';
    
    // TRON transaction IDs are 64-character hex strings
    if (txId.length === 64 && /^[0-9a-fA-F]+$/.test(txId)) {
      return txId.toLowerCase();
    }
    
    return txId;
  }

  /**
   * Convert SUN (smallest TRON unit) to TRX
   */
  static sunToTrx(sun: string | number | bigint): string {
    try {
      const sunBigInt = BigInt(sun);
      const trx = Number(sunBigInt) / 1_000_000;
      return trx.toString();
    } catch (error) {
      logger.warn('Error converting SUN to TRX', { sun, error });
      return '0';
    }
  }

  /**
   * Convert TRX to SUN (smallest TRON unit)
   */
  static trxToSun(trx: string | number): string {
    try {
      const trxNumber = Number(trx);
      const sun = trxNumber * 1_000_000;
      return Math.floor(sun).toString();
    } catch (error) {
      logger.warn('Error converting TRX to SUN', { trx, error });
      return '0';
    }
  }

  /**
   * Check if a string is a valid TRON transaction ID
   */
  static isValidTxId(txId: string): boolean {
    return typeof txId === 'string' && 
           txId.length === 64 && 
           /^[0-9a-fA-F]+$/.test(txId);
  }

  /**
   * Get TRON network name from chain ID
   */
  static getNetworkName(chainId: number): string {
    switch (chainId) {
      case 728126428:
        return 'mainnet';
      case 2494104990:
        return 'shasta';
      case 1001:
        return 'nile';
      default:
        return 'unknown';
    }
  }

  /**
   * Get TRON explorer URL for transaction
   */
  static getExplorerUrl(txId: string, chainId: number): string {
    const network = this.getNetworkName(chainId);
    
    switch (network) {
      case 'mainnet':
        return `https://tronscan.org/#/transaction/${txId}`;
      case 'shasta':
        return `https://shasta.tronscan.org/#/transaction/${txId}`;
      case 'nile':
        return `https://nile.tronscan.org/#/transaction/${txId}`;
      default:
        return `https://tronscan.org/#/transaction/${txId}`;
    }
  }
} 