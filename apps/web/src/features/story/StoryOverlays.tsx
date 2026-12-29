import { lazy } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { useLayer } from "../../ui/layers";
import { Panel } from "../../ui/Panel";
import { MapLayer } from "./EdgeDrawers";
import { EscMenu } from "./EscMenu";
import { Profile } from "./Profile";
import { NemesisSettlementCard, SettlementCard } from "./Settlement";
import { StoryDetail } from "./StoryDetail";
import styles from "./story.module.css";
import type { StoryInput } from "./useStoryInput";
import type { StoryPanels } from "./useStoryPanels";
import type { StorySession } from "./useStorySession";
import type { View } from "./view";

const MapBody = lazy(() => import("./MapPanel").then((m) => ({ default: m.MapBody })));
const AutofixerModal = lazy(() =>
  import("./AutofixerModal").then((m) => ({ default: m.AutofixerModal })),
);
const EndStoryModal = lazy(() =>
  import("./ChroniclePanel").then((m) => ({ default: m.EndStoryModal })),
);
const Ripperdoc = lazy(() => import("./Ripperdoc").then((m) => ({ default: m.Ripperdoc })));
const VariableRepairModal = lazy(() =>
  import("./VariableRepairModal").then((m) => ({ default: m.VariableRepairModal })),
);
const Shop = lazy(() => import("./Shop").then((m) => ({ default: m.Shop })));

