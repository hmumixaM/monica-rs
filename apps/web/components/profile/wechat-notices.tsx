"use client";

import Link from "@/router/link";
import { useState } from "react";

import { useProfileTab } from "../../lib/queries";
import { Button } from "../ui/button";
import { Failure, formatNumber, Section, Stat } from "../ui/primitives";
import { formatDate } from "./fields";
import tagStyles from "./profile-tags.module.css";
import styles from "./profile.module.css";

const KINDS = {
  invite: ["邀请入群", "邀请入群人次", "受邀入群"],
  qr: ["扫码入群", "分享入群码", "通过他人群码入群"],
  join: ["其他入群", "加入群聊"],
  leave: ["退出群聊", "退出群聊"],
  removed: ["移出群聊", "移出成员", "被移出群聊"],
  pat: ["拍一拍", "拍了拍别人", "被拍一拍"],
  pat_self: ["拍一拍自己", "拍一拍自己"],
  recall: ["撤回消息", "撤回消息"],
  rename: ["修改群名", "修改群名"],
  owner: ["群主变更", "成为群主"],
  admin: ["新增管理员", "成为管理员"],
} as const;

type Kind = keyof typeof KINDS;
type Count = { kind: Kind; total: number; outgoing: number; incoming: number };
type Notice = {
  kind: Kind;
  occurred_at: string;
  conversation_id: string;
  message_id: string;
  conversation_name: string;
  conversation_type: "group" | "direct";
  actor_profile_id: string | null;
  actor_name: string | null;
  target_profile_id: string | null;
  target_name: string | null;
};
type History = { stats: Count[]; rows: Notice[] };
const PAGE_SIZE = 25;

export function WeChatNoticeLabels({ profileId }: { profileId: string }) {
  const history = useProfileTab<History>(profileId, "wechat-notices");
  return history.data?.stats.flatMap(({ kind, outgoing, incoming }) => {
    if (kind !== "invite" && kind !== "qr") return [];
    return ([outgoing, incoming] as const).map((count, index) => count > 0 &&
      <span key={kind + index} className={tagStyles.chip} title="来自微信入群通知">
        <Link href={`/profiles/${profileId}?tab=relationships#wechat-notices`}>{kind === "invite" && index === 0 ? "发起邀请" : KINDS[kind][index + 1]}</Link>
      </span>);
  });
}

function Person({ id, name }: { id: string | null; name: string | null }) {
  if (id) return <Link href={`/profiles/${id}`}>{name ?? "查看资料"}</Link>;
  return name ? <span>{name}</span> : null;
}

export function WeChatNoticeStats({ profileId, group = false }: { profileId: string; group?: boolean }) {
  const [page, setPage] = useState(0);
  const history = useProfileTab<History>(profileId, "wechat-notices", page ? { offset: page * PAGE_SIZE } : undefined);
  if (history.isError) return <Section title="微信系统通知"><Failure onRetry={() => void history.refetch()}>系统通知读取失败。</Failure></Section>;
  if (!history.data) return page ? <Section title="微信系统通知">正在读取通知…</Section> : null;
  const { stats, rows } = history.data;
  if (!stats.length) return null;
  const total = stats.reduce((sum, count) => sum + count.total, 0);
  return <Section id="wechat-notices" title="微信系统通知" panel>
    <div className={styles.statRow}>
      {stats.flatMap(({ kind, total, outgoing, incoming }) => group
        ? [<Stat key={kind} value={formatNumber(total)} label={KINDS[kind][0]} />]
        : [outgoing, incoming].map((count, index) => count > 0 &&
          <Stat key={kind + index} value={formatNumber(count)} label={KINDS[kind][index + 1]} />))}
    </div>
    <div className={styles.tableScroll}><table className={styles.table}>
      <thead><tr><th>时间</th><th>通知</th><th>相关人物</th>{!group && <th>会话</th>}<th>来源</th></tr></thead>
      <tbody>{rows.map((row, index) => <tr key={`${row.message_id}:${index}`}>
        <td>{formatDate(row.occurred_at)}</td>
        <td>{KINDS[row.kind][0]}</td>
        <td>
          <Person id={row.actor_profile_id} name={row.actor_name} />
          {(row.target_profile_id || row.target_name) && <> → <Person id={row.target_profile_id} name={row.target_name} /></>}
          {!row.actor_profile_id && !row.actor_name && !row.target_profile_id && !row.target_name && "—"}
        </td>
        {!group && <td>{row.conversation_type === "group" ? row.conversation_name : "私聊"}</td>}
        <td><Link href={`/messages?conversation=${row.conversation_id}&message=${row.message_id}`}>查看通知</Link></td>
      </tr>)}</tbody>
    </table></div>
    {total > PAGE_SIZE && <div>
      <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</Button>
      <span>{page + 1} / {Math.ceil(total / PAGE_SIZE)}</span>
      <Button size="sm" variant="ghost" disabled={(page + 1) * PAGE_SIZE >= total} onClick={() => setPage(page + 1)}>下一页</Button>
    </div>}
  </Section>;
}
