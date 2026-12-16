import { useMemo, useRef, useState } from "react";
import { ActionButton } from "../../ui/ActionButton";
import { Asset } from "../../ui/Asset";
import { Avatar } from "./Phone";
import styles from "./relation-graph.module.css";
import type { PersonDirectoryItem, View } from "./view";

type GraphFilter = "all" | "close" | "tied";

interface NodeLayout {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly ring: 0 | 1 | 2;
  readonly person?: PersonDirectoryItem | undefined;
}

interface TieEdge {
  readonly key: string;
  readonly a: string;
  readonly b: string;
  readonly aToB?: string | undefined;
  readonly bToA?: string | undefined;
}

const CENTER_X = 360;
const CENTER_Y = 230;

function shortInitial(name: string): string {
  const clean = name.trim();
  return [...clean].slice(0, 2).join("") || "?";
}

function isClosePerson(p: PersonDirectoryItem): boolean {
  return (
    p.isPresent ||
    p.npc.following ||
    p.hasContact ||
    Boolean(p.npc.relation) ||
    p.npc.ledger.some((e) => e.settled === null)
  );
}

/**
 * 全息人物关系图谱：
 * - 玩家锚点居中，NPC 按在场/亲密程度与关系连线确定性分环排布；
 * - 仅展示玩家已有证据获知的双向 ties，绝不泄底幕后未揭露关系；
 * - 支持滚轮/按钮缩放、拖拽平移、悬停邻接高亮与一键跳转完整档案/私信/地图。
 */
