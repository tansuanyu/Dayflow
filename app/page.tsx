"use client";
/* eslint-disable @next/next/no-img-element -- achievement images are local user uploads served by Electron's private asset protocol */

import { CSSProperties, FormEvent, memo, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { addDays, Achievement, AchievementSort, achievementLevelForExperience, achievementRarityForExperience, AppState, completedTasksForDate, compareAchievements, completionNoteFor, daysBetween, defaultMissedPolicyFor, isCompletedOutcome, missedPolicyFor, NO_PROJECT_FILTER, occurrenceOutcome, occursOn, Project, Photo, PhotoImportJob, PhotoReflection, projectProgressFor, Recurrence, RecurrenceBacklog, recurrenceBacklogItemsFor, recurrenceProgressFor, sortTasksByDueAndPriority, Task, taskAppearsOn, taskCompletionKind, taskIsOverdue, taskMatchesProjectFilter, taskPriorityRank, todayInTimezone } from "@/shared/model";
import { calendarDayInfo, calendarRecurringProgress, officialDayFor } from "@/shared/calendar";
import type { DayflowBackupSummary, DayflowCloudStatus, DayflowDataCommand, DayflowDesktopBridge, DayflowDiagnostics, DayflowDirectoryKind, DayflowLockStatus, WallpaperFileSource } from "@/shared/ipc";
import { photosByCapturedAt, type PhotoSortDirection } from "@/shared/photo-sort";
import { resolveDayflowDataTransport } from "./data-transport";
import { PhotoMap } from "./photo-map";
import { CloudSyncSettings } from "./cloud-settings";
import { useAssetUrl } from "./use-asset-url";

type View = "today" | "tasks" | "calendar" | "cycles" | "photos" | "achievements" | "projects" | "settings";
type TaskAction = "complete" | "overcomplete" | "skip" | "reopen";
type CompletionAction = Extract<TaskAction, "complete" | "overcomplete">;
type TaskDraft = Pick<Task, "title" | "description" | "projectId" | "tags" | "priority" | "scheduledDate" | "dueDate" | "recurrence">;
type AchievementDraft = Pick<Achievement, "name" | "condition" | "description" | "experience" | "icon" | "imagePath" | "status" | "achievedAt"> & { iconUpload?: string | null; imageUpload?: string | null };
type PhotoDraft = Pick<Photo, "name" | "category" | "capturedAt" | "location" | "latitude" | "longitude"> & { dataUrl: string; captureThought: string };
type PhotoBatchStartResult = { id: string; total: number };
type CoverBackgroundMode = AppState["settings"]["coverBackgroundMode"];
declare global {
  interface Window {
    dayflowDesktop?: DayflowDesktopBridge;
  }
}

const nav: { id: View; label: string; icon: string }[] = [
  { id: "today", label: "今日", icon: "⌁" },
  { id: "tasks", label: "全部任务", icon: "☷" },
  { id: "calendar", label: "日历", icon: "▦" },
  { id: "projects", label: "项目", icon: "◇" },
  { id: "cycles", label: "周期统计", icon: "◎" },
  { id: "photos", label: "图片", icon: "▧" },
  { id: "achievements", label: "成就", icon: "☆" },
  { id: "settings", label: "设置", icon: "⚙" },
];
const themeColorPresets = ["#167d72", "#2563eb", "#7c3aed", "#d97706", "#dc5a54", "#db2777", "#4f6b5f", "#334155"];
const priorityLabel = { low: "低", medium: "中", high: "高", urgent: "紧急" };
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const achievementPresetIcons = ["🏆", "⭐", "🔥", "🎯", "💪", "📚", "🌍", "💡", "❤️", "🎨", "🚀", "🌱"];
const emptyState: AppState = {
  tasks: [],
  projects: [],
  history: [],
  achievements: [],
  photos: [],
  photoReflections: [],
  photoImportJobs: [],
  settings: {
    schemaVersion: 1,
    timezone: "Asia/Shanghai",
    weekStartsOn: "monday",
    backupLimit: 20,
    themeColor: "#167d72",
    closeBehavior: "ask",
    showLaunchCover: true,
    passwordPromptMode: "app_start",
    coverBackgroundPath: null,
    coverBackgroundMode: "image",
  },
  version: "",
  validationErrors: [],
};

function cn(...values: (string | false | null | undefined)[]) {
  return values.filter(Boolean).join(" ");
}
function themeVariables(color: string) {
  return {
    "--primary": color,
    "--primary-dark": `color-mix(in srgb, ${color} 78%, #081d1a)`,
    "--primary-soft": `color-mix(in srgb, ${color} 11%, white)`,
    "--theme-deep": `color-mix(in srgb, ${color} 45%, #081d1a)`,
    "--theme-deeper": `color-mix(in srgb, ${color} 22%, #071613)`,
    "--theme-light": `color-mix(in srgb, ${color} 58%, white)`,
    "--canvas": `color-mix(in srgb, ${color} 3%, #f5f7f5)`,
  };
}
function dateLabel(date: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}
function achievementTimeLabel(value: string | null): string {
  if (!value) return "尚未达成";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}
function toLocalDateTimeInput(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function defaultDraft(today: string, scheduled = false): TaskDraft {
  return {
    title: "",
    description: "",
    projectId: null,
    tags: [],
    priority: "medium",
    scheduledDate: scheduled ? today : null,
    dueDate: null,
    recurrence: null,
  };
}

function achievementAssetUrl(assetPath: string, thumbnail = false): string {
  if (assetPath.startsWith("uploads/photos/")) return photoAssetUrl(assetPath, thumbnail);
  return `dayflow-asset://achievement/${encodeURIComponent(assetPath.split("/").at(-1) || "")}${thumbnail ? "?preview=crop-v4" : ""}`;
}

function photoAssetUrl(assetPath: string, thumbnail = false): string {
  return `dayflow-asset://photo/${encodeURIComponent(assetPath.split("/").at(-1) || "")}${thumbnail ? "?preview=grid-v2" : ""}`;
}
const SHANGHAI_TIME_ZONE = "Asia/Shanghai";
const SHANGHAI_OFFSET_MINUTES = 8 * 60;
function toShanghaiDateTimeInput(value: string | null): string {
  if (!value) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SHANGHAI_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}
function shanghaiDateTimeInputToIso(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) throw new Error("日期时间格式无效");
  const utcWallTime = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
  return new Date(utcWallTime - SHANGHAI_OFFSET_MINUTES * 60_000).toISOString();
}

function coverAssetUrl(assetPath: string): string {
  return `dayflow-asset://cover/${encodeURIComponent(assetPath.split("/").at(-1) || "")}`;
}

const loadedPreviewUrls = new Set<string>();

const PreviewImage = memo(function PreviewImage({ src, alt, className = "", eager = false }: { src: string; alt: string; className?: string; eager?: boolean }) {
  const [loadedSrc, setLoadedSrc] = useState(() => loadedPreviewUrls.has(src) ? src : "");
  const loaded = loadedSrc === src || loadedPreviewUrls.has(src);
  return (
    <img
      src={src}
      alt={alt}
      className={cn("asset-preview", loaded && "is-loaded", className)}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onLoad={() => {
        loadedPreviewUrls.add(src);
        setLoadedSrc(src);
      }}
    />
  );
});

const AssetImage = memo(function AssetImage({ src, alt, className = "", eager = false }: { src: string | null; alt: string; className?: string; eager?: boolean }) {
  const resolved = useAssetUrl(src);
  if (!resolved) return <span className={cn("asset-preview", className)} aria-hidden="true" />;
  return <PreviewImage src={resolved} alt={alt} className={className} eager={eager} />;
});

function useGridColumns(elementRef: { current: HTMLElement | null }, minimumColumnWidth: number, gap: number) {
  const [measurement, setMeasurement] = useState({ columns: 1, width: 0 });
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    const update = () => {
      const width = element.clientWidth;
      const columns = Math.max(1, Math.floor((width + gap) / (minimumColumnWidth + gap)));
      setMeasurement((current) => current.columns === columns && current.width === width ? current : { columns, width });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [elementRef, gap, minimumColumnWidth]);
  return measurement;
}

function WindowedGrid<T>({ items, className, minimumColumnWidth, gap, rowHeight, resetKey, getKey, renderItem }: { items: T[]; className: string; minimumColumnWidth: number; gap: number; rowHeight: number; resetKey?: string; getKey: (item: T) => string; renderItem: (item: T) => ReactNode }) {
  const containerRef = useRef<HTMLElement | null>(null);
  const { columns } = useGridColumns(containerRef, minimumColumnWidth, gap);
  const [scrollMargin, setScrollMargin] = useState(0);
  const rowCount = Math.ceil(items.length / columns);
  // The desktop shell scrolls inside `.main` so its scrollbar starts below the native title bar.
  // Listen to that real scroll element instead of `window`, otherwise rows never refresh while scrolling.
  // The virtualizer deliberately owns mutable scroll measurements outside React's memoization model.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => containerRef.current?.closest<HTMLElement>(".main") ?? null,
    estimateSize: () => rowHeight + gap,
    overscan: 4,
    scrollMargin,
  });
  const previousResetKey = useRef(resetKey);
  useEffect(() => {
    const container = containerRef.current;
    const scrollElement = container?.closest<HTMLElement>(".main");
    if (!container || !scrollElement) return;
    const measure = () => {
      const nextMargin = container.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top + scrollElement.scrollTop;
      setScrollMargin((current) => current === nextMargin ? current : nextMargin);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    if (container.parentElement) observer.observe(container.parentElement);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [columns, items.length, resetKey]);
  useEffect(() => virtualizer.measure(), [columns, rowHeight, virtualizer]);
  useEffect(() => {
    if (previousResetKey.current !== resetKey) {
      previousResetKey.current = resetKey;
      virtualizer.scrollToIndex(0, { align: "start" });
    }
  }, [resetKey, virtualizer]);
  return (
    <section ref={containerRef} className={cn(className, "virtual-grid-canvas")} style={{ height: Math.max(0, virtualizer.getTotalSize() - gap) }}>
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const start = virtualRow.index * columns;
        const rowItems = items.slice(start, start + columns);
        return (
          <div
            className="virtual-grid-row"
            key={virtualRow.key}
            style={{ height: rowHeight, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap, transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
          >
            {rowItems.map((item) => <div className="virtual-grid-cell" key={getKey(item)}>{renderItem(item)}</div>)}
          </div>
        );
      })}
    </section>
  );
}

function viewFromHash(): View {
  if (typeof window === "undefined") return "today";
  const value = window.location.hash.slice(1);
  return nav.some((item) => item.id === value) ? (value as View) : "today";
}

