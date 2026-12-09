import type { Achievement, AppState, Photo, Project, Task } from "./model";

export type DayflowDataCommand =
  | { type: "validate" }
  | { type: "maintenance.createBackup"; version?: string }
  | { type: "maintenance.listBackups"; version?: string }
  | { type: "maintenance.restoreBackup"; name: string; version?: string }
  | { type: "task.create"; input: Partial<Task> & Pick<Task, "title">; version?: string }
  | { type: "task.update"; id: string; input: Partial<Task>; version?: string }
  | { type: "task.delete"; id: string; version?: string }
  | { type: "task.action"; id: string; action: "complete" | "overcomplete" | "skip" | "reopen"; occurrenceDate?: string; completionNote?: string; version?: string }
  | { type: "task.batch"; ids: string[]; action: "complete" | "overcomplete" | "archive" | "project" | "tags"; value?: unknown; occurrenceDate?: string; version?: string }
  | { type: "project.create"; input: Partial<Project> & Pick<Project, "name">; version?: string }
  | { type: "project.update"; id: string; input: Partial<Project>; version?: string }
  | { type: "project.delete"; id: string; version?: string }
  | { type: "achievement.create"; input: Partial<Achievement> & Pick<Achievement, "name" | "condition" | "experience">; version?: string }
  | { type: "achievement.update"; id: string; input: Partial<Achievement>; version?: string }
  | { type: "achievement.delete"; id: string; version?: string }
  | { type: "achievement.status"; id: string; status: "achieved" | "locked"; version?: string }
  | { type: "achievement.saveAsset"; dataUrl: string; kind: "icon" | "image" }
  | { type: "photo.inspect"; dataUrl: string }
  | { type: "photo.import"; dataUrl: string; input: Pick<Photo, "name" | "category" | "capturedAt" | "location"> & Partial<Pick<Photo, "latitude" | "longitude">> & { captureThought?: string }; version?: string }
  | { type: "photo.update"; id: string; input: Partial<Pick<Photo, "name" | "category" | "capturedAt" | "location" | "latitude" | "longitude">>; version?: string }
  | { type: "photo.addReflection"; photoId: string; content: string; reflectedAt?: string; version?: string }
  | { type: "photo.updateReflection"; reflectionId: string; content: string; version?: string }
  | { type: "photo.updateCaptureThought"; photoId: string; content: string; version?: string }
  | { type: "photo.delete"; id: string; version?: string }
  | { type: "photo.batchDelete"; ids: string[]; version?: string }
  | { type: "photo.batchScan"; directory: string; category: string; version?: string }
  | { type: "photo.batchProcessNext"; jobId: string; version?: string }
  | { type: "photo.batchPause"; jobId: string; version?: string }
  | { type: "photo.batchResume"; jobId: string; version?: string }
  | { type: "photo.batchCancel"; jobId: string; version?: string }
  | { type: "photo.batchDismiss"; jobId: string; version?: string }
  | { type: "settings.themeColor"; color: string; version?: string }
  | { type: "settings.closeBehavior"; behavior: "ask" | "tray" | "quit"; version?: string }
  | { type: "settings.showLaunchCover"; enabled: boolean; version?: string }
  | { type: "settings.passwordPromptMode"; mode: "app_start" | "tray_restore"; version?: string }
  | { type: "settings.coverBackground"; dataUrl?: string | null; mode: "image" | "wallpaper_engine"; version?: string };

export type DayflowDataResult = { result: unknown; state: AppState };

/** Stable business-data boundary shared by Electron IPC today and a future HTTP client. */
export type DayflowDataTransport = {
  readState: () => Promise<AppState>;
  execute: (command: DayflowDataCommand) => Promise<DayflowDataResult>;
  onState: (listener: (state: AppState) => void) => () => void;
};

export type DayflowBackupSummary = {
  name: string;
  createdAt: string;
  version: string | null;
  valid: boolean;
  reason?: string;
};

