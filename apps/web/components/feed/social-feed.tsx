"use client";

import { usePathname, useRouter, useSearchParams } from "../../src/router/navigation";
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { fetchJson } from "../../lib/queries";

import { monthLabel } from "../../lib/months";
import { ButtonLink, Button } from "../ui/button";
import { LoadMore } from "../ui/load-more";
import { Select } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { EventDialog } from "./event-dialog";
import { FeedCard } from "./feed-card";
import styles from "./feed.module.css";
import { Masonry } from "./masonry";
import { FEED_SOURCES, type FeedEvent } from "./types";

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
    next.delete("event");
    router.replace(`${pathname}${next.size ? `?${next}` : ""}`, { scroll: false });
  }
  const [selected, setSelected] = useState<{ event: FeedEvent; origin: HTMLElement | null } | null>(null);
  const [deepLinkError, setDeepLinkError] = useState('');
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
    getNextPageParam: page => page.length === pageSize ? page.at(-1)?.cursor : undefined,
  });
  const events = useMemo(() => {
    const seen = new Set<string>();
    return (feed.data?.pages.flat() ?? []).filter(event => !seen.has(event.id) && !!seen.add(event.id));
  }, [feed.data]);
  const loading = feed.isFetching;
  const more = feed.hasNextPage;
  const error = feed.isError ? '动态加载失败，请重试。' : deepLinkError;
  const load = (cursor?: string) => cursor ? feed.fetchNextPage() : feed.refetch();
  const eventId = search.get('event');
  useEffect(() => {
    setDeepLinkError('');
    if (!eventId) return;
    const target = events.find(event => event.id === eventId);
    if (target) { setSelected({ event: target, origin: null }); return; }
    const controller = new AbortController();
    void fetchJson<FeedEvent & { profile_display_name?: string }>(`/api/v1/timeline/${encodeURIComponent(eventId)}`, { signal: controller.signal })
      .then(event => setSelected({ event: { ...event, profile_name: event.profile_display_name, media: event.media || [] }, origin: null }))
      .catch(() => { if (!controller.signal.aborted) setDeepLinkError('引用的动态暂时无法读取。'); });
    return () => controller.abort();
  }, [eventId, events]);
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
    {error && <p role="alert" className={styles.status}>{error} <Button size="sm" onClick={() => void load(events.at(-1)?.cursor)}>重试</Button></p>}
    <Masonry columns={preview ? "compact" : undefined}>
      {events.map((event) => <FeedCard key={event.id} event={event} onOpen={(item, origin) => setSelected({ event: item, origin })} />)}
    </Masonry>
    {loading && <p className={styles.status} role="status">正在读取动态…</p>}
    {!loading && !events.length && !error && <p className={styles.status}>此来源暂无已收录的动态。</p>}
    {more && (preview
      ? <div className={styles.more}><ButtonLink variant="ghost" href={fullHref}>查看全部动态</ButtonLink></div>
      : <LoadMore cursor={events.at(-1)?.cursor ?? ""} busy={loading} error={!!error}
          onLoad={() => void load(events.at(-1)?.cursor)} />)}
    {selected && <EventDialog key={selected.event.id} event={selected.event} origin={selected.origin} onClose={() => setSelected(null)} />}
  </section>;
}
