import {
  type Board,
  type CharacterCard,
  economyRules,
  npcRules,
  type StartCyberware,
} from "@cp/core";
import { useMemo, useState } from "react";
import type { BoardData } from "../../api/client";
import { ActionButton } from "../../ui/ActionButton";
import { cssUrl } from "../../ui/Asset";
import { CellFrame } from "../../ui/FrameBox";
import { BodyRigMiniTree, BodyRigPowerBar, type CyberSlot } from "../story/CyberDoll";
import { CyberwareShelf, LoadoutPicker, removeRigInstancesFromBoard } from "./CreatorSteps";
import { boardRigSummary, emptyBoard } from "./creator";
import wb from "./workbench.module.css";

const { NPC_CHROME_MAX, NPC_GEAR_MAX } = npcRules;

export type NpcLoadoutTab = "topology" | "weapons" | "items";

export interface NpcGearPanelProps {
  readonly data: BoardData;
  readonly gear: readonly string[];
  readonly cyberware: readonly string[];
  readonly cyberwareMounts: readonly npcRules.NpcCyberwareMount[] | undefined;
  readonly onChangeGear: (next: string[]) => void;
  readonly onChangeCyberware: (next: npcRules.NpcChromeLoadout) => void;
  readonly subTab?: NpcLoadoutTab | undefined;
  readonly onSubTabChange?: ((tab: NpcLoadoutTab) => void) | undefined;
}

/**
 * NPC 装备与义体装配面板：
 * 直接复用角色创建 Step 03 的同一套 BodyRig 组件（BodyRigPowerBar / BodyRigMiniTree / CyberwareShelf / LoadoutPicker），
 * 保持完全一致的挂点解剖树、供电/隐患预演与全量目录交互。
 */
