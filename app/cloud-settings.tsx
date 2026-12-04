"use client";

import { useState } from "react";
import type { DayflowCloudStatus } from "@/shared/ipc";

const defaultEndpoint = "https://data.yuebai.cafe:8443/dayflow-api";

const connectionLabels: Record<DayflowCloudStatus["connection"], string> = {
  unconfigured: "未配置云端",
  connecting: "正在连接",
  connected: "云端已连接",
  reconnecting: "连接中断，正在重试",
  auth_failed: "认证失败",
  fallback: "已回退本地",
  local: "本地模式",
};

type BusyAction = "test" | "save" | "retry" | "switch" | "disconnect" | null;

export function CloudSyncSettings({
  status,
  onStatusChange,
  onError,
}: {
  status: DayflowCloudStatus | null;
  onStatusChange: (status: DayflowCloudStatus) => void;
  onError: (message: string) => void;
}) {
  const [endpointInput, setEndpointInput] = useState<string | null>(null);
  const endpoint = endpointInput ?? status?.endpoint ?? defaultEndpoint;
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<BusyAction>(null);
  const [message, setMessage] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const bridge = typeof window === "undefined" ? undefined : window.dayflowDesktop;
  const mobile = typeof window !== "undefined" && Boolean(window.__DAYFLOW_MOBILE__);
  const remoteMode = status?.mode === "remote";

  const run = async (action: BusyAction, operation: () => Promise<void>, success?: string) => {
    if (!bridge) {
      onError("云端设置仅在 Dayflow 独立窗口中可用");
      return;
    }
    setBusy(action);
    setMessage("");
    try {
      await operation();
      if (success) setMessage(success);
    } catch (error) {
      const text = error instanceof Error ? error.message : "云端操作失败";
      setMessage(text);
      onError(text);
    } finally {
      setBusy(null);
    }
  };

  const requireFields = () => {
    if (!endpoint.trim()) throw new Error("请填写服务器地址");
    if (!token.trim()) throw new Error("请粘贴访问令牌");
    return { endpoint: endpoint.trim(), token: token.trim() };
  };

  const testConnection = () =>
    run("test", async () => {
      const input = requireFields();
      const result = await bridge!.cloudTest(input);
      setMessage(`连接成功 · 服务器 ${result.serverVersion || "未知版本"} · ${result.latencyMs}ms · 数据版本 ${result.stateVersion}`);
    });

  const saveConnection = () =>
    run("save", async () => {
      if (!status?.configured && !acknowledged) throw new Error("请先确认云端初始为空，不会自动上传本地数据");
      const input = requireFields();
      const next = await bridge!.cloudConfigure(input);
      onStatusChange(next);
      setToken("");
      setAcknowledged(false);
    }, "已保存云端连接并切换到云端数据");

  const retryConnection = () =>
    run("retry", async () => {
      const next = await bridge!.cloudRetry();
      onStatusChange(next);
    }, "云端已重新连接");

  const switchToLocal = () =>
    run("switch", async () => {
      const next = await bridge!.cloudSwitchToLocal();
      onStatusChange(next);
    }, "已切换到本地数据；云端配置保留，可随时重试");

  const disconnect = () => {
    if (!confirmDisconnect) {
      setConfirmDisconnect(true);
      return;
    }
    setConfirmDisconnect(false);
    void run("disconnect", async () => {
      const next = await bridge!.cloudDisconnect();
      onStatusChange(next);
      setToken("");
      setAcknowledged(false);
    }, "已断开云端并清除本机保存的访问令牌");
  };

  return (
    <section className="panel security-card cloud-settings-card">
      <div className="security-head">
        <div className="settings-icon">☁</div>
        <div>
          <p className="eyebrow">云端同步</p>
          <h2>{remoteMode ? "当前使用云端数据" : mobile ? status?.configured ? "云端未连接" : "连接 Dayflow 云端" : status?.configured ? "本地模式（云端已配置）" : "当前使用本地数据"}</h2>
          <p>{mobile ? "手机端只读写云端数据，不保存本地数据库。登录后所有任务、项目、成就和图片都来自同一台服务器。" : "认证成功后读写云端服务器；未配置或认证失败时自动使用本地数据。云端与本地是两套独立数据，不会自动上传或合并。"}</p>
        </div>
      </div>
      <div className="diagnostics-list cloud-status-list">
        <div>
          <span>连接状态</span>
          <strong>{status ? connectionLabels[status.connection] : "读取中"}</strong>
        </div>
        {status?.endpoint && (
          <div className="path-value">
            <span>服务器</span>
            <code title={status.endpoint}>{status.endpoint}</code>
          </div>
        )}
        {status?.serverVersion && (
          <div>
            <span>服务器版本</span>
            <strong>{status.serverVersion}</strong>
          </div>
        )}
        {status?.lastError && (
          <div className="path-value">
            <span>最近错误</span>
            <code title={status.lastError}>{status.lastError}</code>
          </div>
        )}
      </div>
      <div className="security-fields cloud-fields">
        <label className="field wide">
          <span>服务器地址</span>
          <input
            type="url"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://data.yuebai.cafe:8443/dayflow-api"
            value={endpoint}
            onChange={(event) => setEndpointInput(event.target.value)}
          />
        </label>
        <label className="field wide">
          <span>访问令牌</span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={status?.tokenStored ? "已保存令牌；重新保存需重新粘贴" : "粘贴服务器生成的访问令牌"}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
      </div>
      {!status?.configured && (
        <label className="cloud-acknowledge">
          <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
          <span>我了解云端初始为空，不会自动上传本地数据</span>
        </label>
      )}
      <div className="settings-actions">
        <button className="secondary" disabled={busy !== null} onClick={() => void testConnection()}>
          {busy === "test" ? "正在测试…" : "测试连接"}
        </button>
        <button className="primary" disabled={busy !== null} onClick={() => void saveConnection()}>
          {busy === "save" ? "正在连接…" : "保存并连接"}
        </button>
        {status?.configured && status.connection !== "connected" && (
          <button className="secondary" disabled={busy !== null} onClick={() => void retryConnection()}>
            {busy === "retry" ? "正在重试…" : "重新连接"}
          </button>
        )}
        {remoteMode && !mobile && (
          <button className="secondary" disabled={busy !== null} onClick={() => void switchToLocal()}>
            {busy === "switch" ? "正在切换…" : "切换到本地"}
          </button>
        )}
        {status?.configured && (
          <button className={confirmDisconnect ? "danger-button" : "text-button"} disabled={busy !== null} onClick={disconnect}>
            {busy === "disconnect" ? "正在断开…" : confirmDisconnect ? "确认断开并清除令牌" : "断开云端"}
          </button>
        )}
        {confirmDisconnect && <button className="secondary" disabled={busy !== null} onClick={() => setConfirmDisconnect(false)}>取消</button>}
      </div>
      <p className="cloud-note">
        {mobile ? "访问令牌保存在 Android Keystore，不写入业务数据或日志。" : "访问令牌使用 Windows 凭据加密保存在本机，不写入业务数据库或日志。"}
        云连接失败会自动重试，但不会切换本地或上传本地数据。
      </p>
      {message && (
        <div className="settings-message" role="status">{message}</div>
      )}
    </section>
  );
}
