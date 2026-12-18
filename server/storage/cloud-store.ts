import type { MemoryItem } from "../../shared/contracts.js";
import type {
  ConsolidationCandidatesResult,
  MemoryStorageProvider,
  StorageHealthSnapshot,
  StorageWriteResult,
} from "./types.js";

/**
 * Reserved Pro Cloud storage adapter slot for v1.0 open-source build.
 * Never performs outbound network calls when cloud sync is unconfigured.
 */
export class CloudMemoryStorageProvider implements MemoryStorageProvider {
  readonly mode = "cloud" as const;
  readonly label = "cloud-reserved";
  private readonly cloudEndpoint: string;

  constructor(cloudEndpoint = "") {
    this.cloudEndpoint = cloudEndpoint.trim();
  }

  async getHealth(): Promise<StorageHealthSnapshot> {
    return {
      ok: false,
      storageMode: "cloud",
      version: null,
      status: "cloud-not-configured",
      totalMemories: null,
      databaseSizeMb: null,
      consolidationRunning: null,
      nextWeekly: null,
      endpoint: this.cloudEndpoint || null,
      credentialSource: "cloud-reserved",
      latencyMs: 0,
      error:
        "Cloud Sync (Pro) is not configured in this open-source v1.0 build. Switch Storage Mode to 'local' or 'self-hosted'.",
    };
  }

  async searchSemantic(): Promise<MemoryItem[]> {
    return [];
  }

  async searchByTags(): Promise<MemoryItem[]> {
    return [];
  }

  async listMemoriesPage(): Promise<{ items: MemoryItem[]; total: number; hasMore: boolean }> {
    return { items: [], total: 0, hasMore: false };
  }

  async listRecentMemories(): Promise<MemoryItem[]> {
    return [];
  }

  async getMemoryByHash(): Promise<MemoryItem | null> {
    return null;
  }

  async storeMemory(): Promise<StorageWriteResult> {
    return {
      ok: false,
      contentHash: null,
      message: "Cloud Sync (Pro) is not configured. Use Local or Self-Hosted storage mode.",
    };
  }

  async updateMemory(): Promise<StorageWriteResult> {
    return {
      ok: false,
      contentHash: null,
      message: "Cloud Sync (Pro) is not configured. Use Local or Self-Hosted storage mode.",
    };
  }

  async archiveMemory(): Promise<{ ok: boolean; message: string }> {
    return {
      ok: false,
      message: "Cloud Sync (Pro) is not configured.",
    };
  }

  async listConsolidationCandidates(): Promise<ConsolidationCandidatesResult> {
    return {
      items: [],
      total: 0,
      batch: 1,
      totalBatches: 1,
      scanned: 0,
      protectedSkipped: 0,
    };
  }
}
