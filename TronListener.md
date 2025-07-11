# Tron Chain Listenser 

graph TD
    A[⏰ Timer: Every 3 seconds<br/>config.pollingInterval] --> B[🔍 Check Current Block]
    B --> C{New Blocks<br/>Available?}
    C -->|No| D[😴 Wait for next poll]
    C -->|Yes| E[📊 Calculate Block Window<br/>BLOCK_WINDOW = 100 blocks]
    
    E --> F[🔒 Apply Safety Buffer<br/>currentBlock - blockConfirmations]
    F --> G[📅 Convert Blocks to Timestamps<br/>fromBlock → fromTimestamp<br/>toBlock → toTimestamp]
    
    G --> H[🔄 For Each Contract]
    H --> I[🎯 For Each Event Mapping]
    I --> J[📡 Call TRON API<br/>limit: 200 events per call]
    
    J --> K{Got 200 events?}
    K -->|Yes| L[📄 Pagination<br/>Use fingerprint for next 200]
    K -->|No| M[✅ Process All Events]
    L --> N{Total > 1000?}
    N -->|Yes| O[🛑 Safety Stop<br/>Prevent infinite loops]
    N -->|No| J
    
    M --> P[📝 Update Database<br/>lastProcessedBlock]
    O --> P
    P --> D
    
    style A fill:#e1f5fe
    style E fill:#f3e5f5
    style J fill:#fff3e0
    style K fill:#ffebee
    style N fill:#ffebee


## 📊 **The Multi-Level Checking System Explained**

Here are the **different "limits" and windows** working together:

### **🔄 Level 1: Polling Schedule**
```typescript
// ⏰ WHEN to check (from config)
pollingInterval: 3000,  // Check every 3 seconds
```

### **📊 Level 2: Block Processing Window**
```typescript
// 📦 HOW MANY blocks to process at once
private readonly BLOCK_WINDOW = 100;  // ~5 minutes of TRON history

// Calculate range: fromBlock → toBlock (max 100 blocks)
const toBlock = Math.min(safeBlockNumber, fromBlock + this.BLOCK_WINDOW);
```

### **🔒 Level 3: Safety Buffer** 
```typescript
// 🛡️ Stay behind current block for safety
const safeBlockNumber = currentBlockNumber - this.config.blockConfirmations;
// Testnet: wait 1 block, Mainnet: wait 19 blocks
```

### **📡 Level 4: API Call Limit**
```typescript
// 🌐 TRON API returns max 200 events per call
const eventsResponse = await this.tronWeb.event.getEventsByContractAddress(
  contractAddress,
  {
    limit: 200,  // ← This is the API pagination limit
    minBlockTimestamp: fromTimestamp,
    maxBlockTimestamp: toTimestamp,
  }
);
```

### **🛑 Level 5: Safety Stop**
```typescript
// 🚨 Prevent infinite loops if too many events
if (allEvents.length >= 1000) {
  logger.warn(`Too many events, stopping pagination`);
  break;
}
```

## 🎯 **Real Example: How It Works**

Let's say you're at block **1000**:

```
1. ⏰ Timer fires every 3 seconds
2. 📊 Current block: 1150, last processed: 1000
3. 🔒 Safe block: 1150 - 1 = 1149 (testnet)
4. 📦 Window: Process blocks 1000 → 1100 (BLOCK_WINDOW = 100)
5. 📅 Convert: blocks 1000-1100 → timestamps
6. 📡 API call: "Give me up to 200 events in this time range"
7. 🔄 If 200 events returned → pagination (next 200)
8. 🛑 If total reaches 1000 → safety stop
9. 📝 Update database: lastProcessedBlock = 1100
```

## 🤔 **Why This Multi-Level Design?**

| **Level** | **Purpose** | **Prevents** |
|-----------|-------------|--------------|
| Polling Schedule | Regular checking | Missing events |
| Block Window | Manageable chunks | Memory overload |
| Safety Buffer | Wait for finality | Processing unconfirmed blocks |
| API Limit | TRON restriction | API timeouts |
| Safety Stop | Prevent runaway | Infinite loops with busy contracts |

**So the listener checks for events based on:**
1. **Time schedule** (every 3 seconds)
2. **Block progress** (100 blocks at a time)  
3. **Timestamp ranges** (converted from blocks for TRON API)
4. **Paginated results** (200 events per API call)

Does this clarify the different "limits" and how they work together? 🎯