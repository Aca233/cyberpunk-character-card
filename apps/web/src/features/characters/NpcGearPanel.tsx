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
import { CyberwareShelf, LoadoutPicker } from "./CreatorSteps";
import { boardRigSummary, emptyBoard } from "./creator";
import wb from "./workbench.module.css";

const { NPC_CHROME_MAX, NPC_GEAR_MAX } = npcRules;

export type NpcLoadoutTab = "topology" | "weapons" | "items";

export interface NpcGearPanelProps {
  readonly data: BoardData;
  readonly gear: readonly string[];
  readonly cyberware: readonly string[];
  readonly onChangeGear: (next: string[]) => void;
  readonly onChangeCyberware: (next: string[]) => void;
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
  const [activeNodeId, setActiveNodeId] = useState<string>("left_eye");
  // 保留编辑会话中的精确节点/挂点分布，使 NPC 改装台同样支持左右独立与子挂点实时交互
  const [sessionMounts, setSessionMounts] = useState<
    Readonly<
      Record<
        string,
        ReadonlyArray<{ readonly nodeId: string; readonly mountId?: string | undefined }>
      >
    >
  >({});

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
    const mappedChrome: StartCyberware[] = cyberware.flatMap((id) => {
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
              ...(def.defaultArmSide ? { defaultArmSide: def.defaultArmSide } : {}),
              ...(def.capacityBonus !== undefined ? { capacityBonus: def.capacityBonus } : {}),
              ...(def.safeLineBonus !== undefined ? { safeLineBonus: def.safeLineBonus } : {}),
              ...(def.chassisProfile ? { chassisProfile: def.chassisProfile } : {}),
            };
          })();
      const mounts = sessionMounts[id];
      if (mounts && mounts.length > 0) {
        return mounts.map((m) => ({
          ...baseEntry,
          nodeId: m.nodeId,
          ...(m.mountId ? { mountId: m.mountId } : {}),
        }));
      }
      return [baseEntry];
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
  }, [cyberware, gear, offerMap, weaponIdSet, npcData.names, sessionMounts]);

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
    const nextMounts: Record<
      string,
      Array<{ readonly nodeId: string; readonly mountId?: string | undefined }>
    > = {};
    const nextChromeIds: string[] = [];
    for (const c of nextBoard.cyberware) {
      if (!nextChromeIds.includes(c.id)) {
        nextChromeIds.push(c.id);
      }
      if (c.nodeId) {
        const list = nextMounts[c.id] ?? [];
        list.push({ nodeId: c.nodeId, ...(c.mountId ? { mountId: c.mountId } : {}) });
        nextMounts[c.id] = list;
      }
    }
    setSessionMounts(nextMounts);
    const clampedChrome = nextChromeIds.slice(0, NPC_CHROME_MAX);
    if (
      clampedChrome.length !== cyberware.length ||
      clampedChrome.some((id, idx) => id !== cyberware[idx])
    ) {
      onChangeCyberware(clampedChrome);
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
            extra={
              cyberware.length > 0 ? (
                <ActionButton
                  onClick={() => {
                    setSessionMounts({});
                    onChangeCyberware([]);
                  }}
                >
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
