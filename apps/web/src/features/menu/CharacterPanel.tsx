import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { api, type CharacterEntry } from "../../api/client";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { CellFrame, FrameBox } from "../../ui/FrameBox";
import { Portrait } from "../../ui/Portrait";
import { useCardTilt } from "../../ui/useCardTilt";
import {
  loadLocalCustomNpcs,
  loadLocalNpcOverrides,
  subscribeLocalCustomNpcs,
} from "../characters/creator";
import { EmptyState } from "../status/StatusParts";
import { characterPortraitOf, portraitOf } from "../story/art";
import styles from "./menu.module.css";

export default function CharacterPanel() {
  const navigate = useNavigate();
  const characters = useQuery({ queryKey: ["characters"], queryFn: api.characters });
  const boardData = useQuery({
    queryKey: ["characterBoard"],
    queryFn: api.characterBoard,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const [charFilter, setCharFilter] = useState("");
  const [charTab, setCharTab] = useState<"characters" | "npcs">("characters");
  const [npcFilter, setNpcFilter] = useState("");
  const [localCustomNpcs, setLocalCustomNpcs] = useState(() => loadLocalCustomNpcs());
  const [localNpcOverrides, setLocalNpcOverrides] = useState(() => loadLocalNpcOverrides());

  useEffect(
    () =>
      subscribeLocalCustomNpcs(() => {
        setLocalCustomNpcs(loadLocalCustomNpcs());
        setLocalNpcOverrides(loadLocalNpcOverrides());
      }),
    [],
  );
  const normalizedCharFilter = charFilter.trim().toLowerCase();
  const filteredCharacters = useMemo(() => {
    const list = characters.data ?? [];
    if (!normalizedCharFilter) return list;
    return list.filter((entry) => {
      const hay = [
        entry.card.name,
        entry.card.alias,
        entry.card.origin,
        entry.card.board?.origin?.label,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(normalizedCharFilter);
    });
  }, [characters.data, normalizedCharFilter]);

  const menuNpcItems = useMemo(() => {
    const overrideMap = new Map(localNpcOverrides.map((c) => [c.id, c] as const));
    const customList = localCustomNpcs.map((c) => ({
      id: c.id,
      name: c.name,
      pronoun: c.pronoun,
      portraitId: c.portraitId,
      alias: c.alias,
      role: c.role,
      badge: "自建 NPC",
      isCustom: true,
      hasPortrait: Boolean(portraitOf(c.id, c)),
    }));
    const canonList = (boardData.data?.npcs ?? []).map((n) => {
      const ov = overrideMap.get(n.id);
      const effName = ov?.name ?? n.name;
      const effPronoun = ov?.pronoun ?? n.pronoun;
      const effPortraitId = ov ? ov.portraitId : n.portraitId;
      return {
        id: n.id,
        name: effName,
        pronoun: effPronoun,
        portraitId: effPortraitId,
        alias: ov ? ov.alias : n.alias,
        role: ov?.role ?? n.role,
        badge: ov ? "已改写" : "原作人物",
        isCustom: false,
        hasPortrait: Boolean(
          portraitOf(n.id, { name: effName, pronoun: effPronoun, portraitId: effPortraitId }),
        ),
      };
    });
    canonList.sort((a, b) => Number(b.hasPortrait) - Number(a.hasPortrait));
    return [...customList, ...canonList];
  }, [localCustomNpcs, localNpcOverrides, boardData.data?.npcs]);

  const normalizedNpcFilter = npcFilter.trim().toLowerCase();
  const filteredMenuNpcs = useMemo(() => {
    if (!normalizedNpcFilter) return menuNpcItems;
    return menuNpcItems.filter((item) => {
      const hay = [item.name, item.alias, item.role, item.badge]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(normalizedNpcFilter);
    });
  }, [menuNpcItems, normalizedNpcFilter]);

  if (characters.isError || (charTab === "npcs" && boardData.isError))
    return (
      <p role="alert" className={styles.error}>
        {characters.error?.message ?? boardData.error?.message}
      </p>
    );
  if (characters.isPending) return <p role="status">正在读取角色档案…</p>;
  return (
    <div className={styles.load}>
      <div className={styles.loadToolbar}>
        <div className={styles.saveTools} role="tablist" aria-label="档案分类">
          <Button small pressed={charTab === "characters"} onClick={() => setCharTab("characters")}>
            主角与预设 ({characters.data?.length ?? 0})
          </Button>
          <Button small pressed={charTab === "npcs"} onClick={() => setCharTab("npcs")}>
            夜之城 NPC ({menuNpcItems.length})
          </Button>
        </div>
        <div className={styles.saveTools}>
          {charTab === "npcs" ? (
            <>
              <Button small onClick={() => navigate("/characters?tab=npcs")}>
                管理全部 NPC
              </Button>
              <Button small primary onClick={() => navigate("/characters?newNpc=1")}>
                ＋ 新建 NPC
              </Button>
            </>
          ) : (
            <>
              <Button small onClick={() => navigate("/characters")}>
                管理全部
              </Button>
              <Button small primary onClick={() => navigate("/characters?new=1")}>
                ＋ 新建角色
              </Button>
            </>
          )}
        </div>
      </div>

      {charTab === "characters" ? (
        <>
          {(characters.data?.length ?? 0) > 4 && (
            <div className={styles.loadToolbar}>
              <FrameBox className={styles.loadSearch}>
                <input
                  value={charFilter}
                  onChange={(e) => setCharFilter(e.target.value)}
                  placeholder="筛选角色名、外号或出身…"
                  aria-label="筛选角色"
                />
              </FrameBox>
            </div>
          )}
          {(characters.data?.length ?? 0) === 0 ? (
            <EmptyState
              text="还没有角色档案"
              action={
                <Button primary onClick={() => navigate("/characters?new=1")}>
                  ＋ 新建角色
                </Button>
              }
            />
          ) : filteredCharacters.length === 0 ? (
            <EmptyState
              text={`没有匹配「${charFilter}」的角色档案`}
              action={<Button onClick={() => setCharFilter("")}>清空筛选</Button>}
            />
          ) : (
            <ul className={styles.saveGrid}>
              {filteredCharacters.map((entry) => (
                <li key={entry.id}>
                  <CharPreviewCard
                    entry={entry}
                    onOpen={() => navigate(`/characters?id=${encodeURIComponent(entry.id)}`)}
                    footer={!entry.sample ? <DeleteCharacter entry={entry} /> : undefined}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <div className={styles.loadToolbar}>
            <FrameBox className={styles.loadSearch}>
              <input
                value={npcFilter}
                onChange={(e) => setNpcFilter(e.target.value)}
                placeholder="筛选 NPC 姓名、外号或身份…"
                aria-label="筛选 NPC"
              />
            </FrameBox>
            <span className={styles.note}>点击任意人物直接进入工作台调整资料与义体</span>
          </div>
          {boardData.isPending ? (
            <p className={styles.note} role="status">
              正在读取夜之城人物档案…
            </p>
          ) : filteredMenuNpcs.length === 0 ? (
            <EmptyState
              text={`没有匹配「${npcFilter}」的夜之城人物`}
              action={<Button onClick={() => setNpcFilter("")}>清空筛选</Button>}
            />
          ) : (
            <ul className={styles.saveGrid}>
              {filteredMenuNpcs.map((npc) => (
                <li key={npc.id}>
                  <NpcPreviewCard
                    id={npc.id}
                    name={npc.name}
                    pronoun={npc.pronoun}
                    portraitId={npc.portraitId}
                    alias={npc.alias}
                    role={npc.role}
                    badge={npc.badge}
                    onOpen={() => navigate(`/characters?npc=${encodeURIComponent(npc.id)}`)}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
function CharPreviewCard({
  entry,
  onOpen,
  footer,
}: {
  readonly entry: CharacterEntry;
  readonly onOpen: () => void;
  readonly footer?: ReactNode;
}) {
  const tilt = useCardTilt<HTMLDivElement>({
    maxRotate: 5.5,
    shadowShift: 4.5,
  });

  return (
    <div className={styles.charPreviewCard} {...tilt}>
      <CellFrame />
      <button type="button" className={styles.charPreviewMain} onClick={onOpen}>
        <div className={styles.charPreviewBody}>
          <span className={styles.charPreviewBadge}>{entry.sample ? "官方预设" : "自建角色"}</span>
          <strong className={styles.charPreviewName}>
            {entry.card.name}
            {entry.card.alias ? `「${entry.card.alias}」` : ""}
          </strong>
          <span className={styles.charPreviewMeta}>
            {entry.card.origin || entry.card.board?.origin?.label || "未知出身"}
          </span>
        </div>
        <Portrait
          imageId={entry.card.portrait}
          assetId={characterPortraitOf(entry.card)}
          name={entry.card.name}
          size="lg"
          line="var(--cp-red-dim)"
          tint="var(--cp-surface-deep)"
        />
      </button>
      {footer && <div className={styles.charPreviewFoot}>{footer}</div>}
    </div>
  );
}

function NpcPreviewCard({
  id,
  name,
  pronoun,
  portraitId,
  alias,
  role,
  badge,
  onOpen,
}: {
  readonly id: string;
  readonly name: string;
  readonly pronoun?: string | undefined;
  readonly portraitId?: string | undefined;
  readonly alias?: string | undefined;
  readonly role: string;
  readonly badge: string;
  readonly onOpen: () => void;
}) {
  const tilt = useCardTilt<HTMLDivElement>({
    maxRotate: 5.5,
    shadowShift: 4.5,
  });

  return (
    <div className={styles.charPreviewCard} {...tilt}>
      <CellFrame />
      <button type="button" className={styles.charPreviewMain} onClick={onOpen}>
        <div className={styles.charPreviewBody}>
          <span className={styles.charPreviewBadge}>{badge}</span>
          <strong className={styles.charPreviewName}>
            {name}
            {alias ? `「${alias}」` : ""}
          </strong>
          <span className={styles.charPreviewMeta}>{role}</span>
        </div>
        {/* 自建 NPC 同样查立绘：模块内置的那几个自建 id 有独立发布的写实立绘 */}
        <Portrait
          assetId={portraitOf(id, { name, pronoun, portraitId })}
          name={name}
          size="lg"
          line="var(--cp-red-dim)"
          tint="var(--cp-surface-deep)"
        />
      </button>
    </div>
  );
}

function DeleteCharacter({ entry }: { entry: CharacterEntry }) {
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    setBusy(true);
    try {
      await api.deleteCharacter(entry.id);
      await queryClient.invalidateQueries({ queryKey: ["characters"] });
      setConfirmOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={styles.charDeleteLink}
        disabled={busy}
        onClick={() => {
          setError(null);
          setConfirmOpen(true);
        }}
      >
        删除档案
      </button>
      {confirmOpen && (
        <Dialog
          title={`删除角色「${entry.card.name}」？`}
          tone="danger"
          onClose={() => !busy && setConfirmOpen(false)}
          actions={
            <>
              <Button disabled={busy} onClick={() => setConfirmOpen(false)}>
                取消
              </Button>
              <Button disabled={busy} onClick={() => void run()}>
                {busy ? "删除中……" : "确认删除"}
              </Button>
            </>
          }
        >
          <p>角色卡会从本地角色库永久删除，已使用该角色开局的现有存档不受影响。</p>
          {error && <p className={styles.error}>{error}</p>}
        </Dialog>
      )}
    </>
  );
}
