"use client";

import type { DayflowDataTransport, DayflowDesktopBridge } from "@/shared/ipc";

export function resolveDayflowDataTransport(): DayflowDataTransport | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as Window & { dayflowDesktop?: DayflowDesktopBridge }).dayflowDesktop;
  if (!bridge) return null;
  return {
    readState: () => bridge.readState(),
    execute: (command) => bridge.execute(command),
    onState: (listener) => bridge.onState(listener),
  };
}