export default function Home() {
  const [state, setState] = useState<AppState>(emptyState);
  const [view, setView] = useState<View>("today");
  const [loading, setLoading] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const [toast, setToast] = useState("");
  const [editor, setEditor] = useState<{
    task?: Task;
    presetToday?: boolean;
  } | null>(null);
  const [taskViewer, setTaskViewer] = useState<{ id: string; date: string } | null>(null);
  const [completion, setCompletion] = useState<{
    task: Task;
    date: string;
  } | null>(null);
  const [projectEditor, setProjectEditor] = useState<Project | "new" | null>(null);
  const [achievementEditor, setAchievementEditor] = useState<Achievement | "new" | null>(null);
  const [achievementViewer, setAchievementViewer] = useState<Achievement | null>(null);
  const [photoEditor, setPhotoEditor] = useState(false);
  const [photoViewer, setPhotoViewer] = useState<Photo | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [taskProjectFilter, setTaskProjectFilter] = useState("");
  const [coverVisible, setCoverVisible] = useState(false);
  const [coverClosing, setCoverClosing] = useState(false);
  const [desktopWindow, setDesktopWindow] = useState(false);
  const [mobileClient, setMobileClient] = useState(false);
  const [showFirstRun, setShowFirstRun] = useState(false);
  const [lockStatus, setLockStatus] = useState<DayflowLockStatus>({
    enabled: false,
    locked: false,
  });
  const [cloudStatus, setCloudStatus] = useState<DayflowCloudStatus | null>(null);
  const [backendMode, setBackendMode] = useState<"local" | "remote">("local");
  const [unlockVisible, setUnlockVisible] = useState(false);
  const [themePickerVisible, setThemePickerVisible] = useState(false);
  const [closeDialogVisible, setCloseDialogVisible] = useState(false);
  const latestLoad = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const latestState = useRef<AppState>(emptyState);
  const initialCoverResolved = useRef(false);
  const batchProcessing = useRef<Promise<void> | null>(null);
  const cancellingPhotoJobs = useRef(new Set<string>());

  const navigate = (next: View) => {
    setView(next);
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${next}`);
  };

  const today = todayInTimezone(state.settings.timezone);
  const remoteMode = backendMode === "remote" || cloudStatus?.mode === "remote" || mobileClient;
  const applyState = useCallback((nextState: AppState) => {
    latestState.current = nextState;
    setState(nextState);
    if (!initialCoverResolved.current) {
      initialCoverResolved.current = true;
      setCoverVisible(nextState.settings.showLaunchCover && !window.__DAYFLOW_MOBILE__);
    }
    const taskIds = new Set(nextState.tasks.map((task) => task.id));
    setSelected((current) => {
      const next = new Set([...current].filter((id) => taskIds.has(id)));
      return next.size === current.size ? current : next;
    });
    setConnectionError("");
  }, []);

  const load = useCallback(async () => {
    const requestId = ++latestLoad.current;
    try {
      const transport = resolveDayflowDataTransport();
      if (!transport) throw new Error("请通过 Dayflow 独立窗口启动应用");
      const nextState = await transport.readState();
      if (requestId !== latestLoad.current) return;
      applyState(nextState);
    } catch (error) {
      if (requestId !== latestLoad.current) return;
      setConnectionError(error instanceof Error ? error.message : "无法读取本地任务数据");
    } finally {
      if (requestId === latestLoad.current) setLoading(false);
    }
  }, [applyState]);

  useEffect(() => {
    const initialLoad = setTimeout(() => void load(), 0);
    const restoreView = setTimeout(() => setView(viewFromHash()), 0);
    const syncView = () => setView(viewFromHash());
    window.addEventListener("hashchange", syncView);
    const unsubscribe = resolveDayflowDataTransport()?.onState((nextState) => {
      latestLoad.current += 1;
      applyState(nextState);
      setLoading(false);
    });
    return () => {
      clearTimeout(initialLoad);
      clearTimeout(restoreView);
      window.removeEventListener("hashchange", syncView);
      unsubscribe?.();
    };
  }, [applyState, load]);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dayflow-cover-open", coverVisible);
    document.body.classList.toggle("dayflow-cover-open", coverVisible);
    return () => {
      document.documentElement.classList.remove("dayflow-cover-open");
      document.body.classList.remove("dayflow-cover-open");
    };
  }, [coverVisible]);

  useEffect(() => {
    const variables = themeVariables(state.settings.themeColor);
    for (const [name, value] of Object.entries(variables)) document.documentElement.style.setProperty(name, value);
    return () => {
      for (const name of Object.keys(variables)) document.documentElement.style.removeProperty(name);
    };
  }, [state.settings.themeColor]);

  useEffect(() => {
    const bridge = window.dayflowDesktop;
    if (!bridge) return;
    const unsubscribeClose = bridge.onCloseRequested(() => setCloseDialogVisible(true));
    const unsubscribeShowCover = bridge.onShowCover((status) => {
      setLockStatus(status);
      setCoverClosing(false);
      setCoverVisible(true);
    });
    const unsubscribeCloud = bridge.onCloudStatus((status) => {
      setCloudStatus(status);
      setBackendMode(status.mode);
    });
    void bridge
      .cloudStatus()
      .then((status) => {
        setCloudStatus(status);
        setBackendMode(status.mode);
      })
      .catch(() => undefined);
    void bridge
      .environment()
      .then((environment) => {
        if (!environment) {
          setDesktopWindow(true);
          return;
        }
        const mobile = environment.platform === "mobile";
        setMobileClient(mobile);
        setDesktopWindow(!mobile);
        setShowFirstRun(environment.firstRun);
        setLockStatus(environment.lock);
        setBackendMode(environment.backendMode || "local");
      })
      .catch(() => setDesktopWindow(true));
    return () => {
      unsubscribeClose();
      unsubscribeShowCover();
      unsubscribeCloud();
    };
  }, []);

  const executeData = async (command: DayflowDataCommand) => {
    const transport = resolveDayflowDataTransport();
    if (!transport) throw new Error("请通过 Dayflow 独立窗口启动应用");
    const versioned = command.type === "validate" || command.type === "achievement.saveAsset" ? command : ({ ...command, version: latestState.current.version } as DayflowDataCommand);
    try {
      const response = await transport.execute(versioned);
      applyState(response.state);
      return response.result;
    } catch (error) {
      if ((error as Error & { code?: string }).code === "CONFLICT") await load();
      throw error;
    }
  };

  function showToast(message: string, duration: number) {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = window.setTimeout(() => {
      setToast("");
      toastTimer.current = null;
    }, duration);
  }

  useEffect(() => {
    if (remoteMode) return;
    const job = state.photoImportJobs.find((item) => item.status === "active" && item.pending > 0 && !cancellingPhotoJobs.current.has(item.id));
    if (!job) return;
    const timer = window.setTimeout(() => {
      if (batchProcessing.current || cancellingPhotoJobs.current.has(job.id)) return;
      const operation = executeData({ type: "photo.batchProcessNext", jobId: job.id })
        .then(() => undefined)
        .catch((error) => {
          showToast(error instanceof Error ? error.message : "批量导入中断", 3600);
        })
        .finally(() => {
          if (batchProcessing.current === operation) batchProcessing.current = null;
          void load();
        });
      batchProcessing.current = operation;
    }, 80);
    return () => window.clearTimeout(timer);
    // Duplicate state broadcasts may replace this timer; processing is marked busy only after it actually starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.photoImportJobs, state.version, remoteMode]);

  const act = async (fn: () => Promise<unknown>, success: string) => {
    try {
      await fn();
      showToast(success, 2600);
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "操作失败", 3600);
      return false;
    }
  };

  const performTaskAction = (task: Task, action: TaskAction, date: string, completionNote?: string) =>
    act(
      () =>
        executeData({
          type: "task.action",
          id: task.id,
          action,
          occurrenceDate: task.recurrence ? date : undefined,
          completionNote,
        }),
      action === "overcomplete" ? "任务已超量完成" : action === "complete" ? "任务已完成" : action === "skip" ? "本次已跳过" : "任务已恢复",
    );
  const taskAction = (task: Task, action: TaskAction, date = today) => {
    if (action === "complete" || action === "overcomplete") {
      setCompletion({ task, date });
      return;
    }
    void performTaskAction(task, action, date);
  };
  const openEditor = (task: Task) => {
    setTaskViewer(null);
    setEditor({ task });
  };
  const viewedTask = taskViewer ? state.tasks.find((task) => task.id === taskViewer.id) || null : null;

  const uploadAchievementAsset = async (dataUrl: string, kind: "icon" | "image") =>
    executeData({ type: "achievement.saveAsset", dataUrl, kind }) as Promise<{
      path: string;
    }>;
  const saveAchievement = async (value: AchievementDraft) => {
    let icon = value.icon;
    let imagePath = value.imagePath;
    if (value.iconUpload)
      icon = {
        type: "upload",
        value: (await uploadAchievementAsset(value.iconUpload, "icon")).path,
      };
    if (value.imageUpload) imagePath = (await uploadAchievementAsset(value.imageUpload, "image")).path;
    const payload = {
      name: value.name,
      condition: value.condition,
      description: value.description,
      experience: value.experience,
      icon,
      imagePath,
      status: value.status,
      achievedAt: value.achievedAt,
    };
    if (achievementEditor === "new") await executeData({ type: "achievement.create", input: payload });
    else
      await executeData({
        type: "achievement.update",
        id: achievementEditor!.id,
        input: payload,
      });
    setAchievementEditor(null);
  };
  const savePhoto = async (value: PhotoDraft) => {
    await executeData({
      type: "photo.import",
      dataUrl: value.dataUrl,
      input: {
        name: value.name,
        category: value.category,
        capturedAt: value.capturedAt,
        location: value.location,
        latitude: value.latitude,
        longitude: value.longitude,
        captureThought: value.captureThought,
      },
    });
    setPhotoEditor(false);
  };

  const activeTitle = nav.find((item) => item.id === view)?.label || "今日";
  const finishCloseCover = () => {
    if (coverClosing) return;
    setCoverClosing(true);
    window.setTimeout(() => {
      setCoverVisible(false);
      setCoverClosing(false);
    }, 540);
  };
  const closeCover = () => {
    if (lockStatus.locked) {
      setUnlockVisible(true);
      return;
    }
    finishCloseCover();
  };
  const openCover = () => {
    setCoverClosing(false);
    setCoverVisible(true);
  };
  const setCoverBackground = (dataUrl: string | null | undefined, mode: CoverBackgroundMode) =>
    act(
      () =>
        executeData({
          type: "settings.coverBackground",
          ...(dataUrl !== undefined ? { dataUrl } : {}),
          mode,
        }),
      mode === "wallpaper_engine" ? "已切换到壁纸源文件直读" : dataUrl ? "封面背景已更新" : "已恢复默认背景",
    );
  const setThemeColor = (color: string) => act(() => executeData({ type: "settings.themeColor", color }), "Dayflow 主题颜色已更新");
  const retryCloudConnection = () =>
    act(
      async () => {
        const status = await window.dayflowDesktop?.cloudRetry();
        if (status) {
          setCloudStatus(status);
          setBackendMode(status.mode);
        }
      },
      "云端已重新连接",
    );
  const switchToLocalData = () =>
    act(
      async () => {
        const status = await window.dayflowDesktop?.cloudSwitchToLocal();
        if (status) {
          setCloudStatus(status);
          setBackendMode(status.mode);
        }
      },
      "已切换到本地数据",
    );
  const themeStyle = themeVariables(state.settings.themeColor) as CSSProperties;
  return (
    <div className={cn("app-shell", desktopWindow && "desktop-window")} style={themeStyle}>
      {desktopWindow && <DesktopTitlebar />}
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">D</span>
          <div>
            <strong>Dayflow</strong>
            <small>本地日程</small>
          </div>
        </div>
        <nav aria-label="主导航">
          {nav.map((item) => (
            <button
              key={item.id}
              className={cn("nav-item", view === item.id && "active")}
              onClick={() => {
                if (item.id === "tasks") setTaskProjectFilter("");
                navigate(item.id);
              }}
            >
              <span>{item.icon}</span>
              {item.label}
            </button>
          ))}
        </nav>
        <button className="cover-entry" onClick={openCover}>
          <span>▱</span>
          <div>
            <strong>今日封面</strong>
            <small>遗留与当日日程</small>
          </div>
        </button>
        <div className="sidebar-foot">
          <span className={cn("status-dot", !connectionError && "online")} />
          {connectionError
            ? "等待数据服务"
            : remoteMode
              ? cloudStatus?.connection === "reconnecting" ? "云端重连中" : "云端已连接"
              : cloudStatus?.connection === "fallback" ? "本地数据 · 云端不可用" : "本地数据"}
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <p className="eyebrow">{view === "today" ? dateLabel(today) : "DAYFLOW WORKSPACE"}</p>
            <h1>{view === "today" ? greeting() : activeTitle}</h1>
          </div>
          <div className="top-actions">
            <button className="icon-button theme-trigger" aria-label="调整 Dayflow 主题颜色" title="调整主题颜色" onClick={() => setThemePickerVisible(true)}>
              <span className="theme-trigger-icon" aria-hidden="true" />
            </button>
            <button className="icon-button" aria-label="刷新" onClick={() => void load()}>
              ↻
            </button>
            <button className="primary" onClick={() => (view === "achievements" ? setAchievementEditor("new") : view === "photos" ? setPhotoEditor(true) : setEditor({ presetToday: view === "today" }))}>
              <span>＋</span> {view === "achievements" ? "新建成就" : view === "photos" ? "导入图片" : "新建任务"}
            </button>
          </div>
        </header>

        {connectionError && (
          <div className="notice error">
            <span>!</span>
            <div>
              <strong>数据连接异常</strong>
              <p>{connectionError}</p>
            </div>
            <button onClick={() => void load()}>重试</button>
          </div>
        )}
        {state.validationErrors.length > 0 && (
          <div className="notice warning">
            <span>!</span>
            <div>
              <strong>外部文件修改未通过校验</strong>
              {state.validationErrors.map((error) => (
                <p key={error}>{error}</p>
              ))}
            </div>
          </div>
        )}
        {cloudStatus?.connection === "fallback" && (
          <div className="notice warning">
            <span>☁</span>
            <div>
              <strong>云端不可用，当前使用本地数据</strong>
              <p>{cloudStatus.lastError || "云端与本地是两套独立数据，不会自动合并。"}</p>
            </div>
            <button onClick={() => navigate("settings")}>云端设置</button>
            <button onClick={() => void retryCloudConnection()}>重试</button>
          </div>
        )}
        {cloudStatus?.connection === "reconnecting" && (
          <div className="notice warning">
            <span>↻</span>
            <div>
              <strong>云端连接中断，正在重试</strong>
              <p>
                当前仍为云端数据，写入可能失败。
                {cloudStatus.nextRetryAt ? `下次重试：${new Date(cloudStatus.nextRetryAt).toLocaleTimeString("zh-CN")}` : ""}
              </p>
            </div>
            <button onClick={() => void retryCloudConnection()}>立即重试</button>
          </div>
        )}
        {cloudStatus?.connection === "auth_failed" && (
          <div className="notice error">
            <span>!</span>
            <div>
              <strong>云端认证失败</strong>
              <p>请更新访问令牌，或切换到本地数据继续使用。</p>
            </div>
            <button onClick={() => navigate("settings")}>云端设置</button>
            {!mobileClient && <button onClick={() => void switchToLocalData()}>切换到本地</button>}
          </div>
        )}

        {loading ? (
          <Loading />
        ) : (
          <>
            {view === "today" && (
              <TodayView
                state={state}
                today={today}
                onView={(task) => setTaskViewer({ id: task.id, date: today })}
                onEdit={openEditor}
                onAction={taskAction}
                onQuickAdd={(title) =>
                  act(
                    () =>
                      executeData({
                        type: "task.create",
                        input: { title, scheduledDate: today },
                      }),
                    "已加入今天",
                  )
                }
              />
            )}
            {view === "tasks" && (
              <TasksView
                key={taskProjectFilter || "all"}
                state={state}
                today={today}
                initialProject={taskProjectFilter}
                selected={selected}
                setSelected={setSelected}
                onView={(task) => setTaskViewer({ id: task.id, date: today })}
                onEdit={openEditor}
                onAction={taskAction}
                onBatch={(action) =>
                  act(
                    () =>
                      executeData({
                        type: "task.batch",
                        ids: [...selected],
                        action,
                        occurrenceDate: today,
                      }).then(() => setSelected(new Set())),
                    action === "overcomplete" ? "已批量超量完成" : action === "complete" ? "已批量完成" : "已批量归档",
                  )
                }
              />
            )}
            {view === "calendar" && <CalendarView state={state} today={today} onView={(task, date) => setTaskViewer({ id: task.id, date })} onEdit={openEditor} onAction={taskAction} />}
            {view === "cycles" && <CyclesView state={state} today={today} onEdit={(task) => setEditor({ task })} />}
            {view === "photos" && (
              <PhotosView
                photos={state.photos}
                reflections={state.photoReflections}
                jobs={state.photoImportJobs}
                remoteMode={remoteMode}
                allowMap={!mobileClient}
                allowBatch={!mobileClient}
                onOpen={setPhotoViewer}
                onImport={() => setPhotoEditor(true)}
                onSelectDirectory={async () => {
                  try {
                    return (await window.dayflowDesktop?.selectPhotoDirectory()) || null;
                  } catch (error) {
                    showToast(error instanceof Error ? error.message : "无法选择图片目录", 3600);
                    return null;
                  }
                }}
                onBatchStart={async (directory, category) => {
                  const result = (await executeData({
                    type: "photo.batchScan",
                    directory,
                    category,
                  })) as PhotoBatchStartResult;
                  showToast(`已发现 ${result.total} 张图片，开始导入`, 2600);
                  return result;
                }}
                onBatchStatus={(job, action) =>
                  act(
                    () =>
                      executeData({
                        type: action === "pause" ? "photo.batchPause" : "photo.batchResume",
                        jobId: job.id,
                      }),
                    action === "pause" ? "导入已暂停" : "导入已继续",
                  )
                }
                onBatchCancel={async (job) => {
                  cancellingPhotoJobs.current.add(job.id);
                  try {
                    await batchProcessing.current;
                    const result = (await executeData({ type: "photo.batchCancel", jobId: job.id })) as { imported: number; pending: number };
                    showToast(`导入任务已取消，清除 ${result.pending} 个待处理项${result.imported ? `，保留 ${result.imported} 张已导入图片` : ""}`, 3600);
                    return true;
                  } catch (error) {
                    showToast(error instanceof Error ? error.message : "取消导入失败", 3600);
                    return false;
                  } finally {
                    cancellingPhotoJobs.current.delete(job.id);
                  }
                }}
                onBatchDismiss={(job) =>
                  act(
                    () => executeData({ type: "photo.batchDismiss", jobId: job.id }),
                    "本次目录导入记录已确认",
                  )
                }
                onBatchDelete={(ids) =>
                  act(
                    () => executeData({ type: "photo.batchDelete", ids }),
                    `已删除 ${ids.length} 张图片`,
                  )
                }
              />
            )}
            {view === "achievements" && (
              <AchievementsView
                state={state}
                onCreate={() => setAchievementEditor("new")}
                onView={setAchievementViewer}
                onEdit={setAchievementEditor}
                onToggle={(achievement) =>
                  act(
                    () =>
                      executeData({
                        type: "achievement.status",
                        id: achievement.id,
                        status: achievement.status === "achieved" ? "locked" : "achieved",
                      }),
                    achievement.status === "achieved" ? "已撤销成就" : `成就达成，获得 ${achievement.experience} XP`,
                  )
                }
              />
            )}
            {view === "projects" && (
              <ProjectsView
                state={state}
                today={today}
                onEdit={setProjectEditor}
                onOpenTasks={(projectId) => {
                  setTaskProjectFilter(projectId);
                  navigate("tasks");
                }}
              />
            )}
            {view === "settings" && (
              <SettingsView
                state={state}
                mobile={mobileClient}
                cloudStatus={cloudStatus}
                onCloudStatusChange={(status) => {
                  setCloudStatus(status);
                  setBackendMode(status.mode);
                }}
                onOpenTheme={() => setThemePickerVisible(true)}
                onCloseBehavior={(behavior) => act(() => executeData({ type: "settings.closeBehavior", behavior }), "窗口关闭方式已更新")}
                onShowLaunchCover={(enabled) => act(() => executeData({ type: "settings.showLaunchCover", enabled }), enabled ? "启动时将进入封面" : "启动时将直接进入今日页面")}
                onPasswordPromptMode={(mode) => act(() => executeData({ type: "settings.passwordPromptMode", mode }), mode === "tray_restore" ? "从托盘打开时将重新确认密码" : "每次启动只确认一次密码")}
                onLockStatusChange={setLockStatus}
                onValidate={() => void act(() => executeData({ type: "validate" }), "数据校验通过")}
                onBackup={() =>
                  executeData({ type: "maintenance.createBackup" }) as Promise<{
                    directory: string;
                  }>
                }
                onRestore={(name) =>
                  executeData({
                    type: "maintenance.restoreBackup",
                    name,
                  }) as Promise<{
                    safetyBackup: { name: string };
                    version: string;
                  }>
                }
              />
            )}
          </>
        )}
      </main>

      <nav className="mobile-nav" aria-label="移动导航">
        {nav.map((item) => (
          <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => navigate(item.id)}>
            <span>{item.icon}</span>
            <small>{item.label === "全部任务" ? "任务" : item.label === "周期统计" ? "周期" : item.label}</small>
          </button>
        ))}
      </nav>
      {coverVisible && !loading && <LaunchCover state={state} today={today} closing={coverClosing} desktopWindow={desktopWindow} onClose={closeCover} onBackground={setCoverBackground} />}
      {unlockVisible && (
        <AppUnlockDialog
          onClose={() => setUnlockVisible(false)}
          onUnlocked={(status) => {
            setLockStatus(status);
            setUnlockVisible(false);
            finishCloseCover();
          }}
        />
      )}
      {themePickerVisible && (
        <ThemeColorDialog
          color={state.settings.themeColor}
          onClose={() => setThemePickerVisible(false)}
          onSelect={async (color) => {
            const saved = await setThemeColor(color);
            if (saved) setThemePickerVisible(false);
            return saved;
          }}
        />
      )}
      {closeDialogVisible && <CloseBehaviorDialog onDismiss={() => setCloseDialogVisible(false)} />}
      {viewedTask && taskViewer && (
        <TaskDetailsDialog
          task={viewedTask}
          state={state}
          date={taskViewer.date}
          onClose={() => setTaskViewer(null)}
          onEdit={() => openEditor(viewedTask)}
        />
      )}
      {editor && (
        <TaskEditor
          state={state}
          today={today}
          task={editor.task}
          presetToday={editor.presetToday}
          onClose={() => setEditor(null)}
          onSave={(draft) => act(() => executeData(editor.task ? { type: "task.update", id: editor.task.id, input: draft } : { type: "task.create", input: draft }).then(() => setEditor(null)), editor.task ? "任务已更新" : "任务已创建")}
          onDelete={
            editor.task
              ? () =>
                  act(
                    () =>
                      executeData({
                        type: "task.delete",
                        id: editor.task!.id,
                      }).then(() => setEditor(null)),
                    "任务已删除",
                  )
              : undefined
          }
          onArchive={
            editor.task
              ? () =>
                  act(
                    () =>
                      executeData({
                        type: "task.update",
                        id: editor.task!.id,
                        input: { status: "archived" },
                      }).then(() => setEditor(null)),
                    "任务已归档",
                  )
              : undefined
          }
        />
      )}
      {projectEditor && (
        <ProjectEditor
          project={projectEditor === "new" ? undefined : projectEditor}
          onClose={() => setProjectEditor(null)}
          onDelete={projectEditor !== "new" ? () => act(() => executeData({ type: "project.delete", id: projectEditor.id }), "项目已删除") : undefined}
          onSave={(value) =>
            act(
              () =>
                executeData(
                  projectEditor === "new"
                    ? { type: "project.create", input: value }
                    : {
                        type: "project.update",
                        id: projectEditor.id,
                        input: value,
                      },
                ).then(() => setProjectEditor(null)),
              projectEditor === "new" ? "项目已创建" : "项目已更新",
            )
          }
        />
      )}
      {achievementViewer && <AchievementDetails achievement={achievementViewer} onClose={() => setAchievementViewer(null)} />}
      {achievementEditor && (
        <AchievementEditor
          achievement={achievementEditor === "new" ? undefined : achievementEditor}
          photos={state.photos}
          onClose={() => setAchievementEditor(null)}
          onSave={(value) => act(() => saveAchievement(value), achievementEditor === "new" ? "成就已创建" : "成就已更新")}
          onDelete={
            achievementEditor === "new"
              ? undefined
              : () =>
                  act(
                    () =>
                      executeData({
                        type: "achievement.delete",
                        id: achievementEditor.id,
                      }).then(() => setAchievementEditor(null)),
                    "成就已删除",
                  )
          }
        />
      )}
      {photoEditor && (
        <PhotoImportDialog
          categories={[...new Set(state.photos.map((photo) => photo.category))]}
          onClose={() => setPhotoEditor(false)}
          onInspect={(dataUrl) =>
            executeData({ type: "photo.inspect", dataUrl }) as Promise<{
              capturedAt: string | null;
              latitude: number | null;
              longitude: number | null;
              location: string;
            }>
          }
          onSave={(value) => act(() => savePhoto(value), "图片已归档")}
        />
      )}
      {photoViewer && (
        <PhotoDetails
          photo={state.photos.find((photo) => photo.id === photoViewer.id) || photoViewer}
          reflections={state.photoReflections.filter((reflection) => reflection.photoId === photoViewer.id)}
          categories={[...new Set(state.photos.map((photo) => photo.category))].sort((left, right) => left.localeCompare(right, "zh-CN"))}
          onClose={() => setPhotoViewer(null)}
          onUpdate={(input) =>
            act(
              () =>
                executeData({
                  type: "photo.update",
                  id: photoViewer.id,
                  input,
                }),
              "图片信息已更新",
            )
          }
          onUpdateCaptureThought={(content) =>
            act(
              () =>
                executeData({
                  type: "photo.updateCaptureThought",
                  photoId: photoViewer.id,
                  content,
                }),
              "拍摄时的想法已更新",
            )
          }
          onAddReflection={(content, reflectedAt) =>
            act(
              () =>
                executeData({
                  type: "photo.addReflection",
                  photoId: photoViewer.id,
                  content,
                  reflectedAt,
                }),
              "感想已记录",
            )
          }
          onUpdateReflection={(reflectionId, content) =>
            act(
              () =>
                executeData({
                  type: "photo.updateReflection",
                  reflectionId,
                  content,
                }),
              "感想已更新",
            )
          }
          onDelete={() => act(() => executeData({ type: "photo.delete", id: photoViewer.id }).then(() => setPhotoViewer(null)), "图片及其感想已删除")}
        />
      )}
      {completion && (
        <CompletionDialog
          task={completion.task}
          date={completion.date}
          onClose={() => setCompletion(null)}
          onConfirm={async (completionNote, action) => {
            const done = await performTaskAction(completion.task, action, completion.date, completionNote);
            if (done) setCompletion(null);
            return done;
          }}
        />
      )}
      {view === "projects" && !projectEditor && (
        <button className="floating-add" onClick={() => setProjectEditor("new")}>
          ＋ 新建项目
        </button>
      )}
      {showFirstRun && (
        <FirstRunGuide
          onComplete={async () => {
            await window.dayflowDesktop?.completeFirstRun();
            setShowFirstRun(false);
          }}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function greeting() {
  const hour = new Date().getHours();
  return hour < 11 ? "早上好，准备开始今天" : hour < 18 ? "下午好，继续推进重点" : "晚上好，收好今天的尾";
}

function Loading() {
  return (
    <div className="loading-grid">
      <div />
      <div />
      <div />
      <div />
    </div>
  );
}

function DesktopTitlebar() {
  return (
    <header className="desktop-titlebar" aria-label="Dayflow 标题栏">
      <span aria-hidden="true">D</span>
      <strong>Dayflow</strong>
    </header>
  );
}

function LaunchCover({ state, today, closing, desktopWindow, onClose, onBackground }: { state: AppState; today: string; closing: boolean; desktopWindow: boolean; onClose: () => void; onBackground: (dataUrl: string | null | undefined, mode: CoverBackgroundMode) => Promise<boolean> }) {
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [mediaStatus, setMediaStatus] = useState<"idle" | "loading" | "playing" | "error">("idle");
  const [wallpaperSource, setWallpaperSource] = useState<WallpaperFileSource | null>(null);
  const [wallpaperError, setWallpaperError] = useState("");
  const active = state.tasks.filter((task) => task.status === "active");
  const ordinaryOverdue = active.filter((task) => taskIsOverdue(task, today));
  const recurringBacklogs = recurrenceBacklogItemsFor(active, state.history, today);
  const completed = completedTasksForDate(state.tasks, state.history, today, state.settings.timezone);
  const todayTasks = active.filter((task) => taskAppearsOn(task, today, today) && !ordinaryOverdue.includes(task) && !completed.includes(task));
  const projectNames = new Map(state.projects.map((project) => [project.id, project.name]));
  const wallpaperMode = desktopWindow && state.settings.coverBackgroundMode === "wallpaper_engine";
  const coverBackgroundUrl = useAssetUrl(state.settings.coverBackgroundMode === "image" && state.settings.coverBackgroundPath ? coverAssetUrl(state.settings.coverBackgroundPath) : null);
  const background = coverBackgroundUrl || null;
  const remainingAttention = Math.max(0, ordinaryOverdue.length + recurringBacklogs.length - 6);
  const remainingToday = Math.max(0, todayTasks.length - 6);

  useEffect(() => {
    if (!wallpaperMode) return;
    let disposed = false;
    void (async () => {
      try {
        setMediaStatus("loading");
        const source = await window.dayflowDesktop?.wallpaperSource();
        if (disposed) return;
        if (!source?.available) {
          setWallpaperSource(null);
          setWallpaperError(source?.reason || "无法读取当前壁纸文件");
          setMediaStatus("error");
          return;
        }
        setWallpaperSource(source);
        setWallpaperError("");
      } catch {
        if (!disposed) {
          setWallpaperSource(null);
          setWallpaperError("读取当前壁纸文件失败");
          setMediaStatus("error");
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, [wallpaperMode, loadAttempt]);

  const mediaFailed = (message: string) => {
    setWallpaperError(message);
    setWallpaperSource(null);
    setMediaStatus("error");
    window.dayflowDesktop?.wallpaperPlaybackStatus("error");
  };

  const upload = async (file?: File) => {
    if (!file) return;
    setUploading(true);
    setUploadError("");
    try {
      await onBackground(await readImageFile(file), "image");
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "无法读取背景图片");
    } finally {
      setUploading(false);
    }
  };

  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return (
    <section
      className={cn("launch-cover", closing && "leaving", background && "custom-background", wallpaperMode && "wallpaper-background")}
      style={background ? { backgroundImage: `url("${background}")` } : undefined}
      aria-label="今日启动封面，点击空白处进入 Dayflow"
      tabIndex={0}
      onClick={onClose}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) onClose();
      }}
    >
      {wallpaperMode &&
        wallpaperSource?.available &&
        (wallpaperSource.kind === "video" ? (
          <video
            key={wallpaperSource.url}
            className={cn("cover-wallpaper-media", mediaStatus === "playing" && "ready")}
            src={wallpaperSource.url}
            autoPlay
            loop
            muted
            playsInline
            aria-hidden="true"
            onCanPlay={() => {
              setMediaStatus("playing");
              window.dayflowDesktop?.wallpaperPlaybackStatus("ready");
            }}
            onError={() => mediaFailed("当前视频编码无法直接播放")}
          />
        ) : (
          <img
            key={wallpaperSource.url}
            className={cn("cover-wallpaper-media", mediaStatus === "playing" && "ready")}
            src={wallpaperSource.url}
            alt=""
            aria-hidden="true"
            onLoad={() => {
              setMediaStatus("playing");
              window.dayflowDesktop?.wallpaperPlaybackStatus("ready");
            }}
            onError={() => mediaFailed("当前图片文件无法读取")}
          />
        ))}
      <div className="cover-shade" />
      <header className="cover-head">
        <div className="cover-brand">
          <span>D</span>
          <div>
            <strong>Dayflow</strong>
            <small>{wallpaperMode ? "壁纸源文件 · " : ""}今日指挥台</small>
          </div>
        </div>
        <div className="cover-controls" onClick={stop}>
          {desktopWindow && (
            <button
              type="button"
              className={state.settings.coverBackgroundMode === "wallpaper_engine" ? "active" : ""}
              disabled={uploading || mediaStatus === "loading"}
              onClick={() => {
                void onBackground(undefined, "wallpaper_engine");
                setLoadAttempt((attempt) => attempt + 1);
              }}
            >
              {mediaStatus === "loading" ? "正在读取…" : "读取壁纸文件"}
            </button>
          )}
          {(background || state.settings.coverBackgroundMode === "wallpaper_engine") && (
            <button type="button" disabled={uploading} onClick={() => void onBackground(null, "image")}>
              {background ? "恢复默认" : "默认背景"}
            </button>
          )}
          <label className={cn(uploading && "busy")}>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              disabled={uploading}
              onChange={(event) => {
                void upload(event.target.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
            {uploading ? "正在保存…" : "更换背景"}
          </label>
        </div>
      </header>

      <div className="cover-content">
        <div className="cover-intro">
          <p>{dateLabel(today)}</p>
          <h1>{greeting()}</h1>
          <span>{ordinaryOverdue.length + recurringBacklogs.length ? `还有 ${ordinaryOverdue.length + recurringBacklogs.length} 项遗留或待补需要留意` : "没有遗留事项，可以从容开始今天"}</span>
        </div>
        <div className="cover-agenda">
          <CoverList title="遗留与待补" count={ordinaryOverdue.length + recurringBacklogs.length} tone="danger">
            {ordinaryOverdue.slice(0, 6).map((task) => (
              <CoverTask key={task.id} task={task} meta={task.scheduledDate ? `原计划 ${dateLabel(task.scheduledDate)}` : `截止 ${dateLabel(task.dueDate!)}`} project={task.projectId ? projectNames.get(task.projectId) : undefined} />
            ))}
            {recurringBacklogs.slice(0, Math.max(0, 6 - ordinaryOverdue.length)).map(({ task, backlog }) => (
              <CoverTask key={`${task.id}-backlog`} task={task} meta={`${backlog.pendingDates.length} 次周期待补`} project={task.projectId ? projectNames.get(task.projectId) : undefined} recurring />
            ))}
            {!ordinaryOverdue.length && !recurringBacklogs.length && <div className="cover-empty">✓ 当前没有遗留任务</div>}
            {remainingAttention > 0 && <div className="cover-more">另有 {remainingAttention} 项，进入后查看</div>}
          </CoverList>
          <CoverList title="今日安排" count={todayTasks.length} tone="today">
            {todayTasks.slice(0, 6).map((task) => (
              <CoverTask key={task.id} task={task} meta={task.dueDate ? `截止 ${dateLabel(task.dueDate)}` : task.recurrence ? "今日周期实例" : "今日计划"} project={task.projectId ? projectNames.get(task.projectId) : undefined} recurring={Boolean(task.recurrence)} />
            ))}
            {!todayTasks.length && <div className="cover-empty">今天暂无待处理安排</div>}
            {remainingToday > 0 && <div className="cover-more">另有 {remainingToday} 项，进入后查看</div>}
          </CoverList>
        </div>
        {uploadError && (
          <p className="cover-upload-error" onClick={stop}>
            {uploadError}
          </p>
        )}
        {wallpaperMode && mediaStatus === "error" && (
          <p className="cover-capture-error" onClick={stop}>
            {wallpaperError}，已显示默认背景。
            <button type="button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
              重试
            </button>
          </p>
        )}
      </div>
      <div className="cover-enter">
        <span>点击任意空白处进入 Dayflow</span>
        <i>↑</i>
      </div>
    </section>
  );
}

function CoverList({ title, count, tone, children }: { title: string; count: number; tone: "danger" | "today"; children: React.ReactNode }) {
  return (
    <section className={cn("cover-list", tone)}>
      <header>
        <h2>{title}</h2>
        <span>{count}</span>
      </header>
      <div>{children}</div>
    </section>
  );
}

function CoverTask({ task, meta, project, recurring }: { task: Task; meta: string; project?: string; recurring?: boolean }) {
  return (
    <div className="cover-task">
      <i />
      <div>
        <strong>{task.title}</strong>
        <small>
          {project && <b>{project}</b>}
          {recurring && <b>周期</b>}
          {meta}
        </small>
      </div>
      <span>{priorityLabel[task.priority]}</span>
    </div>
  );
}

function TodayView({ state, today, onView, onEdit, onAction, onQuickAdd }: { state: AppState; today: string; onView: (task: Task) => void; onEdit: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void; onQuickAdd: (title: string) => Promise<boolean> }) {
  const [quick, setQuick] = useState("");
  const [adding, setAdding] = useState(false);
  const active = state.tasks.filter((task) => task.status === "active");
  const overdue = sortTasksByDueAndPriority(active.filter((task) => taskIsOverdue(task, today)));
  const allRecurringBacklogs = recurrenceBacklogItemsFor(active, state.history, today);
  const recurringBacklogs = [...allRecurringBacklogs].sort((left, right) => left.backlog.oldestDate.localeCompare(right.backlog.oldestDate) || taskPriorityRank[left.task.priority] - taskPriorityRank[right.task.priority]);
  const mergedBacklogCounts = new Map(allRecurringBacklogs.filter(({ backlog }) => backlog.policy === "merge").map(({ task, backlog }) => [task.id, backlog.pendingDates.length]));
  const completedTasks = completedTasksForDate(state.tasks, state.history, today, state.settings.timezone);
  const todayTasks = sortTasksByDueAndPriority(active.filter((task) => taskAppearsOn(task, today, today) && !overdue.includes(task) && !completedTasks.includes(task)));
  const upcoming = sortTasksByDueAndPriority(active.filter((task) => !task.recurrence && [task.scheduledDate, task.dueDate].some((date) => date && date > today && date <= addDays(today, 7)) && !todayTasks.includes(task)));
  const anytime = sortTasksByDueAndPriority(active.filter((task) => !task.recurrence && !task.scheduledDate && !task.dueDate));
  const completedToday = completedTasks.length;
  const focusCount = overdue.length + recurringBacklogs.length + todayTasks.filter((task) => !isCompletedOutcome(occurrenceOutcome(state.history, task.id, today))).length;
  const overdueAttentionCount = overdue.length + recurringBacklogs.length;

  const quickSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const title = quick.trim();
    if (!title || adding) return;
    setAdding(true);
    if (await onQuickAdd(title)) setQuick("");
    setAdding(false);
  };
  return (
    <div className="content-stack">
      <section className="hero-row">
        <div className="focus-card">
          <div>
            <span className="focus-kicker">今日焦点</span>
            <strong>{focusCount}</strong>
            <p>项需要你的关注</p>
          </div>
          <div
            className="progress-ring"
            style={
              {
                "--progress": `${Math.min(100, (completedToday / Math.max(1, completedToday + focusCount)) * 100)}%`,
              } as React.CSSProperties
            }
          >
            <span>{completedToday}</span>
            <small>已完成</small>
          </div>
        </div>
        <div className="stat-card">
          <span>遗留任务</span>
          <strong className={overdueAttentionCount ? "danger-text" : ""}>{overdueAttentionCount}</strong>
          <small>{recurringBacklogs.length ? `含 ${recurringBacklogs.length} 项周期待补` : "保持原计划日期"}</small>
        </div>
        <div className="stat-card">
          <span>未来 7 天</span>
          <strong>{upcoming.length}</strong>
          <small>提前留出空间</small>
        </div>
      </section>
      <form className="quick-add" onSubmit={quickSubmit}>
        <span>＋</span>
        <input value={quick} disabled={adding} onChange={(event) => setQuick(event.target.value)} placeholder="快速添加今天要做的事…" aria-label="快速添加今日任务" />
        <button disabled={adding || !quick.trim()}>{adding ? "添加中…" : "加入今天"}</button>
      </form>
      <div className="dashboard-grid">
        <div className="task-column">
          {overdue.length > 0 && <TaskSection title="遗留任务" note="原计划未完成" tone="danger" tasks={overdue} state={state} today={today} onView={onView} onEdit={onEdit} onAction={onAction} />}
          {recurringBacklogs.length > 0 && <RecurrenceBacklogSection items={recurringBacklogs} state={state} today={today} onView={onView} onAction={onAction} />}
          <TaskSection title="今天" note={`${todayTasks.length} 项安排`} tone="today" tasks={todayTasks} state={state} today={today} onView={onView} onEdit={onEdit} onAction={onAction} backlogCounts={mergedBacklogCounts} empty="今天还没有安排，给自己留一点空间。" />
          <TaskSection title="今日已完成" note={`${completedTasks.length} 项完成`} tone="today" tasks={completedTasks} state={state} today={today} onView={onView} onEdit={onEdit} onAction={onAction} empty="今天还没有完成任务，完成后会出现在这里。" />
        </div>
        <div className="side-column">
          <CompactSection title="未来 7 天" tasks={upcoming} state={state} today={today} onView={onView} onAction={onAction} />
          <AnytimeSection tasks={anytime} state={state} today={today} onView={onView} onAction={onAction} />
        </div>
      </div>
    </div>
  );
}

function TaskSection({ title, note, tone, tasks, state, today, onView, onEdit, onAction, backlogCounts, empty }: { title: string; note: string; tone: string; tasks: Task[]; state: AppState; today: string; onView: (task: Task) => void; onEdit: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void; backlogCounts?: Map<string, number>; empty?: string }) {
  return (
    <section className={cn("panel task-section", tone)}>
      <div className="section-head">
        <div>
          <h2>{title}</h2>
          <span>{note}</span>
        </div>
      </div>
      {tasks.length ? (
        <div className="task-list">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} state={state} date={today} onView={onView} onEdit={onEdit} onAction={onAction} backlogCount={backlogCounts?.get(task.id)} />
          ))}
        </div>
      ) : (
        <div className="empty">
          <span>✓</span>
          <p>{empty || "这里很清爽。"}</p>
        </div>
      )}
    </section>
  );
}

function RecurrenceBacklogSection({ items, state, today, onView, onAction }: { items: { task: Task; backlog: RecurrenceBacklog }[]; state: AppState; today: string; onView: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <section className="panel task-section recurrence-backlog">
      <div className="section-head">
        <div>
          <h2>周期待补</h2>
          <span>{items.length} 项需要处理</span>
        </div>
      </div>
      <div className="backlog-list">
        {items.map(({ task, backlog }) => {
          const project = state.projects.find((item) => item.id === task.projectId);
          const isExpanded = expanded === task.id;
          const actionable = new Set(backlog.actionableDates);
          return (
            <article className="backlog-task" key={task.id}>
              <div className="backlog-summary">
                <span className="backlog-icon">↻</span>
                <button className="backlog-main" onClick={() => onView(task)}>
                  <span className="task-title-line">
                    <strong>{task.title}</strong>
                    <span className={cn("priority", task.priority)}>{priorityLabel[task.priority]}</span>
                  </span>
                  <span className="backlog-meta">
                    {project && (
                      <i>
                        <b style={{ background: project.color }} />
                        {project.name}
                      </i>
                    )}
                    <i>{backlog.policy === "carry" ? `待补 ${backlog.pendingDates.length} 次 · 最早 ${dateLabel(backlog.oldestDate)}` : `此前 ${backlog.pendingDates.length} 次未记录 · 最近 ${dateLabel(backlog.latestDate)}`}</i>
                  </span>
                </button>
                <button className="backlog-toggle" onClick={() => setExpanded(isExpanded ? null : task.id)}>
                  {isExpanded ? "收起" : "处理"}
                </button>
              </div>
              {isExpanded && (
                <div className="backlog-occurrences">
                  {[...backlog.pendingDates].reverse().map((date) => (
                    <div className={cn("backlog-occurrence", !actionable.has(date) && "merged")} key={date}>
                      <div>
                        <strong>{dateLabel(date)}</strong>
                        <span>{daysBetween(date, today)} 天前应完成</span>
                      </div>
                      {actionable.has(date) ? (
                        <div>
                          <button className="secondary" onClick={() => onAction(task, "skip", date)}>
                            跳过
                          </button>
                          <button className="primary" onClick={() => onAction(task, "complete", date)}>
                            补记完成
                          </button>
                        </div>
                      ) : (
                        <small>已合并，仅保留统计</small>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function TaskRow({ task, state, date, onView, onEdit, onAction, backlogCount, selectable, selected, onSelect }: { task: Task; state: AppState; date: string; onView: (task: Task) => void; onEdit: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void; backlogCount?: number; selectable?: boolean; selected?: boolean; onSelect?: () => void }) {
  const project = state.projects.find((item) => item.id === task.projectId);
  const outcome = task.recurrence ? occurrenceOutcome(state.history, task.id, date) : taskCompletionKind(task);
  const completed = isCompletedOutcome(outcome);
  const overcompleted = outcome === "overcompleted";
  const skipped = outcome === "skipped";
  const actionable = task.status !== "archived" && (!task.recurrence || occursOn(task, date) || outcome !== null);
  const completionNote = completionNoteFor(task, state.history, date);
  return (
    <article className={cn("task-row", outcome && "done", skipped && "skipped", overcompleted && "overcompleted", selectable && selected && "selected")}>
      {selectable && <input type="checkbox" checked={selected} onChange={onSelect} aria-label={`选择 ${task.title}`} />}
      <button className={cn("check", completed && "checked", overcompleted && "overcompleted", skipped && "skipped")} disabled={!actionable} onClick={() => onAction(task, outcome ? "reopen" : "complete", date)} aria-label={!actionable ? "当前日期不可处理此任务" : skipped ? "恢复已跳过任务" : overcompleted ? "恢复超量完成任务" : completed ? "恢复已完成任务" : "完成任务"}>
        {overcompleted ? "★" : completed ? "✓" : skipped ? "×" : ""}
      </button>
      <div className="task-main" onClick={() => onView(task)}>
        <div className="task-title-line">
          <strong>{task.title}</strong>
          <span className={cn("priority", task.priority)}>{priorityLabel[task.priority]}</span>
          {task.recurrence && <span className="cycle">↻ 周期</span>}
        </div>
        <div className="meta">
          {project && (
            <span>
              <i style={{ background: project.color }} />
              {project.name}
            </span>
          )}
          {task.scheduledDate && <span>计划 {dateLabel(task.scheduledDate)}</span>}
          {task.dueDate && <span className={task.dueDate < date ? "danger-text" : ""}>截止 {dateLabel(task.dueDate)}</span>}
          {backlogCount ? <span className="missed-inline">此前 {backlogCount} 次未记录</span> : null}
          {task.tags.slice(0, 2).map((tag) => (
            <span key={tag}>#{tag}</span>
          ))}
        </div>
        {completionNote && (
          <p className="completion-note">
            <span>{overcompleted ? "★ 超量完成说明" : "完成说明"}</span>
            {completionNote}
          </p>
        )}
      </div>
      {task.recurrence && actionable && !outcome && (
        <button className="text-button" onClick={() => onAction(task, "skip", date)}>
          跳过
        </button>
      )}
      <button className="more" onClick={() => onEdit(task)} aria-label="编辑任务">
        •••
      </button>
    </article>
  );
}

function CompactSection({ title, tasks, state, today, onView, onAction }: { title: string; tasks: Task[]; state: AppState; today: string; onView: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void }) {
  return (
    <section className="panel compact">
      <div className="section-head">
        <h2>{title}</h2>
        <span>{tasks.length}</span>
      </div>
      {tasks.length ? (
        <div className="anytime-list">
          {tasks.map((task) => {
            const project = state.projects.find((item) => item.id === task.projectId);
            const date = task.scheduledDate || task.dueDate;
            return (
              <article className="anytime-task" key={task.id}>
                <button className="check" onClick={() => onAction(task, "complete", today)} aria-label={`完成任务：${task.title}`} />
                <button className="anytime-main" onClick={() => onView(task)}>
                  <span className={cn("priority-dot", task.priority)} />
                  <span className="anytime-copy">
                    <strong>{task.title}</strong>
                    <small>{date ? dateLabel(date) : project?.name || "待规划"}</small>
                  </span>
                  <span className="anytime-arrow">›</span>
                </button>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="compact-empty">暂无任务</div>
      )}
    </section>
  );
}

function AnytimeSection({ tasks, state, today, onView, onAction }: { tasks: Task[]; state: AppState; today: string; onView: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const visibleTasks = expanded ? tasks : tasks.slice(0, 5);
  return (
    <section className="panel compact anytime-section">
      <div className="section-head">
        <h2>无限制任务</h2>
        <span>{tasks.length}</span>
      </div>
      {visibleTasks.length ? (
        <div className="anytime-list">
          {visibleTasks.map((task) => {
            const project = state.projects.find((item) => item.id === task.projectId);
            return (
              <article className="anytime-task" key={task.id}>
                <button className="check" onClick={() => onAction(task, "complete", today)} aria-label={`完成任务：${task.title}`} />
                <button className="anytime-main" onClick={() => onView(task)}>
                  <span className={cn("priority-dot", task.priority)} />
                  <span className="anytime-copy">
                    <strong>{task.title}</strong>
                    <small>
                      {project?.name ||
                        task.tags
                          .slice(0, 2)
                          .map((tag) => `#${tag}`)
                          .join(" ") ||
                        "待规划"}
                    </small>
                  </span>
                  <span className="anytime-arrow">›</span>
                </button>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="compact-empty">暂无任务</div>
      )}
      {tasks.length > 5 && (
        <button className="anytime-toggle" onClick={() => setExpanded((current) => !current)}>
          {expanded ? "收起" : `展开其余 ${tasks.length - 5} 项`}
        </button>
      )}
    </section>
  );
}

