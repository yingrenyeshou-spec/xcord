CREATE TABLE "BackupEvent" (
    "id" BIGSERIAL NOT NULL,
    "tableName" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "rowData" JSONB,
    "oldData" JSONB,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploadedAt" TIMESTAMP(3),
    "uploadKey" TEXT,
    CONSTRAINT "BackupEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BackupEvent_uploadedAt_id_idx" ON "BackupEvent"("uploadedAt", "id");
CREATE INDEX "BackupEvent_changedAt_idx" ON "BackupEvent"("changedAt");

CREATE OR REPLACE FUNCTION xcord_backup_capture_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'BackupEvent' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO "BackupEvent" ("tableName", "operation", "rowData")
    VALUES (TG_TABLE_NAME, TG_OP, to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO "BackupEvent" ("tableName", "operation", "rowData", "oldData")
    VALUES (TG_TABLE_NAME, TG_OP, to_jsonb(NEW), to_jsonb(OLD));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO "BackupEvent" ("tableName", "operation", "oldData")
    VALUES (TG_TABLE_NAME, TG_OP, to_jsonb(OLD));
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "User";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "User"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "DMCallLog";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "DMCallLog"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Post";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Post"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PostTranslation";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PostTranslation"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PostAiSummary";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PostAiSummary"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PostReaction";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PostReaction"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ChannelReaction";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ChannelReaction"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "DMReaction";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "DMReaction"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Follow";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Follow"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Block";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Block"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Mute";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Mute"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PostMention";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PostMention"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PostNotifySubscription";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PostNotifySubscription"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Like";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Like"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Repost";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Repost"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Bookmark";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Bookmark"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Comment";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Comment"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PinnedTag";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PinnedTag"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "DirectMessage";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "DirectMessage"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Notification";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Notification"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "AiUsageEvent";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "AiUsageEvent"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "AiStudioSession";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "AiStudioSession"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "AiSetting";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "AiSetting"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Server";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Server"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ServerMember";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ServerMember"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ServerEmoji";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ServerEmoji"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Role";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Role"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ServerMemberRole";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ServerMemberRole"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ServerBan";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ServerBan"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Category";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Category"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Channel";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Channel"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ChannelRoleAccess";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ChannelRoleAccess"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ChannelMemberAccess";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ChannelMemberAccess"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ChannelMessage";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ChannelMessage"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "FriendRequest";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "FriendRequest"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Friendship";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Friendship"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ServerReadState";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ServerReadState"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "ChannelReadState";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "ChannelReadState"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "MentionReadState";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "MentionReadState"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PostReplyNotifState";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PostReplyNotifState"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "GroupConversation";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "GroupConversation"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "GroupMember";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "GroupMember"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "GroupMessage";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "GroupMessage"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "LoginSession";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "LoginSession"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PushSubscription";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PushSubscription"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "SupportTicket";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "SupportTicket"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "AiKnowledge";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "AiKnowledge"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "SiteUpdateNote";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "SiteUpdateNote"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "CloseFriend";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "CloseFriend"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PostDraft";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PostDraft"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Poll";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Poll"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PollOption";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PollOption"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "PollVote";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "PollVote"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Story";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Story"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "StoryView";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "StoryView"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();

DROP TRIGGER IF EXISTS "xcord_backup_capture" ON "Note";
CREATE TRIGGER "xcord_backup_capture"
AFTER INSERT OR UPDATE OR DELETE ON "Note"
FOR EACH ROW EXECUTE FUNCTION xcord_backup_capture_change();
