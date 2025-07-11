import TronWeb from 'tronweb';
import type { TronChainConfig, EventMapping, Job, ContractDeployment } from '../types/index.js';
import { DatabaseService } from '../services/DatabaseService.js';
import { JobQueue } from '../queue/JobQueue.js';
import { DestinationResolverService } from '../services/DestinationResolver.js';
import { TronUtils } from '../utils/tronUtils.js';
import { logger } from '../utils/logger.js';
import { metrics, measureTime } from '../utils/metrics.js';

export class TronChainListener {
  private tronWeb: TronWeb;
  private isPolling: boolean = false;
  private pollingInterval?: any;
  private lastProcessedBlock: number = 0;
  private readonly BLOCK_WINDOW = 100; // Process up to 100 blocks at a time (approx 5 minutes at 3s/block)

  constructor(
    private chainName: string,
    private config: TronChainConfig,
    private contractDeployments: Record<string, Record<string, ContractDeployment>>,
    private eventMappings: EventMapping[],
    private db: DatabaseService,
    private jobQueue: JobQueue,
    private destinationResolver: DestinationResolverService
  ) {
    // Initialize TronWeb
    this.tronWeb = new TronWeb(
      this.config.rpc,
      this.config.solidityNode || this.config.rpc,
      this.config.eventServer || this.config.rpc
    );

    logger.info(`TronChainListener initialized for ${this.chainName}`, {
      rpc: this.config.rpc,
      blockConfirmations: this.config.blockConfirmations,
      eventMappings: this.eventMappings.length
    });
  }

