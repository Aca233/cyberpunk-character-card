import { type economyRules, inventoryRules } from "@cp/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client";
import { ActionButton } from "../../ui/ActionButton";
import { Button } from "../../ui/Button";
import { CellFrame, FrameBox } from "../../ui/FrameBox";
import styles from "./characters.module.css";

type ItemDef = inventoryRules.ItemDef;
type ClothingSlot = inventoryRules.ClothingSlot;
type SetThreshold = inventoryRules.ClothingSetThreshold;

const SLOT_ORDER: readonly ClothingSlot[] = ["head", "face", "outer", "inner", "legs", "feet"];

interface PieceDraft {
  readonly source?: ItemDef;
  readonly name: string;
  readonly slot: ClothingSlot;
  readonly ability: string;
  readonly rarity: economyRules.Rarity;
  readonly price: number;
}

interface BonusDraft {
  readonly pieces: number;
  readonly ability: string;
  readonly source?: SetThreshold;
}

function blankPieces(count: number): PieceDraft[] {
  return SLOT_ORDER.slice(0, count).map((slot) => ({
    name: `${inventoryRules.CLOTHING_SLOT_LABELS[slot]}装备`,
    slot,
    ability: "",
    rarity: "common",
    price: 1000,
  }));
}

function bonusDraft(bonus: SetThreshold): BonusDraft {
  const { pieces, ability, ...structured } = bonus;
  return Object.keys(structured).length > 0
    ? { pieces, ability, source: bonus }
    : { pieces, ability };
}

function editableBonuses(count: number, bonuses: readonly BonusDraft[] = []): BonusDraft[] {
  const drafts = bonuses.filter((bonus) => bonus.pieces <= count);
  if (!drafts.some((bonus) => bonus.pieces === 2)) drafts.push({ pieces: 2, ability: "" });
  if (count >= 4 && drafts.length < 3 && !drafts.some((bonus) => bonus.pieces === 4)) {
    drafts.push({ pieces: 4, ability: "" });
  }
  return drafts.sort((a, b) => a.pieces - b.pieces);
}

function savedBonus(bonus: BonusDraft): SetThreshold {
  const ability = bonus.ability.trim().slice(0, 240);
  return bonus.source?.ability === ability ? bonus.source : { pieces: bonus.pieces, ability };
}