export type DayflowCloudConnection = "unconfigured" | "connecting" | "connected" | "reconnecting" | "auth_failed" | "fallback" | "local";

export type DayflowCloudStatus = {
  configured: boolean;
  mode: "local" | "remote";
  connection: DayflowCloudConnection;
  endpoint: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  nextRetryAt: string | null;
  serverVersion: string | null;
  tokenStored: boolean;
};

export type DayflowCloudTestInput = { endpoint: string; token: string };

export type DayflowCloudTestResult = { serverVersion: string | null; latencyMs: number; stateVersion: string };

export const defaultCloudEndpoint = "https://data.yuebai.cafe/dayflow-api";
export const legacyCloudEndpoint = "https://data.yuebai.cafe:8443/dayflow-api";

export type WallpaperFileSource =
  | { available: true; kind: "video" | "image"; url: string }
  | { available: false; reason: string };

export type DayflowLockStatus = { enabled: boolean; locked: boolean };

export type DayflowDiagnostics = {
  appVersion: string;
  electronVersion: string;
  chromiumVersion: string;
  platform: string;
  architecture: string;
  packaged: boolean;
  dataDir: string;
  logsDir: string;
  backupsDir: string;
  backendMode: "local" | "remote";
  storageEngine: "yaml" | "sqlite";
  storageSource: "default" | "marker" | "environment" | "remote";
  databasePath: string;
  directWallpaperPlayback: boolean;
  appLockEnabled: boolean;
  wallpaper: { available: boolean; sourceType: string; reason?: string };
  cloud?: { endpoint: string | null; connection: DayflowCloudConnection; lastError: string | null };
};

export type DayflowDirectoryKind = "data" | "logs" | "backups" | "diagnostics";

declare global {
  interface Window {
    __DAYFLOW_MOBILE__?: boolean;
    __dayflowMediaUrl?: (kind: string, filename: string, thumbnail: boolean) => Promise<string>;
    __dayflowSetStatusBar?: (dark: boolean) => void;
  }
}

export type DayflowDesktopBridge = DayflowDataTransport & {
  environment: () => Promise<{ maximized: boolean; fullscreen: boolean; firstRun: boolean; lock: DayflowLockStatus; backendMode: "local" | "remote"; platform?: "desktop" | "mobile" } | null>;
  wallpaperSource: () => Promise<WallpaperFileSource | null>;
  wallpaperPlaybackStatus: (status: "ready" | "error") => void;
  lockStatus: () => Promise<DayflowLockStatus>;
  unlock: (password: string) => Promise<DayflowLockStatus>;
  setLockPassword: (input: { currentPassword?: string; newPassword: string | null }) => Promise<DayflowLockStatus>;
  cloudStatus: () => Promise<DayflowCloudStatus>;
  cloudTest: (input: DayflowCloudTestInput) => Promise<DayflowCloudTestResult>;
  cloudConfigure: (input: DayflowCloudTestInput) => Promise<DayflowCloudStatus>;
  cloudDisconnect: () => Promise<DayflowCloudStatus>;
  cloudSwitchToLocal: () => Promise<DayflowCloudStatus>;
  cloudRetry: () => Promise<DayflowCloudStatus>;
  onCloudStatus: (listener: (status: DayflowCloudStatus) => void) => () => void;
  onCloseRequested: (listener: () => void) => () => void;
  onShowCover: (listener: (status: DayflowLockStatus) => void) => () => void;
  respondToClose: (input: { action: "tray" | "quit" | "cancel"; remember: boolean }) => Promise<boolean>;
  recoveryAction: (action: "restart" | "logs" | "data" | "quit") => Promise<boolean>;
  diagnostics: () => Promise<DayflowDiagnostics>;
  openDirectory: (kind: DayflowDirectoryKind) => Promise<boolean>;
  selectPhotoDirectory: () => Promise<string | null>;
  exportDiagnostics: () => Promise<{ path: string }>;
  completeFirstRun: () => Promise<boolean>;
};
