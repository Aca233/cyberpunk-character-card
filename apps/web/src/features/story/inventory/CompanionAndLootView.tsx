import { ActionButton } from "../../../ui/ActionButton";
import { Asset } from "../../../ui/Asset";
import { Button } from "../../../ui/Button";
import { CellFrame } from "../../../ui/FrameBox";
import { itemArtOf } from "../art";
import styles from "../inventory.module.css";
import type { View } from "../view";

type CompanionNpc = View["npcs"][number];

export function CombatLootView({
  loot,
  lootTotalCount,
  inCombat,
  canLootNow,
  usingItem,
  onLootCombatItem,
  onLootCombatAll,
  onSelectCarried,
  runDirectUse,
}: {
  readonly loot: View["combat"]["loot"];
  readonly lootTotalCount: number;
  readonly inCombat: boolean;
  readonly canLootNow: boolean;
  readonly usingItem: boolean;
  readonly onLootCombatItem?: ((from: string, item: string) => Promise<void>) | undefined;
  readonly onLootCombatAll?: ((from?: string) => Promise<void>) | undefined;
  readonly onSelectCarried: () => void;
  readonly runDirectUse: (
    task: () => Promise<void>,
    message: string,
    itemId?: string,
  ) => Promise<void>;
}) {
  return (
    <>
      <div className={styles.containerBar} data-locked={!canLootNow || undefined}>
        <div className={styles.containerBarMain}>
          <span className={styles.containerKind}>战场</span>
          <strong className={styles.containerName}>未拾取战利品</strong>
          <span className={styles.containerMeta}>
            {loot.length} 处目标 · 共 {lootTotalCount} 件
          </span>
        </div>
        {onLootCombatAll && lootTotalCount > 0 ? (
          <Button
            small
            primary
            disabled={usingItem || !canLootNow}
            onClick={() =>
              void runDirectUse(() => onLootCombatAll(), `已拾取全部 ${lootTotalCount} 件战利品`)
            }
          >
            {usingItem ? "正在拾取…" : `一键全部拾取 (${lootTotalCount})`}
          </Button>
        ) : (
          <span className={styles.containerStatus}>
            {inCombat ? "交战中需在行动里描述拾取" : "当前地点无战利品"}
          </span>
        )}
      </div>
      {loot.length === 0 ? (
        <div className={styles.emptyBox}>
          <CellFrame />
          <span>当前地点已经没有遗留的战利品了。</span>
          <ActionButton onClick={onSelectCarried}>返回随身物品栏</ActionButton>
        </div>
      ) : (
        <div className={styles.exchangeScroll}>
          {loot.map((group) => (
            <div key={group.from} className={styles.exchangeGroup}>
              <header className={styles.exchangeGroupHead}>
                <strong className={styles.exchangeGroupTitle}>
                  {group.name}（{group.items.length} 件）
                </strong>
                {onLootCombatAll && group.items.length > 1 && (
                  <Button
                    small
                    disabled={usingItem || !canLootNow}
                    onClick={() =>
                      void runDirectUse(
                        () => onLootCombatAll(group.from),
                        `已拾取${group.name}的全部战利品`,
                      )
                    }
                  >
                    全拾
                  </Button>
                )}
              </header>
              <ul className={styles.exchangeList}>
                {group.items.map((lootItem) => {
                  const art = itemArtOf(lootItem.id);
                  return (
                    <li
                      key={`${group.from}:${lootItem.id}`}
                      className={styles.exchangeRow}
                      data-rarity={lootItem.rarity ?? undefined}
                      data-iconic={lootItem.iconic || undefined}
                    >
                      <span className={styles.exchangeRowThumb} aria-hidden>
                        {art ? (
                          <Asset id={art} className={styles.exchangeRowArt} />
                        ) : (
                          <Asset id="notify.inventory" tint="var(--cp-yellow)" height={16} />
                        )}
                      </span>
                      <span className={styles.exchangeRowInfo}>
                        <strong className={styles.exchangeRowTitle}>
                          {lootItem.name}
                          {lootItem.iconic && (
                            <span className={styles.miniTag} data-tone="yellow">
                              不朽
                            </span>
                          )}
                        </strong>
                        {lootItem.ability && (
                          <span className={styles.exchangeRowAbility}>{lootItem.ability}</span>
                        )}
                      </span>
                      {onLootCombatItem && (
                        <Button
                          small
                          primary
                          disabled={usingItem || !canLootNow}
                          onClick={() =>
                            void runDirectUse(
                              () => onLootCombatItem(group.from, lootItem.id),
                              `已拾取「${lootItem.name}」`,
                              lootItem.id,
                            )
                          }
                        >
                          拾取
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function CompanionGearView({
  companion,
  inCombat,
  canTakeCompanionGear,
  usingItem,
  onExchangeCompanionGear,
  onSelectCarried,
  runDirectUse,
}: {
  readonly companion: CompanionNpc;
  readonly inCombat: boolean;
  readonly canTakeCompanionGear: boolean;
  readonly usingItem: boolean;
  readonly onExchangeCompanionGear?:
    | ((id: string, action: "give" | "take", item: string) => Promise<void>)
    | undefined;
  readonly onSelectCarried: () => void;
  readonly runDirectUse: (
    task: () => Promise<void>,
    message: string,
    itemId?: string,
  ) => Promise<void>;
}) {
  const companionGear = companion.body?.gear ?? [];
  const companionGearBadges = companion.body?.gearBadges ?? [];
  return (
    <>
      <div className={styles.containerBar} data-locked={!canTakeCompanionGear || undefined}>
        <div className={styles.containerBarMain}>
          <span className={styles.containerKind}>同行</span>
          <strong className={styles.containerName}>{companion.name}</strong>
          <span className={styles.containerMeta}>
            {companion.role} · 随身装备 {companionGear.length}/12
          </span>
        </div>
        <div className={styles.lootStripActions}>
          <span className={styles.containerStatus}>
            {canTakeCompanionGear
              ? "当前同行在场 · 可直接交接"
              : inCombat
                ? "交战中需在行动里描述交接"
                : "只读"}
          </span>
          <ActionButton onClick={onSelectCarried}>去随身分配装备</ActionButton>
        </div>
      </div>
      {companionGearBadges.length > 0 && (
        <section
          className={styles.gearEffectsBar}
          aria-label={`${companion.name}当前着装与装备生效`}
        >
          <span className={styles.gearEffectsLabel}>{companion.name}着装生效</span>
          <ul className={styles.gearEffectsList}>
            {companionGearBadges.map((badge) => (
              <li key={badge} className={styles.gearEffectChip}>
                {badge}
              </li>
            ))}
          </ul>
        </section>
      )}
      {companionGear.length === 0 ? (
        <div className={styles.emptyBox}>
          <CellFrame />
          <span>
            {companion.name}
            身上目前没有随身装备，可切回「随身」把背包里的武器或物品交给对方。
          </span>
          <ActionButton onClick={onSelectCarried}>切回随身物品栏</ActionButton>
        </div>
      ) : (
        <div className={styles.exchangeScroll}>
          <ul className={styles.exchangeList}>
            {companionGear.map((gearItem) => {
              const art = itemArtOf(gearItem.id);
              return (
                <li
                  key={gearItem.id}
                  className={styles.exchangeRow}
                  data-rarity={gearItem.rarity ?? undefined}
                  data-iconic={gearItem.iconic || undefined}
                >
                  <span className={styles.exchangeRowThumb} aria-hidden>
                    {art ? (
                      <Asset id={art} className={styles.exchangeRowArt} />
                    ) : (
                      <Asset id="notify.inventory" tint="var(--cp-cyan)" height={16} />
                    )}
                  </span>
                  <span className={styles.exchangeRowInfo}>
                    <strong className={styles.exchangeRowTitle}>
                      {gearItem.name}
                      {gearItem.iconic && (
                        <span className={styles.miniTag} data-tone="yellow">
                          不朽
                        </span>
                      )}
                    </strong>
                    <span className={styles.exchangeRowMeta}>
                      {gearItem.subLabel}
                      {gearItem.rarityLabel ? ` · ${gearItem.rarityLabel}` : ""}
                      {gearItem.effectTags.length > 0
                        ? ` · ${gearItem.effectTags.join(" / ")}`
                        : ""}
                    </span>
                    {gearItem.ability && (
                      <span className={styles.exchangeRowAbility}>{gearItem.ability}</span>
                    )}
                  </span>
                  {onExchangeCompanionGear && (
                    <Button
                      small
                      disabled={usingItem || !canTakeCompanionGear}
                      onClick={() =>
                        void runDirectUse(
                          () => onExchangeCompanionGear(companion.id, "take", gearItem.id),
                          `已从${companion.name}处取回「${gearItem.name}」`,
                          gearItem.id,
                        )
                      }
                    >
                      取回背包
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
