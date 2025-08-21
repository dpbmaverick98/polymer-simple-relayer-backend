import axios from 'axios';
import type { Job, RelayerConfig } from '../types/index.js';
import { logger } from '../utils/logger.js';
import { metrics, measureTime } from '../utils/metrics.js';

interface ExecutionApiRequest {
  jsonrpc: "2.0",
  id: number,
  method: "execute_requestExecution",
  params: [{
    proofRequest: {
      srcChainId: number;
      srcBlockNumber: number;
      globalLogIndex: number;
    },
    executeRequest: {
      destChainId: number;
      destContractAddress: string;
      methodSignature: string;
      args: any[];
      gasLimit: number;
    }
  }]
}

interface ExecutionApiResponse {
  jsonrpc: string;
  id: number;
  result?: number; // Should be the job ID
  error?: {
    code: number;
    message: string;
  };
}

interface ExecutionApiPollResponse {
    jsonrpc: string;
    id: number;
    result?: {
      status: 'success' | 'complete' | 'pending' | 'error' | 'initialized';
      transactionHash?: string;
      executionStatus?: string;
      error?: string;
    };
    error?: {
      code: number;
      message: string;
    };
  }

export class ExecutionAPIService {
  private baseUrl: string;
  private apiKey?: string;
  private timeout: number;
  private chainConfigs: RelayerConfig['chains'];
  private maxPollingAttempts: number = 60; // 60 attempts * 2s = 2 min timeout
  private pollingInterval: number = 5000; // 5 seconds

  constructor(config: RelayerConfig) {
    this.baseUrl = config.proofApi.baseUrl.replace('proof.', 'api.').replace('testnet.', ''); // Use new base URL
    if (!this.baseUrl.endsWith('/v1/')) {
        this.baseUrl = `${this.baseUrl.replace(/\/$/, "")}/v1/`;
    }

    this.apiKey = config.proofApi.apiKey;
    this.timeout = config.proofApi.timeout;
    this.chainConfigs = config.chains;

    logger.info('ExecutionAPIService initialized', {
        baseUrl: this.baseUrl,
        timeout: this.timeout,
    });
  }

