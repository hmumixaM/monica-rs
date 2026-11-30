-- Preserve the people named in system messages, separately from the sender
-- of the message and the current group roster.
CREATE TABLE crm.wechat_notices (
 message_id uuid NOT NULL REFERENCES crm.message_search(message_id) ON DELETE CASCADE,
 kind text NOT NULL,
 actor_external_id text, actor_name text,
 target_external_id text, target_name text,
 UNIQUE NULLS NOT DISTINCT (message_id,kind,actor_external_id,actor_name,target_external_id,target_name)
);

CREATE FUNCTION crm.parse_wechat_notice(body text, owner_id text)
RETURNS TABLE(kind text,actor_external_id text,actor_name text,target_external_id text,target_name text)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE raw text; doc xml; template text; actor_link text; target_link text; owners_target boolean; match text[];
BEGIN
 raw := substring(body from '<sysmsg[[:space:]>].*$');
 IF raw IS NOT NULL THEN
   -- Chatlog may prepend a sender and occasionally contains invalid XML.
   IF NOT xml_is_well_formed_document(raw) THEN RETURN; END IF;
   doc := xmlparse(document raw);
   SELECT x.template INTO template FROM XMLTABLE('/sysmsg/sysmsgtemplate/content_template'
     PASSING doc COLUMNS template text PATH 'template') x;
   IF template IS NULL THEN
     -- The older “undo invite” class stores stable invitee IDs under its link.
     SELECT x.description INTO template FROM XMLTABLE('/sysmsg/delchatroommember[link/scene="invite"]'
       PASSING doc COLUMNS description text PATH 'plain') x;
     IF template ~ '^(你邀请|You invited )' THEN
       match := regexp_match(template,'^(?:你邀请|You invited )"([^"]+)"');
       RETURN QUERY SELECT 'invite'::text,owner_id,NULL::text,nullif(btrim(x.external_id),''),
         CASE WHEN count(*) OVER ()=1 THEN match[1] END
       FROM XMLTABLE('/sysmsg/delchatroommember/link[scene="invite"]/memberlist/username'
         PASSING doc COLUMNS external_id text PATH '.') x
       WHERE nullif(btrim(x.external_id),'') IS NOT NULL;
       IF FOUND THEN RETURN; END IF;
     END IF;
     body := template;
   ELSE
     CASE
       WHEN template LIKE '%invited% to the group chat%' OR template LIKE '%邀请%加入了群聊%'
            OR template LIKE '$username$ invited you to a group chat with $others$%' THEN
         kind := 'invite'; actor_link := 'username'; target_link := 'names';
         owners_target := template LIKE '%invited you%' OR template LIKE '%邀请你%';
       WHEN template LIKE '%joined%group chat via the QR%' OR template LIKE '%通过扫描%二维码加入群聊%' THEN
         kind := 'qr'; actor_link := 'from'; target_link := 'adder';
       WHEN template LIKE '%removed%from the group chat%' OR template LIKE '%移出群聊%' THEN
         kind := 'removed'; actor_link := 'username'; target_link := 'kickoutname';
       WHEN template LIKE '%changed the group name%' OR template LIKE '%修改群名为%' THEN
         kind := 'rename'; actor_link := 'username';
       WHEN template LIKE '%is now the group manager.%' OR template LIKE '%成为新群主%' THEN
         kind := 'owner'; actor_link := 'ownername';
       WHEN template LIKE '%joined the group chat.%' OR template LIKE '%加入了群聊%' THEN
         kind := 'join'; actor_link := 'names';
       ELSE RETURN;
     END CASE;
     SELECT nullif(btrim(x.external_id),''),nullif(btrim(x.nickname),'')
       INTO actor_external_id,actor_name
     FROM XMLTABLE('/sysmsg/sysmsgtemplate/content_template/link_list/link/memberlist/member' PASSING doc
       COLUMNS link text PATH '../../@name', external_id text PATH 'username', nickname text PATH 'nickname') x
     WHERE x.link=actor_link LIMIT 1;
     IF template ~* '^(you |你)' OR (kind='qr' AND template ~* '(you shared|你分享)') THEN
       actor_external_id := owner_id;
     END IF;
     IF owners_target THEN
       target_external_id := owner_id;
       RETURN NEXT;
     END IF;
     RETURN QUERY SELECT kind,actor_external_id,actor_name,nullif(btrim(x.external_id),''),nullif(btrim(x.nickname),'')
     FROM XMLTABLE('/sysmsg/sysmsgtemplate/content_template/link_list/link/memberlist/member' PASSING doc
       COLUMNS link text PATH '../../@name', external_id text PATH 'username', nickname text PATH 'nickname') x
     WHERE x.link=target_link AND (nullif(btrim(x.external_id),'') IS NOT NULL OR nullif(btrim(x.nickname),'') IS NOT NULL);
     IF NOT FOUND AND NOT coalesce(owners_target,false) AND target_link IS NULL
        AND coalesce(actor_external_id,actor_name) IS NOT NULL THEN
       RETURN NEXT;
     END IF;
     RETURN;
   END IF;
 END IF;

 -- Older clients store rendered notifications. Match only specific system
 -- phrases, and resolve text-only names within the same conversation.
 body := replace(replace(split_part(btrim(body),E'\n',1),'“','"'),'”','"');
 match := regexp_match(body,'^(?:"([^"]+)"|(你|You)) *(?:邀请|invited )(?:"([^"]+)"|(你|you))(?:加入了群聊| to the group chat)(?:$|[.， ]|撤销)');
 IF match IS NOT NULL THEN
   kind := 'invite'; actor_name := match[1]; target_name := match[3];
   actor_external_id := CASE WHEN match[2] IS NOT NULL THEN owner_id END;
   target_external_id := CASE WHEN match[4] IS NOT NULL THEN owner_id END;
   RETURN NEXT;
   RETURN;
 END IF;
 match := regexp_match(body,'^"([^"]+)"邀请你和"([^"]+)"加入了群聊(?:$|[。，])');
 IF match IS NOT NULL THEN
   kind := 'invite'; actor_name := match[1]; target_external_id := owner_id;
   RETURN NEXT;
   target_external_id := NULL; target_name := match[2];
   RETURN NEXT;
   RETURN;
 END IF;
 match := regexp_match(body,'^"([^"]+)"通过扫描(?:"([^"]+)"|(你))分享的二维码加入群聊[。.]?$');
 IF match IS NOT NULL THEN
   kind := 'qr'; actor_name := match[2]; target_name := match[1];
   actor_external_id := CASE WHEN match[3] IS NOT NULL THEN owner_id END;
   RETURN NEXT;
   RETURN;
 END IF;
 match := regexp_match(body,'^(?:"([^"]+)"|(你|You)) *(?:拍了拍|patted ) *(?:"([^"]+)"|([^"]+))$','i');
 IF match IS NOT NULL THEN
   kind := 'pat'; actor_name := match[1]; target_name := coalesce(match[3],btrim(match[4]));
   actor_external_id := CASE WHEN match[2] IS NOT NULL THEN owner_id END;
   IF target_name IN ('你','you') THEN target_external_id := owner_id; target_name := NULL; END IF;
   IF target_name IN ('自己','themselves','yourself') THEN target_external_id := actor_external_id; target_name := actor_name; END IF;
   RETURN NEXT;
   RETURN;
 END IF;
 match := regexp_match(body,'^(?:"([^"]+)"|(你))被"([^"]+)"移出群聊[。.]?$');
 IF match IS NOT NULL THEN
   kind := 'removed'; actor_name := match[3]; target_name := match[1];
   target_external_id := CASE WHEN match[2] IS NOT NULL THEN owner_id END;
   RETURN NEXT;
   RETURN;
 END IF;
 match := regexp_match(body,'^(?:"([^"]+)"|(你|You)) *(.*)$','i');
 IF match IS NULL THEN RETURN; END IF;
 actor_name := match[1]; actor_external_id := CASE WHEN match[2] IS NOT NULL THEN owner_id END;
 CASE
   WHEN match[3] ~* '^(撤回了一条消息|(?:has )?recalled a message)[。.]?$' THEN kind := 'recall';
   WHEN match[3] ~* '^(修改群名为|changed the group name to )' THEN kind := 'rename';
   WHEN match[3] ~* '^(加入了群聊|joined the group chat|通过扫描二维码加入群聊|joined the group chat via QR code)[。.]?$' THEN kind := 'join';
   WHEN match[3] ~* '^(退出了群聊|left the group chat)[。.]?$' THEN kind := 'leave';
   WHEN match[3] ~* '^(成为新群主|is now the group manager)[。.]?$' THEN kind := 'owner';
   WHEN match[3] ~* '^(被添加为群管理员|(?:was )?added as (?:a )?group admin)[。.]?$' THEN kind := 'admin';
   ELSE RETURN;
 END CASE;
 RETURN NEXT;
