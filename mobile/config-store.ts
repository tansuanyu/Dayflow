import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import { defaultCloudEndpoint, legacyCloudEndpoint } from "@/shared/ipc";

const endpointKey = "dayflow.endpoint";
const tokenKey = "dayflow.token";

export type MobileConfig = { endpoint: string | null; token: string | null };

function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

export async function readMobileConfig(): Promise<MobileConfig> {
  if (isNative()) {
    const storedEndpoint = (await Preferences.get({ key: endpointKey })).value;
    const endpoint = storedEndpoint === legacyCloudEndpoint ? defaultCloudEndpoint : storedEndpoint;
    let token: string | null = null;
    try {
      token = (await SecureStoragePlugin.get({ key: tokenKey })).value;
    } catch {
      token = null;
    }
    if (storedEndpoint === legacyCloudEndpoint) {
      await Preferences.set({ key: endpointKey, value: defaultCloudEndpoint });
    }
    return { endpoint: endpoint || null, token: token || null };
  }
  console.warn("Dayflow mobile preview: falling back to localStorage for cloud credentials");
  const storedEndpoint = localStorage.getItem(endpointKey);
  if (storedEndpoint === legacyCloudEndpoint) {
    localStorage.setItem(endpointKey, defaultCloudEndpoint);
    return { endpoint: defaultCloudEndpoint, token: localStorage.getItem(tokenKey) };
  }
  return { endpoint: storedEndpoint, token: localStorage.getItem(tokenKey) };
}

export async function saveMobileConfig(endpoint: string, token: string): Promise<void> {
  if (isNative()) {
    await Preferences.set({ key: endpointKey, value: endpoint });
    await SecureStoragePlugin.set({ key: tokenKey, value: token });
    return;
  }
  localStorage.setItem(endpointKey, endpoint);
  localStorage.setItem(tokenKey, token);
}

export async function clearMobileConfig(): Promise<void> {
  if (isNative()) {
    await Preferences.remove({ key: endpointKey });
    try {
      await SecureStoragePlugin.remove({ key: tokenKey });
    } catch {
      // The key may not exist yet.
    }
    return;
  }
  localStorage.removeItem(endpointKey);
  localStorage.removeItem(tokenKey);
}
