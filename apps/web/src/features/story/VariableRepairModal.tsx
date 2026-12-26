import { worldRules } from "@cp/core";
import { useCallback, useEffect, useState } from "react";
import { api, newRequestId } from "../../api/client";
import { Button } from "../../ui/Button";
import { useLayer } from "../../ui/layers";
import { Panel } from "../../ui/Panel";
import { useDialogFocus } from "../../ui/useDialogFocus";
import styles from "./variable-repair.module.css";
import type { View } from "./view";

const DOMAIN_LABELS: readonly (readonly [string, string])[] = [
  ["world", "world · 世界时钟与当前地点"],
  ["character", "character · 角色资料与欧元钱包"],
  ["body", "body · 身体伤势、神经症状与疲惫"],
  ["inventory", "inventory · 随身装备、背包、住所与载具"],
  ["cyberware", "cyberware · 已装义体与槽位状态"],
  ["society", "society · 人物档案、关系与势力"],
  ["commerce", "commerce · 商店、诊所、报价与欠账"],
  ["jobs", "jobs · 委托合约与街头活动"],
  ["tactical", "tactical · 战斗状态与场所警戒"],
  ["netspace", "netspace · 潜网、接入仓与芯片"],
  ["law", "law · 通缉热度、案底与警情"],
  ["worldSim", "worldSim · 城市事件、传闻与线索"],
  ["phone", "phone · 手机消息与通话记录"],
  ["memory", "memory · 记忆锚点、场景摘要与履历"],
];

