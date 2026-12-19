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
   -- A historical message may contain duplicate scalar elements. Read only
   -- the first value per member without dropping any members from the list.
   SELECT x.template INTO template FROM XMLTABLE('/sysmsg/sysmsgtemplate/content_template'
     PASSING doc COLUMNS template text PATH 'template[1]') x;
   IF template IS NULL THEN
     -- The older “undo invite” class stores stable invitee IDs under its link.
     SELECT x.description INTO template FROM XMLTABLE('/sysmsg/delchatroommember[link/scene="invite"]'
       PASSING doc COLUMNS description text PATH 'plain[1]') x;
     IF template ~ '^(你邀请|You invited )' THEN
       match := regexp_match(template,'^(?:你邀请|You invited )"([^"]+)"');
       RETURN QUERY SELECT 'invite'::text,owner_id,NULL::text,nullif(btrim(x.external_id),''),
         CASE WHEN count(*) OVER ()=1 THEN match[1] END
       FROM XMLTABLE('/sysmsg/delchatroommember/link[scene="invite"]/memberlist/username'
         PASSING doc COLUMNS external_id text PATH '.') x
       WHERE nullif(btrim(x.external_id),'') IS NOT NULL;
       IF FOUND THEN RETURN; END IF;
     END IF;
     body := coalesce(template,(
       SELECT x.description FROM XMLTABLE('/sysmsg/revokemsg'
         PASSING doc COLUMNS description text PATH 'replacemsg[1]') x LIMIT 1
     ));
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
     IF kind='join' THEN
       RETURN QUERY SELECT kind,nullif(btrim(x.external_id),''),nullif(btrim(x.nickname),''),NULL::text,NULL::text
       FROM XMLTABLE('/sysmsg/sysmsgtemplate/content_template/link_list/link[@name="names"]/memberlist/member'
         PASSING doc COLUMNS external_id text PATH 'username[1]', nickname text PATH 'nickname[1]') x
       WHERE nullif(btrim(x.external_id),'') IS NOT NULL OR nullif(btrim(x.nickname),'') IS NOT NULL;
       RETURN;
     END IF;
     SELECT nullif(btrim(x.external_id),''),nullif(btrim(x.nickname),'')
       INTO actor_external_id,actor_name
     FROM XMLTABLE('/sysmsg/sysmsgtemplate/content_template/link_list/link/memberlist/member' PASSING doc
       COLUMNS link text PATH '../../@name', external_id text PATH 'username[1]', nickname text PATH 'nickname[1]') x
     WHERE x.link=actor_link LIMIT 1;
     IF kind='qr' THEN
       IF actor_external_id IS NULL AND template ~* '(you shared|你分享)' THEN
         actor_external_id := owner_id;
       END IF;
       IF template ~* '^(you joined|你通过扫描)' THEN
         target_external_id := owner_id;
         RETURN NEXT;
         RETURN;
       END IF;
     ELSIF actor_external_id IS NULL AND template ~* '^(you |你)' THEN
       actor_external_id := owner_id;
     END IF;
     IF owners_target THEN
       target_external_id := owner_id;
       RETURN NEXT;
     END IF;
     RETURN QUERY SELECT kind,actor_external_id,actor_name,nullif(btrim(x.external_id),''),nullif(btrim(x.nickname),'')
     FROM XMLTABLE('/sysmsg/sysmsgtemplate/content_template/link_list/link/memberlist/member' PASSING doc
       COLUMNS link text PATH '../../@name', external_id text PATH 'username[1]', nickname text PATH 'nickname[1]') x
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
   IF target_name IN ('自己','themselves','yourself') THEN
     kind := 'pat_self'; target_external_id := NULL; target_name := NULL;
   END IF;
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
   AND (c.conversation_type='group' OR n.kind IN ('pat','pat_self','recall'))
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

