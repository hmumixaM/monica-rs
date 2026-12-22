"use client";

import { Heart, ImageIcon, Images, MessageCircle } from "lucide-react";

import { recordText } from "../../lib/record-text";
import { PersonLink } from "../ui/person-link";
import { Avatar } from "../ui/primitives";
import { ChannelsInfo, EventAnnotations, FeedImage, SharedLinkCard } from "./feed-parts";
import styles from "./feed.module.css";
import { InstagramPostBadge } from "./instagram-post";
import { eventDate, eventKind, type FeedEvent, type FeedMedia, galleryMedia, isVideo, videoUrl } from "./types";

function mediaLabel(media: FeedMedia[], carousel: boolean) {
  if (media.length === 1) return carousel ? "轮播" : isVideo(media[0]) ? "" : "单图";
  const videos = media.filter(isVideo).length;
  if (!videos) return `${media.length} 张`;
  return videos === media.length ? `${videos} 个视频` : `${media.length - videos} 图 · ${videos} 视频`;
}

/** One post. Clicking anywhere that is not a link or control opens the detail; the photo zooms from its thumbnail. */
export function FeedCard({ event, onOpen }: { event: FeedEvent; onOpen: (event: FeedEvent, origin: HTMLElement | null, playVideo?: boolean) => void }) {
  const caption = recordText(event.summary);
  const { items: media, preview } = galleryMedia(event.media || [], event.shared_link);
  const cover = media[0];
  const playable = !!cover && !!videoUrl(cover);
  const carousel = event.event_metadata?.post?.media_type === "carousel";
  const label = cover && mediaLabel(media, carousel);
  const MediaIcon = media.length > 1 || carousel ? Images : ImageIcon;
  return <article className={styles.card} data-text={cover ? undefined : ""} data-source={event.provider}
    onClick={(click) => {
      const target = click.target as HTMLElement;
      if (target.closest("a,button,video,summary")) return;
      onOpen(event, (click.currentTarget as HTMLElement).querySelector("[data-thumb] img"));
    }}>
    {cover && <button type="button" className={styles.photo} data-thumb="" data-playable={playable ? "" : undefined}
      aria-label={`${playable ? "播放视频，" : "打开"}${event.profile_name ? event.profile_name + "的" : ""}${event.title}${label ? "，" + label : ""}`}
      onClick={(click) => onOpen(event, click.currentTarget.querySelector("img"), playable)}>
      <FeedImage media={cover} alt={isVideo(cover) ? "视频封面" : caption.slice(0, 80) || event.title} />
      {label && <span className={styles.count}><MediaIcon size={15} aria-hidden="true" />{label}</span>}
    </button>}
    <header className={styles.cardHeader}>
      {event.profile_id ? <PersonLink className={styles.person} href={`/profiles/${event.profile_id}`}>
        <Avatar name={event.profile_name || "友"} mediaId={event.avatar_media_id} size={26} round />
        <strong>{event.profile_name || "查看联系人"}</strong>
      </PersonLink> : <strong className={styles.person}>{event.title}</strong>}
      <span className={styles.kind}>{eventKind(event)}</span>
    </header>
    {caption && <button type="button" className={styles.caption} onClick={() => onOpen(event, null)}><p>{caption}</p></button>}
    {event.shared_link && <SharedLinkCard link={event.shared_link} media={preview} />}
    <ChannelsInfo media={event.media?.[0]} />
    <EventAnnotations metadata={event.event_metadata} />
    <InstagramPostBadge post={event.event_metadata?.post} />
    <footer className={styles.cardFooter}>
      <time dateTime={event.occurred_at}>{eventDate(event.occurred_at, event.provider)}</time>
      {(event.like_count ?? 0) > 0 && <span><Heart size={13} aria-hidden="true" />{event.like_count}</span>}
      {(event.comment_count ?? 0) > 0 && <span><MessageCircle size={13} aria-hidden="true" />{event.comment_count}</span>}
    </footer>
  </article>;
}