export function CustomEquipmentSetForm({
  currentGearCount,
  maxTotalGear,
  onAccept,
  onCancel,
}: {
  readonly currentGearCount: number;
  readonly maxTotalGear?: number;
  readonly onAccept: (items: readonly ItemDef[], addToKit: boolean) => void;
  readonly onCancel: () => void;
}) {
  const [pieceCount, setPieceCount] = useState(4);
  const [setName, setSetName] = useState("");
  const [inspiration, setInspiration] = useState("");
  const [pieces, setPieces] = useState(() => blankPieces(4));
  const [bonuses, setBonuses] = useState(() => editableBonuses(4));
  const [error, setError] = useState<string | null>(null);

  const generate = useMutation({
    mutationFn: () => api.generateEquipmentSetDraft({ inspiration, pieceCount }),
    onSuccess: ({ items }) => {
      const set = items[0]?.clothingSetBonus;
      if (!set) {
        setError("模型返回的套装缺少奖励定义，请重新生成");
        return;
      }
      setSetName(set.name);
      setPieceCount(items.length);
      setPieces(
        items.map((source) => ({
          source,
          name: source.name,
          slot: source.clothingSlot ?? "outer",
          ability: source.ability ?? "",
          rarity: source.rarity ?? "common",
          price: source.price ?? 1000,
        })),
      );
      setBonuses(editableBonuses(items.length, set.bonuses.map(bonusDraft)));
      setError(null);
    },
  });

  const resizePieces = (count: number) => {
    setPieceCount(count);
    setPieces((current) => {
      if (count <= current.length) return current.slice(0, count);
      const usedSlots = new Set(current.map((piece) => piece.slot));
      const missingSlots = SLOT_ORDER.filter((slot) => !usedSlots.has(slot)).slice(
        0,
        count - current.length,
      );
      return [
        ...current,
        ...missingSlots.map((slot) => ({
          name: `${inventoryRules.CLOTHING_SLOT_LABELS[slot]}装备`,
          slot,
          ability: "",
          rarity: "common" as const,
          price: 1000,
        })),
      ];
    });
    setBonuses((current) => editableBonuses(count, current));
  };

  const patchPiece = (index: number, patch: Partial<PieceDraft>) => {
    setPieces((current) =>
      current.map((piece, i) => (i === index ? { ...piece, ...patch } : piece)),
    );
  };

  const patchBonus = (threshold: number, ability: string) => {
    setBonuses((current) =>
      current.map((bonus) => (bonus.pieces === threshold ? { ...bonus, ability } : bonus)),
    );
  };

  const normalizedName = setName.trim().slice(0, 40);
  const valid =
    normalizedName.length > 0 &&
    pieces.length === pieceCount &&
    new Set(pieces.map((piece) => piece.slot)).size === pieceCount &&
    pieces.every((piece) => piece.name.trim() !== "" && piece.ability.trim() !== "") &&
    bonuses.some((bonus) => bonus.pieces === 2 && bonus.ability.trim() !== "");

  const toItems = (): ItemDef[] => {
    const generatedSetId = `custom-set-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const setBonuses = bonuses.filter((bonus) => bonus.ability.trim() !== "").map(savedBonus);
    if (setBonuses.length > 3) {
      throw new Error("最多保存 3 档奖励，请保留 2 件奖励并清空其他任意一档说明。");
    }
    const setId = pieces[0]?.source?.clothingSetBonus?.id ?? generatedSetId;
    const sharedSet = inventoryRules.ClothingSetBonusSchema.parse({
      id: setId,
      name: normalizedName,
      bonuses: setBonuses,
    });
    return pieces.map((piece, index) => {
      const sourceId = piece.source?.id;
      return inventoryRules.ItemDefSchema.parse({
        ...(piece.source ?? {}),
        id: sourceId ?? `${setId}-${index + 1}`,
        kind: "clothing",
        name: piece.name.trim().slice(0, 40),
        rarity: piece.rarity,
        price: Math.max(0, Math.round(piece.price)),
        ability: piece.ability.trim().slice(0, 240),
        clothingSlot: piece.slot,
        clothingStyle: piece.source?.clothingStyle ?? "street",
        clothingSetBonus: sharedSet,
        worldSpawn: false,
      });
    });
  };

  const canAddToKit = maxTotalGear === undefined || currentGearCount + pieceCount <= maxTotalGear;
  const save = (addToKit: boolean) => {
    try {
      const items = toItems();
      if (items.length !== pieceCount) throw new Error("套装件数不完整");
      setError(null);
      onAccept(items, addToKit);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "套装内容校验未通过");
    }
  };

  return (
    <section className={styles.customForm} aria-label="创建服装套装">
      <CellFrame />
      <div className={styles.customFormHead}>
        <strong className={styles.customFormTitle}>创建服装套装</strong>
        <ActionButton onClick={onCancel}>返回装备目录</ActionButton>
      </div>

      <label className={styles.field}>
        <span>套装灵感</span>
        <FrameBox className={styles.inputBox}>
          <textarea
            rows={2}
            maxLength={800}
            value={inspiration}
            placeholder="例如：创伤小组外围急救员的轻型防护服，带识别灯和一次性医疗组件，适合快速进出交火现场。"
            onChange={(event) => setInspiration(event.target.value)}
          />
        </FrameBox>
      </label>

      <div className={styles.slotTools}>
        <fieldset className={styles.shelfFilter} aria-label="套装件数">
          {[2, 3, 4, 5, 6].map((count) => (
            <Button
              key={count}
              small
              pressed={pieceCount === count}
              onClick={() => resizePieces(count)}
            >
              {count} 件
            </Button>
          ))}
        </fieldset>
        <Button
          small
          primary
          disabled={generate.isPending || inspiration.trim().length < 4}
          reason="请先写至少 4 个字的套装灵感"
          onClick={() => generate.mutate()}
        >
          {generate.isPending ? "生成中…" : "AI 生成整套"}
        </Button>
      </div>

      <label className={styles.field}>
        <span>套装名称</span>
        <FrameBox className={styles.compactBox}>
          <input
            maxLength={40}
            value={setName}
            onChange={(event) => setSetName(event.target.value)}
          />
        </FrameBox>
      </label>

      <div className={styles.setPieceList}>
        {pieces.map((piece, index) => (
          <div key={piece.source?.id ?? index} className={styles.setPieceEditor}>
            <strong>{String(index + 1).padStart(2, "0")}</strong>
            <label className={styles.field}>
              <span>装备名称</span>
              <FrameBox className={styles.compactBox}>
                <input
                  maxLength={40}
                  value={piece.name}
                  onChange={(event) => patchPiece(index, { name: event.target.value })}
                />
              </FrameBox>
            </label>
            <label className={styles.field}>
              <span>穿戴部位</span>
              <FrameBox className={styles.compactBox}>
                <select
                  value={piece.slot}
                  onChange={(event) =>
                    patchPiece(index, { slot: event.target.value as ClothingSlot })
                  }
                >
                  {SLOT_ORDER.filter(
                    (slot) =>
                      slot === piece.slot ||
                      !pieces.some((other, i) => i !== index && other.slot === slot),
                  ).map((slot) => (
                    <option key={slot} value={slot}>
                      {inventoryRules.CLOTHING_SLOT_LABELS[slot]}
                    </option>
                  ))}
                </select>
              </FrameBox>
            </label>
            <label className={styles.field}>
              <span>单件效果与限制</span>
              <FrameBox className={styles.inputBox}>
                <textarea
                  rows={2}
                  maxLength={240}
                  value={piece.ability}
                  onChange={(event) => patchPiece(index, { ability: event.target.value })}
                />
              </FrameBox>
            </label>
          </div>
        ))}
      </div>

      <div className={styles.setBonusEditor}>
        {bonuses
          .filter((bonus) => bonus.pieces <= pieceCount)
          .map((bonus) => (
            <label key={bonus.pieces} className={styles.field}>
              <span>{bonus.pieces} 件套装效果</span>
              <FrameBox className={styles.inputBox}>
                <textarea
                  rows={2}
                  maxLength={240}
                  value={bonus.ability}
                  required={bonus.pieces === 2}
                  placeholder="写明达到件数后的效果、触发条件和限制。"
                  onChange={(event) => patchBonus(bonus.pieces, event.target.value)}
                />
              </FrameBox>
              {bonus.source && (
                <small role="status">
                  {bonus.ability.trim() === bonus.source.ability
                    ? "修改说明会清除 AI 生成的这档自动加成。"
                    : "已清除这档自动加成，恢复原文可找回。"}
                </small>
              )}
            </label>
          ))}
      </div>

      {(generate.isError || error) && (
        <p className={styles.error} role="alert">
          {error ?? (generate.error instanceof Error ? generate.error.message : "套装生成失败")}
        </p>
      )}
      <div className={styles.customFormActions}>
        <Button small onClick={onCancel}>
          取消
        </Button>
        <Button
          small
          disabled={!valid}
          reason="请填写套装名称、每件装备说明和 2 件奖励"
          onClick={() => save(false)}
        >
          保存整套到自创库
        </Button>
        <Button
          small
          primary
          disabled={!valid || !canAddToKit}
          reason={canAddToKit ? "请先填写完整套装" : `行装还需空出 ${pieceCount} 格才能加入整套`}
          onClick={() => save(true)}
        >
          保存并加入开局行装
        </Button>
      </div>
    </section>
  );
}
