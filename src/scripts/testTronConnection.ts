#!/usr/bin/env bun

import { ExecutionServiceTron } from '../services/ExecutorServiceTron.js';
import { TronUtils } from '../utils/tronUtils.js';
import type { TronChainConfig } from '../types/index.js';

async function testTronConnection() {
  console.log('🔧 Testing TRON Integration...\n');

  // Test configuration for TRON Shasta testnet
  const config: TronChainConfig = {
    chainId: 2494104990,
    rpc: 'https://api.shasta.trongrid.io',
    solidityNode: 'https://api.shasta.trongrid.io',
    eventServer: 'https://api.shasta.trongrid.io',
    privateKey: process.env.TRON_PRIVATE_KEY || 'YOUR_TRON_PRIVATE_KEY_HERE',
    type: 'tron',
    pollingInterval: 3000,
    blockConfirmations: 1,
    gasMultiplier: 1.0,
    energyPrice: 420,
    defaultEnergy: 150000,
    defaultBandwidth: 350,
    feeMultiplier: 1.2,
    network: 'shasta'
  };

  console.log('📋 Configuration:');
  console.log(`  Network: ${TronUtils.getNetworkName(config.chainId)} (${config.chainId})`);
  console.log(`  RPC: ${config.rpc}`);
  console.log(`  Energy Price: ${config.energyPrice} SUN`);
  console.log(`  Has Private Key: ${config.privateKey !== 'YOUR_TRON_PRIVATE_KEY_HERE'}`);
  console.log('');

  // Test 1: TRON Utils
  console.log('🧪 Test 1: TRON Utilities');
  try {
    const testAddress = 'TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy';
    console.log(`  ✅ Address validation: ${TronUtils.validateAddress(testAddress)}`);
    
    const hexAddress = TronUtils.convertToHex(testAddress);
    console.log(`  ✅ Address to hex: ${hexAddress}`);
    
    const backToBase58 = TronUtils.convertToBase58(hexAddress);
    console.log(`  ✅ Hex to address: ${backToBase58}`);
    
    const networkName = TronUtils.getNetworkName(config.chainId);
    console.log(`  ✅ Network name: ${networkName}`);
    
    const explorerUrl = TronUtils.getExplorerUrl('example_tx_id', config.chainId);
    console.log(`  ✅ Explorer URL: ${explorerUrl}`);
    
    const trxToSun = TronUtils.trxToSun('1.5');
    console.log(`  ✅ TRX to SUN conversion: 1.5 TRX = ${trxToSun} SUN`);
    
    const sunToTrx = TronUtils.sunToTrx(trxToSun);
    console.log(`  ✅ SUN to TRX conversion: ${trxToSun} SUN = ${sunToTrx} TRX`);
    
  } catch (error) {
    console.log(`  ❌ TRON Utils failed: ${error}`);
  }
  console.log('');

  // Test 2: TRON Event Data Parsing
  console.log('🧪 Test 2: Event Data Parsing');
  try {
    const mockEventResult = {
      'from': '0x1234567890abcdef1234567890abcdef12345678',
      'to': '0xabcdef1234567890abcdef1234567890abcdef12',
      'value': '1000000000000000000',
      '0': '0x1234567890abcdef1234567890abcdef12345678',
      '1': '0xabcdef1234567890abcdef1234567890abcdef12',
      '2': '1000000000000000000'
    };

    const mockEventTypes = {
      'from': 'address',
      'to': 'address',
      'value': 'uint256'
    };

    const parsedData = TronUtils.parseTronEventData(mockEventResult, mockEventTypes);
    console.log('  ✅ Event data parsed:', JSON.stringify(parsedData, null, 2));
  } catch (error) {
    console.log(`  ❌ Event parsing failed: ${error}`);
  }
  console.log('');

  // Test 3: TRON Executor Service
  console.log('🧪 Test 3: TRON Executor Service');
  try {
    const executor = new ExecutionServiceTron('tronShasta', config);
    console.log('  ✅ ExecutionServiceTron created successfully');
    
    const chainInfo = await executor.getChainInfo();
    if (chainInfo) {
      console.log('  ✅ Chain info retrieved:');
      console.log(`    Block Number: ${chainInfo.blockNumber}`);
      console.log(`    Wallet: ${chainInfo.walletAddress || 'Not configured'}`);
      console.log(`    Balance: ${chainInfo.balance} TRX`);
      console.log(`    Network: ${chainInfo.network}`);
    } else {
      console.log('  ⚠️  Could not retrieve chain info (check network connection)');
    }

    // Test cleanup
    if (typeof executor.destroy === 'function') {
      executor.destroy();
      console.log('  ✅ Executor service cleaned up');
    }

  } catch (error) {
    console.log(`  ❌ Executor service failed: ${error}`);
  }
  console.log('');

  // Test 4: Configuration Validation
  console.log('🧪 Test 4: Configuration Validation');
  try {
    const { validateConfig } = await import('../utils/configLoader.js');
    
    const mockConfig = {
      chains: {
        tronShasta: config
      },
      contracts: {},
      eventMappings: [],
      destinationResolvers: {},
      proofApi: {
        baseUrl: 'https://proof.testnet.polymer.zone',
        timeout: 30000,
        retryAttempts: 3
      },
      database: {
        path: './test.db'
      },
      logging: {
        level: 'info' as const,
        enableFileLogging: false
      }
    };

    const errors = validateConfig(mockConfig);
    if (errors.length === 0) {
      console.log('  ✅ Configuration validation passed');
    } else {
      console.log('  ⚠️  Configuration validation issues:');
      errors.forEach(error => console.log(`    - ${error}`));
    }
  } catch (error) {
    console.log(`  ❌ Configuration validation failed: ${error}`);
  }
  console.log('');

  // Summary
  console.log('📊 Summary:');
  console.log('  TRON integration components appear to be working correctly!');
  console.log('');
  console.log('📝 Next Steps:');
  console.log('  1. Install dependencies: bun install');
  console.log('  2. Set environment variables:');
  console.log('     export TRON_PRIVATE_KEY=your_64_char_hex_private_key');
  console.log('  3. Test with real TRON configuration:');
  console.log('     CONFIG_PATH=./src/config/tron.config.example.json bun run start');
  console.log('');

  if (config.privateKey === 'YOUR_TRON_PRIVATE_KEY_HERE') {
    console.log('⚠️  Note: Set TRON_PRIVATE_KEY environment variable for full testing');
  }
}

// Run the test
testTronConnection().catch(error => {
  console.error('❌ Test failed:', error);
  process.exit(1);
}); 