export function RelationGraph({
  view,
  people,
  selectedKey,
  onSelectKey,
  onInspectRoster,
  onOpenChat,
  onLocatePlace,
}: {
  readonly view: View;
  readonly people: readonly PersonDirectoryItem[];
  readonly selectedKey: string | null;
  readonly onSelectKey: (key: string) => void;
  readonly onInspectRoster: (key: string) => void;
  readonly onOpenChat?: ((contactId: string) => void) | undefined;
  readonly onLocatePlace?: ((placeId: string) => void) | undefined;
}) {
  const [filter, setFilter] = useState<GraphFilter>("all");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const tieEdgesAll = useMemo(() => {
    const byPair = new Map<string, TieEdge>();
    const knownIds = new Set(people.map((p) => p.npc.id));
    for (const p of people) {
      for (const tie of p.npc.ties) {
        if (!knownIds.has(tie.id) || tie.id === p.npc.id) continue;
        const [a, b] = p.npc.id < tie.id ? [p.npc.id, tie.id] : [tie.id, p.npc.id];
        const key = `${a}|${b}`;
        const prev = byPair.get(key) ?? { key, a, b };
        if (p.npc.id === a) {
          byPair.set(key, { ...prev, aToB: tie.text });
        } else {
          byPair.set(key, { ...prev, bToA: tie.text });
        }
      }
    }
    return [...byPair.values()];
  }, [people]);

  const tiedIds = useMemo(() => {
    const set = new Set<string>();
    for (const e of tieEdgesAll) {
      set.add(e.a);
      set.add(e.b);
    }
    return set;
  }, [tieEdgesAll]);

  const visiblePeople = useMemo(() => {
    if (filter === "close") return people.filter((p) => isClosePerson(p));
    if (filter === "tied") return people.filter((p) => tiedIds.has(p.npc.id));
    return people;
  }, [filter, people, tiedIds]);

  const { nodes, byId, edges } = useMemo(() => {
    const inner: PersonDirectoryItem[] = [];
    const outer: PersonDirectoryItem[] = [];
    for (const p of visiblePeople) {
      if (isClosePerson(p) && inner.length < 9) inner.push(p);
      else outer.push(p);
    }
    // 若内环为空但外环有人，匀前几个到内环让画面紧凑
    if (inner.length === 0 && outer.length > 0) {
      inner.push(...outer.splice(0, Math.min(8, outer.length)));
    }

    const innerRadius = inner.length <= 4 ? 128 : 146;
    const outerRadius = outer.length <= 10 ? 228 : 254;

    const list: NodeLayout[] = [{ id: "player", x: CENTER_X, y: CENTER_Y, ring: 0 }];
    const placeRing = (ringItems: readonly PersonDirectoryItem[], radius: number, ring: 1 | 2) => {
      const n = ringItems.length;
      if (n === 0) return;
      const offset = ring === 1 ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / Math.max(n, 6);
      for (let i = 0; i < n; i += 1) {
        const p = ringItems[i];
        if (!p) continue;
        const angle = offset + (2 * Math.PI * i) / n;
        list.push({
          id: p.npc.id,
          x: CENTER_X + Math.cos(angle) * radius,
          y: CENTER_Y + Math.sin(angle) * radius,
          ring,
          person: p,
        });
      }
    };
    placeRing(inner, innerRadius, 1);
    placeRing(outer, outerRadius, 2);

    const map = new Map(list.map((n) => [n.id, n]));
    const visibleEdges = tieEdgesAll.filter((e) => map.has(e.a) && map.has(e.b));
    return { nodes: list, byId: map, edges: visibleEdges };
  }, [tieEdgesAll, visiblePeople]);

  const activePerson =
    visiblePeople.find((p) => p.key === selectedKey) ?? visiblePeople[0] ?? people[0] ?? null;
  const focusId = hoveredId ?? activePerson?.npc.id ?? null;

  const connectedSet = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    if (focusId === "player") {
      for (const n of nodes) set.add(n.id);
      return set;
    }
    set.add("player");
    for (const e of edges) {
      if (e.a === focusId) set.add(e.b);
      if (e.b === focusId) set.add(e.a);
    }
    return set;
  }, [edges, focusId, nodes]);

  const playerName = view.character.name ?? "你";

  const selectedTies = useMemo(() => {
    if (!activePerson) return [];
    const id = activePerson.npc.id;
    return tieEdgesAll
      .filter((e) => e.a === id || e.b === id)
      .map((e) => {
        const otherId = e.a === id ? e.b : e.a;
        const other = people.find((p) => p.npc.id === otherId);
        const outgoing = e.a === id ? e.aToB : e.bToA;
        const incoming = e.a === id ? e.bToA : e.aToB;
        return {
          key: e.key,
          otherId,
          otherName: other?.name ?? otherId,
          otherAlive: other?.alive ?? true,
          outgoing,
          incoming,
        };
      });
  }, [activePerson, people, tieEdgesAll]);

  const resetCamera = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <span className={styles.kicker}>{"HOLOGRAM // RELATION NET"}</span>
          <button
            type="button"
            className={styles.chip}
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            全部 ({people.length})
          </button>
          <button
            type="button"
            className={styles.chip}
            aria-pressed={filter === "close"}
            onClick={() => setFilter("close")}
          >
            在场与紧邻 ({people.filter(isClosePerson).length})
          </button>
          {tiedIds.size > 0 && (
            <button
              type="button"
              className={styles.chip}
              aria-pressed={filter === "tied"}
              onClick={() => setFilter("tied")}
            >
              含人物连线 ({tiedIds.size})
            </button>
          )}
        </div>
        <div className={styles.toolbarRight}>
          <button
            type="button"
            className={styles.zoomBtn}
            aria-label="缩小图谱"
            onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
          >
            −
          </button>
          <button
            type="button"
            className={styles.zoomBtn}
            aria-label="重置视角"
            onClick={resetCamera}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className={styles.zoomBtn}
            aria-label="放大图谱"
            onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
          >
            +
          </button>
        </div>
      </div>

      <div className={styles.workspace}>
        <div
          className={styles.stage}
          data-dragging={dragging || undefined}
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.1 : -0.1;
            setZoom((z) => Math.max(0.65, Math.min(1.8, Number((z + delta).toFixed(2)))));
          }}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("[data-node]")) return;
            setDragging(true);
            dragOriginRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const origin = dragOriginRef.current;
            if (!origin) return;
            setPan({
              x: origin.px + (e.clientX - origin.x),
              y: origin.py + (e.clientY - origin.y),
            });
          }}
          onPointerUp={() => {
            setDragging(false);
            dragOriginRef.current = null;
          }}
          onPointerCancel={() => {
            setDragging(false);
            dragOriginRef.current = null;
          }}
        >
          <svg
            className={styles.svg}
            viewBox="0 0 720 460"
            role="img"
            aria-label="夜之城人物全息关系图谱"
          >
            <g
              transform={`translate(${CENTER_X + pan.x} ${CENTER_Y + pan.y}) scale(${zoom}) translate(${-CENTER_X} ${-CENTER_Y})`}
            >
              <circle cx={CENTER_X} cy={CENTER_Y} r={146} className={styles.ringGuide} />
              <circle cx={CENTER_X} cy={CENTER_Y} r={240} className={styles.ringGuide} />

              {/* 玩家与各已知人物连线 */}
              {nodes
                .filter((n) => n.id !== "player" && n.person)
                .map((n) => {
                  const p = n.person as PersonDirectoryItem;
                  const tone = !p.alive
                    ? "dead"
                    : p.isPresent || p.npc.following
                      ? "present"
                      : p.npc.ledger.some((e) => e.settled === null)
                        ? "ledger"
                        : undefined;
                  const isHot = focusId === n.id;
                  const isDim = connectedSet !== null && !isHot && focusId !== "player";
                  return (
                    <line
                      key={`pl:${n.id}`}
                      x1={CENTER_X}
                      y1={CENTER_Y}
                      x2={n.x}
                      y2={n.y}
                      data-tone={tone}
                      className={`${styles.edgePlayer} ${isHot ? styles.edgeHot : isDim ? styles.edgeDim : ""}`}
                    />
                  );
                })}

              {/* 玩家已知的人物间关系连线 */}
              {edges.map((e) => {
                const na = byId.get(e.a);
                const nb = byId.get(e.b);
                if (!na || !nb) return null;
                const mx = (na.x + nb.x) / 2;
                const my = (na.y + nb.y) / 2;
                const dx = mx - CENTER_X;
                const dy = my - CENTER_Y;
                const cx = mx + dx * 0.14;
                const cy = my + dy * 0.14;
                const isHot = focusId === e.a || focusId === e.b;
                const isDim = connectedSet !== null && !isHot;
                return (
                  <path
                    key={e.key}
                    d={`M ${na.x} ${na.y} Q ${cx} ${cy} ${nb.x} ${nb.y}`}
                    className={`${styles.edgeTie} ${isHot ? styles.edgeHot : isDim ? styles.edgeDim : ""}`}
                  />
                );
              })}

              {/* 节点层 */}
              {nodes.map((n) => {
                const isPlayer = n.id === "player";
                const p = n.person;
                const selected = !isPlayer && activePerson?.npc.id === n.id;
                const dim = connectedSet !== null && !connectedSet.has(n.id);
                const r = isPlayer ? 24 : p?.isPresent ? 19 : 16;
                const label = isPlayer ? playerName : (p?.name ?? n.id);
                const sub = isPlayer
                  ? "当前主角"
                  : !p?.alive
                    ? "已故"
                    : p?.npc.following
                      ? "同行"
                      : p?.isPresent
                        ? "在场"
                        : (p?.npc.faction ?? (p?.met ? "已见" : "听闻"));
                return (
                  // biome-ignore lint/a11y/useSemanticElements: SVG 图谱节点组无法替换为 HTML button
                  <g
                    key={n.id}
                    data-node={n.id}
                    role="button"
                    tabIndex={0}
                    aria-label={isPlayer ? `主角 ${label}` : `查看 ${label} 的关系详情`}
                    transform={`translate(${n.x} ${n.y})`}
                    className={`${styles.nodeGroup} ${dim ? styles.nodeDim : ""}`}
                    onMouseEnter={() => setHoveredId(n.id)}
                    onMouseLeave={() => setHoveredId((prev) => (prev === n.id ? null : prev))}
                    onClick={() => {
                      if (p) onSelectKey(p.key);
                      else setHoveredId("player");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        if (p) onSelectKey(p.key);
                        else setHoveredId("player");
                      }
                    }}
                  >
                    {p?.isPresent && p.alive && <circle r={r + 5} className={styles.nodePulse} />}
                    <circle
                      r={r}
                      className={styles.nodeCore}
                      data-kind={isPlayer ? "player" : "npc"}
                      data-present={p?.isPresent && p.alive ? "" : undefined}
                      data-dead={p && !p.alive ? "" : undefined}
                      data-selected={selected || undefined}
                    />
                    <text className={styles.nodeInitial}>{shortInitial(label)}</text>
                    <text y={r + 14} className={styles.nodeLabel}>
                      {label}
                    </text>
                    {sub && (
                      <text y={r + 25} className={styles.nodeSub}>
                        {sub}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>

          <div className={styles.legend} aria-hidden="true">
            <span className={styles.legendDot}>
              <i style={{ background: "var(--cp-yellow)" }} /> 主角
            </span>
            <span className={styles.legendDot}>
              <i style={{ background: "var(--cp-success)" }} /> 在场/同行
            </span>
            <span className={styles.legendDot}>
              <i style={{ background: "#b45cff" }} /> 已知人物连线 ({edges.length})
            </span>
            <span className={styles.legendDot}>
              <i style={{ background: "var(--cp-danger)" }} /> 已故
            </span>
          </div>
        </div>

        <aside className={styles.inspector} aria-label="选中人物关系详情">
          {activePerson ? (
            <>
              <div className={styles.inspectorHead}>
                <Avatar
                  npc={activePerson.npc.id}
                  name={activePerson.name}
                  pronoun={activePerson.npc.pronoun}
                  dead={!activePerson.alive}
                  present={activePerson.isPresent}
                  scan
                />
                <div className={styles.inspectorTitle}>
                  <strong className={styles.inspectorName}>{activePerson.name}</strong>
                  <span className={styles.inspectorMeta}>
                    {[activePerson.npc.role, activePerson.npc.faction]
                      .filter(Boolean)
                      .join(" · ") || "夜之城人物"}
                  </span>
                </div>
              </div>

              <div>
                <h4 className={styles.sectionTitle}>{"LINK // 与你的关系"}</h4>
                <p className={styles.summaryText}>
                  {activePerson.npc.relation ?? activePerson.highlight ?? activePerson.utilityLine}
                </p>
              </div>

              {selectedTies.length > 0 && (
                <div>
                  <h4 className={styles.sectionTitle}>
                    {`TIES // 已揭露人物连线 (${selectedTies.length})`}
                  </h4>
                  <ul className={styles.tieList}>
                    {selectedTies.map((t) => (
                      <li key={t.key} className={styles.tieItem}>
                        <div className={styles.tieItemHead}>
                          <button
                            type="button"
                            className={styles.tieJump}
                            onClick={() => {
                              const match = people.find((p) => p.npc.id === t.otherId);
                              if (match) onSelectKey(match.key);
                            }}
                          >
                            ↔ {t.otherName}
                            {!t.otherAlive ? "（已故）" : ""}
                          </button>
                        </div>
                        {t.outgoing && (
                          <div>
                            {activePerson.name} → {t.otherName}：{t.outgoing}
                          </div>
                        )}
                        {t.incoming && (
                          <div>
                            {t.otherName} → {activePerson.name}：{t.incoming}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {activePerson.npc.ledger.filter((l) => l.settled === null).length > 0 && (
                <div>
                  <h4 className={styles.sectionTitle}>{"LEDGER // 未结人情与恩怨"}</h4>
                  <ul className={styles.tieList}>
                    {activePerson.npc.ledger
                      .filter((l) => l.settled === null)
                      .slice(0, 3)
                      .map((entry) => (
                        <li
                          key={`${entry.kind}|${entry.at}|${entry.text}`}
                          className={styles.ledgerItem}
                        >
                          <b>[{entry.label}]</b> {entry.text}
                        </li>
                      ))}
                  </ul>
                </div>
              )}

              <div className={styles.actions}>
                <ActionButton onClick={() => onInspectRoster(activePerson.key)}>
                  完整档案
                </ActionButton>
                {activePerson.hasContact && onOpenChat && (
                  <ActionButton onClick={() => onOpenChat(activePerson.key)}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.28rem" }}>
                      <Asset id="interaction.talk" tint="currentColor" height={11} />
                      <span>发消息</span>
                    </span>
                  </ActionButton>
                )}
                {activePerson.locatePlaceId && onLocatePlace && (
                  <ActionButton onClick={() => onLocatePlace(activePerson.locatePlaceId as string)}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.28rem" }}>
                      <Asset id="map.pinDest" tint="currentColor" height={11} />
                      <span>定位</span>
                    </span>
                  </ActionButton>
                )}
              </div>
            </>
          ) : (
            <p className={styles.summaryText}>点击图谱中的人物节点查看已知连线与人情往来。</p>
          )}
        </aside>
      </div>
    </div>
  );
}