-- Name-only notices need current and historical WeChat names. Store the
-- normalized aliases once, so graph reads can start from an indexed name.
CREATE TABLE crm.wechat_notice_aliases (
 account_id uuid NOT NULL REFERENCES crm.source_accounts(id) ON DELETE CASCADE,
 field_key text NOT NULL, room_name text NOT NULL, label text NOT NULL,
 PRIMARY KEY(account_id,field_key,room_name,label)
);
CREATE INDEX wechat_notice_alias_label ON crm.wechat_notice_aliases(label);
CREATE INDEX wechat_notice_account_label ON crm.source_accounts(display_name)
 WHERE provider='wechat' AND object_kind='person';
CREATE INDEX wechat_notice_identity_label ON crm.identities(display_name)
 WHERE provider='wechat' AND status NOT IN ('invalid','merged');

CREATE FUNCTION crm.wechat_notice_field_aliases(key text, value jsonb)
RETURNS TABLE(room_name text,label text) LANGUAGE sql IMMUTABLE AS $$
 SELECT DISTINCT btrim(room_name),btrim(label) FROM (
   SELECT ''::text AS room_name,value#>>'{}' AS label
   WHERE key IN ('wechat.nickname','wechat.remark','wechat.historical_nicknames') AND jsonb_typeof(value)='string'
   UNION ALL
   SELECT '',alias FROM jsonb_array_elements_text(
     CASE WHEN key='wechat.historical_nicknames' AND jsonb_typeof(value)='array' THEN value ELSE '[]'::jsonb END
   ) alias
   UNION ALL
   SELECT parts[1],parts[2] FROM regexp_split_to_table(
     CASE WHEN key='wechat.group_nicknames' AND jsonb_typeof(value)='string' THEN value#>>'{}' END,E'\r?\n'
   ) line CROSS JOIN LATERAL regexp_match(line,'^([^|｜]+)[|｜](.*)$') parts
 ) names
 WHERE nullif(btrim(label),'') IS NOT NULL AND octet_length(room_name)+octet_length(label)<=1800
   AND (key<>'wechat.group_nicknames' OR nullif(btrim(room_name),'') IS NOT NULL)
$$;

INSERT INTO crm.wechat_notice_aliases
 SELECT f.account_id,f.field_key,a.* FROM crm.source_fields f
 CROSS JOIN LATERAL crm.wechat_notice_field_aliases(f.field_key,f.value) a
 WHERE f.field_key IN ('wechat.nickname','wechat.remark','wechat.historical_nicknames','wechat.group_nicknames');

CREATE FUNCTION crm.refresh_wechat_notice_aliases() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN
   DELETE FROM crm.wechat_notice_aliases a WHERE a.account_id=OLD.account_id AND a.field_key=OLD.field_key;
 END IF;
 IF TG_OP<>'DELETE' THEN
   INSERT INTO crm.wechat_notice_aliases SELECT NEW.account_id,NEW.field_key,a.*
   FROM crm.wechat_notice_field_aliases(NEW.field_key,NEW.value) a;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER wechat_notice_alias_i AFTER INSERT ON crm.source_fields FOR EACH ROW
 WHEN (NEW.field_key IN ('wechat.nickname','wechat.remark','wechat.historical_nicknames','wechat.group_nicknames'))
 EXECUTE FUNCTION crm.refresh_wechat_notice_aliases();
CREATE TRIGGER wechat_notice_alias_u AFTER UPDATE ON crm.source_fields FOR EACH ROW
 WHEN ((OLD.account_id,OLD.field_key,OLD.value) IS DISTINCT FROM (NEW.account_id,NEW.field_key,NEW.value)
   AND (NEW.field_key IN ('wechat.nickname','wechat.remark','wechat.historical_nicknames','wechat.group_nicknames')
     OR OLD.field_key IN ('wechat.nickname','wechat.remark','wechat.historical_nicknames','wechat.group_nicknames')))
 EXECUTE FUNCTION crm.refresh_wechat_notice_aliases();
CREATE TRIGGER wechat_notice_alias_d AFTER DELETE ON crm.source_fields FOR EACH ROW
 WHEN (OLD.field_key IN ('wechat.nickname','wechat.remark','wechat.historical_nicknames','wechat.group_nicknames'))
 EXECUTE FUNCTION crm.refresh_wechat_notice_aliases();