function formatMinutes(minutes: number): string {
  const d = new Date(minutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

interface SnapshotData {
  readonly version: number;
  readonly time: number;
  readonly slices: Readonly<Record<string, unknown>>;
}

export function VariableRepairModal({
  saveId,
  view,
  onApplied,
  onClose,
}: {
  readonly saveId: string;
  readonly view: View;
  readonly onApplied: (note: string) => Promise<void>;
  readonly onClose: () => void;
}) {
  const dialogRef = useDialogFocus();
  const [tab, setTab] = useState<"quick" | "json">("quick");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  useLayer(() => {
    if (!saving) onClose();
  });
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<SnapshotData | null>(null);

  // 快捷修复表单状态
  const [eddies, setEddies] = useState("0");
  const [timeText, setTimeText] = useState("");
  const [location, setLocation] = useState("");
  const [condition, setCondition] = useState<"up" | "down" | "dying" | "dead">("up");
  const [clearInjuries, setClearInjuries] = useState(false);
  const [clearSymptoms, setClearSymptoms] = useState(false);
  const [stars, setStars] = useState("0");
  const [exitCombat, setExitCombat] = useState(false);
  const [note, setNote] = useState("");

  // 高级 JSON 编辑状态
  const [domain, setDomain] = useState<string>("inventory");
  // 领域切换只切换编辑缓冲区，不换掉本次修复的快照和 baseVersion。
  const [jsonDrafts, setJsonDrafts] = useState<Record<string, string>>({});
  const jsonText =
    tab === "json"
      ? (jsonDrafts[domain] ?? JSON.stringify(snapshot?.slices[domain] ?? {}, null, 2))
      : "";
  const setJsonText = (text: string) => setJsonDrafts((prev) => ({ ...prev, [domain]: text }));

  const syncQuickFromSnapshot = useCallback((data: SnapshotData) => {
    const character = asRecord(data.slices.character);
    const wallet = asRecord(character.wallet);
    const worldSlice = asRecord(data.slices.world);
    const body = asRecord(data.slices.body);
    const health = asRecord(body.health);
    const law = asRecord(data.slices.law);
    const wanted = asRecord(law.wanted);

    setEddies(String(typeof wallet.eddies === "number" ? wallet.eddies : 0));
    setTimeText(formatMinutes(data.time));
    setLocation(typeof worldSlice.location === "string" ? worldSlice.location : "");
    const cond = health.condition;
    setCondition(
      cond === "up" || cond === "down" || cond === "dying" || cond === "dead" ? cond : "up",
    );
    setClearInjuries(false);
    setClearSymptoms(false);
    setStars(String(typeof wanted.stars === "number" ? wanted.stars : 0));
    setExitCombat(false);
    setNote("");
  }, []);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.worldSnapshot(saveId);
      setSnapshot(data);
      syncQuickFromSnapshot(data);
      setJsonDrafts({});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [saveId, syncQuickFromSnapshot]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const selectDomain = (next: string) => {
    setDomain(next);
    setError(null);
  };

  const applyQuick = async () => {
    if (!snapshot || saving) return;
    setError(null);
    const parsedEddies = Number(eddies.trim());
    if (!eddies.trim() || !Number.isSafeInteger(parsedEddies) || parsedEddies < 0) {
      setError("欧元必须是非负整数");
      return;
    }
    const parsedTime = worldRules.parseGameTime(timeText.trim());
    if (parsedTime === undefined) {
      setError("游戏时间格式须为 YYYY-MM-DD HH:mm（例如 2077-04-12 21:30）");
      return;
    }
    const parsedStars = Number(stars);
    if (!stars.trim() || !Number.isFinite(parsedStars) || parsedStars < 0 || parsedStars > 5) {
      setError("通缉热度须在 0 到 5 之间");
      return;
    }
    const roundedStars = Math.round(parsedStars * 2) / 2;

    const slices: Record<string, unknown> = {};
    const changedLabels: string[] = [];

    const origWorld = asRecord(snapshot.slices.world);
    const trimmedLoc = location.trim();
    const nextLoc = trimmedLoc === "" ? null : trimmedLoc;
    if (origWorld.location !== nextLoc) {
      slices.world = { ...origWorld, location: nextLoc };
      changedLabels.push("位置");
    }

    const origChar = asRecord(snapshot.slices.character);
    const origWallet = asRecord(origChar.wallet);
    if (origWallet.eddies !== parsedEddies) {
      slices.character = { ...origChar, wallet: { ...origWallet, eddies: parsedEddies } };
      changedLabels.push(`欧元→${parsedEddies}`);
    }

    const origBody = asRecord(snapshot.slices.body);
    const origHealth = asRecord(origBody.health);
    const origNeural = asRecord(origBody.neural);
    const healthChanged =
      origHealth.condition !== condition ||
      (clearInjuries && Array.isArray(origHealth.injuries) && origHealth.injuries.length > 0);
    const neuralChanged =
      clearSymptoms && Array.isArray(origNeural.symptoms) && origNeural.symptoms.length > 0;
    if (healthChanged || neuralChanged) {
      slices.body = {
        ...origBody,
        health: {
          ...origHealth,
          condition,
          ...(clearInjuries ? { injuries: [] } : {}),
        },
        neural: {
          ...origNeural,
          ...(clearSymptoms ? { symptoms: [] } : {}),
        },
      };
      if (healthChanged) changedLabels.push(clearInjuries ? "身体状态/清空伤势" : "身体状态");
      if (neuralChanged) changedLabels.push("清空神经症状");
    }

    const origLaw = asRecord(snapshot.slices.law);
    const origWanted = asRecord(origLaw.wanted);
    if (origWanted.stars !== roundedStars) {
      slices.law = {
        ...origLaw,
        wanted: {
          ...origWanted,
          stars: roundedStars,
          ...(roundedStars === 0 ? { lastSeenAt: null, decayedAt: null } : {}),
        },
      };
      changedLabels.push(`热度→${roundedStars}`);
    }

    const origTactical = asRecord(snapshot.slices.tactical);
    const origCombat = asRecord(origTactical.combat);
    if (exitCombat && origCombat.active !== null) {
      slices.tactical = {
        ...origTactical,
        combat: { ...origCombat, active: null },
      };
      changedLabels.push("强制脱战");
    }

    if (parsedTime !== snapshot.time) changedLabels.push("时间");
    if (changedLabels.length === 0) {
      onClose();
      return;
    }

    const summary = note.trim() || `手动修复变量：${changedLabels.join("、")}`;
    setSaving(true);
    try {
      const res = await api.manualPatch(saveId, {
        requestId: newRequestId(),
        baseVersion: snapshot.version,
        ...(parsedTime !== snapshot.time ? { time: parsedTime } : {}),
        ...(Object.keys(slices).length > 0 ? { slices } : {}),
        note: summary,
      });
      await onApplied(res.notes?.[0] ?? summary);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const applyJson = async () => {
    if (!snapshot || saving) return;
    setError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (err) {
      setError(`JSON 格式错误：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const summary = note.trim() || `手动修复领域 ${domain}`;
    setSaving(true);
    try {
      const res = await api.manualPatch(saveId, {
        requestId: newRequestId(),
        baseVersion: snapshot.version,
        slices: { [domain]: parsed },
        note: summary,
      });
      await onApplied(res.notes?.[0] ?? summary);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const injuriesCount = snapshot
    ? ((asRecord(asRecord(snapshot.slices.body).health).injuries as unknown[] | undefined)
        ?.length ?? 0)
    : 0;
  const symptomsCount = snapshot
    ? ((asRecord(asRecord(snapshot.slices.body).neural).symptoms as unknown[] | undefined)
        ?.length ?? 0)
    : 0;
  const inCombat = snapshot
    ? asRecord(asRecord(snapshot.slices.tactical).combat).active != null
    : false;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 点击遮罩关闭弹窗，键盘 Esc 由 useLayer 负责
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc 已由 useLayer 注册
    <div
      className={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="手动调整与修复变量"
        className={styles.dialog}
      >
        <Panel as="div" title="手动调整 / 修复变量" line="var(--cp-yellow)" frame>
          <div className={styles.body}>
            <p className={styles.intro}>
              不消耗模型调用，直接修正状态变量并写入回合日志（严格校验数据结构，校验不通过不会改动存档，随时可退回）。
            </p>
            <div className={styles.tabs} role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "quick"}
                data-active={tab === "quick" || undefined}
                className={styles.tab}
                onClick={() => {
                  setError(null);
                  setTab("quick");
                }}
              >
                快捷修复
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "json"}
                data-active={tab === "json" || undefined}
                className={styles.tab}
                onClick={() => {
                  setError(null);
                  setTab("json");
                }}
              >
                高级 JSON 领域编辑
              </button>
            </div>

            {loading && <p className={styles.intro}>正在读取当前世界变量…</p>}
            {error && (
              <div className={styles.error} role="alert">
                {error}
              </div>
            )}

            {!loading && snapshot && tab === "quick" && (
              <div className={styles.grid}>
                <label className={styles.field}>
                  <span className={styles.label}>
                    <span>欧元</span>
                    <span className={styles.hint}>character.wallet.eddies</span>
                  </span>
                  <input
                    className={styles.input}
                    type="number"
                    min={0}
                    step={1}
                    value={eddies}
                    onChange={(e) => setEddies(e.target.value)}
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>
                    <span>游戏时间</span>
                    <span className={styles.hint}>YYYY-MM-DD HH:mm</span>
                  </span>
                  <input
                    className={styles.input}
                    type="text"
                    value={timeText}
                    onChange={(e) => setTimeText(e.target.value)}
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>
                    <span>当前地点 ID</span>
                    <span className={styles.hint}>world.location</span>
                  </span>
                  <input
                    className={styles.input}
                    type="text"
                    list="cp-repair-locations"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="如 lizzies"
                  />
                  <datalist id="cp-repair-locations">
                    {view.travel.destinations.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}（{d.district}）
                      </option>
                    ))}
                  </datalist>
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>
                    <span>通缉热度（0–5）</span>
                    <span className={styles.hint}>law.wanted.stars</span>
                  </span>
                  <input
                    className={styles.input}
                    type="number"
                    min={0}
                    max={5}
                    step={0.5}
                    value={stars}
                    onChange={(e) => setStars(e.target.value)}
                  />
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>
                    <span>身体状态</span>
                    <span className={styles.hint}>body.health.condition</span>
                  </span>
                  <select
                    className={styles.select}
                    value={condition}
                    onChange={(e) =>
                      setCondition(e.target.value as "up" | "down" | "dying" | "dead")
                    }
                  >
                    <option value="up">正常行动（up）</option>
                    <option value="down">倒地失能（down）</option>
                    <option value="dying">濒死休克（dying）</option>
                    <option value="dead">已死亡（dead）</option>
                  </select>
                </label>

                <label className={styles.field}>
                  <span className={styles.label}>
                    <span>本次修复备注（可选）</span>
                  </span>
                  <input
                    className={styles.input}
                    type="text"
                    maxLength={120}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="例：同步报错后手动补齐装备/欧元"
                  />
                </label>

                <div className={`${styles.checks} ${styles.fieldFull}`}>
                  <label className={styles.checkRow}>
                    <input
                      type="checkbox"
                      checked={clearInjuries}
                      disabled={injuriesCount === 0}
                      onChange={(e) => setClearInjuries(e.target.checked)}
                    />
                    <span>清空全部伤势记录（当前 {injuriesCount} 处伤势）</span>
                  </label>
                  <label className={styles.checkRow}>
                    <input
                      type="checkbox"
                      checked={clearSymptoms}
                      disabled={symptomsCount === 0}
                      onChange={(e) => setClearSymptoms(e.target.checked)}
                    />
                    <span>清空全部神经/排异症状（当前 {symptomsCount} 条症状）</span>
                  </label>
                  <label className={styles.checkRow}>
                    <input
                      type="checkbox"
                      checked={exitCombat}
                      disabled={!inCombat}
                      onChange={(e) => setExitCombat(e.target.checked)}
                    />
                    <span>强制脱离战斗（{inCombat ? "当前处于战斗中" : "当前未在战斗"}）</span>
                  </label>
                </div>
              </div>
            )}

            {!loading && snapshot && tab === "json" && (
              <>
                <div className={styles.domainBar}>
                  <select
                    className={styles.select}
                    aria-label="选择要编辑的世界领域"
                    value={domain}
                    onChange={(e) => selectDomain(e.target.value)}
                  >
                    {DOMAIN_LABELS.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <Button
                    small
                    onClick={() => {
                      try {
                        setJsonText(JSON.stringify(JSON.parse(jsonText), null, 2));
                        setError(null);
                      } catch (err) {
                        setError(
                          `JSON 格式错误：${err instanceof Error ? err.message : String(err)}`,
                        );
                      }
                    }}
                  >
                    格式化
                  </Button>
                  <Button
                    small
                    onClick={() => {
                      setJsonText(JSON.stringify(snapshot.slices[domain] ?? {}, null, 2));
                      setError(null);
                    }}
                  >
                    重置
                  </Button>
                </div>
                <textarea
                  className={styles.jsonArea}
                  spellCheck={false}
                  value={jsonText}
                  onChange={(e) => setJsonText(e.target.value)}
                />
                <label className={styles.field}>
                  <span className={styles.label}>本次修复备注（可选）</span>
                  <input
                    className={styles.input}
                    type="text"
                    maxLength={120}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={`例：手动调整 ${domain} 里的物品或状态`}
                  />
                </label>
              </>
            )}

            <div className={styles.actions}>
              <Button onClick={onClose} disabled={saving}>
                取消
              </Button>
              <Button
                primary
                disabled={loading || saving || !snapshot}
                onClick={() => void (tab === "quick" ? applyQuick() : applyJson())}
              >
                {saving ? "保存校验中…" : tab === "quick" ? "应用快捷修复" : `保存 ${domain} 领域`}
              </Button>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
