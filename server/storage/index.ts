import type { MemoryStudioSettingsValues } from "../../shared/contracts.js";
import { resolveMemoryCredentials } from "../credentials.js";
import { resolvePluginDataDir } from "../usage-probe.js";
import { CloudMemoryStorageProvider } from "./cloud-store.js";
import { LocalMemoryStorageProvider } from "./local-store.js";
import { SelfHostedMemoryStorageProvider } from "./self-hosted-store.js";
import type { MemoryStorageProvider } from "./types.js";

export * from "./types.js";
export { CloudMemoryStorageProvider } from "./cloud-store.js";
export { LocalMemoryStorageProvider } from "./local-store.js";
export { SelfHostedMemoryStorageProvider } from "./self-hosted-store.js";

const localProviderCache = new Map<string, LocalMemoryStorageProvider>();

export function getOrCreateLocalStorageProvider(options?: {
  dataDir?: string;
  preferJsonFallback?: boolean;
}): LocalMemoryStorageProvider {
  const dataDir = options?.dataDir || resolvePluginDataDir();
  const key = `${dataDir}::${options?.preferJsonFallback ? "json" : "auto"}`;
  let provider = localProviderCache.get(key);
  if (!provider) {
    provider = new LocalMemoryStorageProvider({
      dataDir,
      preferJsonFallback: options?.preferJsonFallback,
    });
    localProviderCache.set(key, provider);
  }
  return provider;
}

export function closeLocalStorageProviders(): void {
  for (const provider of localProviderCache.values()) {
    provider.close();
  }
  localProviderCache.clear();
}

export async function resolveStorageProvider(
  settings: MemoryStudioSettingsValues,
  options?: { dataDir?: string },
): Promise<MemoryStorageProvider> {
  if (settings.storageMode === "self-hosted") {
    const creds = await resolveMemoryCredentials({
      endpointOverride: settings.selfHostedEndpoint,
      allowToolCredentialProbe: settings.allowToolCredentialProbe,
    });
    return new SelfHostedMemoryStorageProvider(
      creds,
      Math.max(settings.injectTimeoutMs, 4000),
    );
  }
  if (settings.storageMode === "cloud") {
    return new CloudMemoryStorageProvider(settings.cloudEndpoint);
  }
  return getOrCreateLocalStorageProvider({ dataDir: options?.dataDir });
}