CREATE FUNCTION crm.wechat_notice_person(conversation uuid, external text, label text)
RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE result uuid;
BEGIN
 IF external IS NOT NULL THEN
   SELECT CASE WHEN count(DISTINCT p.id)=1 THEN (array_agg(DISTINCT p.id))[1] END INTO result
   FROM (
     SELECT l.profile_id FROM crm.source_accounts a JOIN crm.source_account_links l ON l.account_id=a.id
     WHERE a.provider='wechat' AND a.external_id=external AND a.object_kind='person'
       AND NOT EXISTS(SELECT 1 FROM crm.identities i WHERE i.source_account_id=a.id
                      AND i.status IN ('invalid','merged') AND i.profile_id=l.profile_id)
     UNION ALL
     SELECT i.profile_id FROM crm.identities i
     WHERE i.provider='wechat' AND i.external_id=external AND i.status NOT IN ('invalid','merged')
     UNION ALL
     SELECT cp.resolved_profile_id FROM crm.conversations c JOIN crm.connection_people cp ON cp.connection_id=c.connection_id
     WHERE c.id=conversation AND cp.external_id=external
   ) candidates
   JOIN crm.profiles p ON p.id=candidates.profile_id AND p.profile_type='person' AND p.archived_at IS NULL;
   RETURN result;
 END IF;
 IF nullif(btrim(label),'') IS NULL THEN RETURN NULL; END IF;

 WITH room AS MATERIALIZED (
   SELECT c.*,group_account.display_name AS group_name FROM crm.conversations c
   LEFT JOIN crm.source_accounts group_account ON group_account.id=c.source_account_id AND group_account.object_kind='group'
   WHERE c.id=conversation
 ), named AS MATERIALIZED (
   SELECT a.id FROM crm.source_accounts a WHERE a.provider='wechat' AND a.object_kind='person' AND a.display_name=label
   UNION SELECT a.id FROM crm.source_accounts a WHERE a.provider='wechat' AND a.external_id=label
   UNION SELECT a.id FROM crm.identities i JOIN crm.source_accounts a
     ON a.provider='wechat' AND a.external_id=i.external_id
     WHERE i.provider='wechat' AND i.status NOT IN ('invalid','merged') AND i.display_name=label
   UNION SELECT a.account_id FROM crm.wechat_notice_aliases a CROSS JOIN room r
     WHERE a.label=btrim(wechat_notice_person.label) AND
       (a.room_name='' OR a.room_name IN (r.source_display_name,r.group_name))
 ), people AS (
   SELECT p.id FROM named n JOIN crm.source_accounts a ON a.id=n.id AND a.provider='wechat' AND a.object_kind='person'
   CROSS JOIN room r
   LEFT JOIN crm.source_account_links l ON l.account_id=a.id AND NOT EXISTS(
     SELECT 1 FROM crm.identities i WHERE i.source_account_id=a.id AND i.profile_id=l.profile_id AND i.status IN ('invalid','merged'))
   LEFT JOIN crm.profiles p ON p.id=l.profile_id AND p.profile_type='person' AND p.archived_at IS NULL
   WHERE a.external_id=r.account
      OR (r.conversation_type='direct' AND (a.id=r.source_account_id OR a.external_id IN (r.external_id,r.source_external_id)))
      OR (r.conversation_type='group' AND EXISTS (
        SELECT 1 FROM crm.source_group_memberships gm JOIN crm.source_accounts g ON g.id=gm.group_account_id
        WHERE gm.person_account_id=a.id AND g.provider='wechat' AND g.object_kind='group'
          AND (g.id=r.source_account_id OR g.external_id IN (r.external_id,r.source_external_id))))
 )
 SELECT CASE WHEN count(DISTINCT people.id)=1 AND bool_and(people.id IS NOT NULL)
        THEN (array_agg(DISTINCT people.id))[1] END INTO result
 FROM people;
 RETURN result;
END $$;