function TasksView({ state, today, initialProject, selected, setSelected, onView, onEdit, onAction, onBatch }: { state: AppState; today: string; initialProject: string; selected: Set<string>; setSelected: (next: Set<string>) => void; onView: (task: Task) => void; onEdit: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void; onBatch: (action: "complete" | "overcomplete" | "archive") => void }) {
  const [query, setQuery] = useState("");
  const [project, setProject] = useState(initialProject);
  const [priority, setPriority] = useState("");
  const [status, setStatus] = useState("active");
  const [sort, setSort] = useState("date");
  const tasks = useMemo(() => state.tasks.filter((task) => {
    const matchesStatus = !status
      || (status === "overcompleted" ? taskCompletionKind(task) === "overcompleted"
        : status === "completed" ? taskCompletionKind(task) === "completed"
          : task.status === status);
    return (!query || `${task.title} ${task.description} ${task.tags.join(" ")}`.toLowerCase().includes(query.toLowerCase()))
      && taskMatchesProjectFilter(task, project)
      && (!priority || task.priority === priority)
      && matchesStatus;
  }).sort((a, b) => (sort === "priority" ? ["urgent", "high", "medium", "low"].indexOf(a.priority) - ["urgent", "high", "medium", "low"].indexOf(b.priority) : (a.scheduledDate || a.dueDate || "9999").localeCompare(b.scheduledDate || b.dueDate || "9999"))), [state.tasks, query, project, priority, status, sort]);
  const selectedTasks = state.tasks.filter((task) => selected.has(task.id));
  const canCompleteSelection = selectedTasks.length > 0 && selectedTasks.every((task) => task.status === "active" && (!task.recurrence || (occursOn(task, today) && occurrenceOutcome(state.history, task.id, today) === null)));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  return (
    <div className="content-stack">
      <section className="filterbar">
        <label className="search">
          <span>⌕</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索标题、说明或标签" />
        </label>
        <select value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">全部项目</option>
          <option value={NO_PROJECT_FILTER}>无项目任务</option>
          {state.projects.map((item) => (
            <option value={item.id} key={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">全部优先级</option>
          {Object.entries(priorityLabel).map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="active">进行中</option>
          <option value="completed">已完成</option>
          <option value="overcompleted">超量完成</option>
          <option value="archived">已归档</option>
          <option value="">全部状态</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="date">按日期</option>
          <option value="priority">按优先级</option>
        </select>
      </section>
      {selected.size > 0 && (
        <div className="batchbar">
          <strong>已选择 {selected.size} 项</strong>
          <button disabled={!canCompleteSelection} title={canCompleteSelection ? undefined : "所选任务包含今天不可完成的周期、已完成或已归档任务"} onClick={() => onBatch("complete")}>
            标记完成
          </button>
          <button disabled={!canCompleteSelection} title={canCompleteSelection ? undefined : "所选任务包含今天不可完成的周期、已完成或已归档任务"} onClick={() => onBatch("overcomplete")}>
            ★ 超量完成
          </button>
          <button onClick={() => onBatch("archive")}>归档</button>
          <button onClick={() => setSelected(new Set())}>取消选择</button>
        </div>
      )}
      <section className="panel all-tasks">
        <div className="section-head">
          <div>
            <h2>任务清单</h2>
            <span>共 {tasks.length} 项</span>
          </div>
          <label className="select-all">
            <input type="checkbox" checked={tasks.length > 0 && tasks.every((task) => selected.has(task.id))} onChange={(e) => setSelected(e.target.checked ? new Set(tasks.map((task) => task.id)) : new Set())} /> 全选
          </label>
        </div>
        <div className="task-list">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} state={state} date={today} onView={onView} onEdit={onEdit} onAction={onAction} selectable selected={selected.has(task.id)} onSelect={() => toggle(task.id)} />
          ))}
          {tasks.length === 0 && (
            <div className="empty">
              <span>⌕</span>
              <p>没有符合条件的任务</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

const calendarPriorityOrder: Record<Task["priority"], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function calendarTagsFor(tasks: Task[]): { label: string; priority: Task["priority"] }[] {
  const tags: { label: string; priority: Task["priority"] }[] = [];
  const seen = new Set<string>();
  const nonRecurring = tasks.filter((task) => !task.recurrence).sort((a, b) => calendarPriorityOrder[a.priority] - calendarPriorityOrder[b.priority]);
  for (const task of nonRecurring) {
    const tag = task.tags.find((value) => !seen.has(value));
    if (!tag) continue;
    seen.add(tag);
    tags.push({ label: tag, priority: task.priority });
  }
  return tags;
}

function CalendarView({ state, today, onView, onEdit, onAction }: { state: AppState; today: string; onView: (task: Task, date: string) => void; onEdit: (task: Task) => void; onAction: (task: Task, action: TaskAction, date?: string) => void }) {
  const [month, setMonth] = useState(today.slice(0, 7) + "-01");
  const [selectedDate, setSelectedDate] = useState(today);
  const first = new Date(`${month}T00:00:00Z`);
  const mondayOffset = (first.getUTCDay() + 6) % 7;
  const gridStart = addDays(month, -mondayOffset);
  const days = Array.from({ length: 42 }, (_, index) => addDays(gridStart, index));
  const calendarYear = Number(month.slice(0, 4));
  const calendarMonth = Number(month.slice(5, 7));
  const calendarYears = Array.from({ length: 201 }, (_, index) => 1900 + index);
  const selectMonth = (year: number, monthNumber: number) => {
    const next = `${year}-${String(monthNumber).padStart(2, "0")}-01`;
    setMonth(next);
    setSelectedDate(next);
  };
  const moveMonth = (delta: number) => {
    const date = new Date(`${month}T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + delta);
    const next = date.toISOString().slice(0, 10);
    const nextYear = Number(next.slice(0, 4));
    if (nextYear < 1900 || nextYear > 2100) return;
    setMonth(next);
    setSelectedDate(next);
  };
  const tasksFor = (date: string) => state.tasks.filter((task) => taskAppearsOn(task, date, today));
  const selectedTasks = tasksFor(selectedDate);
  const selectedScheduledTasks = sortTasksByDueAndPriority(selectedTasks.filter((task) => !task.recurrence));
  const selectedRecurringTasks = sortTasksByDueAndPriority(selectedTasks.filter((task) => task.recurrence));
  return (
    <div className="calendar-layout">
      <section className="panel calendar">
        <div className="calendar-head">
          <button disabled={calendarYear === 1900 && calendarMonth === 1} onClick={() => moveMonth(-1)}>
            ‹
          </button>
          <div className="calendar-picker">
            <select aria-label="选择年份" value={calendarYear} onChange={(event) => selectMonth(Number(event.target.value), calendarMonth)}>
              {calendarYears.map((year) => (
                <option value={year} key={year}>
                  {year} 年
                </option>
              ))}
            </select>
            <select aria-label="选择月份" value={calendarMonth} onChange={(event) => selectMonth(calendarYear, Number(event.target.value))}>
              {Array.from({ length: 12 }, (_, index) => index + 1).map((value) => (
                <option value={value} key={value}>
                  {value} 月
                </option>
              ))}
            </select>
          </div>
          <button disabled={calendarYear === 2100 && calendarMonth === 12} onClick={() => moveMonth(1)}>
            ›
          </button>
          <button
            className="today-button"
            onClick={() => {
              setMonth(today.slice(0, 7) + "-01");
              setSelectedDate(today);
            }}
          >
            今天
          </button>
        </div>
        <div className="weekday-row">
          {weekdays.map((day) => (
            <span key={day}>周{day}</span>
          ))}
        </div>
        <div className="calendar-grid">
          {days.map((date) => {
            const tasks = tasksFor(date);
            const recurringTasks = tasks.filter((task) => task.recurrence);
            const recurringProgress = calendarRecurringProgress(recurringTasks.map((task) => occurrenceOutcome(state.history, task.id, date)));
            const recurringCompleted = recurringProgress.completed;
            const tags = calendarTagsFor(tasks);
            const visibleTags = tags.slice(0, 3);
            const dayInfo = calendarDayInfo(date);
            const officialDay = officialDayFor(date);
            return (
              <button key={date} className={cn("calendar-day", !date.startsWith(month.slice(0, 7)) && "muted", date === today && "is-today", date === selectedDate && "selected")} onClick={() => setSelectedDate(date)} aria-label={`${dateLabel(date)}，${dayInfo.lunarLabel}${tasks.length ? `，${tasks.length} 项安排` : ""}${recurringTasks.length ? `，${recurringTasks.length} 项周期` : ""}${recurringCompleted ? `，周期完成 ${recurringCompleted} 项` : ""}${officialDay ? `，${officialDay.type === "work" ? "调休上班" : "法定休假"}` : ""}`}>
                <span className="calendar-day-head">
                  <span className="calendar-date">{Number(date.slice(-2))}</span>
                  <span className={cn("calendar-lunar", dayInfo.emphasized && "emphasized")}>{dayInfo.lunarLabel}</span>
                  <span className="calendar-cycle-slot">{recurringTasks.length > 0 && <span className="calendar-cycle-count">↻ {recurringTasks.length}</span>}</span>
                </span>
                <span className="calendar-day-body">
                  <span className="calendar-tags">
                    {visibleTags.map((tag) => (
                      <span className={`priority-${tag.priority}`} key={tag.label}>
                        #{tag.label}
                      </span>
                    ))}
                    {tags.length > visibleTags.length && <span className="calendar-tag-more">+{tags.length - visibleTags.length}</span>}
                  </span>
                  <span className="calendar-official-slot">
                    {officialDay && (
                      <span className={cn("calendar-official", officialDay.type)} title={officialDay.type === "work" ? "调休上班" : "法定休假"}>
                        {officialDay.label}
                      </span>
                    )}
                  </span>
                </span>
                {date <= today && recurringProgress.visible && (
                  <span className="calendar-progress" title={`周期完成 ${recurringCompleted}/${recurringTasks.length}${recurringProgress.skipped ? `，跳过 ${recurringProgress.skipped}` : ""}`}>
                    <i style={{ width: `${recurringProgress.rate}%` }} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>
      <aside className="panel day-agenda">
        <div className="section-head day-agenda-date">
          <div>
            <p className="eyebrow">SELECTED DATE</p>
            <h2>{dateLabel(selectedDate)}</h2>
          </div>
          <span>{selectedTasks.length}</span>
        </div>
        <section className="day-agenda-group">
          <header>
            <h3>当日安排</h3>
            <span>{selectedScheduledTasks.length}</span>
          </header>
          <div className="task-list">
            {selectedScheduledTasks.map((task) => (
              <TaskRow key={task.id} task={task} state={state} date={selectedDate} onView={(item) => onView(item, selectedDate)} onEdit={onEdit} onAction={onAction} />
            ))}
            {!selectedScheduledTasks.length && <p className="day-agenda-empty">这一天没有单次安排</p>}
          </div>
        </section>
        <section className="day-agenda-group recurring">
          <header>
            <h3>周期任务</h3>
            <span>{selectedRecurringTasks.length}</span>
          </header>
          <div className="task-list">
            {selectedRecurringTasks.map((task) => (
              <TaskRow key={task.id} task={task} state={state} date={selectedDate} onView={(item) => onView(item, selectedDate)} onEdit={onEdit} onAction={onAction} />
            ))}
            {!selectedRecurringTasks.length && <p className="day-agenda-empty">这一天没有周期任务</p>}
          </div>
        </section>
      </aside>
    </div>
  );
}

function recurrenceLabel(rule: Recurrence): string {
  if (rule.type === "daily") return rule.interval === 1 ? "每天" : `每 ${rule.interval} 天`;
  if (rule.type === "weekly") {
    const days = (rule.weekdays.length ? rule.weekdays : [new Date(`${rule.startDate}T00:00:00Z`).getUTCDay() || 7]).map((day) => `周${weekdays[day - 1]}`).join("、");
    return `${rule.interval === 1 ? "每周" : `每 ${rule.interval} 周`} · ${days}`;
  }
  return `${rule.interval === 1 ? "每月" : `每 ${rule.interval} 月`} · ${rule.monthDay || Number(rule.startDate.slice(-2))} 日`;
}

function CyclesView({ state, today, onEdit }: { state: AppState; today: string; onEdit: (task: Task) => void }) {
  const rows = useMemo(
    () =>
      state.tasks
        .filter((task) => task.status === "active" && task.recurrence)
        .map((task) => ({
          task,
          progress: recurrenceProgressFor(task, state.history, today)!,
        }))
        .sort((a, b) => a.progress.rate - b.progress.rate || a.task.title.localeCompare(b.task.title)),
    [state.tasks, state.history, today],
  );
  const totals = rows.reduce(
    (value, row) => ({
      expected: value.expected + row.progress.expected,
      completed: value.completed + row.progress.completed,
      skipped: value.skipped + row.progress.skipped,
      pending: value.pending + row.progress.pending,
    }),
    { expected: 0, completed: 0, skipped: 0, pending: 0 },
  );
  const rate = totals.expected ? Math.round((totals.completed / totals.expected) * 100) : 0;
  return (
    <div className="content-stack cycle-page">
      <section className="panel cycle-overview">
        <div className="cycle-score" style={{ "--progress": `${rate}%` } as React.CSSProperties}>
          <strong>{rate}%</strong>
          <span>总体完成率</span>
        </div>
        <div className="cycle-overview-copy">
          <p className="eyebrow">从周期开始至今日</p>
          <h2>{rows.length ? `${rows.length} 个周期正在运行` : "还没有进行中的周期任务"}</h2>
          <p>只统计规则实际发生的日期；完成数除以应发生次数，跳过不计为完成。</p>
        </div>
        <div className="cycle-overview-stats">
          <div>
            <strong>{totals.expected}</strong>
            <span>应完成</span>
          </div>
          <div>
            <strong>{totals.completed}</strong>
            <span>已完成</span>
          </div>
          <div>
            <strong>{totals.skipped}</strong>
            <span>已跳过</span>
          </div>
          <div>
            <strong>{totals.pending}</strong>
            <span>未记录</span>
          </div>
        </div>
      </section>
      {rows.length ? (
        <section className="cycle-grid">
          {rows.map(({ task, progress }) => {
            const project = state.projects.find((item) => item.id === task.projectId);
            return (
              <article className="panel cycle-card" key={task.id}>
                <i className="cycle-card-color" style={{ background: project?.color || "#167d72" }} />
                <div className="cycle-card-head">
                  <div>
                    {project && (
                      <span className="cycle-project">
                        <i style={{ background: project.color }} />
                        {project.name}
                      </span>
                    )}
                    <h2>{task.title}</h2>
                  </div>
                  <button className="more" onClick={() => onEdit(task)} aria-label={`编辑 ${task.title}`}>
                    •••
                  </button>
                </div>
                <div className="cycle-rate-row">
                  <strong>{progress.rate}%</strong>
                  <span>
                    {progress.completed} / {progress.expected} 次完成
                  </span>
                </div>
                <div className="cycle-progress">
                  <i
                    style={{
                      width: `${progress.rate}%`,
                      background: project?.color || "#167d72",
                    }}
                  />
                </div>
                <div className="cycle-stats">
                  <div>
                    <strong>{progress.expected}</strong>
                    <span>应完成</span>
                  </div>
                  <div>
                    <strong>{progress.completed}</strong>
                    <span>已完成</span>
                  </div>
                  <div>
                    <strong>{progress.skipped}</strong>
                    <span>跳过</span>
                  </div>
                  <div>
                    <strong>{progress.pending}</strong>
                    <span>未记录</span>
                  </div>
                </div>
                <div className="cycle-card-foot">
                  <span>↻ {recurrenceLabel(task.recurrence!)}</span>
                  <span>
                    {task.recurrence!.startDate} — {progress.throughDate}
                  </span>
                </div>
              </article>
            );
          })}
        </section>
      ) : (
        <section className="panel cycle-empty">
          <span>◎</span>
          <h2>还没有周期统计</h2>
          <p>创建周期任务后，这里会从开始日期自动累计完成率。</p>
        </section>
      )}
    </div>
  );
}

function photoTimeLabel(value: string | null) {
  if (!value) return "时间未记录";
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: SHANGHAI_TIME_ZONE,
  }).format(new Date(value));
}

const PhotoGridCard = memo(function PhotoGridCard({ photo, reflectionCount, onOpen, selectable = false, selected = false, onSelect }: { photo: Photo; reflectionCount: number; onOpen: (photo: Photo) => void; selectable?: boolean; selected?: boolean; onSelect?: () => void }) {
  return (
    <article className={cn("photo-card-shell", selected && "selected")}>
      <button className="photo-card" onClick={() => selectable ? onSelect?.() : onOpen(photo)}>
        <div className="photo-card-image">
          <AssetImage src={photoAssetUrl(photo.assetPath, true)} alt={photo.name} eager />
        </div>
        <div className="photo-card-copy">
          <span>{photo.category}</span>
          <h3>{photo.name}</h3>
          <small>
            {photoTimeLabel(photo.capturedAt)} · {reflectionCount} 条感想
          </small>
        </div>
      </button>
      {selectable && (
        <button className={cn("photo-select", selected && "selected")} onClick={onSelect} aria-label={`${selected ? "取消选择" : "选择"}图片：${photo.name}`}>
          {selected ? "✓" : ""}
        </button>
      )}
    </article>
  );
});

function PhotosView({ photos, reflections, jobs, remoteMode = false, allowMap = true, allowBatch = true, onOpen, onImport, onSelectDirectory, onBatchStart, onBatchStatus, onBatchCancel, onBatchDismiss, onBatchDelete }: { photos: Photo[]; reflections: PhotoReflection[]; jobs: PhotoImportJob[]; remoteMode?: boolean; allowMap?: boolean; allowBatch?: boolean; onOpen: (photo: Photo) => void; onImport: () => void; onSelectDirectory: () => Promise<string | null>; onBatchStart: (directory: string, category: string) => Promise<PhotoBatchStartResult>; onBatchStatus: (job: PhotoImportJob, action: "pause" | "resume") => Promise<boolean>; onBatchCancel: (job: PhotoImportJob) => Promise<boolean>; onBatchDismiss: (job: PhotoImportJob) => Promise<boolean>; onBatchDelete: (ids: string[]) => Promise<boolean> }) {
  const [category, setCategory] = useState("全部");
  const [mode, setMode] = useState<"grid" | "map">("grid");
  const [sortDirection, setSortDirection] = useState<PhotoSortDirection>("asc");
  const [batchDialog, setBatchDialog] = useState<{ directory: string; jobId: string | null } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectedPhotos, setSelectedPhotos] = useState<Set<string>>(new Set());
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletingPhotos, setDeletingPhotos] = useState(false);
  const categories = useMemo(() => [...new Set(photos.map((photo) => photo.category))].sort((a, b) => a.localeCompare(b, "zh-CN")), [photos]);
  const visible = useMemo(() => photosByCapturedAt(photos.filter((photo) => category === "全部" || photo.category === category), sortDirection), [category, photos, sortDirection]);
  const reflectionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const reflection of reflections) counts.set(reflection.photoId, (counts.get(reflection.photoId) || 0) + 1);
    return counts;
  }, [reflections]);
  const latestJob = jobs.find((job) => !job.acknowledged);
  const togglePhoto = (id: string) => setSelectedPhotos((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const leaveSelection = () => {
    setSelecting(false);
    setSelectedPhotos(new Set());
    setConfirmingDelete(false);
  };
  const deleteSelected = async () => {
    if (!selectedPhotos.size) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    setDeletingPhotos(true);
    try {
      if (await onBatchDelete([...selectedPhotos])) leaveSelection();
    } finally {
      setDeletingPhotos(false);
    }
  };
  const startBatch = async () => {
    if (remoteMode) return;
    const directory = await onSelectDirectory();
    if (!directory) return;
    setBatchDialog({ directory, jobId: null });
  };
  const dialogJob = batchDialog?.jobId ? jobs.find((job) => job.id === batchDialog.jobId) : undefined;
  return (
    <div className="content-stack photo-page">
      <section className="panel photo-toolbar">
        <div>
          <p className="eyebrow">PERSONAL PHOTO ARCHIVE</p>
          <h2>
            {photos.length} 张图片，{categories.length} 个类别
          </h2>
          <p>EXIF 会自动填充拍摄时间与 GPS；地图只在本机按坐标绘制，不会上传位置。</p>
        </div>
        <div className="photo-toolbar-actions">
          <button
            className="secondary photo-sort-toggle"
            title={`点击切换为时间从${sortDirection === "asc" ? "后到先" : "先到后"}`}
            onClick={() => setSortDirection((current) => current === "asc" ? "desc" : "asc")}
          >
            {sortDirection === "asc" ? "↑ 时间从先到后" : "↓ 时间从后到先"}
          </button>
          <button className="secondary" disabled={!photos.length} onClick={() => {
            if (selecting) leaveSelection();
            else {
              setMode("grid");
              setSelecting(true);
            }
          }}>
            {selecting ? "退出批量管理" : "批量管理"}
          </button>
          {allowBatch && (
            <button className="secondary" disabled={remoteMode} title={remoteMode ? "云端模式暂不支持按本地目录批量导入，请使用单张导入" : undefined} onClick={() => void startBatch()}>
              ▤ 批量目录导入
            </button>
          )}
          {allowMap && (
            <div className="photo-view-switch">
              <button className={mode === "grid" ? "active" : ""} onClick={() => setMode("grid")}>
                图片
              </button>
              <button className={mode === "map" ? "active" : ""} onClick={() => setMode("map")}>
                地图
              </button>
            </div>
          )}
        </div>
        <div className="photo-category-filters">
          <button className={category === "全部" ? "active" : ""} onClick={() => setCategory("全部")}>
            全部
          </button>
          {categories.map((item) => (
            <button key={item} className={category === item ? "active" : ""} onClick={() => setCategory(item)}>
              {item}
            </button>
          ))}
        </div>
      </section>
      {selecting && (
        <section className="panel photo-batch-delete-bar">
          <div>
            <strong>已选择 {selectedPhotos.size} 张图片</strong>
            <small>删除会同时移除原图、缩略图和感想；成就正在引用的图片会保护整批操作。</small>
          </div>
          <div>
            <button className="secondary" disabled={deletingPhotos} onClick={() => setSelectedPhotos(new Set(visible.map((photo) => photo.id)))}>选择当前分类全部</button>
            <button className="secondary" disabled={!selectedPhotos.size || deletingPhotos} onClick={() => { setSelectedPhotos(new Set()); setConfirmingDelete(false); }}>清空选择</button>
            <button className={confirmingDelete ? "danger-button" : "danger-link"} disabled={!selectedPhotos.size || deletingPhotos} onClick={() => void deleteSelected()}>{deletingPhotos ? "正在删除…" : confirmingDelete ? `确认删除 ${selectedPhotos.size} 张` : "删除已选图片"}</button>
            {confirmingDelete && <button className="secondary" disabled={deletingPhotos} onClick={() => setConfirmingDelete(false)}>返回</button>}
          </div>
        </section>
      )}
      {latestJob && (
        <section className="panel photo-import-job">
          <div>
            <strong>{latestJob.status === "completed" ? "最近一次目录导入已完成" : latestJob.status === "paused" ? "目录导入已暂停" : "正在后台逐张导入"}</strong>
            <small>{latestJob.rootPath}</small>
          </div>
          <div className="photo-import-progress">
            <i
              style={{
                width: `${latestJob.total ? ((latestJob.total - latestJob.pending) / latestJob.total) * 100 : 100}%`,
              }}
            />
          </div>
          <span>
            {latestJob.imported} 已导入 · {latestJob.skipped} 重复 · {latestJob.failed} 失败 · {latestJob.pending} 待处理
          </span>
          <div className="photo-import-job-actions">
            {latestJob.status !== "completed" && (
              <button className="secondary" onClick={() => void onBatchStatus(latestJob, latestJob.status === "paused" ? "resume" : "pause")}>
                {latestJob.status === "paused" ? "继续" : "暂停"}
              </button>
            )}
            <button className="secondary" onClick={() => setBatchDialog({ directory: latestJob.rootPath, jobId: latestJob.id })}>
              查看进度
            </button>
            {latestJob.status === "completed" && (
              <button className="primary" onClick={() => void onBatchDismiss(latestJob)}>
                确认完成
              </button>
            )}
          </div>
        </section>
      )}
      {mode === "map" && allowMap ? (
        <PhotoMap photos={visible} onOpen={onOpen} />
      ) : visible.length ? (
        <WindowedGrid
          items={visible}
          className="photo-grid"
          minimumColumnWidth={235}
          gap={18}
          rowHeight={282}
          resetKey={`${category}:${sortDirection}`}
          getKey={(photo) => photo.id}
          renderItem={(photo) => <PhotoGridCard photo={photo} reflectionCount={reflectionCounts.get(photo.id) || 0} onOpen={onOpen} selectable={selecting} selected={selectedPhotos.has(photo.id)} onSelect={() => togglePhoto(photo.id)} />}
        />
      ) : (
        <section className="panel photo-empty">
          <span>▧</span>
          <h2>{photos.length ? "这个类别还没有图片" : "建立你的个人图片档案"}</h2>
          <p>{photos.length ? "切换类别继续浏览。" : "导入第一张图片，记录名称、类别和拍摄时的想法。"}</p>
          {!photos.length && (
            <button className="primary" onClick={onImport}>
              ＋ 导入图片
            </button>
          )}
        </section>
      )}
      {batchDialog && (
        <PhotoBatchImportDialog
          directory={batchDialog.directory}
          categories={categories}
          defaultCategory={category === "全部" ? categories[0] || "未分类" : category}
          job={dialogJob}
          waitingForJob={Boolean(batchDialog.jobId && !dialogJob)}
          onClose={() => setBatchDialog(null)}
          onStart={async (selectedCategory) => {
            const result = await onBatchStart(batchDialog.directory, selectedCategory);
            setBatchDialog((current) => current && { ...current, jobId: result.id });
          }}
          onStatus={onBatchStatus}
          onCancel={onBatchCancel}
        />
      )}
    </div>
  );
}

export function PhotoBatchImportDialog({ directory, categories, defaultCategory, job, waitingForJob, onClose, onStart, onStatus, onCancel }: { directory: string; categories: string[]; defaultCategory: string; job?: PhotoImportJob; waitingForJob: boolean; onClose: () => void; onStart: (category: string) => Promise<void>; onStatus: (job: PhotoImportJob, action: "pause" | "resume") => Promise<boolean>; onCancel: (job: PhotoImportJob) => Promise<boolean> }) {
  const [category, setCategory] = useState(defaultCategory);
  const [starting, setStarting] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const processed = job ? job.total - job.pending : 0;
  const progress = job?.total ? Math.round((processed / job.total) * 100) : 0;
  const statusTitle = job?.status === "completed" ? "目录导入完成" : job?.status === "paused" ? "目录导入已暂停" : "正在导入图片";
  const start = async (event: FormEvent) => {
    event.preventDefault();
    setStarting(true);
    setError("");
    try {
      await onStart(category.trim() || "未分类");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "目录扫描失败");
    } finally {
      setStarting(false);
    }
  };
  const changeStatus = async () => {
    if (!job || job.status === "completed") return;
    setChangingStatus(true);
    const changed = await onStatus(job, job.status === "paused" ? "resume" : "pause");
    if (!changed) setError("导入状态修改失败，请稍后重试");
    else setError("");
    setChangingStatus(false);
  };
  const cancel = async () => {
    if (!job || job.status === "completed") return;
    setCancelling(true);
    setError("");
    const cancelled = await onCancel(job);
    if (cancelled) onClose();
    else {
      setError("取消导入失败，请稍后重试");
      setCancelling(false);
    }
  };
  return (
    <div className="overlay photo-batch-overlay" onMouseDown={(event) => event.target === event.currentTarget && !starting && onClose()}>
      <form className="dialog photo-batch-dialog" onSubmit={start}>
        <div className="drawer-head">
          <div>
            <p className="eyebrow">BATCH PHOTO IMPORT</p>
            <h2>{job || waitingForJob ? statusTitle : "批量导入图片"}</h2>
          </div>
          <button type="button" className="close" disabled={starting} onClick={onClose} aria-label="关闭批量导入窗口">
            ×
          </button>
        </div>
        <div className="photo-batch-body">
          <div className="photo-batch-directory">
            <span>图片目录</span>
            <strong title={directory}>{directory}</strong>
            {(job || waitingForJob) && <small>类别：{job?.category || category.trim() || "未分类"}</small>}
          </div>
          {!job && !waitingForJob ? (
            <>
              <label className="field">
                <span>归档类别</span>
                <input autoFocus required maxLength={80} list="photo-batch-category-list" value={category} onChange={(event) => setCategory(event.target.value)} />
                <datalist id="photo-batch-category-list">
                  {categories.map((item) => (
                    <option value={item} key={item} />
                  ))}
                </datalist>
                <small>将递归扫描子目录；重复图片会自动跳过。</small>
              </label>
              {starting && (
                <div className="photo-batch-scanning" role="status">
                  <i />
                  <div>
                    <strong>正在扫描目录…</strong>
                    <small>图片较多时可能需要一些时间，请保持窗口打开。</small>
                  </div>
                </div>
              )}
            </>
          ) : job ? (
            <>
              <div className="photo-batch-progress-copy">
                <strong>{progress}%</strong>
                <span>{job.status === "completed" ? `已处理全部 ${job.total} 张图片` : `已处理 ${processed} / ${job.total} 张图片`}</span>
              </div>
              <div className="photo-batch-progress" role="progressbar" aria-label="图片导入进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
                <i style={{ width: `${progress}%` }} />
              </div>
              <div className="photo-batch-stats">
                <div><strong>{job.imported}</strong><span>已导入</span></div>
                <div><strong>{job.skipped}</strong><span>重复跳过</span></div>
                <div><strong>{job.failed}</strong><span>导入失败</span></div>
                <div><strong>{job.pending}</strong><span>等待处理</span></div>
              </div>
              <p className="photo-batch-note">{job.status === "completed" ? "可以关闭窗口，图片已保存到个人档案。" : job.status === "paused" ? "进度已经保存，之后可以从这里继续。" : "关闭此窗口不会中断导入，可通过图片页的“查看进度”再次打开。"}</p>
              {confirmingCancel && (
                <div className="photo-batch-cancel-confirm" role="alert">
                  <strong>确定取消这次批量导入？</strong>
                  <span>剩余 {job.pending} 个待处理项会从队列清除；已经导入的 {job.imported} 张图片会保留。</span>
                </div>
              )}
            </>
          ) : (
            <div className="photo-batch-scanning" role="status">
              <i />
              <div>
                <strong>正在初始化导入任务…</strong>
                <small>即将开始逐张读取图片和 EXIF 信息。</small>
              </div>
            </div>
          )}
          {error && <p className="form-error">{error}</p>}
        </div>
        <div className="dialog-foot photo-batch-foot">
          {!job && !waitingForJob ? (
            <>
              <button type="button" className="secondary" disabled={starting} onClick={onClose}>取消</button>
              <button className="primary" disabled={starting || !category.trim()}>{starting ? "正在扫描…" : "开始导入"}</button>
            </>
          ) : job && job.status !== "completed" ? (
            <>
              <button type="button" className={confirmingCancel ? "danger-button" : "danger-link"} disabled={changingStatus || cancelling} onClick={() => confirmingCancel ? void cancel() : setConfirmingCancel(true)}>{cancelling ? "正在取消…" : confirmingCancel ? "确认取消" : "取消导入"}</button>
              {confirmingCancel ? (
                <button type="button" className="secondary" disabled={cancelling} onClick={() => setConfirmingCancel(false)}>返回</button>
              ) : (
                <>
                  <button type="button" className="secondary" disabled={cancelling} onClick={onClose}>后台运行</button>
                  <button type="button" className="primary" disabled={changingStatus || cancelling} onClick={() => void changeStatus()}>{changingStatus ? "处理中…" : job.status === "paused" ? "继续导入" : "暂停导入"}</button>
                </>
              )}
            </>
          ) : (
            <button type="button" className="primary" onClick={onClose}>完成</button>
          )}
        </div>
      </form>
    </div>
  );
}

function PhotoImportDialog({
  categories,
  onClose,
  onInspect,
  onSave,
}: {
  categories: string[];
  onClose: () => void;
  onInspect: (dataUrl: string) => Promise<{
    capturedAt: string | null;
    latitude: number | null;
    longitude: number | null;
    location: string;
  }>;
  onSave: (value: PhotoDraft) => Promise<boolean>;
}) {
  const [dataUrl, setDataUrl] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState(categories[0] || "未分类");
  const [capturedAt, setCapturedAt] = useState("");
  const [location, setLocation] = useState("");
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [, setInspecting] = useState(false);
  const [captureThought, setCaptureThought] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const choose = async (file?: File) => {
    if (!file) return;
    try {
      const value = await readImageFile(file);
      setDataUrl(value);
      setName((current) => current || file.name.replace(/\.[^.]+$/, ""));
      setInspecting(true);
      const metadata = await onInspect(value);
      if (metadata.capturedAt) setCapturedAt(toShanghaiDateTimeInput(metadata.capturedAt));
      if (metadata.location) setLocation(metadata.location);
      setLatitude(metadata.latitude);
      setLongitude(metadata.longitude);
      setInspecting(false);
      setError("");
    } catch (cause) {
      setInspecting(false);
      setError(cause instanceof Error ? cause.message : "图片读取失败");
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dataUrl) {
      setError("请先选择图片");
      return;
    }
    setSaving(true);
    const saved = await onSave({
      dataUrl,
      name: name.trim(),
      category: category.trim() || "未分类",
      capturedAt: capturedAt ? shanghaiDateTimeInputToIso(capturedAt) : null,
      location: location.trim(),
      latitude,
      longitude,
      captureThought: captureThought.trim(),
    });
    if (!saved) setSaving(false);
  };
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}>
      <form className="drawer photo-import-drawer" onSubmit={submit}>
        <div className="drawer-head">
          <div>
            <p className="eyebrow">IMPORT PHOTO</p>
            <h2>归档一张图片</h2>
          </div>
          <button type="button" className="close" disabled={saving} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="form-body">
          <div className="field wide">
            <span>图片文件</span>
            {dataUrl ? (
              <div className="photo-import-preview">
                <img src={dataUrl} alt="待导入图片预览" />
                <label>
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => void choose(event.target.files?.[0])} />
                  更换图片
                </label>
              </div>
            ) : (
              <label className="achievement-image-upload">
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => void choose(event.target.files?.[0])} />
                <span>＋</span>
                <strong>选择本地图片</strong>
                <small>单张最大 64 MB，支持 PNG、JPEG、WebP、GIF</small>
              </label>
            )}
          </div>
          <label className="field wide">
            <span>图片名称</span>
            <input required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} placeholder="给这张图片一个容易回忆的名字" />
          </label>
          <label className="field">
            <span>类别</span>
            <input required maxLength={80} list="photo-category-list" value={category} onChange={(event) => setCategory(event.target.value)} />
            <datalist id="photo-category-list">
              {categories.map((item) => (
                <option value={item} key={item} />
              ))}
            </datalist>
          </label>
          <label className="field">
            <span>拍摄时间</span>
            <input type="datetime-local" value={capturedAt} onChange={(event) => setCapturedAt(event.target.value)} />
          </label>
          <label className="field wide">
            <span>地点</span>
            <input maxLength={300} value={location} onChange={(event) => setLocation(event.target.value)} placeholder="例如：香港 · 西贡" />
          </label>
          <label className="field wide">
            <span>拍摄时的想法（可留空）</span>
            <textarea rows={4} maxLength={4000} value={captureThought} onChange={(event) => setCaptureThought(event.target.value)} placeholder="默认会创建一条空的‘拍摄时的想法’，以后可以继续追加感想。" />
          </label>
          {error && <p className="form-error wide">{error}</p>}
        </div>
        <div className="drawer-foot">
          <div />
          <div>
            <button type="button" className="secondary" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={saving || !dataUrl || !name.trim()}>
              {saving ? "正在归档…" : "保存到图片档案"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

export function PhotoDetails({ photo, reflections, categories, onClose, onUpdate, onUpdateCaptureThought, onAddReflection, onUpdateReflection, onDelete }: { photo: Photo; reflections: PhotoReflection[]; categories: string[]; onClose: () => void; onUpdate: (input: Partial<Pick<Photo, "name" | "category" | "capturedAt" | "location" | "latitude" | "longitude">>) => Promise<boolean>; onUpdateCaptureThought: (content: string) => Promise<boolean>; onAddReflection: (content: string, reflectedAt: string) => Promise<boolean>; onUpdateReflection: (reflectionId: string, content: string) => Promise<boolean>; onDelete: () => Promise<boolean> }) {
  const photoImageUrl = useAssetUrl(photoAssetUrl(photo.assetPath));
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(photo.name);
  const [category, setCategory] = useState(photo.category);
  const [capturedAt, setCapturedAt] = useState(toShanghaiDateTimeInput(photo.capturedAt));
  const [location, setLocation] = useState(photo.location);
  const [latitude, setLatitude] = useState(photo.latitude?.toString() || "");
  const [longitude, setLongitude] = useState(photo.longitude?.toString() || "");
  const captureReflection = reflections.find((reflection) => reflection.kind === "capture");
  const [captureThought, setCaptureThought] = useState(captureReflection?.content || "");
  const [editingCapture, setEditingCapture] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [adding, setAdding] = useState(false);
  const [content, setContent] = useState("");
  const [reflectedAt, setReflectedAt] = useState(toShanghaiDateTimeInput(new Date().toISOString()));
  const [originalOpen, setOriginalOpen] = useState(false);
  const [nameTooltip, setNameTooltip] = useState<{ x: number; y: number } | null>(null);
  const [editingReflectionId, setEditingReflectionId] = useState<string | null>(null);
  const [reflectionDraft, setReflectionDraft] = useState("");
  useEffect(() => {
    if (!originalOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOriginalOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [originalOpen]);
  const saveMetadata = async () => {
    if (
      await onUpdate({
        name: name.trim(),
        category: category.trim() || "未分类",
        capturedAt: capturedAt ? shanghaiDateTimeInputToIso(capturedAt) : null,
        location: location.trim(),
        latitude: latitude ? Number(latitude) : null,
        longitude: longitude ? Number(longitude) : null,
      })
    )
      setEditing(false);
  };
  const addReflection = async () => {
    if (await onAddReflection(content.trim(), shanghaiDateTimeInputToIso(reflectedAt))) {
      setContent("");
      setReflectedAt(toShanghaiDateTimeInput(new Date().toISOString()));
      setAdding(false);
    }
  };
  const saveCaptureThought = async () => {
    if (await onUpdateCaptureThought(captureThought)) setEditingCapture(false);
  };
  const editReflection = (reflection: PhotoReflection) => {
    setEditingReflectionId(reflection.id);
    setReflectionDraft(reflection.content);
  };
  const saveReflection = async () => {
    if (!editingReflectionId || !reflectionDraft.trim()) return;
    if (await onUpdateReflection(editingReflectionId, reflectionDraft.trim())) {
      setEditingReflectionId(null);
      setReflectionDraft("");
    }
  };
  return (
    <div className="overlay photo-detail-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="photo-detail" role="dialog" aria-modal="true" aria-labelledby={`photo-title-${photo.id}`}>
        <button className="close photo-detail-close" onClick={onClose}>
          ×
        </button>
        <button className="photo-detail-image" type="button" onClick={() => setOriginalOpen(true)} aria-label="打开原图预览">
          <img src={photoImageUrl} alt={photo.name} />
          <span>点击查看原图</span>
        </button>
        <div className="photo-detail-body">
          <div className="photo-detail-heading">
            <div className="photo-detail-title-copy">
              <span>{photo.category}</span>
              <h2
                id={`photo-title-${photo.id}`}
                tabIndex={0}
                onMouseMove={(event) => {
                  if (event.currentTarget.scrollWidth > event.currentTarget.clientWidth) setNameTooltip({ x: event.clientX + 14, y: event.clientY + 16 });
                }}
                onMouseLeave={() => setNameTooltip(null)}
                onBlur={() => setNameTooltip(null)}
                onFocus={(event) => {
                  if (event.currentTarget.scrollWidth > event.currentTarget.clientWidth) {
                    const bounds = event.currentTarget.getBoundingClientRect();
                    setNameTooltip({ x: bounds.left + 12, y: bounds.bottom + 8 });
                  }
                }}
              >
                {photo.name}
              </h2>
              <p>
                {photoTimeLabel(photo.capturedAt)}
                {photo.location ? ` · ${photo.location}` : ""}
              </p>
              {photo.latitude !== null && photo.longitude !== null && (
                <small>
                  GPS {photo.latitude.toFixed(6)}, {photo.longitude.toFixed(6)}
                </small>
              )}
            </div>
            <button className="secondary" onClick={() => setEditing((value) => !value)}>
              {editing ? "取消编辑" : "编辑信息"}
            </button>
          </div>
          {nameTooltip && <div className="photo-name-tooltip" style={{ left: nameTooltip.x, top: nameTooltip.y }}>{photo.name}</div>}
          {editing && (
            <div className="photo-metadata-form">
              <label className="field">
                <span>名称</span>
                <input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label className="field">
                <span>类别</span>
                <div className="photo-category-editor">
                  <select aria-label="选择已有类别" value={categories.includes(category) ? category : ""} onChange={(event) => event.target.value && setCategory(event.target.value)}>
                    <option value="">选择已有类别</option>
                    {categories.map((item) => (
                      <option value={item} key={item}>{item}</option>
                    ))}
                  </select>
                  <input maxLength={80} value={category} onChange={(event) => setCategory(event.target.value)} placeholder="也可以直接输入新类别" />
                </div>
              </label>
              <label className="field">
                <span>拍摄时间</span>
                <input type="datetime-local" value={capturedAt} onChange={(event) => setCapturedAt(event.target.value)} />
              </label>
              <label className="field">
                <span>地点</span>
                <input maxLength={300} value={location} onChange={(event) => setLocation(event.target.value)} />
              </label>
              <label className="field">
                <span>纬度</span>
                <input type="number" min={-90} max={90} step="any" value={latitude} onChange={(event) => setLatitude(event.target.value)} />
              </label>
              <label className="field">
                <span>经度</span>
                <input type="number" min={-180} max={180} step="any" value={longitude} onChange={(event) => setLongitude(event.target.value)} />
              </label>
              <button className="primary" disabled={!name.trim()} onClick={() => void saveMetadata()}>
                保存信息
              </button>
            </div>
          )}
          <div className="photo-capture-thought">
            <div>
              <span>拍摄时的想法</span>
              {editingCapture ? <textarea rows={4} maxLength={4000} value={captureThought} onChange={(event) => setCaptureThought(event.target.value)} /> : <p>{captureReflection?.content || "（当时没有留下文字）"}</p>}
            </div>
            {editingCapture ? (
              <div>
                <button
                  className="secondary"
                  onClick={() => {
                    setCaptureThought(captureReflection?.content || "");
                    setEditingCapture(false);
                  }}
                >
                  取消
                </button>
                <button className="primary" onClick={() => void saveCaptureThought()}>
                  保存
                </button>
              </div>
            ) : (
              <button className="secondary" onClick={() => setEditingCapture(true)}>
                编辑
              </button>
            )}
          </div>
          <div className="photo-reflection-head">
            <div>
              <p className="eyebrow">REFLECTION TIMELINE</p>
              <h3>后续感想</h3>
            </div>
            <button className="primary" onClick={() => setAdding(true)}>
              ＋ 新增感想
            </button>
          </div>
          {adding && (
            <div className="photo-reflection-form">
              <label className="field">
                <span>记录时间</span>
                <input type="datetime-local" value={reflectedAt} onChange={(event) => setReflectedAt(event.target.value)} />
              </label>
              <label className="field">
                <span>感想</span>
                <textarea autoFocus rows={4} maxLength={4000} value={content} onChange={(event) => setContent(event.target.value)} placeholder="此刻再看到这张图片，你想到了什么？" />
              </label>
              <div>
                <button className="secondary" onClick={() => setAdding(false)}>
                  取消
                </button>
                <button className="primary" disabled={!content.trim() || !reflectedAt} onClick={() => void addReflection()}>
                  保存感想
                </button>
              </div>
            </div>
          )}
          <div className="photo-timeline">
            {[...reflections]
              .filter((reflection) => reflection.kind === "reflection")
              .sort((a, b) => b.reflectedAt.localeCompare(a.reflectedAt))
              .map((reflection) => (
                <article key={reflection.id}>
                  <i />
                  <div className="photo-timeline-entry">
                    <header>
                      <span>{photoTimeLabel(reflection.reflectedAt)}</span>
                      {editingReflectionId !== reflection.id && <button className="text-button" onClick={() => editReflection(reflection)}>编辑</button>}
                    </header>
                    {editingReflectionId === reflection.id ? (
                      <div className="photo-reflection-edit">
                        <textarea autoFocus rows={4} maxLength={4000} value={reflectionDraft} onChange={(event) => setReflectionDraft(event.target.value)} />
                        <div>
                          <button className="secondary" onClick={() => setEditingReflectionId(null)}>取消</button>
                          <button className="primary" disabled={!reflectionDraft.trim()} onClick={() => void saveReflection()}>保存</button>
                        </div>
                      </div>
                    ) : <p>{reflection.content}</p>}
                  </div>
                </article>
              ))}
          </div>
          <div className="photo-delete-zone">
            {confirmDelete ? (
              <span className="delete-confirm">
                将永久删除原图、缩略图和全部感想。确定？ <button onClick={() => void onDelete()}>确认删除</button>
                <button onClick={() => setConfirmDelete(false)}>取消</button>
              </span>
            ) : (
              <button className="danger-link" onClick={() => setConfirmDelete(true)}>
                删除这张图片
              </button>
            )}
          </div>
        </div>
      </section>
      {originalOpen && (
        <div className="photo-original-overlay" role="dialog" aria-modal="true" aria-label={`${photo.name} 原图`} onMouseDown={(event) => event.target === event.currentTarget && setOriginalOpen(false)}>
          <button className="close photo-original-close" onClick={() => setOriginalOpen(false)}>×</button>
          <img src={photoImageUrl} alt={photo.name} />
        </div>
      )}
    </div>
  );
}

function AchievementIcon({ achievement, preview, thumbnail = false }: { achievement?: Achievement; preview?: { type: "preset" | "upload"; value: string }; thumbnail?: boolean }) {
  const icon = preview || achievement?.icon || { type: "preset" as const, value: "🏆" };
  return icon.type === "upload" ? <AssetImage src={icon.value.startsWith("data:") ? icon.value : achievementAssetUrl(icon.value, thumbnail)} alt="" eager={!thumbnail} /> : <span>{icon.value}</span>;
}

function AchievementsView({ state, onCreate, onView, onEdit, onToggle }: { state: AppState; onCreate: () => void; onView: (achievement: Achievement) => void; onEdit: (achievement: Achievement) => void; onToggle: (achievement: Achievement) => void }) {
  const [filter, setFilter] = useState<"all" | "achieved" | "locked">("all");
  const [sort, setSort] = useState<AchievementSort>("achievedAt");
  const totalExperience = state.achievements.filter((achievement) => achievement.status === "achieved").reduce((sum, achievement) => sum + achievement.experience, 0);
  const level = achievementLevelForExperience(totalExperience);
  const achievedCount = state.achievements.filter((achievement) => achievement.status === "achieved").length;
  const achievements = state.achievements.filter((achievement) => filter === "all" || achievement.status === filter).sort((a, b) => compareAchievements(a, b, sort));
  return (
    <div className="content-stack achievement-page">
      <section className={cn("achievement-hero", `tier-${level.tier.id}`)}>
        <div className="level-emblem">
          <span>LV</span>
          <strong>{level.level}</strong>
        </div>
        <div className="level-copy">
          <p className="eyebrow">ACHIEVEMENT LEVEL</p>
          <h2>
            {level.tier.name} · 等级 {level.level}
          </h2>
          <p>每一次达成都在积累你的个人轨迹。</p>
          <div className="level-progress">
            <i style={{ width: `${level.progress}%` }} />
          </div>
          <div className="level-progress-label">
            <span>
              {level.experienceInLevel} / {level.experienceForNext} XP
            </span>
            <span>
              距离等级 {level.level + 1} 还需 {level.experienceForNext - level.experienceInLevel} XP
            </span>
          </div>
        </div>
        <div className="achievement-summary">
          <div>
            <strong>{totalExperience}</strong>
            <span>总经验</span>
          </div>
          <div>
            <strong>{achievedCount}</strong>
            <span>已达成</span>
          </div>
          <div>
            <strong>{state.achievements.length - achievedCount}</strong>
            <span>待解锁</span>
          </div>
        </div>
      </section>
      <section className="achievement-toolbar">
        <div>
          <h2>我的成就</h2>
          <span>用你认可的方式定义值得纪念的节点</span>
        </div>
        <div className="achievement-toolbar-controls">
          <div className="achievement-filters">
            <button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>
              全部 {state.achievements.length}
            </button>
            <button className={filter === "achieved" ? "active" : ""} onClick={() => setFilter("achieved")}>
              已达成 {achievedCount}
            </button>
            <button className={filter === "locked" ? "active" : ""} onClick={() => setFilter("locked")}>
              待解锁 {state.achievements.length - achievedCount}
            </button>
          </div>
          <label className="achievement-sort">
            <span>排序</span>
            <select value={sort} onChange={(event) => setSort(event.target.value as AchievementSort)}>
              <option value="achievedAt">达成时间（最新）</option>
              <option value="rarity">稀有度（高到低）</option>
            </select>
          </label>
        </div>
      </section>
      {achievements.length ? (
        <section className="achievement-grid">
          {achievements.map((achievement) => {
            const rarity = achievementRarityForExperience(achievement.experience);
            return (
              <article
                className={cn("achievement-card", achievement.status, `rarity-${rarity.id}`)}
                key={achievement.id}
                role="button"
                tabIndex={0}
                aria-label={`查看成就：${achievement.name}`}
                onClick={() => onView(achievement)}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    onView(achievement);
                  }
                }}
              >
                {achievement.imagePath && (
                  <div className="achievement-cover">
                    <AssetImage src={achievementAssetUrl(achievement.imagePath, true)} alt="" />
                  </div>
                )}
                <div className="achievement-card-body">
                  <div className="achievement-card-head">
                    <div className="achievement-icon">
                      <AchievementIcon achievement={achievement} thumbnail />
                    </div>
                    <div>
                      <span className="achievement-status">{achievement.status === "achieved" ? "✓ 已达成" : "尚未达成"}</span>
                      <h3>{achievement.name}</h3>
                    </div>
                    <button
                      className="more"
                      onClick={(event) => {
                        event.stopPropagation();
                        onEdit(achievement);
                      }}
                      aria-label={`编辑 ${achievement.name}`}
                    >
                      •••
                    </button>
                  </div>
                  <div className="achievement-rewards">
                    <span className="achievement-rarity" title={`稀有度：${rarity.name}`}>
                      {rarity.name}
                    </span>
                    <span className="achievement-xp">+{achievement.experience} XP</span>
                  </div>
                  <div className="achievement-condition">
                    <span>达成条件</span>
                    <p>{achievement.condition}</p>
                  </div>
                  <div className="achievement-achieved-time">
                    <span>达成时间</span>
                    <strong>{achievementTimeLabel(achievement.achievedAt)}</strong>
                  </div>
                  <div className="achievement-card-foot">
                    <span>点击查看详情</span>
                    <button
                      className={achievement.status === "achieved" ? "secondary" : "primary"}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggle(achievement);
                      }}
                    >
                      {achievement.status === "achieved" ? "撤销达成" : "标记达成"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      ) : (
        <section className="panel achievement-empty">
          <span>🏆</span>
          <h2>{state.achievements.length ? "这个筛选下还没有成就" : "定义你的第一个成就"}</h2>
          <p>{state.achievements.length ? "切换筛选条件查看其他成就。" : "它可以是一次远行、一段坚持，或任何你认为值得纪念的时刻。"}</p>
          {!state.achievements.length && (
            <button className="primary" onClick={onCreate}>
              ＋ 创建成就
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function AchievementDetails({ achievement, onClose }: { achievement: Achievement; onClose: () => void }) {
  const rarity = achievementRarityForExperience(achievement.experience);
  return (
    <div className="overlay achievement-detail-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <section className={cn("achievement-detail", `rarity-${rarity.id}`)} role="dialog" aria-modal="true" aria-labelledby={`achievement-detail-${achievement.id}`}>
        <button className="close achievement-detail-close" autoFocus onClick={onClose} aria-label="关闭成就详情">
          ×
        </button>
        {achievement.imagePath && (
          <div className="achievement-detail-cover">
            <AssetImage src={achievementAssetUrl(achievement.imagePath)} alt={`${achievement.name}展示图片`} eager />
          </div>
        )}
        <div className="achievement-detail-body">
          <div className="achievement-detail-heading">
            <div className="achievement-icon">
              <AchievementIcon achievement={achievement} />
            </div>
            <div>
              <span className="achievement-status">{achievement.status === "achieved" ? "✓ 已达成" : "尚未达成"}</span>
              <h2 id={`achievement-detail-${achievement.id}`}>{achievement.name}</h2>
            </div>
          </div>
          <div className="achievement-rewards">
            <span className="achievement-rarity">{rarity.name}</span>
            <span className="achievement-xp">+{achievement.experience} XP</span>
          </div>
          <div className="achievement-detail-section">
            <span>达成条件</span>
            <p>{achievement.condition}</p>
          </div>
          <div className="achievement-detail-section">
            <span>成就介绍</span>
            <p>{achievement.description || "暂无成就介绍"}</p>
          </div>
          <dl className="achievement-detail-meta">
            <div>
              <dt>达成时间</dt>
              <dd>{achievementTimeLabel(achievement.achievedAt)}</dd>
            </div>
            <div>
              <dt>创建时间</dt>
              <dd>{achievementTimeLabel(achievement.createdAt)}</dd>
            </div>
            <div>
              <dt>当前状态</dt>
              <dd>{achievement.status === "achieved" ? "已达成" : "待解锁"}</dd>
            </div>
            <div>
              <dt>稀有度</dt>
              <dd>{rarity.name}</dd>
            </div>
          </dl>
          <div className="achievement-detail-foot">
            <span>此页面仅供查看</span>
            <button className="secondary" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      reject(new Error("仅支持 PNG、JPEG、WebP 或 GIF 图片"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("无法读取图片"));
    reader.readAsDataURL(file);
  });
}

function AchievementEditor({ achievement, photos, onClose, onSave, onDelete }: { achievement?: Achievement; photos: Photo[]; onClose: () => void; onSave: (value: AchievementDraft) => Promise<boolean>; onDelete?: () => Promise<boolean> }) {
  const [name, setName] = useState(achievement?.name || "");
  const [condition, setCondition] = useState(achievement?.condition || "");
  const [description, setDescription] = useState(achievement?.description || "");
  const [experience, setExperience] = useState(achievement?.experience || 100);
  const [status, setStatus] = useState<Achievement["status"]>(achievement?.status || "locked");
  const [achievedTime, setAchievedTime] = useState(toLocalDateTimeInput(achievement?.achievedAt || null));
  const [icon, setIcon] = useState<Achievement["icon"]>(achievement?.icon || { type: "preset", value: "🏆" });
  const [iconUpload, setIconUpload] = useState<string | null>(null);
  const [imagePath, setImagePath] = useState<string | null>(achievement?.imagePath || null);
  const [imageUpload, setImageUpload] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [photoPicker, setPhotoPicker] = useState(false);
  const chooseFile = async (file: File | undefined, kind: "icon" | "image") => {
    if (!file) return;
    try {
      const value = await readImageFile(file);
      setError("");
      if (kind === "icon") {
        setIconUpload(value);
        setIcon({ type: "upload", value });
      } else setImageUpload(value);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "图片读取失败");
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const saved = await onSave({
      name: name.trim(),
      condition: condition.trim(),
      description: description.trim(),
      experience,
      icon: iconUpload ? { type: "upload", value: iconUpload } : icon,
      imagePath,
      status,
      achievedAt: status === "achieved" && achievedTime ? new Date(achievedTime).toISOString() : null,
      iconUpload,
      imageUpload,
    });
    if (!saved) setSaving(false);
  };
  const iconPreview = iconUpload ? { type: "upload" as const, value: iconUpload } : icon;
  const imagePreview = imageUpload || (imagePath ? achievementAssetUrl(imagePath, true) : null);
  const imagePreviewUrl = useAssetUrl(imagePreview);
  const selectArchivedPhoto = (photo: Photo) => {
    setImagePath(photo.assetPath);
    setImageUpload(null);
  };
  const rarity = achievementRarityForExperience(experience);
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}>
      <form className="drawer achievement-drawer" onSubmit={submit}>
        <div className="drawer-head">
          <div>
            <p className="eyebrow">{achievement ? "编辑成就" : "新建成就"}</p>
            <h2>{achievement?.name || "定义一个值得纪念的节点"}</h2>
          </div>
          <button type="button" className="close" disabled={saving} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="form-body">
          <label className="field wide">
            <span>成就名称</span>
            <input autoFocus required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：第一次独自远行" />
          </label>
          <label className="field wide">
            <span>达成条件</span>
            <textarea required rows={3} maxLength={1000} value={condition} onChange={(event) => setCondition(event.target.value)} placeholder="什么情况下算达成？尽量写得清楚可判断" />
          </label>
          <label className="field wide">
            <span>成就介绍</span>
            <textarea rows={3} maxLength={3000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="记录它为什么重要、背后的故事或纪念意义" />
          </label>
          <div className="field wide">
            <span>成就图标</span>
            <div className="achievement-icon-picker">
              {achievementPresetIcons.map((preset) => (
                <button
                  type="button"
                  key={preset}
                  className={!iconUpload && icon.type === "preset" && icon.value === preset ? "active" : ""}
                  onClick={() => {
                    setIcon({ type: "preset", value: preset });
                    setIconUpload(null);
                  }}
                >
                  {preset}
                </button>
              ))}
              <label className={cn("custom-icon-upload", icon.type === "upload" && "active")}>
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => void chooseFile(event.target.files?.[0], "icon")} />
                <AchievementIcon achievement={achievement} preview={iconPreview} />
                <small>上传</small>
              </label>
            </div>
          </div>
          <label className="field">
            <span>经验值</span>
            <input type="number" required min={1} max={10000} value={experience} onChange={(event) => setExperience(Number(event.target.value))} />
            <small className={cn("rarity-preview", `rarity-${rarity.id}`)}>当前稀有度：{rarity.name}</small>
          </label>
          <div className="field">
            <span>快速选择</span>
            <div className="xp-presets">
              {[50, 100, 200, 300, 500, 1000].map((value) => (
                <button type="button" key={value} className={experience === value ? "active" : ""} onClick={() => setExperience(value)}>
                  {value}
                </button>
              ))}
            </div>
          </div>
          <label className="field">
            <span>达成状态</span>
            <select
              value={status}
              onChange={(event) => {
                const next = event.target.value as Achievement["status"];
                setStatus(next);
                if (next === "achieved" && !achievedTime) setAchievedTime(toLocalDateTimeInput(new Date().toISOString()));
              }}
            >
              <option value="locked">待解锁</option>
              <option value="achieved">已达成</option>
            </select>
          </label>
          <label className="field">
            <span>达成时间</span>
            <input type="datetime-local" required={status === "achieved"} disabled={status !== "achieved"} value={achievedTime} onChange={(event) => setAchievedTime(event.target.value)} />
            <small>{status === "achieved" ? "可填写过去的实际达成时间" : "选择已达成后即可填写"}</small>
          </label>
          <div className="field wide">
            <span>展示图片（可选）</span>
            {photos.length > 0 && (
              <button type="button" className="secondary achievement-photo-picker-button" onClick={() => setPhotoPicker(true)}>
                ▧ 从图片档案选择（{photos.length}）
              </button>
            )}
            {imagePreview ? (
              <div className="achievement-image-preview">
                <PreviewImage src={imagePreviewUrl} alt="成就展示预览" eager />
                <button
                  type="button"
                  onClick={() => {
                    setImageUpload(null);
                    setImagePath(null);
                  }}
                >
                  移除图片
                </button>
              </div>
            ) : (
              <label className="achievement-image-upload">
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => void chooseFile(event.target.files?.[0], "image")} />
                <span>＋</span>
                <strong>从本地上传纪念图片</strong>
                <small>支持手机原图，较大图片上传时间会更久</small>
              </label>
            )}
            {imagePreview && (
              <label className="replace-image">
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={(event) => void chooseFile(event.target.files?.[0], "image")} />
                从本地更换
              </label>
            )}
          </div>
          {error && <p className="form-error wide">{error}</p>}
        </div>
        <div className="drawer-foot">
          <div>
            {achievement && onDelete && (
              <>
                {confirmDelete ? (
                  <span className="delete-confirm">
                    确定删除？{" "}
                    <button type="button" onClick={() => void onDelete()}>
                      确认
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)}>
                      取消
                    </button>
                  </span>
                ) : (
                  <button type="button" className="danger-link" onClick={() => setConfirmDelete(true)}>
                    删除成就
                  </button>
                )}
              </>
            )}
          </div>
          <div>
            <button type="button" className="secondary" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={saving || !name.trim() || !condition.trim() || (status === "achieved" && !achievedTime)}>
              {saving ? "保存中…" : "保存成就"}
            </button>
          </div>
        </div>
      </form>
      {photoPicker && (
        <AchievementPhotoPicker
          photos={photos}
          selectedPath={!imageUpload ? imagePath : null}
          onClose={() => setPhotoPicker(false)}
          onSelect={(photo) => {
            selectArchivedPhoto(photo);
            setPhotoPicker(false);
          }}
        />
      )}
    </div>
  );
}

function AchievementPhotoPicker({ photos, selectedPath, onClose, onSelect }: { photos: Photo[]; selectedPath: string | null; onClose: () => void; onSelect: (photo: Photo) => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("全部");
  const categories = useMemo(() => [...new Set(photos.map((photo) => photo.category))].sort((a, b) => a.localeCompare(b, "zh-CN")), [photos]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = useMemo(() => photos.filter((photo) => (category === "全部" || photo.category === category) && (!normalizedQuery || `${photo.name} ${photo.category} ${photo.location}`.toLocaleLowerCase().includes(normalizedQuery))), [category, normalizedQuery, photos]);
  return (
    <div className="overlay achievement-photo-picker-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="achievement-photo-picker" role="dialog" aria-modal="true">
        <div className="drawer-head">
          <div>
            <p className="eyebrow">PHOTO ARCHIVE</p>
            <h2>选择成就展示图片</h2>
          </div>
          <button type="button" className="close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="achievement-photo-picker-tools">
          <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索名称、类别或地点" />
          <select value={category} onChange={(event) => setCategory(event.target.value)}>
            <option>全部</option>
            {categories.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </div>
        <div className="achievement-photo-picker-grid" key={`${category}\u0000${normalizedQuery}`}>
          {visible.map((photo) => (
            <button type="button" key={photo.id} className={selectedPath === photo.assetPath ? "active" : ""} onClick={() => onSelect(photo)}>
              <AssetImage src={photoAssetUrl(photo.assetPath, true)} alt="" />
              <span>{photo.name}</span>
              <small>{photo.category}</small>
            </button>
          ))}
        </div>
        {!visible.length && <p className="photo-picker-empty">没有匹配的图片</p>}
      </section>
    </div>
  );
}

function ProjectsView({ state, today, onEdit, onOpenTasks }: { state: AppState; today: string; onEdit: (project: Project | "new") => void; onOpenTasks: (id: string) => void }) {
  return (
    <div className="project-grid">
      {state.projects.map((project) => {
        const tasks = state.tasks.filter((task) => task.projectId === project.id);
        const progress = projectProgressFor(tasks, state.history, today);
        return (
          <article className="panel project-card" key={project.id}>
            <div className="project-color" style={{ background: project.color }} />
            <div className="project-card-head">
              <div>
                <span className={cn("project-status", project.status)}>{project.status === "active" ? "进行中" : "已归档"}</span>
                <h2>{project.name}</h2>
              </div>
              <button className="more" aria-label={`编辑${project.name}`} onClick={() => onEdit(project)}>
                •••
              </button>
            </div>
            <p>{project.description || "暂无项目说明"}</p>
            <div className="project-delivery-head">
              <div>
                <span>项目进度</span>
                <strong>{progress.deliverableRate === null ? "持续型项目" : `${progress.deliverableRate}%`}</strong>
              </div>
              <small>{progress.deliverableTotal ? `${progress.deliverableCompleted} / ${progress.deliverableTotal} 项完成` : "暂无一次性任务"}</small>
            </div>
            <div className={cn("progress", progress.deliverableRate === null && "continuous")}>
              <i
                style={{
                  width: `${progress.deliverableRate ?? 100}%`,
                  background: project.color,
                }}
              />
            </div>
            {progress.recurringTasks > 0 && (
              <div className="project-cycle-summary">
                <span className="project-cycle-icon">↻</span>
                <div>
                  <strong>周期执行 · 近 30 天</strong>
                  <small>{progress.recurringTasks} 个周期任务</small>
                </div>
                <div className="project-cycle-rate">
                  <strong>{progress.recurringRate === null ? "—" : `${progress.recurringRate}%`}</strong>
                  <small>{progress.recurringExpected ? `${progress.recurringCompleted} / ${progress.recurringExpected} 次完成` : "窗口内暂无实例"}</small>
                </div>
              </div>
            )}
            <button className="project-link" onClick={() => onOpenTasks(project.id)}>
              查看项目任务 <span>→</span>
            </button>
          </article>
        );
      })}
      <button className="new-project-card" onClick={() => onEdit("new")}>
        <span>＋</span>
        <strong>创建新项目</strong>
        <small>为相关任务建立清晰边界</small>
      </button>
    </div>
  );
}

function SettingsView({ state, mobile = false, cloudStatus, onCloudStatusChange, onOpenTheme, onCloseBehavior, onShowLaunchCover, onPasswordPromptMode, onLockStatusChange, onValidate, onBackup, onRestore }: { state: AppState; mobile?: boolean; cloudStatus: DayflowCloudStatus | null; onCloudStatusChange: (status: DayflowCloudStatus) => void; onOpenTheme: () => void; onCloseBehavior: (behavior: AppState["settings"]["closeBehavior"]) => Promise<boolean>; onShowLaunchCover: (enabled: boolean) => Promise<boolean>; onPasswordPromptMode: (mode: AppState["settings"]["passwordPromptMode"]) => Promise<boolean>; onLockStatusChange: (status: DayflowLockStatus) => void; onValidate: () => void; onBackup: () => Promise<{ directory?: string; name?: string }>; onRestore: (name: string) => Promise<{ safetyBackup: { name: string }; version: string }> }) {
  const sqliteActive = state.version.startsWith("db:");
  const remoteMode = cloudStatus?.mode === "remote";
  const [diagnostics, setDiagnostics] = useState<DayflowDiagnostics | null>(null);
  const [backups, setBackups] = useState<DayflowBackupSummary[]>([]);
  const [restoreCandidate, setRestoreCandidate] = useState<string | null>(null);
  const [busy, setBusy] = useState<"backup" | "restore" | "diagnostics" | "lock" | null>(null);
  const [message, setMessage] = useState("");
  const [lock, setLock] = useState<DayflowLockStatus>({
    enabled: false,
    locked: false,
  });
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const refreshDiagnostics = useCallback(() => {
    void window.dayflowDesktop
      ?.diagnostics()
      .then(setDiagnostics)
      .catch((error) => setMessage(error instanceof Error ? error.message : "无法读取诊断信息"));
  }, []);
  const refreshBackups = useCallback(() => {
    void window.dayflowDesktop
      ?.execute({ type: "maintenance.listBackups" })
      .then((response) => setBackups(response.result as DayflowBackupSummary[]))
      .catch((error) => setMessage(error instanceof Error ? error.message : "无法读取备份列表"));
  }, []);
  const refreshLock = useCallback(() => {
    void window.dayflowDesktop
      ?.lockStatus()
      .then((status) => {
        setLock(status);
        onLockStatusChange(status);
      })
      .catch((error) => setMessage(error instanceof Error ? error.message : "无法读取密码状态"));
  }, [onLockStatusChange]);
  useEffect(() => {
    refreshBackups();
    if (!mobile) {
      refreshDiagnostics();
      refreshLock();
    }
  }, [mobile, refreshBackups, refreshDiagnostics, refreshLock]);
  const openDirectory = async (kind: DayflowDirectoryKind) => {
    try {
      await window.dayflowDesktop?.openDirectory(kind);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法打开目录");
    }
  };
  const createBackup = async () => {
    setBusy("backup");
    setMessage("");
    try {
      const result = await onBackup();
      setMessage(result.directory ? `完整备份已创建：${result.directory}` : `云端完整备份已创建：${result.name || "快照"}`);
      refreshBackups();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "完整备份失败");
    } finally {
      setBusy(null);
    }
  };
  const restoreBackup = async (name: string) => {
    setBusy("restore");
    setMessage("");
    try {
      const result = await onRestore(name);
      setRestoreCandidate(null);
      setMessage(`恢复完成；恢复前数据已自动保存为 ${result.safetyBackup.name}`);
      refreshBackups();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "备份恢复失败，当前数据未被替换");
    } finally {
      setBusy(null);
    }
  };
  const exportDiagnostics = async () => {
    setBusy("diagnostics");
    setMessage("");
    try {
      const result = await window.dayflowDesktop?.exportDiagnostics();
      setMessage(result ? `诊断文件已导出：${result.path}` : "诊断导出不可用");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "诊断导出失败");
    } finally {
      setBusy(null);
    }
  };
  const clearPasswordFields = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  };
  const savePassword = async () => {
    setMessage("");
    if (newPassword.length < 4) {
      setMessage("新密码至少需要 4 个字符");
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage("两次输入的新密码不一致");
      return;
    }
    setBusy("lock");
    try {
      const status = await window.dayflowDesktop?.setLockPassword({
        ...(lock.enabled ? { currentPassword } : {}),
        newPassword,
      });
      if (!status) throw new Error("密码设置仅在独立窗口中可用");
      setLock(status);
      onLockStatusChange(status);
      clearPasswordFields();
      setMessage(lock.enabled ? "进入密码已更新" : "进入密码已启用，下次启动时生效");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法保存密码");
    } finally {
      setBusy(null);
    }
  };
  const disablePassword = async () => {
    setMessage("");
    setBusy("lock");
    try {
      const status = await window.dayflowDesktop?.setLockPassword({
        currentPassword,
        newPassword: null,
      });
      if (!status) throw new Error("密码设置仅在独立窗口中可用");
      setLock(status);
      onLockStatusChange(status);
      clearPasswordFields();
      setMessage("进入密码已关闭");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "无法关闭密码");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="settings-grid">
      <h2 className="settings-section-title">外观与窗口</h2>
      <section className="panel theme-settings-card">
        <div className="theme-settings-preview" style={{ background: state.settings.themeColor }}>
          <span>D</span>
        </div>
        <div>
          <p className="eyebrow">界面主题</p>
          <h2>同步调整整个 Dayflow</h2>
          <p>
            当前主题色 {state.settings.themeColor}
            。侧栏、按钮、强调元素、窗口底色和启动封面遮罩会一起变化。
          </p>
        </div>
        <button className="secondary" onClick={onOpenTheme}>
          调整主题颜色
        </button>
      </section>
      {!mobile && (<>
      <section className="panel close-settings-card">
        <div>
          <p className="eyebrow">窗口关闭方式</p>
          <h2>点击关闭按钮时</h2>
          <p>托盘模式会保持 Dayflow 在后台运行，可从系统托盘重新打开。</p>
        </div>
        <div className="close-behavior-options" role="radiogroup" aria-label="窗口关闭方式">
          {(
            [
              ["ask", "每次询问", "关闭时再选择"],
              ["tray", "最小化到托盘", "隐藏窗口，保留运行"],
              ["quit", "直接退出", "立即结束 Dayflow"],
            ] as const
          ).map(([value, label, description]) => (
            <button type="button" role="radio" aria-checked={state.settings.closeBehavior === value} className={state.settings.closeBehavior === value ? "active" : ""} key={value} onClick={() => void onCloseBehavior(value)}>
              <span>
                <strong>{label}</strong>
                <small>{description}</small>
              </span>
              <i />
            </button>
          ))}
        </div>
      </section>
      <section className="panel launch-settings-card">
        <div>
          <p className="eyebrow">启动页面</p>
          <h2>打开软件时</h2>
          <p>{lock.enabled ? "进入密码已启用，因此启动封面会保持开启。" : "可以先查看今日封面，也可以直接进入今日页面。"}</p>
        </div>
        <div className="close-behavior-options two-options" role="radiogroup" aria-label="启动时是否进入封面">
          {([
            [true, "进入封面", "查看遗留和今日安排"],
            [false, "直接进入", "跳过启动封面"],
          ] as const).map(([value, label, description]) => (
            <button type="button" role="radio" aria-checked={state.settings.showLaunchCover === value} className={state.settings.showLaunchCover === value ? "active" : ""} disabled={!value && lock.enabled} key={String(value)} onClick={() => void onShowLaunchCover(value)}>
              <span><strong>{label}</strong><small>{description}</small></span>
              <i />
            </button>
          ))}
        </div>
      </section>
      </>)}

      <h2 className="settings-section-title">云端同步</h2>
      <CloudSyncSettings
        status={cloudStatus}
        onStatusChange={onCloudStatusChange}
        onError={(text) => setMessage(text)}
      />

      <h2 className="settings-section-title">隐私与数据</h2>
      {!mobile && (<>
      <section className="panel security-card">
        <div className="security-head">
          <div className="settings-icon">⌁</div>
          <div>
            <p className="eyebrow">进入保护</p>
            <h2>{lock.enabled ? "已设置进入密码" : "当前无密码"}</h2>
            <p>启用后会自动开启启动封面。密码不会写入业务数据库；此功能不加密本地数据文件。</p>
          </div>
        </div>
        <div className="password-prompt-settings">
          <div>
            <strong>密码确认频率</strong>
            <small>{lock.enabled ? "选择本次软件启动只确认一次，或每次从托盘重新打开都确认。" : "启用密码后此设置生效。"}</small>
          </div>
          <div className="close-behavior-options two-options" role="radiogroup" aria-label="密码确认频率">
            {([
              ["app_start", "单次启动确认", "退出软件前不再询问"],
              ["tray_restore", "托盘打开确认", "每次从托盘恢复都询问"],
            ] as const).map(([value, label, description]) => (
              <button type="button" role="radio" aria-checked={state.settings.passwordPromptMode === value} className={state.settings.passwordPromptMode === value ? "active" : ""} key={value} onClick={() => void onPasswordPromptMode(value)}>
                <span><strong>{label}</strong><small>{description}</small></span>
                <i />
              </button>
            ))}
          </div>
        </div>
        <div className="security-fields">
          {lock.enabled && (
            <label className="field">
              <span>当前密码</span>
              <input type="password" autoComplete="current-password" maxLength={128} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
            </label>
          )}
          <label className="field">
            <span>{lock.enabled ? "新密码" : "设置密码"}</span>
            <input type="password" autoComplete="new-password" minLength={4} maxLength={128} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="至少 4 个字符" />
          </label>
          <label className="field">
            <span>确认新密码</span>
            <input type="password" autoComplete="new-password" minLength={4} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
          </label>
        </div>
        <div className="settings-actions">
          <button className="primary" disabled={busy !== null || !newPassword || (lock.enabled && !currentPassword)} onClick={() => void savePassword()}>
            {busy === "lock" ? "正在保存…" : lock.enabled ? "更新密码" : "启用密码"}
          </button>
          {lock.enabled && (
            <button className="secondary" disabled={busy !== null || !currentPassword} onClick={() => void disablePassword()}>
              关闭密码
            </button>
          )}
        </div>
      </section>
      </>)}
      <section className="panel settings-card">
        <div className="settings-icon">✓</div>
        <div>
          <p className="eyebrow">数据状态</p>
          <h2>{remoteMode ? "云端 SQLite 同步正常" : sqliteActive ? "SQLite 数据库连接正常" : "YAML 文件连接正常"}</h2>
          <p>
            {remoteMode
              ? "任务、项目、成就、设置和历史记录由云端服务器保存，本机不保存业务数据的写入副本。"
              : sqliteActive
                ? "任务、项目、成就、设置和历史记录由本地事务数据库保存。"
                : "任务、项目、成就、设置和历史记录均由本地文件保存。"}
          </p>
        </div>
        <button className="secondary" onClick={onValidate}>
          立即校验
        </button>
      </section>
      <section className="panel settings-list">
        <h2>{remoteMode ? "连接配置" : "本地配置"}</h2>
        <div>
          <span>时区</span>
          <strong>{state.settings.timezone}</strong>
        </div>
        <div>
          <span>每周开始日</span>
          <strong>星期一</strong>
        </div>
        <div>
          <span>{sqliteActive ? "完整快照" : "滚动备份"}</span>
          <strong>{sqliteActive ? "最多 5 份" : `每文件 ${state.settings.backupLimit} 份`}</strong>
        </div>
        <div>
          <span>数据版本</span>
          <code>{state.version}</code>
        </div>
        {remoteMode && cloudStatus?.endpoint && (
          <div>
            <span>云端服务器</span>
            <code title={cloudStatus.endpoint}>{cloudStatus.endpoint}</code>
          </div>
        )}
      </section>

      <h2 className="settings-section-title">备份与维护</h2>
      <section className="panel backup-card">
        <p className="eyebrow">{remoteMode ? "云端完整快照 · 最多 5 份" : "完整快照 · 最多 5 份"}</p>
        <h2>备份与恢复全部数据</h2>
        <p>
          {remoteMode ? "快照由云端服务器生成，包含 SQLite 数据库和上传资源；恢复前仍会自动保存当前状态。" : <>
          快照包含{sqliteActive ? "SQLite 数据库" : "五个 YAML 文件"}
          和上传资源；新增第 6 份时自动删除最早的一份。恢复前还会自动保存当前状态。
          </>}
        </p>
        <div className="settings-actions">
          <button className="primary" disabled={busy !== null} onClick={() => void createBackup()}>
            {busy === "backup" ? "正在备份…" : "立即完整备份"}
          </button>
          {!mobile && (
            <button className="secondary" disabled={remoteMode} title={remoteMode ? "快照保存在云端服务器" : undefined} onClick={() => void openDirectory("backups")}>
              打开备份目录
            </button>
          )}
        </div>
        <div className="backup-list">
          {backups.length ? (
            backups.map((backup) => (
              <div className={cn("backup-row", !backup.valid && "invalid")} key={backup.name}>
                <div>
                  <strong>
                    {new Intl.DateTimeFormat("zh-CN", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(new Date(backup.createdAt))}
                  </strong>
                  <small>{backup.valid ? `数据版本 ${backup.version || "未知"}` : backup.reason || "快照无效"}</small>
                </div>
                {restoreCandidate === backup.name ? (
                  <div className="restore-confirm">
                    <span>将替换当前全部数据</span>
                    <button className="secondary" disabled={busy !== null} onClick={() => setRestoreCandidate(null)}>
                      取消
                    </button>
                    <button className="danger-button" disabled={busy !== null} onClick={() => void restoreBackup(backup.name)}>
                      {busy === "restore" ? "正在恢复…" : "确认恢复"}
                    </button>
                  </div>
                ) : (
                  <button className="text-button" disabled={!backup.valid || busy !== null} onClick={() => setRestoreCandidate(backup.name)}>
                    恢复
                  </button>
                )}
              </div>
            ))
          ) : (
            <p className="backup-empty">还没有完整备份</p>
          )}
        </div>
      </section>
      <section className="panel file-list">
        <h2>{remoteMode ? "数据源" : "唯一数据源"}</h2>
        {remoteMode ? (
          <div>
            <span className="file-icon">DB</span>
            <div>
              <strong>云端 SQLite</strong>
              <small>{cloudStatus?.endpoint || "由云端 API 管理"}</small>
            </div>
            <span>已连接</span>
          </div>
        ) : (
          (sqliteActive ? ["dayflow.sqlite3"] : ["tasks.yaml", "projects.yaml", "achievements.yaml", "settings.yaml", "history.yaml"]).map((file) => (
            <div key={file}>
              <span className="file-icon">{sqliteActive ? "DB" : "Y"}</span>
              <div>
                <strong>{file}</strong>
                <small>data/{file}</small>
              </div>
              <span>有效</span>
            </div>
          ))
        )}
      </section>

      {!mobile && (<>
      <h2 className="settings-section-title">诊断与自动化</h2>
      <section className="panel diagnostics-card">
        <div className="diagnostics-head">
          <div>
            <p className="eyebrow">关于与诊断</p>
            <h2>Dayflow {diagnostics?.appVersion || "…"}</h2>
          </div>
          <button className="icon-button" aria-label="刷新诊断" onClick={refreshDiagnostics}>
            ↻
          </button>
        </div>
        {diagnostics && (
          <div className="diagnostics-list">
            <div>
              <span>运行环境</span>
              <strong>
                Electron {diagnostics.electronVersion} · {diagnostics.architecture}
              </strong>
            </div>
            <div>
              <span>安装模式</span>
              <strong>{diagnostics.packaged ? "Windows 安装版" : "开发模式"}</strong>
            </div>
            <div>
              <span>数据后端</span>
              <strong>{diagnostics.backendMode === "remote" ? "云端 SQLite" : `本地 ${diagnostics.storageEngine.toUpperCase()}`}</strong>
            </div>
            <div>
              <span>配置来源</span>
              <strong>{diagnostics.storageSource === "remote" ? "云端服务器" : diagnostics.storageSource}</strong>
            </div>
            {diagnostics.backendMode === "remote" && diagnostics.cloud?.endpoint && (
              <div className="path-value">
                <span>云端服务器</span>
                <code title={diagnostics.cloud.endpoint}>{diagnostics.cloud.endpoint}</code>
              </div>
            )}
            <div>
              <span>壁纸方式</span>
              <strong>{diagnostics.directWallpaperPlayback ? "源文件直读" : "不可用"}</strong>
            </div>
            <div>
              <span>进入密码</span>
              <strong>{diagnostics.appLockEnabled ? "已启用" : "未启用"}</strong>
            </div>
            <div>
              <span>Wallpaper Engine</span>
              <strong>{diagnostics.wallpaper.available ? "检测到可播放文件" : diagnostics.wallpaper.reason || "不可用"}</strong>
            </div>
            <div className="path-value">
              <span>数据目录</span>
              <code title={diagnostics.dataDir}>{diagnostics.dataDir}</code>
            </div>
            {diagnostics.storageEngine === "sqlite" && diagnostics.backendMode === "local" && (
              <div className="path-value">
                <span>数据库</span>
                <code title={diagnostics.databasePath}>{diagnostics.databasePath}</code>
              </div>
            )}
          </div>
        )}
        <div className="settings-actions">
          <button className="secondary" onClick={() => void openDirectory("data")}>
            数据目录
          </button>
          <button className="secondary" onClick={() => void openDirectory("logs")}>
            日志目录
          </button>
          <button className="secondary" disabled={busy !== null} onClick={() => void exportDiagnostics()}>
            {busy === "diagnostics" ? "正在导出…" : "导出诊断"}
          </button>
        </div>
      </section>
      <section className="panel agent-card">
        <p className="eyebrow">AGENT READY</p>
        <h2>让其他 Agent 安全维护任务</h2>
        <p>始终使用项目提供的命令接口；命令会自动连接当前 YAML 或 SQLite 数据源。云端模式下，命令行与 MCP 仍只操作本地数据，请以桌面端显示的数据为准。</p>
        <code>npm run task -- list --today --json</code>
      </section>
      </>)}
      {message && (
        <div className="settings-message" role="status">
          {message}
        </div>
      )}
    </div>
  );
}

function CloseBehaviorDialog({ onDismiss }: { onDismiss: () => void }) {
  const [action, setAction] = useState<"tray" | "quit">("tray");
  const [remember, setRemember] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const resolve = async (nextAction: "tray" | "quit" | "cancel") => {
    setSubmitting(true);
    setError("");
    try {
      const bridge = window.dayflowDesktop;
      if (!bridge) throw new Error("关闭设置仅在 Dayflow 独立窗口中可用");
      await bridge.respondToClose({
        action: nextAction,
        remember: nextAction === "cancel" ? false : remember,
      });
      onDismiss();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法处理关闭操作");
      setSubmitting(false);
    }
  };
  return (
    <div className="overlay close-behavior-overlay" onMouseDown={(event) => event.target === event.currentTarget && !submitting && void resolve("cancel")}>
      <form
        className="dialog close-behavior-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-behavior-title"
        onSubmit={(event) => {
          event.preventDefault();
          void resolve(action);
        }}
      >
        <div className="drawer-head">
          <div>
            <p className="eyebrow">CLOSE DAYFLOW</p>
            <h2 id="close-behavior-title">关闭 Dayflow</h2>
          </div>
          <button type="button" className="close" disabled={submitting} aria-label="取消关闭" onClick={() => void resolve("cancel")}>
            ×
          </button>
        </div>
        <p className="close-behavior-intro">你希望隐藏窗口并继续在后台运行，还是直接退出应用？</p>
        <div className="close-choice-list" role="radiogroup" aria-label="关闭方式">
          <label className={action === "tray" ? "active" : ""}>
            <input type="radio" name="close-action" value="tray" checked={action === "tray"} disabled={submitting} onChange={() => setAction("tray")} />
            <span className="close-choice-icon">⌄</span>
            <span>
              <strong>最小化到托盘</strong>
              <small>Dayflow 继续运行，可从系统托盘重新打开</small>
            </span>
            <i />
          </label>
          <label className={action === "quit" ? "active" : ""}>
            <input type="radio" name="close-action" value="quit" checked={action === "quit"} disabled={submitting} onChange={() => setAction("quit")} />
            <span className="close-choice-icon">×</span>
            <span>
              <strong>直接关闭</strong>
              <small>结束 Dayflow，本次不在后台保留</small>
            </span>
            <i />
          </label>
        </div>
        <label className="close-remember">
          <input type="checkbox" checked={remember} disabled={submitting} onChange={(event) => setRemember(event.target.checked)} />
          <span>
            <strong>不再询问</strong>
            <small>以后自动执行本次选择，可随时在设置中更改</small>
          </span>
        </label>
        {error && (
          <p className="close-behavior-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-foot">
          <button type="button" className="secondary" disabled={submitting} onClick={() => void resolve("cancel")}>
            取消
          </button>
          <button className="primary" disabled={submitting}>
            {submitting ? "正在处理…" : action === "tray" ? "最小化到托盘" : "直接关闭"}
          </button>
        </div>
      </form>
    </div>
  );
}

function AppUnlockDialog({ onClose, onUnlocked }: { onClose: () => void; onUnlocked: (status: DayflowLockStatus) => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const status = await window.dayflowDesktop?.unlock(password);
      if (!status) throw new Error("密码验证仅在独立窗口中可用");
      onUnlocked(status);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "密码验证失败");
      setPassword("");
      setSubmitting(false);
    }
  };
  return (
    <div className="overlay unlock-overlay" onMouseDown={(event) => event.target === event.currentTarget && !submitting && onClose()}>
      <form className="dialog unlock-dialog" role="dialog" aria-modal="true" aria-labelledby="unlock-title" onSubmit={submit}>
        <div className="unlock-mark">⌁</div>
        <p className="eyebrow">DAYFLOW LOCKED</p>
        <h2 id="unlock-title">输入密码进入 Dayflow</h2>
        <p>这是本次启动的进入验证；通过后，本次运行期间不会再次询问。</p>
        <label className="field">
          <span>进入密码</span>
          <input autoFocus required type="password" autoComplete="current-password" maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
        </label>
        {error && (
          <p className="unlock-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-foot">
          <button type="button" className="secondary" disabled={submitting} onClick={onClose}>
            返回封面
          </button>
          <button className="primary" disabled={submitting || !password}>
            {submitting ? "正在验证…" : "验证并进入"}
          </button>
        </div>
      </form>
    </div>
  );
}

function ThemeColorDialog({ color, onClose, onSelect }: { color: string; onClose: () => void; onSelect: (color: string) => Promise<boolean> }) {
  const [draftColor, setDraftColor] = useState(color);
  const [saving, setSaving] = useState(false);
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (draftColor.toLowerCase() === color.toLowerCase()) {
      onClose();
      return;
    }
    setSaving(true);
    if (!(await onSelect(draftColor))) setSaving(false);
  };
  return (
    <div className="overlay theme-overlay" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}>
      <form className="dialog theme-dialog" role="dialog" aria-modal="true" aria-labelledby="theme-title" onSubmit={(event) => void confirm(event)}>
        <div className="drawer-head">
          <div>
            <p className="eyebrow">DAYFLOW APPEARANCE</p>
            <h2 id="theme-title">调整全局主题颜色</h2>
          </div>
          <button type="button" className="close" disabled={saving} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="theme-dialog-preview" style={{ "--preview-color": draftColor } as CSSProperties}>
          <span>D</span>
          <div>
            <strong>Dayflow</strong>
            <small>当前为预览，确定后应用</small>
          </div>
        </div>
        <div className="theme-preset-grid">
          {themeColorPresets.map((preset) => (
            <button type="button" key={preset} className={draftColor.toLowerCase() === preset ? "active" : ""} style={{ "--swatch": preset } as CSSProperties} disabled={saving} aria-label={`预览主题色 ${preset}`} onClick={() => setDraftColor(preset)}>
              <i />
              <span>{preset === "#167d72" ? "默认" : preset}</span>
            </button>
          ))}
        </div>
        <label className="theme-custom-picker">
          <div>
            <strong>自定义颜色</strong>
            <small>可在调色盘中自由选取，确定后才会应用</small>
          </div>
          <input type="color" value={draftColor} disabled={saving} onChange={(event) => setDraftColor(event.target.value)} />
        </label>
        <p className="theme-dialog-note">项目自身的标识颜色保持独立，不会被全局主题覆盖。</p>
        <div className="dialog-foot theme-dialog-foot">
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button className="primary" disabled={saving}>
            {saving ? "正在应用…" : "确定"}
          </button>
        </div>
      </form>
    </div>
  );
}

function FirstRunGuide({ onComplete }: { onComplete: () => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const finish = async () => {
    setSaving(true);
    setError("");
    try {
      await onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法保存首次启动状态");
      setSaving(false);
    }
  };
  return (
    <div className="overlay first-run-overlay">
      <section className="dialog first-run-dialog" role="dialog" aria-modal="true" aria-labelledby="first-run-title">
        <div className="first-run-mark">D</div>
        <p className="eyebrow">WELCOME TO DAYFLOW</p>
        <h2 id="first-run-title">你的本地日程空间已准备好</h2>
        <p>Dayflow 会把任务与设置保存在当前 Windows 用户的 AppData 目录。卸载应用不会删除这些数据。</p>
        <div className="first-run-points">
          <div>
            <strong>默认渐变封面</strong>
            <span>无需 Wallpaper Engine 也能完整使用。</span>
          </div>
          <div>
            <strong>动态壁纸可选</strong>
            <span>切换后会记住选择，下次启动继续使用。</span>
          </div>
          <div>
            <strong>随时完整备份</strong>
            <span>前往“设置”可创建独立的数据快照。</span>
          </div>
        </div>
        {error && <p className="first-run-error">{error}</p>}
        <button className="primary" disabled={saving} onClick={() => void finish()}>
          {saving ? "正在保存…" : "开始使用 Dayflow"}
        </button>
      </section>
    </div>
  );
}

function CompletionDialog({ task, date, onClose, onConfirm }: { task: Task; date: string; onClose: () => void; onConfirm: (completionNote: string, action: CompletionAction) => Promise<boolean> }) {
  const [completionNote, setCompletionNote] = useState("");
  const [action, setAction] = useState<CompletionAction>("complete");
  const [saving, setSaving] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    if (!(await onConfirm(completionNote.trim(), action))) setSaving(false);
  };
  return (
    <div className="overlay completion-overlay" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}>
      <form className="dialog completion-dialog" role="dialog" aria-modal="true" aria-labelledby="completion-title" onSubmit={submit}>
        <div className="drawer-head">
          <div>
            <p className="eyebrow">{task.recurrence ? `周期实例 · ${dateLabel(date)}` : "一次性任务"}</p>
            <h2 id="completion-title">完成「{task.title}」</h2>
          </div>
          <button type="button" className="close" disabled={saving} onClick={onClose}>
            ×
          </button>
        </div>
        <p className="completion-context">{task.recurrence ? "记录这次推进到了哪里，方便下一周期继续。" : "记录交付结果、结论或后续事项，之后查看任务时仍能看到。"}</p>
        <div className="completion-kind" role="group" aria-label="完成状态">
          <button type="button" className={action === "complete" ? "active" : ""} disabled={saving} onClick={() => setAction("complete")}>
            <span>✓</span>
            <strong>完成</strong>
            <small>按计划完成任务</small>
          </button>
          <button type="button" className={action === "overcomplete" ? "active overcomplete" : "overcomplete"} disabled={saving} onClick={() => setAction("overcomplete")}>
            <span>★</span>
            <strong>超量完成</strong>
            <small>成果超过原计划</small>
          </button>
        </div>
        <label className="field">
          <span>完成说明（可选）</span>
          <textarea autoFocus rows={5} maxLength={1000} value={completionNote} onChange={(event) => setCompletionNote(event.target.value)} placeholder={task.recurrence ? "例如：本阶段完成初稿，下一次继续补充数据…" : "例如：已交付最终文件，确认无需继续跟进…"} />
          <small>{completionNote.length}/1000</small>
        </label>
        <div className="dialog-foot">
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button className={cn("primary", action === "overcomplete" && "overcomplete-confirm")} disabled={saving}>
            {saving ? "正在保存…" : action === "overcomplete" ? (completionNote.trim() ? "保存并标记超量完成" : "标记超量完成") : completionNote.trim() ? "保存说明并完成" : "直接完成"}
          </button>
        </div>
      </form>
    </div>
  );
}

function TaskDetailsDialog({ task, state, date, onClose, onEdit }: { task: Task; state: AppState; date: string; onClose: () => void; onEdit: () => void }) {
  const project = state.projects.find((item) => item.id === task.projectId);
  const outcome = task.recurrence ? occurrenceOutcome(state.history, task.id, date) : taskCompletionKind(task);
  const completionKind = task.recurrence ? (isCompletedOutcome(outcome) ? outcome : null) : taskCompletionKind(task);
  const statusLabel = task.status === "archived"
    ? "已归档"
    : completionKind === "overcompleted"
      ? task.recurrence ? "本期超量完成" : "超量完成"
      : completionKind
        ? task.recurrence ? "本期已完成" : "已完成"
        : "进行中";
  const completionNote = completionNoteFor(task, state.history, task.recurrence ? date : "");
  const progress = task.recurrence ? recurrenceProgressFor(task, state.history, date) : null;
  const overdue = Boolean(task.dueDate && task.dueDate < date);
  const overcompleted = completionKind === "overcompleted";
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="drawer task-detail-drawer" role="dialog" aria-modal="true" aria-label={`任务详情：${task.title}`}>
        <div className="drawer-head task-detail-head">
          <div>
            <p className="eyebrow">TASK DETAIL</p>
            <h2>{task.title}</h2>
          </div>
          <button className="close" onClick={onClose} aria-label="关闭任务详情">
            ×
          </button>
        </div>
        <div className="task-detail-scroll">
          <div className="task-detail-hero">
            <span className={cn("priority", task.priority)}>{priorityLabel[task.priority]}</span>
            <span className={cn("task-detail-status", completionKind ? "done" : task.status === "archived" ? "archived" : "active")}>{statusLabel}</span>
            {task.recurrence && <span className="cycle">↻ 周期</span>}
            {project && (
              <span className="task-detail-project">
                <i style={{ background: project.color }} />
                {project.name}
              </span>
            )}
          </div>
          <div className="task-detail-meta-grid">
            <div className="task-detail-meta-card">
              <span>计划日期</span>
              <strong>{task.scheduledDate ? dateLabel(task.scheduledDate) : "未设置"}</strong>
            </div>
            <div className={cn("task-detail-meta-card", overdue && "overdue")}>
              <span>截止日期</span>
              <strong>{task.dueDate ? dateLabel(task.dueDate) : "未设置"}</strong>
            </div>
            {task.recurrence && (
              <div className="task-detail-meta-card wide">
                <span>周期规则</span>
                <strong>{recurrenceLabel(task.recurrence)}</strong>
              </div>
            )}
            {progress && (
              <div className="task-detail-meta-card wide">
                <span>周期进度</span>
                <strong>{progress.completed} / {progress.expected} 次完成 · {progress.rate}%</strong>
                <div className="task-detail-progress">
                  <i style={{ width: `${progress.rate}%` }} />
                </div>
              </div>
            )}
          </div>
          {task.tags.length > 0 && (
            <div className="task-detail-tags">
              {task.tags.map((tag) => (
                <span key={tag}>#{tag}</span>
              ))}
            </div>
          )}
          <section className="task-detail-panel">
            <header>
              <i>≡</i>
              <h3>任务说明</h3>
            </header>
            <p>{task.description || "暂无说明"}</p>
          </section>
          {completionNote && (
            <section className={cn("task-detail-panel", "completion", overcompleted && "overcompleted")}>
              <header>
                <i>{overcompleted ? "★" : "✓"}</i>
                <h3>{overcompleted ? "超量完成说明" : "完成说明"}</h3>
              </header>
              <p>{completionNote}</p>
            </section>
          )}
        </div>
        <div className="drawer-foot task-detail-foot">
          <span>{task.recurrence ? "周期任务按实例记录完成" : "只读详情"}</span>
          <div>
            <button className="secondary" onClick={onClose}>关闭</button>
            <button className="primary" onClick={onEdit}>编辑任务</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function TaskEditor({ state, today, task, presetToday, onClose, onSave, onDelete, onArchive }: { state: AppState; today: string; task?: Task; presetToday?: boolean; onClose: () => void; onSave: (draft: TaskDraft) => void; onDelete?: () => void; onArchive?: () => void }) {
  const [draft, setDraft] = useState<TaskDraft>(
    task
      ? {
          title: task.title,
          description: task.description,
          projectId: task.projectId,
          tags: task.tags,
          priority: task.priority,
          scheduledDate: task.scheduledDate,
          dueDate: task.dueDate,
          recurrence: task.recurrence,
        }
      : defaultDraft(today, presetToday),
  );
  const [tagText, setTagText] = useState(draft.tags.join(", "));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const recurrence = draft.recurrence;
  const setRule = (value: Partial<Recurrence>) =>
    setDraft({
      ...draft,
      recurrence: {
        type: "daily",
        interval: 1,
        startDate: today,
        endDate: null,
        weekdays: [],
        monthDay: null,
        missedPolicy: "merge",
        ...recurrence,
        ...value,
      },
    });
  const setRecurrenceType = (type: Recurrence["type"]) => setRule({ type, missedPolicy: defaultMissedPolicyFor(type) });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave({
      ...draft,
      tags: tagText
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean),
      scheduledDate: draft.recurrence ? null : draft.scheduledDate,
      recurrence: draft.recurrence
        ? {
            ...draft.recurrence,
            missedPolicy: missedPolicyFor(draft.recurrence),
          }
        : null,
    });
  };
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="drawer" onSubmit={submit}>
        <div className="drawer-head">
          <div>
            <p className="eyebrow">{task ? "编辑任务" : "新建任务"}</p>
            <h2>{task ? task.title : "记录下一步行动"}</h2>
          </div>
          <button type="button" className="close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="form-body">
          <label className="field wide">
            <span>任务标题</span>
            <input autoFocus required maxLength={160} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="要完成什么？" />
          </label>
          <label className="field wide">
            <span>说明</span>
            <textarea rows={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} placeholder="补充背景、完成标准或相关信息" />
          </label>
          <label className="field">
            <span>项目</span>
            <select value={draft.projectId || ""} onChange={(event) => setDraft({ ...draft, projectId: event.target.value || null })}>
              <option value="">无项目</option>
              {state.projects
                .filter((item) => item.status === "active")
                .map((project) => (
                  <option value={project.id} key={project.id}>
                    {project.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            <span>优先级</span>
            <select
              value={draft.priority}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  priority: event.target.value as Task["priority"],
                })
              }
            >
              {Object.entries(priorityLabel).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field wide">
            <span>标签</span>
            <input value={tagText} onChange={(event) => setTagText(event.target.value)} placeholder="用逗号分隔，例如：会议, 产品" />
          </label>
          <div className="field wide">
            <span>安排方式</span>
            <div className="segmented">
              <button type="button" className={!recurrence ? "active" : ""} onClick={() => setDraft({ ...draft, recurrence: null })}>
                单次任务
              </button>
              <button type="button" className={recurrence ? "active" : ""} onClick={() => setRule({})}>
                周期任务
              </button>
            </div>
          </div>
          {!recurrence ? (
            <>
              <label className="field">
                <span>计划日期</span>
                <input
                  type="date"
                  value={draft.scheduledDate || ""}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      scheduledDate: event.target.value || null,
                    })
                  }
                />
              </label>
              <label className="field">
                <span>截止日期</span>
                <input type="date" value={draft.dueDate || ""} onChange={(event) => setDraft({ ...draft, dueDate: event.target.value || null })} />
              </label>
            </>
          ) : (
            <>
              <label className="field">
                <span>频率</span>
                <select value={recurrence.type} onChange={(event) => setRecurrenceType(event.target.value as Recurrence["type"])}>
                  <option value="daily">每日</option>
                  <option value="weekly">每周</option>
                  <option value="monthly">每月</option>
                </select>
              </label>
              <label className="field">
                <span>间隔</span>
                <div className="interval">
                  <span>每</span>
                  <input type="number" min={1} max={365} value={recurrence.interval} onChange={(event) => setRule({ interval: Number(event.target.value) })} />
                  <span>{recurrence.type === "daily" ? "天" : recurrence.type === "weekly" ? "周" : "月"}</span>
                </div>
              </label>
              {recurrence.type === "weekly" && (
                <div className="field wide">
                  <span>重复星期</span>
                  <div className="weekday-pills">
                    {weekdays.map((day, index) => (
                      <button
                        type="button"
                        key={day}
                        className={recurrence.weekdays.includes(index + 1) ? "active" : ""}
                        onClick={() =>
                          setRule({
                            weekdays: recurrence.weekdays.includes(index + 1) ? recurrence.weekdays.filter((value) => value !== index + 1) : [...recurrence.weekdays, index + 1].sort(),
                          })
                        }
                      >
                        {day}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {recurrence.type === "monthly" && (
                <label className="field wide">
                  <span>每月日期</span>
                  <input type="number" min={1} max={31} value={recurrence.monthDay || 1} onChange={(event) => setRule({ monthDay: Number(event.target.value) })} />
                  <small>短月份会自动使用该月最后一天</small>
                </label>
              )}
              <label className="field">
                <span>开始日期</span>
                <input type="date" value={recurrence.startDate} onChange={(event) => setRule({ startDate: event.target.value })} />
              </label>
              <label className="field">
                <span>结束日期</span>
                <input type="date" value={recurrence.endDate || ""} onChange={(event) => setRule({ endDate: event.target.value || null })} />
              </label>
              <label className="field wide">
                <span>未完成后</span>
                <select
                  value={missedPolicyFor(recurrence)}
                  onChange={(event) =>
                    setRule({
                      missedPolicy: event.target.value as Recurrence["missedPolicy"],
                    })
                  }
                >
                  <option value="carry">持续提醒</option>
                  <option value="merge">合并提醒</option>
                  <option value="on_date">仅当天提醒</option>
                </select>
                <small>{missedPolicyFor(recurrence) === "carry" ? "遗漏实例会留在“周期待补”，直到逐次完成或跳过。" : missedPolicyFor(recurrence) === "merge" ? "只处理最近一次遗漏，更早记录仍保留在周期统计中。" : "过期后不再出现在今日页面，但仍计入周期统计。"}</small>
              </label>
            </>
          )}
        </div>
        <div className="drawer-foot">
          <div>
            {task && (
              <>
                {confirmDelete ? (
                  <span className="delete-confirm">
                    确定删除？{" "}
                    <button type="button" onClick={onDelete}>
                      确认
                    </button>
                    <button type="button" onClick={() => setConfirmDelete(false)}>
                      取消
                    </button>
                  </span>
                ) : (
                  <button type="button" className="danger-link" onClick={() => setConfirmDelete(true)}>
                    删除
                  </button>
                )}
                {onArchive && (
                  <button type="button" className="text-button" onClick={onArchive}>
                    归档
                  </button>
                )}
              </>
            )}
          </div>
          <div>
            <button type="button" className="secondary" onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={!draft.title.trim()}>
              保存任务
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function ProjectEditor({ project, onClose, onSave, onDelete }: { project?: Project; onClose: () => void; onSave: (value: Partial<Project> & Pick<Project, "name">) => void; onDelete?: () => Promise<boolean> }) {
  const [name, setName] = useState(project?.name || "");
  const [description, setDescription] = useState(project?.description || "");
  const [color, setColor] = useState(project?.color || "#167d72");
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form
        className="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          onSave({ name, description, color });
        }}
      >
        <div className="drawer-head">
          <div>
            <p className="eyebrow">{project ? "编辑项目" : "新建项目"}</p>
            <h2>{project?.name || "建立一个清晰边界"}</h2>
          </div>
          <button type="button" className="close" onClick={onClose}>
            ×
          </button>
        </div>
        <label className="field">
          <span>项目名称</span>
          <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>项目说明</span>
          <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="field">
          <span>项目标识颜色</span>
          <input type="color" value={color} onChange={(event) => setColor(event.target.value)} />
        </label>
        <div className="dialog-foot project-dialog-foot">
          <div className="project-dialog-danger">
            {project && onDelete && (confirmDelete ? (
              <span className="delete-confirm">
                确定删除？{" "}
                <button type="button" onClick={() => void onDelete().then((deleted) => { if (deleted) onClose(); })}>
                  确认
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)}>
                  取消
                </button>
              </span>
            ) : (
              <button type="button" className="danger-link" onClick={() => setConfirmDelete(true)}>
                删除项目
              </button>
            ))}
          </div>
          <div className="project-dialog-actions">
            <button type="button" className="secondary" onClick={onClose}>
              取消
            </button>
            <button className="primary">保存项目</button>
          </div>
        </div>
      </form>
    </div>
  );
}