export function NpcGearPanel({
  data,
  gear,
  cyberware,
  cyberwareMounts,
  onChangeGear,
  onChangeCyberware,
  subTab: controlledSubTab,
  onSubTabChange,
}: NpcGearPanelProps) {
  const [innerSubTab, setInnerSubTab] = useState<NpcLoadoutTab>("topology");
  const subTab = controlledSubTab ?? innerSubTab;
  const setSubTab = (next: NpcLoadoutTab) => {
    setInnerSubTab(next);
    onSubTabChange?.(next);
  };
  const [activeNodeId, setActiveNodeId] = useState<string>("all");
  // NPC 可选全量义体（包含传说与不朽以及本地自创/工坊），直接喂给角色创建同一套货架组件
  const npcData = useMemo<BoardData>(() => {
    const baseChrome = data.npcCyberware ?? data.cyberware;
    return {
      ...data,
      cyberware: baseChrome,
      loadouts: [],
    };
  }, [data]);

  const offerMap = useMemo(
    () => new Map(npcData.cyberware.map((o) => [o.id, o])),
    [npcData.cyberware],
  );

  const weaponIdSet = useMemo(
    () => new Set((npcData.weapons ?? []).map((w) => w.id)),
    [npcData.weapons],
  );

  const syntheticBoard = useMemo<Board>(() => {
    const base = emptyBoard();
    const mappedChrome: StartCyberware[] = npcRules
      .npcCyberwareEntries(cyberware, cyberwareMounts)
      .map(({ id, nodeId, mountId }) => {
        const def = offerMap.get(id);
        const baseEntry: StartCyberware = !def
          ? {
              id,
              name: npcData.names?.[id] ?? id,
              humanityCost: 0,
            }
          : (() => {
              const parsedRarity = def.rarity
                ? economyRules.RaritySchema.safeParse(def.rarity)
                : null;
              return {
                id: def.id,
                name: def.name,
                humanityCost: def.category === "lifestyle" ? 0 : def.humanityCost,
                slot: def.slot as CyberSlot,
                ...(def.category ? { category: def.category } : {}),
                ...(parsedRarity?.success ? { rarity: parsedRarity.data } : {}),
                ...(def.archetypeId ? { archetypeId: def.archetypeId } : {}),
                ...(def.allowedNodes?.length ? { allowedNodes: [...def.allowedNodes] } : {}),
                ...(def.grade ? { grade: def.grade } : {}),
                ...(def.powerDraw !== undefined ? { powerDraw: def.powerDraw } : {}),
                ...(def.volumeCost !== undefined ? { volumeCost: def.volumeCost } : {}),
                ...(def.custom ? { custom: true } : {}),
                ...(def.packId ? { packId: def.packId } : {}),
                ...(def.ability ? { ability: def.ability } : {}),
                ...(def.armor ? { armor: true } : {}),
                ...(def.accelerator ? { accelerator: true } : {}),
                ...(def.deckProfile ? { deckProfile: def.deckProfile } : {}),
                ...(def.exclusiveGroup ? { exclusiveGroup: def.exclusiveGroup } : {}),
                ...(def.defaultArmSide
                  ? {
                      defaultArmSide: def.defaultArmSide,
                      ...(!nodeId ? { armSide: def.defaultArmSide } : {}),
                    }
                  : {}),
                ...(def.capacityBonus !== undefined ? { capacityBonus: def.capacityBonus } : {}),
                ...(def.safeLineBonus !== undefined ? { safeLineBonus: def.safeLineBonus } : {}),
                ...(def.chassisProfile ? { chassisProfile: def.chassisProfile } : {}),
              };
            })();
        return {
          ...baseEntry,
          ...(nodeId ? { nodeId } : {}),
          ...(mountId ? { mountId } : {}),
        };
      });

    const weapons: string[] = [];
    const items: { readonly id: string; readonly count: number }[] = [];
    for (const id of gear) {
      if (weaponIdSet.has(id)) {
        weapons.push(id);
      } else {
        items.push({ id, count: 1 });
      }
    }

    return {
      ...base,
      cyberware: mappedChrome,
      kit: {
        ...base.kit,
        weapons,
        items,
      },
    };
  }, [cyberware, gear, offerMap, weaponIdSet, npcData.names, cyberwareMounts]);

  const syntheticCard = useMemo<CharacterCard>(
    () => ({
      name: "",
      alias: "",
      pronoun: "TA",
      origin: "",
      look: "",
      past: "",
      personality: "",
      voice: "",
      locked: [],
      skills: "",
      board: syntheticBoard,
    }),
    [syntheticBoard],
  );

  const rigInfo = useMemo(() => boardRigSummary(syntheticCard, npcData), [syntheticCard, npcData]);

  const handleCommit = (nextBoard: Board) => {
    // 只改侧别或拆掉双侧中的一件时，型号清单不变，但实例清单仍需提交。
    if (nextBoard.cyberware !== syntheticBoard.cyberware) {
      onChangeCyberware(npcRules.npcChromeLoadout(nextBoard.cyberware, rigInfo.rig));
    }

    const nextGearIds: string[] = [];
    for (const w of nextBoard.kit.weapons) {
      if (!nextGearIds.includes(w)) nextGearIds.push(w);
    }
    for (const item of nextBoard.kit.items ?? []) {
      if (item.count > 0 && !nextGearIds.includes(item.id)) {
        nextGearIds.push(item.id);
      }
    }
    const clampedGear = nextGearIds.slice(0, NPC_GEAR_MAX);
    if (clampedGear.length !== gear.length || clampedGear.some((id, idx) => id !== gear[idx])) {
      onChangeGear(clampedGear);
    }
  };

  const tabLineMask = cssUrl("tab.line");
  const weaponCount = syntheticBoard.kit.weapons.length;
  const itemCount = syntheticBoard.kit.items?.length ?? 0;

  return (
    <div className={wb.stepBody}>
      <div className={wb.subTabs} role="tablist" aria-label="NPC 义体与行装分区">
        <button
          type="button"
          role="tab"
          className={wb.subTab}
          aria-selected={subTab === "topology"}
          onClick={() => setSubTab("topology")}
        >
          <span>
            义体装配 ({cyberware.length}/{NPC_CHROME_MAX} 件 · {rigInfo.label})
          </span>
          <span
            className={wb.subTabLine}
            style={{
              maskImage: tabLineMask,
              WebkitMaskImage: tabLineMask,
            }}
            aria-hidden
          />
        </button>
        <button
          type="button"
          role="tab"
          className={wb.subTab}
          aria-selected={subTab === "weapons"}
          onClick={() => setSubTab("weapons")}
        >
          <span>随身武器 ({weaponCount} 把)</span>
          <span
            className={wb.subTabLine}
            style={{
              maskImage: tabLineMask,
              WebkitMaskImage: tabLineMask,
            }}
            aria-hidden
          />
        </button>
        <button
          type="button"
          role="tab"
          className={wb.subTab}
          aria-selected={subTab === "items"}
          onClick={() => setSubTab("items")}
        >
          <span>随身物品 ({itemCount} 件)</span>
          <span
            className={wb.subTabLine}
            style={{
              maskImage: tabLineMask,
              WebkitMaskImage: tabLineMask,
            }}
            aria-hidden
          />
        </button>
      </div>

      {subTab === "topology" && (
        <div className={wb.v2ChromeStack}>
          <BodyRigPowerBar
            rig={rigInfo.rig}
            telemetry={rigInfo.telemetry}
            onSelectFbc={() => setActiveNodeId("fbc")}
            fbcSelected={activeNodeId === "fbc"}
            extra={
              cyberware.length > 0 ? (
                <ActionButton onClick={() => onChangeCyberware({ cyberware: [] })}>
                  卸除全部义体
                </ActionButton>
              ) : undefined
            }
          />
          <div className={wb.chromeWorkspace}>
            <div className={wb.chromeLeft}>
              <BodyRigMiniTree
                rig={rigInfo.rig}
                telemetry={rigInfo.telemetry}
                models={rigInfo.models}
                activeNodeId={activeNodeId}
                onSelectNode={setActiveNodeId}
                onUnmountItem={(inst) => {
                  const next = removeRigInstancesFromBoard(
                    syntheticBoard.cyberware,
                    [inst.instanceId],
                    rigInfo.rig,
                  );
                  handleCommit({ ...syntheticBoard, cyberware: next });
                }}
              />
            </div>

            <div className={wb.chromeRight}>
              <div className={wb.shelfPanel}>
                <CellFrame />
                <CyberwareShelf
                  card={syntheticCard}
                  board={syntheticBoard}
                  data={npcData}
                  commit={handleCommit}
                  nodeId={activeNodeId}
                  rig={rigInfo.rig}
                  telemetry={rigInfo.telemetry}
                  models={rigInfo.models}
                  onSelectNode={setActiveNodeId}
                  maxCount={NPC_CHROME_MAX}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab !== "topology" && (
        <div key={`npc-loadout-${subTab}`} className={wb.embeddedPanel}>
          <LoadoutPicker
            card={syntheticCard}
            board={syntheticBoard}
            data={npcData}
            commit={handleCommit}
            section={subTab}
            onSwitchSection={(next) => {
              if (next === "weapons" || next === "items") setSubTab(next);
            }}
            maxTotalGear={NPC_GEAR_MAX}
            singleItemCount
          />
        </div>
      )}
    </div>
  );
}