export function StoryOverlays({
  session,
  view,
  panels,
  input,
  pendingTurn,
}: {
  session: StorySession;
  view: View;
  panels: StoryPanels;
  input: StoryInput;
  pendingTurn: boolean;
}) {
  const {
    act,
    busy,
    saveId,
    notifyInfo,
    suppressDiffRef,
    refresh,
    settled,
    closeSettlement,
    rivalsDone,
    closeRival,
  } = session;
  const {
    atMap,
    setAtMap,
    closeMap,
    mapFocus,
    atEsc,
    setAtEsc,
    atEndStory,
    setAtEndStory,
    atRepair,
    setAtRepair,
    atShop,
    setAtShop,
    atDoc,
    setAtDoc,
    docFocus,
    setDocFocus,
    atAutofixer,
    setAtAutofixer,
    buyingHome,
    setBuyingHome,
    person,
    setPerson,
    personActions,
    openPhoneChatWith,
    locked,
  } = panels;
  const navigate = useNavigate();
  const { send } = input;
  const doc = view.ripperdoc;
  const shop = atShop ? view.shops.find((s) => s.id === atShop) : undefined;
  const closeClinic = () => {
    setAtDoc(false);
    setDocFocus(undefined);
  };
  const currentLocationName = view.names.location ?? view.location ?? "夜之城";
  return (
    <>
      {/* 地图浮层（M）：盖在中列和右边四角上，选好路线就收起出发 */}
      {atMap && (
        <MapLayer onClose={closeMap}>
          <StoryDetail onClose={closeMap}>
            <MapBody
              view={view}
              onClose={closeMap}
              focus={mapFocus}
              onTravel={
                locked || pendingTurn
                  ? undefined
                  : (dest, route) => {
                      setAtMap(false);
                      send({
                        text: `${route.label}去${dest.name}`,
                        travel: {
                          to: dest.id,
                          mode: route.mode,
                          ...(route.vehicle ? { vehicle: route.vehicle } : {}),
                        },
                      });
                    }
              }
            />
          </StoryDetail>
        </MapLayer>
      )}
      {atEsc && (
        <EscMenu
          context={{
            name: view.character.name ?? "无名雇佣兵",
            location: currentLocationName,
            time: `${view.time.text} · ${view.time.periodLabel}`,
            turns: view.totalTurns,
          }}
          onResume={() => setAtEsc(false)}
          canEndStory={!view.death && !view.ended}
          onEndStory={
            busy
              ? undefined
              : () => {
                  setAtEsc(false);
                  setAtEndStory(true);
                }
          }
          onRepairVariables={
            busy || pendingTurn
              ? undefined
              : () => {
                  setAtEsc(false);
                  setAtRepair(true);
                }
          }
          onSettings={() =>
            navigate(`/settings?tab=context&save=${encodeURIComponent(saveId)}`, {
              state: { from: `/play/${encodeURIComponent(saveId)}` },
            })
          }
          onFeedback={() =>
            navigate(`/settings?tab=feedback&save=${encodeURIComponent(saveId)}`, {
              state: { from: `/play/${encodeURIComponent(saveId)}` },
            })
          }
          onQuit={busy ? undefined : () => navigate("/menu")}
        />
      )}

      {atEndStory && !view.death && !view.ended && (
        <StoryDetail overlay onClose={() => setAtEndStory(false)}>
          <EndStoryModal
            onEnd={(how, epitaph) =>
              act({ type: "endStory", how, ...(epitaph ? { epitaph } : {}) }, "chronicle", true)
            }
            onClose={() => setAtEndStory(false)}
          />
        </StoryDetail>
      )}

      {atRepair && (
        <StoryDetail overlay onClose={() => setAtRepair(false)}>
          <VariableRepairModal
            saveId={saveId}
            view={view}
            onApplied={async (noteText) => {
              suppressDiffRef.current = true;
              await refresh();
              notifyInfo("manual-patch", noteText);
            }}
            onClose={() => setAtRepair(false)}
          />
        </StoryDetail>
      )}

      {shop && (
        <StoryDetail key={shop.id} overlay onClose={() => setAtShop(null)}>
          <Shop
            view={view}
            shop={shop}
            onBuy={
              locked
                ? undefined
                : (id, forNpc) =>
                    act(
                      {
                        type: "buyItem",
                        shop: shop.id,
                        id,
                        ...(forNpc ? { forNpc } : {}),
                      },
                      "shop",
                      true,
                    )
            }
            onSell={
              locked
                ? undefined
                : (id) => act({ type: "sellItem", shop: shop.id, id }, "shop", true)
            }
            onGunsmith={
              locked || view.combat.active
                ? undefined
                : (action) => act({ ...action, type: "gunsmith", shop: shop.id }, "shop", true)
            }
            gunsmithDisabledReason={
              view.death || view.ended
                ? "这份存档已结束，无法进行枪匠改装"
                : view.combat.active
                  ? "战斗中无法进行枪匠工坊改装"
                  : busy
                    ? "正在处理行动，请稍候"
                    : undefined
            }
            onClose={() => setAtShop(null)}
          />
        </StoryDetail>
      )}
      {atDoc && doc && (
        <StoryDetail overlay onClose={closeClinic}>
          <Ripperdoc
            view={view}
            doc={doc}
            initialCategory={docFocus?.category}
            initialInstalledId={docFocus?.installedId}
            initialNodeId={docFocus?.nodeId}
            initialMountId={docFocus?.mountId}
            onBuy={
              locked
                ? undefined
                : async (id, credit, options) => {
                    await act(
                      {
                        type: "buyCyberware",
                        id,
                        credit,
                        doc: doc.id,
                        ...(options?.armSide ? { armSide: options.armSide } : {}),
                        ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
                        ...(options?.replace ? { replace: options.replace } : {}),
                        ...(options?.disposition ? { disposition: options.disposition } : {}),
                        ...(options?.forNpc ? { forNpc: options.forNpc } : {}),
                      },
                      "ripperdoc",
                      true,
                    );
                  }
            }
            onRigInstall={
              locked
                ? undefined
                : async (action) => {
                    await act(action, "ripperdoc", true);
                  }
            }
            onRigRemove={
              locked
                ? undefined
                : async (action) => {
                    await act(action, "ripperdoc", true);
                  }
            }
            onRigConfig={
              locked
                ? undefined
                : async (action) => {
                    await act(action, "ripperdoc", true);
                  }
            }
            onRepay={
              locked
                ? undefined
                : async () => {
                    await act({ type: "repayRipperdoc", doc: doc.id }, "ripperdoc", true);
                  }
            }
            onRepair={
              locked
                ? undefined
                : async (id, instanceId, part) => {
                    await act(
                      {
                        type: "repairCyberware",
                        id,
                        doc: doc.id,
                        ...(instanceId ? { instanceId } : {}),
                        ...(part ? { part } : {}),
                      },
                      "ripperdoc",
                      true,
                    );
                  }
            }
            onRemoveCompanion={
              locked
                ? undefined
                : async (forNpc, id, nodeId, disposition) => {
                    await act(
                      {
                        type: "removeCyberware",
                        doc: doc.id,
                        forNpc,
                        id,
                        nodeId,
                        disposition,
                      },
                      "ripperdoc",
                      true,
                    );
                  }
            }
            onClose={closeClinic}
          />
        </StoryDetail>
      )}
      {atAutofixer && view.travel.autofixer && (
        <StoryDetail overlay onClose={() => setAtAutofixer(false)}>
          <AutofixerModal
            view={view}
            terminal={view.travel.autofixer}
            onBuy={
              locked
                ? undefined
                : async (model) => {
                    await act({ type: "buyVehicle", model }, "autofixer", true);
                  }
            }
            onClose={() => setAtAutofixer(false)}
          />
        </StoryDetail>
      )}
      {buyingHome &&
        (() => {
          const home = view.safehouse.forSale.find((h) => h.id === buyingHome);
          return (
            home && (
              <Dialog
                title={`买下${home.name}`}
                tone="info"
                onClose={() => setBuyingHome(null)}
                actions={
                  <>
                    <Button
                      primary
                      disabled={busy}
                      onClick={() => {
                        setBuyingHome(null);
                        void act({ type: "buyHome", id: home.id }, "home");
                      }}
                    >
                      一次付清
                    </Button>
                    <Button onClick={() => setBuyingHome(null)}>再想想</Button>
                  </>
                }
              >
                <p>{home.note}</p>
                <p>
                  要 {home.price.toLocaleString("en-US")} 欧元，身上有{" "}
                  {view.money.eddies.toLocaleString("en-US")} 欧元，付完剩{" "}
                  {(view.money.eddies - home.price).toLocaleString("en-US")}
                  。不收房租，买下后是个能休息落脚的安全屋，躲在里面热度降得快。
                </p>
              </Dialog>
            )
          );
        })()}
      {person &&
        (() => {
          // 正文里点了人名（第 3 条）：弹这个人的档案；扫描照档案里的按钮，回合进行中不让点
          const npc = view.npcs.find((n) => n.id === person);
          const hasContact = Boolean(npc && view.phone.contacts.some((c) => c.from === npc.id));
          return (
            npc && (
              <PersonModal
                npc={npc}
                fixer={view.jobs.fixers.find((f) => f.id === npc.id)}
                foe={view.combat.active?.foes.find(
                  (f) => f.npc === npc.id || f.id === npc.id || f.name === npc.name,
                )}
                hasContact={hasContact}
                onOpenChat={hasContact ? () => openPhoneChatWith(npc.id) : undefined}
                {...personActions}
                onClose={() => setPerson(null)}
              />
            )
          );
        })()}
      {settled[0] && <SettlementCard job={settled[0]} onClose={closeSettlement} />}
      {!settled[0] && rivalsDone[0] && (
        <NemesisSettlementCard nemesis={rivalsDone[0]} onClose={closeRival} />
      )}
    </>
  );
}
/** 正文点人名打开的人物档案弹层：沿用夜之城档案 Panel 与全宽双栏排布，不再套用警告弹窗的惊叹号窄框 */
function PersonModal({
  npc,
  fixer,
  foe,
  hasContact,
  onOpenChat,
  onScan,
  onCompanion,
  onSetRelation,
  onDraftAction,
  onClose,
}: {
  readonly npc: View["npcs"][number];
  readonly fixer?: View["jobs"]["fixers"][number] | undefined;
  readonly foe?: NonNullable<View["combat"]["active"]>["foes"][number] | undefined;
  readonly hasContact?: boolean | undefined;
  readonly onOpenChat?: (() => void) | undefined;
  readonly onScan?: ((id: string) => void) | undefined;
  readonly onCompanion?: ((id: string, following: boolean) => void) | undefined;
  readonly onSetRelation?: ((id: string, text: string) => void | Promise<void>) | undefined;
  readonly onDraftAction?: ((text: string) => void) | undefined;
  readonly onClose: () => void;
}) {
  useLayer(onClose);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 点击半透明遮罩关闭弹窗，键盘 Esc 由 useLayer 负责
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc 已由 useLayer 注册
    <div
      className={styles.journalBackdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-label={npc.name} className={styles.dossierDialog}>
        <Panel as="div" title="人物档案" line="var(--cp-cyan)" frame>
          <Profile
            npc={npc}
            fixer={fixer}
            foe={foe}
            onScan={onScan}
            onCompanion={onCompanion}
            onSetRelation={onSetRelation}
            onDraftAction={onDraftAction}
          />
          <div className={styles.journalActions}>
            {hasContact && onOpenChat && (
              <Button primary onClick={onOpenChat}>
                发消息
              </Button>
            )}
            <Button onClick={onClose}>关闭</Button>
          </div>
        </Panel>
      </div>
    </div>
  );
}
