import type { cyberwareRules } from "@cp/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, newRequestId } from "../../api/client";
import type { BioTabId as BioTab } from "./Corners";
import type { InventoryFilter, InventoryViewKey } from "./InventoryPage";
import type { Expand } from "./peek";
import { useStory } from "./store";
import type { StorySession } from "./useStorySession";
import type { MapAreaTarget, MapFocus, Speaker } from "./view";

export type UnreadTab = "messages" | "people" | "news" | "factions" | "shards";

const narrowScreen = window.matchMedia("(width < 960px)");
function subscribe(listener: () => void) {
  narrowScreen.addEventListener("change", listener);
  return () => narrowScreen.removeEventListener("change", listener);
}

export function useStoryPanels({
  view,
  saveId,
  version,
  busy,
  refresh,
  warn,
  story,
  act,
  saveContext,
  saveContextRef,
}: StorySession) {
  const narrow = useSyncExternalStore(subscribe, () => narrowScreen.matches);
  // 装备块当前查看的位置（随身 / 某个自有住处或车辆 / 别处留置）；收起后复位回随身，避免悬停误弹
  const [inventoryView, setInventoryView] = useState<InventoryViewKey>("carried");
  const [inventoryFocus, setInventoryFocus] = useState<{
    readonly filter?: InventoryFilter;
    readonly itemId?: string;
    readonly nonce: number;
  } | null>(null);
  const [bioTab, setBioTab] = useState<BioTab>("character");
  const openBioTab = useCallback((tab: BioTab) => {
    setPerson(null);
    setAtMap(false);
    setBioTab(tab);
    setExpand("bio");
  }, []);
  const openDeckTab = useCallback(() => openBioTab("deck"), [openBioTab]);
  // 视野里就地展开：四角的块、在场的人，同一时间只展开一处；
  // 点击卡片或按 P/J/T/O 展开完整内容
  const [expand, setExpand] = useState<Expand | null>(null);
  const peek = useMemo(() => ({ expand, setExpand }), [expand]);

  useEffect(() => {
    if (expand !== "weapon") {
      if (inventoryView !== "carried") setInventoryView("carried");
      if (inventoryFocus !== null) setInventoryFocus(null);
    }
  }, [expand, inventoryView, inventoryFocus]);
  // 钉住的未读块停在哪个页签；收起后再钉住还是那个
  const [unreadTab, setUnreadTab] = useState<UnreadTab>("messages");
  // 从「人物」页或正文档案跳到手机「消息」页时自动选中的联系人 key
  const [focusPhoneContact, setFocusPhoneContact] = useState<string | null>(null);
  const consumeFocusPhoneContact = useCallback(() => setFocusPhoneContact(null), []);
  const openPhoneChatWith = useCallback((contactId: string) => {
    setPerson(null);
    setAtMap(false);
    setFocusPhoneContact(contactId);
    setUnreadTab("messages");
    setExpand("unread");
  }, []);
  // 地图浮层（M）；mapFocus 是正文里点了地名/区域或追踪定位时打开地图先聚焦的目标，按 M 打开时不选
  const [atMap, setAtMap] = useState(false);
  const [mapFocus, setMapFocus] = useState<MapFocus | undefined>(undefined);
  const closeMap = useCallback(() => setAtMap(false), []);
  const closePinned = useCallback(() => setExpand(null), []);
  // 正文里点了人名：弹出这个人的档案
  const [person, setPerson] = useState<string | null>(null);
  // 商店、义体医生、好车中间人终端叠在界面上面
  const [atDoc, setAtDoc] = useState(false);
  const [docFocus, setDocFocus] = useState<
    | {
        readonly category?: cyberwareRules.CyberwareCategoryId | "installed" | "parts" | undefined;
        readonly installedId?: string | undefined;
        readonly nodeId?: string | undefined;
        readonly mountId?: string | undefined;
      }
    | undefined
  >(undefined);
  const [atShop, setAtShop] = useState<string | null>(null);
  const [atAutofixer, setAtAutofixer] = useState(false);
  // 准备买下的公寓 id：先弹确认框
  const [buyingHome, setBuyingHome] = useState<string | null>(null);
  // 点按 Tab 或点击扫描按钮切换义眼扫描模式（开启时自动全扫在场目标）；H 沉浸模式；Esc 菜单
  const [scan, setScan] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [atEsc, setAtEsc] = useState(false);
  const [atEndStory, setAtEndStory] = useState(false);
  const [atRepair, setAtRepair] = useState(false);
  // 展开右下角装备块；再次按 O 或点击时若已在随身视图就收起，否则切回随身。
  const showGear = useCallback(
    (target: InventoryViewKey = "carried") => {
      setAtMap(false);
      setInventoryView(target);
      setExpand((cur) => (cur === "weapon" && inventoryView === target ? null : "weapon"));
    },
    [inventoryView],
  );
  // 从生物检测的个人神经芯片槽直接跳到随身物品栏的芯片/超梦分类并定位对应芯片
  const openNeuralInventory = useCallback((itemId?: string) => {
    setAtMap(false);
    setInventoryView("carried");
    setInventoryFocus((prev) => ({
      filter: "neural",
      ...(itemId ? { itemId } : {}),
      nonce: (prev?.nonce ?? 0) + 1,
    }));
    setExpand("weapon");
  }, []);
  const openMap = useCallback(() => {
    setExpand(null);
    setMapFocus(undefined);
    setAtMap(true);
  }, []);
  const focusPlace = useCallback((placeId: string) => {
    setExpand(null);
    setMapFocus((prev) => ({ kind: "place", id: placeId, nonce: (prev?.nonce ?? 0) + 1 }));
    setAtMap(true);
  }, []);
  const focusArea = useCallback((area: MapAreaTarget) => {
    setExpand(null);
    setMapFocus((prev) => ({ kind: "area", area, nonce: (prev?.nonce ?? 0) + 1 }));
    setAtMap(true);
  }, []);
  // 正文里点了名字（第 3 条）：地点打开地图并放大选中，出普通路线卡；城区/街区打开地图并放大到对应区域；人物弹档案
  const onMark = useCallback(
    (mark: Speaker) => {
      if (mark.place !== undefined) {
        focusPlace(mark.place);
      } else if (mark.area !== undefined) {
        focusArea(mark.area);
      } else if (mark.npc !== undefined) {
        setPerson(mark.npc);
      }
    },
    [focusPlace, focusArea],
  );
  // 展开/收起一个块（P 生物监测、J 追踪、T 未读）；按键时同一块已经展开就收起
  const pinBlock = useCallback((id: string) => {
    setAtMap(false);
    setExpand((cur) => (cur === id ? null : id));
  }, []);

  useEffect(() => {
    if (!narrow && expand === "scene") closePinned();
  }, [narrow, expand, closePinned]);
  const eyeParts = useMemo(
    () => view?.cyberware.filter((c) => c.slot === "eyes") ?? [],
    [view?.cyberware],
  );
  const intactEye = useMemo(() => {
    const rigItems = view?.bodyRig?.rig ? Object.values(view.bodyRig.rig.items) : null;
    return eyeParts.find((c) => {
      if (c.broken) return false;
      if (!rigItems) return true;
      const instances = rigItems.filter((item) => item.modelId === c.id);
      return instances.some(
        (item) => view?.bodyRig?.telemetry.availability[item.instanceId]?.usable,
      );
    });
  }, [eyeParts, view?.bodyRig]);
  const checkOptics = useCallback(() => {
    if (intactEye) return true;
    const hasOffline = eyeParts.some((c) => !c.broken);
    warn(
      "scan",
      hasOffline
        ? "义眼或上级部位已损坏，修复后才能扫描"
        : eyeParts.some((c) => c.broken)
          ? "义眼打坏了，扫描不了；先去义体医生处修好"
          : "没装义眼，扫描不了；去义体医生那里装一副",
    );
    return false;
  }, [intactEye, eyeParts, warn]);
  // 逐个扫描在场未扫目标：串联每次返回的最新 version，避免并发/旧版本 409
  const scanBusyRef = useRef(false);
  const scanAllPresent = useCallback(async () => {
    if (!view || busy || view.death || view.ended || scanBusyRef.current) return;
    if (!checkOptics()) return;
    const targets = view.npcs.filter((n) => n.here && n.alive && !n.body?.scan);
    if (targets.length === 0) return;
    scanBusyRef.current = true;
    let nextVersion = version;
    try {
      for (const npc of targets) {
        if (saveContextRef.current !== saveContext) return;
        const res = await api.action(saveId, {
          requestId: newRequestId(),
          baseVersion: nextVersion,
          action: { type: "scanNpc", id: npc.id },
        });
        nextVersion = res.version;
      }
    } catch (error) {
      warn("scan", error);
    } finally {
      scanBusyRef.current = false;
    }
    await refresh();
  }, [view, busy, version, saveId, refresh, warn, checkOptics, saveContextRef, saveContext]);
  function toggleScan() {
    if (!scan && view && !busy && !view.death && !view.ended) {
      if (!checkOptics()) return;
      void scanAllPresent();
    }
    if (narrow && !scan) setExpand("scene");
    setScan(!scan);
  }
  const locked = busy || !view || !!view.death || !!view.ended;
  const draftAction = locked
    ? undefined
    : (text: string) => {
        const { draft } = useStory.getState();
        story.setDraft({ text: `${draft.text}${draft.text ? "\n" : ""}${text}` });
        closePinned();
        setScan(false);
        setPerson(null);
      };
  const personActions = {
    onScan:
      locked || !intactEye ? undefined : (id: string) => void act({ type: "scanNpc", id }, "scan"),
    onCompanion: locked
      ? undefined
      : (id: string, following: boolean) =>
          void act({ type: "npcCompanion", id, following }, "companion"),
    onSetRelation: locked
      ? undefined
      : (id: string, text: string) => act({ type: "setNpcRelation", id, text }, "relation", true),
    onDraftAction: draftAction,
  };
  const payRent =
    locked || view?.combat.active
      ? undefined
      : (id: string) => void act({ type: "payRent", id }, "rent");
  const acceptJob = locked ? undefined : (id: string) => void act({ type: "acceptJob", id }, "job");
  function openClinic() {
    closePinned();
    setAtDoc(true);
  }
  function openMessages() {
    setUnreadTab("messages");
    setExpand("unread");
  }
  return {
    narrow,
    locked,
    draftAction,
    personActions,
    payRent,
    acceptJob,
    openClinic,
    openMessages,
    inventoryView,
    setInventoryView,
    inventoryFocus,
    showGear,
    openNeuralInventory,
    bioTab,
    setBioTab,
    openBioTab,
    openDeckTab,
    unreadTab,
    setUnreadTab,
    focusPhoneContact,
    consumeFocusPhoneContact,
    openPhoneChatWith,
    expand,
    peek,
    closePinned,
    pinBlock,
    atMap,
    setAtMap,
    openMap,
    mapFocus,
    closeMap,
    focusPlace,
    onMark,
    person,
    setPerson,
    atDoc,
    setAtDoc,
    docFocus,
    setDocFocus,
    atShop,
    setAtShop,
    atAutofixer,
    setAtAutofixer,
    buyingHome,
    setBuyingHome,
    scan,
    toggleScan,
    scanAllPresent,
    intactEye,
    focusMode,
    setFocusMode,
    atEsc,
    setAtEsc,
    atEndStory,
    setAtEndStory,
    atRepair,
    setAtRepair,
  };
}
export type StoryPanels = ReturnType<typeof useStoryPanels>;