END $$;

CREATE FUNCTION crm.wechat_notices_from_messages(only_message uuid DEFAULT NULL)
RETURNS SETOF crm.wechat_notices LANGUAGE sql STABLE AS $$
 SELECT m.message_id,n.*
 FROM crm.message_search m JOIN crm.conversations c ON c.id=m.conversation_id
 LEFT JOIN crm.source_connections s ON s.id=c.connection_id
 LEFT JOIN crm.legacy_message_evidence e ON e.message_id=m.message_id
 LEFT JOIN crm.legacy_chatlog_projection p ON p.entity_type='message' AND p.entity_id=m.message_id
 LEFT JOIN crm.legacy_chatlog_versions v ON v.entity_type=p.entity_type AND v.entity_id=p.entity_id AND v.revision=p.revision
 LEFT JOIN crm.content_objects o ON o.id=coalesce(v.content_object_id,e.content_object_id)
 CROSS JOIN LATERAL crm.parse_wechat_notice(
   coalesce(o.payload_json->>'text',CASE WHEN jsonb_typeof(o.payload_json)='string' THEN o.payload_json#>>'{}' END,m.body),
   coalesce((SELECT cp.external_id FROM crm.connection_people cp WHERE cp.connection_id=s.id AND cp.is_self
     ORDER BY cp.external_id LIMIT 1),s.external_account,nullif(m.account,''))) n
 WHERE (only_message IS NULL OR m.message_id=only_message)
   AND m.provider='wechat' AND m.message_type IN ('10000','10002') AND NOT m.tombstone
   AND (c.conversation_type='group' OR n.kind IN ('pat','recall'))
$$;

INSERT INTO crm.wechat_notices SELECT * FROM crm.wechat_notices_from_messages()
ON CONFLICT DO NOTHING;

CREATE FUNCTION crm.refresh_wechat_notice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='legacy_message_evidence' AND NOT EXISTS (
   SELECT 1 FROM crm.message_search m WHERE m.message_id=NEW.message_id
     AND m.provider='wechat' AND m.message_type IN ('10000','10002') AND NOT m.tombstone
 ) THEN RETURN NULL; END IF;
 DELETE FROM crm.wechat_notices WHERE message_id=NEW.message_id;
 INSERT INTO crm.wechat_notices SELECT * FROM crm.wechat_notices_from_messages(NEW.message_id)
 ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
CREATE TRIGGER wechat_notice_message AFTER INSERT OR UPDATE OF provider,body,message_type,tombstone,conversation_id,account
 ON crm.message_search FOR EACH ROW
 WHEN (NEW.provider='wechat' AND NEW.message_type IN ('10000','10002')) EXECUTE FUNCTION crm.refresh_wechat_notice();
CREATE TRIGGER wechat_notice_removed AFTER UPDATE OF provider,message_type ON crm.message_search FOR EACH ROW
 WHEN (OLD.provider='wechat' AND OLD.message_type IN ('10000','10002') AND
       NOT (NEW.provider='wechat' AND NEW.message_type IN ('10000','10002'))) EXECUTE FUNCTION crm.refresh_wechat_notice();
-- A newly archived message's original content is attached after its search row.
CREATE TRIGGER wechat_notice_original AFTER INSERT OR UPDATE OF content_object_id ON crm.legacy_message_evidence
 FOR EACH ROW EXECUTE FUNCTION crm.refresh_wechat_notice();

CREATE FUNCTION crm.wechat_notice_person(conversation uuid, external text, label text)
RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN count(DISTINCT p.id)=1 THEN (array_agg(DISTINCT p.id))[1] END
 FROM crm.conversations c
 CROSS JOIN LATERAL (
   SELECT l.profile_id FROM crm.source_accounts a JOIN crm.source_account_links l ON l.account_id=a.id
   WHERE a.provider='wechat' AND a.external_id=external AND a.object_kind='person'
     AND NOT EXISTS(SELECT 1 FROM crm.identities i WHERE i.source_account_id=a.id
                    AND i.status IN('invalid','merged') AND i.profile_id=l.profile_id)
   UNION ALL
   SELECT i.profile_id FROM crm.identities i
   WHERE i.provider='wechat' AND i.external_id=external AND i.status NOT IN('invalid','merged')
   UNION ALL
   SELECT cp.resolved_profile_id FROM crm.connection_people cp
   WHERE cp.connection_id=c.connection_id AND cp.external_id=external
   UNION ALL
   SELECT l.profile_id FROM (
     SELECT gm.person_account_id AS id FROM crm.source_accounts room
     JOIN crm.source_group_memberships gm ON gm.group_account_id=room.id
     WHERE room.provider='wechat' AND room.object_kind='group'
       AND (room.id=c.source_account_id OR room.external_id IN (c.external_id,c.source_external_id))
     UNION
     SELECT a.id FROM crm.source_accounts a WHERE a.provider='wechat'
       AND (a.external_id=c.account OR (c.conversation_type='direct'
         AND (a.id=c.source_account_id OR a.external_id IN (c.external_id,c.source_external_id))))
   ) visible
   JOIN crm.source_accounts a ON a.id=visible.id JOIN crm.source_account_links l ON l.account_id=a.id
   WHERE external IS NULL AND nullif(label,'') IS NOT NULL AND a.object_kind='person'
     AND NOT EXISTS(SELECT 1 FROM crm.identities i WHERE i.source_account_id=a.id
                    AND i.status IN('invalid','merged') AND i.profile_id=l.profile_id)
     AND (a.display_name=label OR a.external_id=label
       OR EXISTS(SELECT 1 FROM crm.identities i WHERE i.profile_id=l.profile_id AND i.provider='wechat'
                 AND i.external_id=a.external_id AND i.status NOT IN ('invalid','merged') AND i.display_name=label)
       OR EXISTS (
       SELECT 1 FROM crm.source_fields f WHERE f.account_id=a.id AND
       ((f.field_key IN ('wechat.nickname','wechat.remark') AND f.value=to_jsonb(label))
        OR (f.field_key='wechat.historical_nicknames' AND f.value ? label)
        OR (f.field_key='wechat.group_nicknames' AND f.value=to_jsonb(c.source_display_name||'｜'||label)))))
 ) candidates
 JOIN crm.profiles p ON p.id=candidates.profile_id AND p.profile_type='person' AND p.archived_at IS NULL
 WHERE c.id=conversation
$$;

CREATE VIEW crm.presented_wechat_notices AS
 SELECT n.*,m.conversation_id,m.occurred_at,c.conversation_type,c.profile_id AS conversation_profile_id,
   coalesce(g.display_name,c.source_display_name,c.source_external_id,c.external_id) AS conversation_name,
   crm.wechat_notice_person(c.id,n.actor_external_id,n.actor_name) AS actor_profile_id,
   crm.wechat_notice_person(c.id,n.target_external_id,n.target_name) AS target_profile_id
 FROM crm.wechat_notices n JOIN crm.message_search m ON m.message_id=n.message_id
 JOIN crm.conversations c ON c.id=m.conversation_id
 LEFT JOIN crm.profiles g ON g.id=c.profile_id;

CREATE TRIGGER wechat_notice_cache_i AFTER INSERT ON crm.wechat_notices REFERENCING NEW TABLE AS added
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,message_id subject FROM changed');
CREATE TRIGGER wechat_notice_cache_d AFTER DELETE ON crm.wechat_notices REFERENCING OLD TABLE AS removed
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,message_id subject FROM changed');