  public async requestExecution(job: Job): Promise<string> {
    return measureTime(`execution_api_${job.dest_chain}`, async () => {
      logger.info('Requesting execution from new API', {
        jobId: job.id,
        sourceTx: job.source_tx_hash
      });

      if (!this.apiKey) {
        throw new Error('API key is required for the Execution API');
      }

      const requestPayload = this.buildExecutionRequest(job);

      const response = await axios.post<ExecutionApiResponse>(
        this.baseUrl,
        requestPayload,
        {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.apiKey}`
          },
          timeout: this.timeout
        }
      );

      if (response.data.error) {
        throw new Error(`Execution API error: ${response.data.error.message} (code: ${response.data.error.code})`);
      }

      if (typeof response.data.result !== 'number') {
        throw new Error('Invalid response from Execution API: expected jobID as number');
      }

      const executionJobId = response.data.result;
      logger.info('Execution job created successfully', { executionJobId });

      return this.pollForCompletion(executionJobId);
    });
  }

  private buildExecutionRequest(job: Job): ExecutionApiRequest {
    const eventData = JSON.parse(job.event_data);

    const srcChainId = this.chainConfigs[job.source_chain]?.chainId;
    if (!srcChainId) {
      throw new Error(`Source chain '${job.source_chain}' not found in configuration`);
    }

    const destChainId = this.chainConfigs[job.dest_chain]?.chainId;
    if (!destChainId) {
      throw new Error(`Destination chain '${job.dest_chain}' not found in configuration`);
    }

    const { name, inputs, fullArgs } = this.parseMethodSignature(job.dest_method_signature || '');
    const args = this.mapEventArgsToParams(job, fullArgs);
    const methodSignatureForApi = `${name}(${inputs.join(',')})`;

    // Default gas limit, can be overridden in config in the future
    const configGasLimit = this.chainConfigs[job.dest_chain]?.gasLimit;
    const gasLimit = configGasLimit ? parseInt(String(configGasLimit), 10) : 1000000;

    return {
      jsonrpc: "2.0",
      id: 1,
      method: "execute_requestExecution",
      params: [{
        proofRequest: {
          srcChainId,
          srcBlockNumber: job.source_block_number,
          globalLogIndex: eventData.index,
        },
        executeRequest: {
          destChainId,
          destContractAddress: job.dest_address,
          methodSignature: methodSignatureForApi,
          args,
          gasLimit,
        }
      }]
    };
  }

  private async pollForCompletion(jobId: number): Promise<string> {
    logger.info(`Polling for execution completion for job ${jobId}`);

    for (let attempt = 1; attempt <= this.maxPollingAttempts; attempt++) {
      try {
        const response = await axios.post<ExecutionApiPollResponse>(
          this.baseUrl,
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'execute_queryProofExecutionStatus',
            params: [jobId]
          },
          {
            headers: {
              'Content-Type': 'application/json',
              ...(this.apiKey && { 'Authorization': `Bearer ${this.apiKey}` })
            },
            timeout: this.timeout
          }
        );

        if (response.data.error) {
          throw new Error(`Polling error: ${response.data.error.message} (code: ${response.data.error.code})`);
        }

        const result = response.data.result;
        if (!result) {
          throw new Error('Invalid polling response: result is missing');
        }

        logger.debug('Polling status', { jobId, status: result.status, attempt });

        if (result.status === 'complete' || result.status === 'success') {
          if (!result.transactionHash) {
            throw new Error('Execution completed but transactionHash is missing');
          }
          logger.info(`Execution successful for job ${jobId}`, { txHash: result.transactionHash });
          return result.transactionHash;
        }

        if (result.status === 'error' || result.executionStatus === 'error') {
            throw new Error(`Execution failed: ${result.error || 'Unknown error'}`);
        }

        // For 'pending' or 'initialized', wait and poll again
        await new Promise(resolve => setTimeout(resolve, this.pollingInterval));

      } catch (error) {
        if (attempt === this.maxPollingAttempts) {
          throw new Error(`Polling timed out for job ${jobId} after ${this.maxPollingAttempts} attempts`);
        }
        logger.warn(`Polling attempt ${attempt} failed for job ${jobId}`, { error: (error as Error).message });
        await new Promise(resolve => setTimeout(resolve, this.pollingInterval));
      }
    }

    throw new Error(`Execution polling failed for job ${jobId}`);
  }

  private parseMethodSignature(signature: string): { name: string, inputs: string[], fullArgs: { type: string, name: string }[] } {
    const match = signature.match(/^(\w+)\(([^)]*)\)$/);
    if (!match) {
      logger.warn(`Invalid method signature format: ${signature}`);
      return { name: '', inputs: [], fullArgs: [] };
    }

    const [, name, paramsStr] = match;
    if (!paramsStr.trim()) {
        return { name, inputs: [], fullArgs: [] };
    }

    const fullArgs = paramsStr.split(',').map((param, index) => {
        const parts = param.trim().split(' ').filter(p => p.length > 0);
        return {
            type: parts[0].trim(),
            name: parts[1]?.trim() || `param${index}`
        };
    });

    const inputs = fullArgs.map(arg => arg.type);

    return { name, inputs, fullArgs };
  }

  private mapEventArgsToParams(job: Job, signatureInputs: { type: string, name: string }[]): any[] {
    const eventData = JSON.parse(job.event_data);
    const eventArgs = eventData.args || {};

    return signatureInputs.map(input => {
      if (input.name === 'proof' && input.type === 'bytes') {
        return '$proof';
      }
      if (eventArgs[input.name] !== undefined) {
        return eventArgs[input.name];
      }
      logger.warn(`Parameter '${input.name}' not found in event data for job ${job.id}. Using default value.`);
      // Return a default value based on type
      if (input.type.startsWith('uint') || input.type.startsWith('int')) return 0;
      if (input.type === 'bytes') return '0x';
      if (input.type === 'string') return '';
      return '0x0000000000000000000000000000000000000000'; // Default for address etc.
    });
  }
}