  async startPolling() {
    if (this.isPolling) {
      logger.warn(`TRON polling already started for ${this.chainName}`);
      return;
    }

    logger.info(`Starting TRON polling: ${this.chainName}`, {
      interval: this.config.pollingInterval,
      confirmations: this.config.blockConfirmations,
      sourceContracts: this.getSourceContracts().length
    });

    this.isPolling = true;

    // Initialize from database - get last processed block number
    const lastProcessedBlock = this.db.getLastProcessedBlock(this.chainName);
    if (lastProcessedBlock === 0) {
      // First time - start from current block minus a small number of blocks
      try {
        const currentBlock = await this.tronWeb.trx.getCurrentBlock();
        const currentBlockNumber = currentBlock.block_header.raw_data.number;
        
        // Start from recent blocks only (1-2 minutes ago)
        const startingBlockOffset = Math.min(20, this.config.blockConfirmations + 5);
        this.lastProcessedBlock = Math.max(1, currentBlockNumber - startingBlockOffset);
        this.db.updateLastProcessedBlock(this.chainName, this.lastProcessedBlock);
        
        logger.info(`Initialized TRON chain: ${this.chainName}`, {
          startBlock: this.lastProcessedBlock,
          currentBlock: currentBlockNumber,
          offsetBlocks: startingBlockOffset,
          confirmations: this.config.blockConfirmations
        });
      } catch (error) {
        logger.error(`Failed to get current TRON block for ${this.chainName}`, error);
        
        // 🚨 CRITICAL: Never start from block 0! 
        // If we can't get current block, we can't safely determine a good starting point
        throw new Error(`Cannot initialize TRON listener for ${this.chainName}: Unable to connect to TRON network. Check RPC configuration.`);
      }
    } else {
      this.lastProcessedBlock = lastProcessedBlock;
      
      // Safety check: If database value is very old (more than 1 day), start from recent blocks instead
      try {
        const currentBlock = await this.tronWeb.trx.getCurrentBlock();
        const currentBlockNumber = currentBlock.block_header.raw_data.number;
        const maxLagBlocks = 28800; // 24 hours at 3 seconds per block
        
        if (currentBlockNumber - this.lastProcessedBlock > maxLagBlocks) {
          const oldBlock = this.lastProcessedBlock;
          const startingBlockOffset = Math.min(20, this.config.blockConfirmations + 5);
          this.lastProcessedBlock = Math.max(1, currentBlockNumber - startingBlockOffset);
          this.db.updateLastProcessedBlock(this.chainName, this.lastProcessedBlock);
          
          logger.warn(`Database value too old for TRON chain ${this.chainName}, resetting to recent blocks`, {
            oldBlock,
            newBlock: this.lastProcessedBlock,
            lagBlocks: currentBlockNumber - oldBlock,
            maxAllowedLag: maxLagBlocks
          });
        } else {
          logger.info(`Resuming TRON chain from database: ${this.chainName}`, {
            lastProcessedBlock: this.lastProcessedBlock,
            currentBlock: currentBlockNumber,
            lagBlocks: currentBlockNumber - this.lastProcessedBlock
          });
        }
      } catch (error) {
        // If we can't get current block for validation, just use database value and hope for the best
        logger.warn(`Could not validate database block for ${this.chainName}, proceeding with stored value`, {
          lastProcessedBlock: this.lastProcessedBlock,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    // Initial poll
    await this.pollForTronEvents();

    // Set up interval polling
    this.pollingInterval = setInterval(async () => {
      try {
        await this.pollForTronEvents();
      } catch (error) {
        logger.error(`TRON polling error for ${this.chainName}`, error);
        metrics.increment(`polling_errors_${this.chainName}`);
      }
    }, this.config.pollingInterval);
  }

  async stopPolling() {
    if (!this.isPolling) return;

    logger.info(`Stopping TRON polling for ${this.chainName}`);
    this.isPolling = false;

    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = undefined;
    }
  }

  private async pollForTronEvents() {
    await measureTime(`polling_${this.chainName}`, async () => {
      const currentBlock = await this.tronWeb.trx.getCurrentBlock();
      const currentBlockNumber = currentBlock.block_header.raw_data.number;
      const fromBlock = this.lastProcessedBlock;
      
      // Account for block confirmations - stay behind current block
      const safeBlockNumber = currentBlockNumber - this.config.blockConfirmations;
      const toBlock = Math.min(safeBlockNumber, fromBlock + this.BLOCK_WINDOW);

      if (toBlock <= fromBlock) {
        logger.debug(`No new confirmed blocks for ${this.chainName}`, {
          currentBlock: currentBlockNumber,
          safeBlock: safeBlockNumber,
          lastProcessed: fromBlock,
          confirmations: this.config.blockConfirmations
        });
        return;
      }

      logger.debug(`Processing TRON events for ${this.chainName}: ${fromBlock} -> ${toBlock}`);

      let highestProcessedBlock = fromBlock;
      const sourceContracts = this.getSourceContracts();
      
      for (const contract of sourceContracts) {
        const contractHighestBlock = await this.processTronContractEvents(
          contract.name,
          contract.deployment.address,
          fromBlock,
          toBlock
        );
        highestProcessedBlock = Math.max(highestProcessedBlock, contractHighestBlock);
      }

      // Update last processed block to the highest block we actually processed
      if (highestProcessedBlock > this.lastProcessedBlock) {
        this.lastProcessedBlock = highestProcessedBlock;
        this.db.updateLastProcessedBlock(this.chainName, highestProcessedBlock);
        
        const processedWindowBlocks = highestProcessedBlock - fromBlock;
        metrics.increment(`events_processed_${this.chainName}`, processedWindowBlocks);
      }
    });
  }

  private async processTronContractEvents(
    contractName: string,
    contractAddress: string,
    fromBlock: number,
    toBlock: number
  ): Promise<number> {
    // Get all event mappings for this contract
    const contractMappings = this.eventMappings.filter(mapping => 
      mapping.sourceEvent.contractName === contractName && mapping.enabled
    );

    if (contractMappings.length === 0) {
      return fromBlock; // No events to process, return starting block
    }

    logger.debug(`Processing TRON contract ${contractName} events`, {
      address: contractAddress,
      mappings: contractMappings.length,
      blockWindow: `${fromBlock} - ${toBlock}`
    });

    let highestProcessedBlock = fromBlock;

    for (const mapping of contractMappings) {
      try {
        const mappingHighestBlock = await this.processTronEventMapping(
          contractAddress,
          mapping,
          fromBlock,
          toBlock
        );
        highestProcessedBlock = Math.max(highestProcessedBlock, mappingHighestBlock);
      } catch (error) {
        logger.error(`Error processing TRON events for ${contractName}:${mapping.sourceEvent.eventName}`, error);
        metrics.increment(`event_processing_errors_${this.chainName}`);
      }
    }

    return highestProcessedBlock;
  }

  private async processTronEventMapping(
    contractAddress: string,
    mapping: EventMapping,
    fromBlock: number,
    toBlock: number
  ): Promise<number> {
    let allEvents: any[] = [];
    let fingerprint: string | undefined;

    // Convert block numbers to timestamps for TRON API
    const fromTimestamp = await TronUtils.getBlockTimestamp(this.tronWeb, fromBlock);
    const toTimestamp = await TronUtils.getBlockTimestamp(this.tronWeb, toBlock);

    // TRON events can be paginated, so we need to handle fingerprint pagination
    do {
      try {
        const eventsResponse = await this.tronWeb.event.getEventsByContractAddress(
          contractAddress,
          {
            eventName: mapping.sourceEvent.eventName,
            minBlockTimestamp: fromTimestamp,
            maxBlockTimestamp: toTimestamp,
            onlyConfirmed: true,
            orderBy: 'block_timestamp,asc',
            limit: 200,
            ...(fingerprint && { fingerprint })
          }
        );

        if (!eventsResponse.success || !eventsResponse.data) {
          logger.debug(`No events found for ${mapping.sourceEvent.eventName}`, {
            contract: contractAddress,
            success: eventsResponse.success
          });
          break;
        }

        const events = eventsResponse.data;
        allEvents.push(...events);

        // Check for pagination
        fingerprint = events.length > 0 ? events[events.length - 1]?.fingerprint : undefined;
        
        // Safety check to prevent infinite loops
        if (allEvents.length >= 1000) {
          logger.warn(`Too many events (${allEvents.length}) for ${mapping.sourceEvent.eventName}, stopping pagination`);
          break;
        }

      } catch (error) {
        logger.error(`Error fetching TRON events for ${mapping.sourceEvent.eventName}`, error);
        break;
      }
    } while (fingerprint);

    let highestBlockNumber = fromBlock;
    
    if (allEvents.length > 0) {
      logger.debug(`Found ${allEvents.length} ${mapping.sourceEvent.eventName} events on ${contractAddress}`);
      
      for (const event of allEvents) {
        await this.processTronEvent(event, mapping, contractAddress);
        // Track the highest block number we've processed
        if (event.block_number > highestBlockNumber) {
          highestBlockNumber = event.block_number;
        }
      }
    }

    metrics.increment(`events_processed_${this.chainName}_${mapping.sourceEvent.eventName}`, allEvents.length);
    return highestBlockNumber;
  }

  private async processTronEvent(
    event: any,
    mapping: EventMapping,
    contractAddress: string
  ) {
    const jobId = `tron-${this.chainName}-${event.transaction_id}-${event.event_index || 0}`;

    // Check if already processed
    const existingJob = this.db.getJobByUniqueId(jobId);
    if (existingJob) {
      logger.debug(`Skipping duplicate TRON event`, { jobId });
      return;
    }

    // Parse TRON event data
    const eventData = {
      name: mapping.sourceEvent.eventName,
      args: TronUtils.parseTronEventData(event.result, event.result_type),
      blockNumber: event.block_number,
      blockTimestamp: event.block_timestamp,
      transactionIndex: event.transaction_index || 0,
      eventIndex: event.event_index || 0,
      transactionId: event.transaction_id,
      contractAddress: event.contract_address
    };

    logger.debug(`Processing TRON event`, {
      jobId,
      event: mapping.sourceEvent.eventName,
      txId: event.transaction_id,
      contract: contractAddress
    });

    try {
      // Resolve destination chains
      const destinationChains = await this.destinationResolver.resolveDestinations(
        mapping,
        eventData,
        this.chainName
      );

      if (destinationChains.length === 0) {
        logger.warn('No destination chains resolved for TRON event', { 
          mapping: mapping.name,
          sourceTx: event.transaction_id
        });
        return;
      }

      // Create job for each destination chain
      for (const destChain of destinationChains) {
        await this.createJobForDestination(
          jobId,
          event,
          mapping,
          destChain,
          eventData
        );
      }

      logger.info(`Created TRON job(s): ${mapping.name}`, {
        jobId,
        sourceTx: event.transaction_id,
        destinations: destinationChains.length
      });

    } catch (error) {
      logger.error(`Error processing TRON event ${jobId}`, error);
      metrics.increment(`job_creation_errors_${this.chainName}`);
    }
  }

  private async createJobForDestination(
    baseJobId: string,
    event: any,
    mapping: EventMapping,
    destChain: string,
    eventData: any
  ) {
    const { destAddress, destMethod, destMethodSignature } = this.getDestinationCallDetails(mapping, destChain);
    
    // Create unique job ID (always include destChain to avoid collisions)
    const uniqueJobId = `${baseJobId}-${destChain}`;

    // Serialize event data with BigInt support
    const serializedEventData = JSON.stringify(eventData, (key, value) =>
      typeof value === 'bigint' ? value.toString() : value
    );

    const job: Omit<Job, 'id'> = {
      unique_id: uniqueJobId,
      source_chain: this.chainName,
      source_tx_hash: event.transaction_id,
      source_block_number: event.block_number,
      dest_chain: destChain,
      dest_address: destAddress,
      dest_method: destMethod,
      dest_method_signature: destMethodSignature,
      event_data: serializedEventData,
      status: 'pending',
      proof_required: mapping.proofRequired,
      retry_count: 0,
      created_at: new Date().toISOString(),
      mapping_name: mapping.name
    };

    const jobDbId = this.db.createJob(job);
    const jobWithId = { ...job, id: jobDbId };
    
    await this.jobQueue.addJob(jobWithId);

    logger.debug(`TRON job created`, {
      jobId: jobDbId,
      uniqueId: uniqueJobId,
      mapping: mapping.name,
      destChain,
      proofRequired: mapping.proofRequired
    });
  }

  private getDestinationCallDetails(mapping: EventMapping, destChain: string): {
    destAddress: string,
    destMethod: string,
    destMethodSignature: string
  } {
    const destContract = this.contractDeployments[mapping.destinationCall.contractName];
    if (!destContract) {
      throw new Error(`Destination contract '${mapping.destinationCall.contractName}' not found`);
    }

    const destDeployment = destContract[destChain];
    if (!destDeployment) {
      throw new Error(`Contract '${mapping.destinationCall.contractName}' not deployed on ${destChain}`);
    }

    return {
      destAddress: destDeployment.address,
      destMethod: mapping.destinationCall.methodName,
      destMethodSignature: mapping.destinationCall.methodSignature
    };
  }

  private getSourceContracts(): Array<{ name: string; deployment: ContractDeployment }> {
    const sourceContracts: Array<{ name: string; deployment: ContractDeployment }> = [];

    Object.entries(this.contractDeployments).forEach(([contractName, deployments]) => {
      const deployment = deployments[this.chainName];
      if (!deployment || (deployment.type !== 'source' && deployment.type !== 'both')) {
        return;
      }

      // Check if this contract has any enabled event mappings
      const hasActiveMappings = this.eventMappings.some(mapping => 
        mapping.sourceEvent.contractName === contractName && mapping.enabled
      );

      if (hasActiveMappings) {
        sourceContracts.push({ name: contractName, deployment });
      }
    });

    return sourceContracts;
  }

  async getChainInfo() {
    try {
      const currentBlock = await this.tronWeb.trx.getCurrentBlock();
      const blockNumber = currentBlock?.block_header?.raw_data?.number || 0;
      
      return {
        chainName: this.chainName,
        chainType: 'TRON',
        blockNumber,
        lastProcessedBlock: this.lastProcessedBlock,
        isPolling: this.isPolling,
        pollingInterval: this.config.pollingInterval,
        blockConfirmations: this.config.blockConfirmations,
        network: TronUtils.getNetworkName(this.config.chainId),
        contractsMonitored: this.getSourceContracts().length
      };
    } catch (error) {
      logger.error(`Failed to get TRON chain info for ${this.chainName}`, error);
      return null;
    }
  }
} 