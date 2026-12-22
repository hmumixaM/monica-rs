import { localMediaUrl } from "../../lib/media";
import type { InstagramPost } from "./instagram-post";

export type FeedMedia = {
  source_kind?: string; author_name?: string; description?: string; duration_ms?: number; width?: number; height?: number; id?: string;
  thumbnail_id?: string; live_media_id?: string; source_url?: string; thumbnail_url?: string; media_type?: string; source_media_type?: string; ready?: boolean;
};
export type SharedLink = { url: string; title?: string; description?: string; source_name?: string; kind?: "link" | "video" | "music" };
export type EventPlace = { label: string; location_id?: string; address?: string; latitude?: number; longitude?: number; map_url?: string; coordinate_source?: string };
export type EventMetadata = {
  post?: InstagramPost | null; extras?: { kind: string; label: string; text: string; url?: string }[]; event_type: string;
  locations: EventPlace[]; mentions: { label: string; external_id: string; url?: string }[];
};
export type FeedEvent = {
  event_metadata?: EventMetadata; shared_link?: SharedLink; id: string; profile_id?: string; profile_name?: string; avatar_media_id?: string;
  provider: string; title: string; occurred_at?: string; summary?: string; cursor: string; media: FeedMedia[]; like_count?: number; comment_count?: number;
};
export type EventDetail = {
  legacy_version_count?: number;
  event_metadata?: EventMetadata; content?: unknown; summary?: string; participants?: { id: string; display_name: string }[]; media?: FeedMedia[];
  interactions?: { id: string; interaction_type: string; author_name?: string; author_profile_id?: string; content?: { text?: string }; media?: FeedMedia[] }[];
  media_reading?: MediaReading | null;
};

/** What the model read off the post's images: one line for the post, and text and content per image. */
export type MediaReading = {
  summary: string;
  items: { index: number; media_id?: string; kind: "photo" | "video"; category?: string; text?: string; description?: string; status?: "complete" | "pending" | "unavailable" }[];
};

export const FEED_SOURCES: Record<string, string> = { all: "全部", wechat: "微信", instagram: "Instagram", linkedin: "LinkedIn", manual: "活动" };

// A video source can have only a JPEG poster in the archive.
export const isVideo = (media: FeedMedia) => !!(media.media_type?.startsWith("video") || media.source_media_type?.startsWith("video"));
export const videoUrl = (media: FeedMedia) => media.ready !== false && media.media_type?.startsWith("video") ? localMediaUrl(media.id) : undefined;

/** Link previews are separate from the gallery. Video shares keep their media in the viewer. */
export function galleryMedia(media: FeedMedia[], link?: SharedLink) {
  if (!link || !media.length || isVideo(media[0])) return { items: media };
  const [first, ...rest] = media;
  if (link.kind === "video") return { items: [{ ...first, source_media_type: "video" }, ...rest] };
  return { items: rest, preview: first };
}

// WeChat and Instagram record the posting minute; LinkedIn only gives relative ages ("2w"), so it keeps the day.
const MINUTE_PRECISE = new Set(["wechat", "instagram"]);
export const eventDate = (value?: string, provider?: string) => value ? new Intl.DateTimeFormat("zh-CN",
  MINUTE_PRECISE.has(provider ?? "") ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" }).format(new Date(value)) : "日期未收录";

export function eventKind(event: Pick<FeedEvent, "provider" | "media" | "event_metadata">) {
  if (event.event_metadata?.event_type === "story") return "Instagram Story";
  if (event.provider === "wechat") {
    if (event.media?.some((media) => media.source_kind === "wechat_channels")) return "视频号 · 朋友圈";
    if (event.media?.some((media) => media.source_kind === "wechat_video_share")) return "视频分享 · 朋友圈";
    return "朋友圈";
  }
  return FEED_SOURCES[event.provider] || event.provider;
}

/** Only actual local attachments belong in the photo stream; missing references stay diagnostic. */
export const availableMedia = (media: FeedMedia[] = []) => media.filter(item => item.ready !== false && !!item.id);
