"use client";

import { usePathname, useRouter, useSearchParams } from "../../src/router/navigation";
import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { fetchJson, useTimelineEvent } from "../../lib/queries";

import { monthLabel } from "../../lib/months";
import { ButtonLink, Button } from "../ui/button";
import { LoadMore } from "../ui/load-more";
import { Select } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { EventDialog } from "./event-dialog";
import { FeedCard } from "./feed-card";
import styles from "./feed.module.css";
import { Masonry } from "./masonry";
import { FEED_SOURCES, type EventDetail, type FeedEvent } from "./types";

const MONTH = /^\d{4}-\d{2}$/;
const MONTH_CHOICES = 60;

/** The last five years of months, newest first, plus the linked month if it is older. */
function recentMonths(linked: string | null): string[] {
  const months: string[] = [];
  const date = new Date();
  for (let n = 0; n < MONTH_CHOICES; n++, date.setMonth(date.getMonth() - 1)) {
    months.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`);
  }
  return linked && MONTH.test(linked) && !months.includes(linked) ? [...months, linked] : months;
}

/**
 * The masonry feed with source filter, `?provider=` / `?month=` scoping and `?event=` deep links.
 * `preview` shows one short page with a link to the full feed (the profile tab, or /timeline).
 */
export function SocialFeed({ profileId, preview, sticky = false, title }: { profileId?: string; preview?: number; sticky?: boolean; title?: string }) {
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [localProvider, setLocalProvider] = useState("all");
  const [localType, setLocalType] = useState("all");
  const provider = preview ? localProvider : search.get("provider") || "all";
  const requestedType = preview ? localType : search.get("event_type");
  const eventType = provider === "instagram" && (requestedType === "post" || requestedType === "story") ? requestedType : "all";
  const month = search.get("month");
  // The full feed keeps its filters in the URL; a preview only filters itself.
  function scope(name: "provider" | "month" | "event_type", value: string | null) {
    if (preview) {
      if (name === "provider") {
        setLocalProvider(value || "all");
        if (value !== "instagram") setLocalType("all");
      }
      if (name === "event_type") setLocalType(value || "all");
      return;
    }
    const next = new URLSearchParams(search);
    if (value && value !== "all") next.set(name, value); else next.delete(name);
    if (name === "provider" && value !== "instagram") next.delete("event_type");
    replaceFilters(next);
  }
  function replaceFilters(next: URLSearchParams) {
    next.delete("event");
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  }
  const [selected, setSelected] = useState<{ event: FeedEvent; origin: HTMLElement | null; playVideo?: boolean } | null>(null);
  const pageSize = preview ?? 24;
  const feed = useInfiniteQuery({
    queryKey: ['feed', profileId, provider, eventType, month, pageSize],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(pageSize) });
      if (profileId) params.set('profile_id', profileId);
      if (provider !== 'all') params.set('provider', provider);
      if (eventType !== 'all') params.set('event_type', eventType);
      if (pageParam) params.set('cursor', pageParam);
      if (month && MONTH.test(month)) {
        const start = new Date(`${month}-01T00:00:00Z`);
        const end = new Date(start); end.setUTCMonth(end.getUTCMonth() + 1);
        params.set('after', start.toISOString()); params.set('before', end.toISOString());
      }
      return fetchJson<FeedEvent[]>(`/api/v1/timeline?${params}`, { signal });
    },
    getNextPageParam: (page, _pages, _cursor, cursors) => {
      const next = page.length === pageSize ? page.at(-1)?.cursor : undefined;
      return next && !cursors.includes(next) ? next : undefined;
    },
  });
  const events = useMemo(() => {
    const seen = new Set<string>();
    return (feed.data?.pages.flat() ?? []).filter(event => !seen.has(event.id) && !!seen.add(event.id));
  }, [feed.data]);
  const loading = feed.isFetching;
  const more = feed.hasNextPage;
  const eventId = search.get('event');
  const target = eventId ? events.find(event => event.id === eventId) : undefined;
  const query = useTimelineEvent<FeedEvent & EventDetail & { profile_display_name?: string }>(selected?.event.id ?? eventId ?? undefined);
  // Start playback from the tapped card while the current detail is in flight.
  const detail = query.isFetchedAfterMount && query.isSuccess ? query.data : undefined;
  const linked = target ?? (detail && { ...detail, profile_name: detail.profile_display_name ?? detail.profile_name, media: detail.media || [] });
  const current = selected ?? (linked && { event: linked, origin: null });
  const feedError = feed.isError && !feed.isFetchNextPageError;
  const error = feedError ? '动态加载失败，请重试。' : !current && query.isError ? '引用的动态暂时无法读取。' : '';
  function closeEvent() {
    setSelected(null);
    if (eventId) replaceFilters(new URLSearchParams(search));
  }
  const fullParams = new URLSearchParams();
  if (profileId) fullParams.set("tab", "timeline");
  if (provider !== "all") fullParams.set("provider", provider);
  if (eventType !== "all") fullParams.set("event_type", eventType);
  const fullHref = (profileId ? `/profiles/${profileId}` : "/timeline") + (fullParams.size ? `?${fullParams}` : "");

  return <section className={styles.feed} id="timeline" aria-label={title ?? "动态"} data-preview={preview ? "" : undefined}>
    <div className={styles.toolbar} data-sticky={sticky ? "" : undefined}>
      {title && <h2>{title}</h2>}
      <Segmented label="动态来源" size="sm" className={styles.sources} value={provider} onChange={value => scope("provider", value)}
        options={Object.entries(FEED_SOURCES).map(([value, label]) => ({ value, label }))} />
      {provider === "instagram" && <Segmented label="Instagram 内容类型" size="sm" className={styles.sources}
        value={eventType} onChange={value => scope("event_type", value)}
        options={[{value: "all", label: "全部"}, {value: "post", label: "Posts"}, {value: "story", label: "Stories"}]} />}
      {!preview && <Select aria-label="只看某个月" className={styles.month} value={month && MONTH.test(month) ? month : ""}
        onChange={(event) => scope("month", event.target.value || null)}>
        <option value="">全部月份</option>
        {recentMonths(month).map((value) => <option key={value} value={value}>{monthLabel(value)}</option>)}
      </Select>}    </div>
    {error && <p role="alert" className={styles.status}>{error} <Button size="sm" onClick={() => void (feedError ? feed.refetch() : query.refetch())}>重试</Button></p>}
    <Masonry columns={preview ? "compact" : undefined}>
      {events.map((event) => <FeedCard key={event.id} event={event} onOpen={(item, origin, playVideo) => setSelected({ event: item, origin, playVideo })} />)}
    </Masonry>
    {loading && !events.length && <p className={styles.status} role="status">正在读取动态…</p>}
    {!loading && !events.length && !error && <p className={styles.status}>此来源暂无已收录的动态。</p>}
    {more && (preview
      ? <div className={styles.more}><ButtonLink variant="ghost" href={fullHref}>查看全部动态</ButtonLink></div>
      : <LoadMore cursor={feed.data?.pages.at(-1)?.at(-1)?.cursor ?? ""} busy={loading} error={feed.isFetchNextPageError}
          prefetchScreens={2} onLoad={() => void feed.fetchNextPage({ cancelRefetch: false })} />)}
    {current && <EventDialog key={current.event.id} {...current} detail={detail} isError={query.isError} onClose={closeEvent} />}
  </section>;
}
