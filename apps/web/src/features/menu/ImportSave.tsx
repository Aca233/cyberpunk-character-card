import type { CharacterCard } from "@cp/core";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { emptyBoard, loadDraft, saveDraft } from "../characters/creator";
import { DEFAULT_START } from "../characters/StartMapPicker";
import { downloadJson } from "./download";
import styles from "./menu.module.css";

interface LegacySaveRecovery {
  readonly fileName: string;
  readonly reason: string;
  readonly raw: unknown;
  readonly extracted?:
    | {
        readonly card: CharacterCard;
        readonly startLocation: string;
      }
    | undefined;
}

/** 从无法迁移的旧档 JSON 中尽最大可能提取角色基础信息，供玩家留档备份并一键重开。 */
function extractLegacyCharacter(raw: unknown): LegacySaveRecovery["extracted"] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const root = raw as Record<string, unknown>;
  const meta =
    typeof root.meta === "object" && root.meta !== null && !Array.isArray(root.meta)
      ? (root.meta as Record<string, unknown>)
      : undefined;
  if (!meta) return undefined;
  const char =
    typeof meta.character === "object" && meta.character !== null && !Array.isArray(meta.character)
      ? (meta.character as Record<string, unknown>)
      : undefined;
  const name =
    typeof char?.name === "string" && char.name.trim()
      ? char.name.trim()
      : typeof meta.title === "string" && meta.title.trim()
        ? meta.title.trim()
        : "";
  const brief = typeof char?.brief === "string" ? char.brief.trim() : "";
  if (!name && !brief) return undefined;
  const startLocation =
    typeof meta.startLocation === "string" && meta.startLocation.trim()
      ? meta.startLocation.trim()
      : DEFAULT_START;
  const card: CharacterCard = {
    name: name || "旧档角色",
    alias: typeof char?.alias === "string" ? char.alias : "",
    pronoun: typeof char?.pronoun === "string" && char.pronoun.trim() ? char.pronoun : "TA",
    origin: typeof char?.origin === "string" ? char.origin : "",
    look: typeof char?.look === "string" ? char.look : "",
    past: brief,
    personality: typeof char?.personality === "string" ? char.personality : "",
    voice: typeof char?.voice === "string" ? char.voice : "",
    skills: typeof char?.skills === "string" ? char.skills : "",
    locked: [],
    board: { ...emptyBoard(), startLocation },
  };
  return { card, startLocation };
}

/** 导入完整导出的文件：建成一个新存档，原来的不动 */
export default function ImportSave({ onImported }: { onImported: (id: string) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<LegacySaveRecovery | null>(null);
  const [notesDialog, setNotesDialog] = useState<{
    id: string;
    notes: readonly string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const onFile = async (file: File) => {
    setError(null);
    setRecovery(null);
    setBusy(true);
    let parsedJson: unknown;
    try {
      try {
        parsedJson = JSON.parse(await file.text());
      } catch {
        throw new Error("文件不是合法的 JSON");
      }
      const made = await api.importSave(parsedJson);
      await queryClient.invalidateQueries({ queryKey: ["saves"] });
      if (made.notes.length > 0) {
        setNotesDialog({ id: made.id, notes: made.notes });
      } else {
        onImported(made.id);
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setError(reason);
      if (parsedJson !== undefined) {
        setRecovery({
          fileName: file.name,
          reason,
          raw: parsedJson,
          extracted: extractLegacyCharacter(parsedJson),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const restartWithLegacyCharacter = () => {
    if (!recovery?.extracted) return;
    const { card, startLocation } = recovery.extracted;
    if (loadDraft(card) && !window.confirm("提取角色将替换上次未保存的角色草稿，确定继续吗？"))
      return;
    const saved = saveDraft({
      card,
      startLocation,
      characterId: null,
      original: "",
      sample: false,
    });
    if (!saved) {
      setError("无法暂存提取的角色，请检查浏览器存储空间后重试。原文件未改动。");
      setRecovery(null);
      return;
    }
    setRecovery(null);
    navigate("/characters?draft=1");
  };

  return (
    <div className={styles.importRow}>
      <Button onClick={() => input.current?.click()} disabled={busy}>
        {busy ? "导入中……" : "导入存档"}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void onFile(file);
        }}
      />
      {error && <span className={styles.error}>{error}</span>}
      {recovery && (
        <Dialog
          title="旧档或损坏存档引导"
          tone="warning"
          onClose={() => setRecovery(null)}
          actions={
            <>
              <Button
                onClick={() =>
                  downloadJson(
                    recovery.raw,
                    recovery.fileName.endsWith(".json")
                      ? `备份-${recovery.fileName}`
                      : `备份-${recovery.fileName}.json`,
                  )
                }
              >
                导出原档备份
              </Button>
              {recovery.extracted && (
                <Button primary onClick={restartWithLegacyCharacter}>
                  提取角色一键重开
                </Button>
              )}
              <Button onClick={() => setRecovery(null)}>关闭</Button>
            </>
          }
        >
          <p>该存档未能通过当前版本结构校验，系统已拒收且未改动原文件：</p>
          <p className={styles.error}>{recovery.reason}</p>
          {recovery.extracted ? (
            <p>
              已从原档读取到角色「<strong>{recovery.extracted.card.name}</strong>」
              {recovery.extracted.card.past
                ? `（${recovery.extracted.card.past.slice(0, 80)}${recovery.extracted.card.past.length > 80 ? "…" : ""}）`
                : ""}
              。你可以先导出原档备份留存，再点击「提取角色一键重开」进入建档页以新版本重新启程。
            </p>
          ) : (
            <p>你可以先导出原档备份，或检查文件是否完整后再尝试导入。</p>
          )}
        </Dialog>
      )}
      {notesDialog && (
        <Dialog
          title="导入提示"
          tone="info"
          onClose={() => {
            const id = notesDialog.id;
            setNotesDialog(null);
            onImported(id);
          }}
          actions={
            <Button
              primary
              onClick={() => {
                const id = notesDialog.id;
                setNotesDialog(null);
                onImported(id);
              }}
            >
              进入存档
            </Button>
          }
        >
          {notesDialog.notes.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </Dialog>
      )}
    </div>
  );
}

/** 存档卡：原作 map.filterCell 格框，悬停变青，附带主角信息与可选底条操作 */
