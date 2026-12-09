"use client";

import { useEffect, useState } from "react";
import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import Home from "@/app/page";
import { CloudSyncSettings } from "@/app/cloud-settings";
import type { DayflowCloudStatus } from "@/shared/ipc";
import { initializeMobile } from "./bridge";
import { isDoubleBack } from "./back-gesture";

export function MobileApp() {
  const [status, setStatus] = useState<DayflowCloudStatus | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.dayflowDesktop?.onCloudStatus((next) => {
      if (active) setStatus(next);
    });
    void initializeMobile().then((next) => {
      if (!active) return;
      setStatus(next);
      setReady(true);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let cleanupStatusTone: (() => void) | null = null;
    if (Capacitor.getPlatform() === "android") {
      void StatusBar.setStyle({ style: Style.Light });
      void StatusBar.setBackgroundColor({ color: "#f5f7f5" }).catch(() => undefined);
      void StatusBar.getInfo()
        .then((info) => {
          const height = info.height > 0 ? info.height : 24;
          document.documentElement.style.setProperty("--dayflow-status-height", `${height}px`);
        })
        .catch(() => {
          document.documentElement.style.setProperty("--dayflow-status-height", "24px");
        });
      window.__dayflowSetStatusBar = (dark: boolean) => {
        void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light });
      };
      const updateTone = () => {
        const darkOverlay = document.querySelector(".theme-overlay, .close-behavior-overlay, .unlock-overlay, .photo-original-overlay, .first-run-overlay");
        window.__dayflowSetStatusBar?.(Boolean(darkOverlay));
      };
      const observer = new MutationObserver(updateTone);
      observer.observe(document.body, { childList: true, subtree: true });
      updateTone();
      cleanupStatusTone = () => observer.disconnect();
    }
    void SplashScreen.hide();
    let lastBackAt = 0;
    let hint: HTMLDivElement | null = null;
    let hintTimer = 0;
    const showHint = (text: string) => {
      if (!hint) {
        hint = document.createElement("div");
        hint.className = "edge-swipe-hint";
        document.body.appendChild(hint);
      }
      hint.textContent = text;
      window.clearTimeout(hintTimer);
      hintTimer = window.setTimeout(() => {
        hint?.remove();
        hint = null;
      }, 1400);
    };
    const closeTopLayer = () => {
      const close = document.querySelector<HTMLElement>(".photo-original-close, .overlay .drawer-head .close, .overlay .close");
      if (close) {
        close.click();
        return true;
      }
      const overlay = document.querySelector<HTMLElement>(".overlay");
      if (overlay) {
        overlay.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        return true;
      }
      return false;
    };
    const handleBack = () => {
      const now = Date.now();
      if (isDoubleBack(lastBackAt, now)) {
        void CapacitorApp.exitApp();
        return;
      }
      lastBackAt = now;
      if (closeTopLayer()) return;
      if (window.location.hash && window.location.hash !== "#today") {
        window.location.hash = "today";
        return;
      }
      showHint("再返回一次退出");
    };
    const backListener = CapacitorApp.addListener("backButton", handleBack);
    const edgeListener = CapacitorApp.addListener("edgeGesture", (event) => {
      if (event.phase === "commit") handleBack();
    });
    return () => {
      void backListener.then((handle) => handle.remove());
      void edgeListener.then((handle) => handle.remove());
      cleanupStatusTone?.();
      window.clearTimeout(hintTimer);
      hint?.remove();
      delete window.__dayflowSetStatusBar;
    };
  }, []);

  const connected = Boolean(status?.configured && status.connection === "connected");

  if (!ready && !status) {
    return <div className="mobile-boot">正在连接 Dayflow 云端…</div>;
  }

  if (!connected) {
    return (
      <div className="mobile-setup">
        <div className="mobile-setup-head">
          <span className="brand-mark">D</span>
          <div>
            <strong>Dayflow</strong>
            <small>手机云端客户端</small>
          </div>
        </div>
        <CloudSyncSettings status={status} onStatusChange={setStatus} onError={() => undefined} />
        <p className="mobile-setup-note">手机端只读写云端数据，不保存本地数据库，也不会自动上传本地数据。请保持网络连接。</p>
      </div>
    );
  }

  return <Home />;
}