CREATE VIEW crm.presented_wechat_notices AS
 SELECT n.*,m.conversation_id,m.occurred_at,c.conversation_type,c.profile_id AS conversation_profile_id,
   coalesce(g.display_name,c.source_display_name,c.source_external_id,c.external_id) AS conversation_name,
   crm.wechat_notice_person(c.id,n.actor_external_id,n.actor_name) AS actor_profile_id,
   crm.wechat_notice_person(c.id,n.target_external_id,n.target_name) AS target_profile_id
 FROM crm.wechat_notices n JOIN crm.message_search m ON m.message_id=n.message_id
 JOIN crm.conversations c ON c.id=m.conversation_id
 LEFT JOIN crm.profiles g ON g.id=c.profile_id;

-- Scope focused reads before resolving either end of a notice. A notice
-- with multiple invitees may return more candidates here than finally match.
CREATE FUNCTION crm.wechat_notice_candidate_messages(profile uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
WITH accounts AS MATERIALIZED (
    SELECT a.id,a.display_name,a.external_id
    FROM crm.source_account_links l JOIN crm.source_accounts a ON a.id=l.account_id
    WHERE l.profile_id=profile AND a.provider='wechat' AND a.object_kind='person'
), handles AS MATERIALIZED (
    SELECT external_id FROM crm.profile_directory_accounts WHERE profile_id=profile AND provider='wechat'
    UNION SELECT external_id FROM accounts
), names AS MATERIALIZED (
    SELECT btrim(display_name) AS label FROM accounts UNION SELECT btrim(external_id) FROM accounts
    UNION SELECT btrim(i.display_name) FROM crm.identities i
      WHERE i.profile_id=profile AND i.provider='wechat' AND i.status NOT IN ('invalid','merged')
    UNION SELECT n.label FROM crm.wechat_notice_aliases n JOIN accounts a ON a.id=n.account_id
)
 SELECT DISTINCT n.message_id FROM crm.wechat_notices n
 JOIN crm.message_search m ON m.message_id=n.message_id JOIN crm.conversations c ON c.id=m.conversation_id
 WHERE n.actor_external_id IN (SELECT external_id FROM handles)
    OR n.target_external_id IN (SELECT external_id FROM handles)
    OR (n.actor_external_id IS NULL AND btrim(n.actor_name) IN (SELECT label FROM names))
    OR (n.target_external_id IS NULL AND btrim(n.target_name) IN (SELECT label FROM names))
    OR (c.conversation_type='group' AND c.profile_id=profile)
$$;

CREATE TRIGGER wechat_notice_cache_i AFTER INSERT ON crm.wechat_notices REFERENCING NEW TABLE AS added
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,message_id subject FROM changed');
CREATE TRIGGER wechat_notice_cache_d AFTER DELETE ON crm.wechat_notices REFERENCING OLD TABLE AS removed
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,message_id subject FROM changed');

CREATE TRIGGER wechat_notice_alias_cache_i AFTER INSERT ON crm.wechat_notice_aliases REFERENCING NEW TABLE AS added
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,account_id subject FROM changed');
CREATE TRIGGER wechat_notice_alias_cache_d AFTER DELETE ON crm.wechat_notice_aliases REFERENCING OLD TABLE AS removed
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,account_id subject FROM changed');
CREATE TRIGGER wechat_notice_source_label_cache AFTER UPDATE ON crm.source_accounts REFERENCING OLD TABLE AS removed NEW TABLE AS added
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,a.id subject FROM added a JOIN removed b USING(id) WHERE a.provider=''wechat'' AND a.display_name IS DISTINCT FROM b.display_name');
CREATE TRIGGER wechat_notice_conversation_cache AFTER UPDATE ON crm.conversations REFERENCING OLD TABLE AS removed NEW TABLE AS added
 FOR EACH STATEMENT EXECUTE FUNCTION crm.queue_cache_invalidations('SELECT ''graph'' domain,a.id subject FROM added a JOIN removed b USING(id) WHERE a.provider=''wechat'' AND (a.source_display_name,a.source_account_id,a.source_external_id,a.external_id,a.connection_id,a.account,a.conversation_type) IS DISTINCT FROM (b.source_display_name,b.source_account_id,b.source_external_id,b.external_id,b.connection_id,b.account,b.conversation_type)');
