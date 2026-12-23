import { useInfiniteQuery } from "@tanstack/react-query";
import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import { api } from "../../api/client";
import type { View } from "./view";

/** 旧楼按需读取，不参与当前回合的可写状态，也不把晚到的页面拼进另一个版本。 */
export function useStoryHistory(saveId: string, view: View, box: RefObject<HTMLDivElement | null>) {
  const first = view.turns[0]?.seq ?? 0;
  const { version } = view;
  const history = useInfiniteQuery({
    queryKey: ["story-history", saveId, version, first],
    initialPageParam: first,
    enabled: false,
    retry: false,
    gcTime: 0,
    queryFn: ({ pageParam }) => api.history(saveId, version, pageParam),
    getNextPageParam: (last) => (last.earlier > 0 ? last.turns[0]?.seq : undefined),
  });
  const turns = useMemo(
    () =>
      history.data
        ? [...history.data.pages]
            .reverse()
            .flatMap((page) => page.turns)
            .concat(view.turns)
        : view.turns,
    [history.data, view.turns],
  );
  const anchor = useRef<{ node: HTMLElement; offset: number } | null>(null);
  const load = () => {
    const el = box.current;
    if (!el || history.isFetching) return;
    const node = el.querySelector<HTMLElement>("article[data-seq]");
    if (node) anchor.current = { node, offset: node.getBoundingClientRect().top + el.scrollTop };
    if (history.data) void history.fetchNextPage({ cancelRefetch: false });
    else void history.refetch({ cancelRefetch: false });
  };
  const pages = history.data?.pages.length ?? 0;
  useLayoutEffect(() => {
    const el = box.current;
    const prev = anchor.current;
    anchor.current = null;
    if (!pages || !el || !prev || !el.contains(prev.node)) return;
    el.scrollTop += prev.node.getBoundingClientRect().top + el.scrollTop - prev.offset;
  }, [pages, box]);
  return {
    turns,
    earlier: view.totalTurns - turns.length,
    load,
    loading: history.isFetching,
    error: history.error,
  };
}
