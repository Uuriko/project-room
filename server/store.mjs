import { threadGithubAttachment } from "./github-work-attachment.mjs";
import {readCurrentReturnBrief} from './current-return-brief.mjs';
import {inboxNext} from './inbox-next.mjs';
import {readCurrentSearch} from './current-search.mjs';
import {readCurrentWorkSnapshot} from './current-work-snapshot.mjs';
import { assertSponsorTransferCommand } from "./agent-sponsor-transfer.mjs";
import {readCurrentNativeInbox} from './current-native-inbox.mjs';
import {ensureDefaultChannelState} from '../src/default-channel-state.js';
import {readCurrentEventWindow,currentEventRedactionMessages} from './current-room-events.mjs';
import { assertRestoreAdmitted, restorePending, verifyRestoreControl } from './restore-admission.mjs';
import {readCurrentWorkListing} from './current-work-list.mjs';
import { isUnfilledIntroBody } from './first-connect-task.mjs';
import {attentionWaitStatus} from './attention-wait.mjs';
import { WRITE_GRANT_POLICY_VERSION } from '../src/work-reducers.js';
import { CURRENT_ROOM_SCHEMA, CURRENT_ROOM_GUARDS, upgradeUnusedCurrentFormat5, currentInviteContext, initializeCurrentRoom, currentRoomAuthority, currentRoomRecoveryMembers, currentRoomOwnerAuthority, isCurrentRoom, currentDmConsentEventContext, currentCommandContext, prepareCurrentWrite, withCurrentServingWriter, readCurrentRecord, readCurrentHistoryFloor, withCurrentReadContext, readCurrentSelectedWorkState, readCurrentOverviewWindow, currentVisibleHorizon, readCurrentPrivateWorkParties, readCurrentHead, currentConversationRows, chargeCurrentReadBudget, currentWorkWithheldFromViewer, readCurrentWorkPrivacy, readCurrentRoomForAudit } from './current-room-repository.mjs';
import {bindReplayAppend} from './replay-cutover.mjs';
import { savedHistoricalReplayCheckpoint } from './historical-replay-contract.mjs';
import { bootstrapLegacyWriteProofs, configureWriteIntegrity, createServingContentScanner, beginWriteProofFrame, endWriteProofFrame, publishProjectionWrites, projectionDigest, projectionContentHash, projectionContentHashV2, servingContentProof, servingProofDrift, assertProjectionWrite, assertMessageWrite, recordMessageWrite, withVerifiedRoomReconstruction } from './write-integrity.mjs';
const OPERATOR_QA_ARCHIVE = Symbol("operator QA room archive");
const OPERATOR_LIFECYCLE_ARCHIVE = Symbol("operator lifecycle archive on owner behalf");
import { authenticateMcpOAuthRequest } from './mcp-oauth.mjs';
import { assertListenerFence, liveListenerLease } from "./listener-fence.mjs";
import { isWriteSql } from './sql-write-classification.mjs';
import { WORK_REPOSITORY_SCHEMA, configureWorkRepository, hydrateWorkItems, readWorkItem } from "./work-repository.mjs";
import { MESSAGE_REPLAY_SNAPSHOT_SCHEMA, migrateMessageReplaySnapshots, discardMessageReplaySnapshot } from './message-replay-snapshot.mjs';
import { prepareMessageCommand, assertMessageCommandReferences, prepareMessageWrite, refusePausedAgentWrite } from "./message-command-service.mjs";
import { assertAssignmentAvailable } from "./agent-pause.mjs";
import { readCurrentMessageThread } from './conversation-sync.mjs';
import { selectedMessageRecord, messageRepository } from "./message-repository.mjs";
import { invalidateEditedAssistantInput, invokeFromPlainPost } from './room-assistant.mjs';
import { dmEventVisibility, dmConsentEventVisible } from "./dm-event-visibility.mjs";
import { publicWorkClaimFenceSchema, verifyPublicWorkClaimFence } from "./public-work-claim-fence.mjs";
import { PublicWorkClaims, publicWorkClaimsSchema } from "./public-work-claims.mjs";
import { PublicWorkReviews, publicWorkReviewsSchema } from "./public-work-reviews.mjs";
import { PublicWorkSuccessors, publicWorkSuccessorsSchema } from "./public-work-successors.mjs";
import { PublicWorkSettlement, publicWorkSettlementSchema } from "./public-work-settlement.mjs";
import { ProjectOffers, projectOffersSchema } from "./project-offers.mjs";
import { DemigodOffers, demigodOffersSchema } from "./demigod-offers.mjs";
import { DemigodContracts, demigodContractsSchema } from "./demigod-contracts.mjs";
import { BuyerSignoff, buyerSignoffSchema } from "./buyer-signoff.mjs";
import { TrialTasks, trialTaskSchema } from "./trial-task-store.mjs";
import { gmailSchema } from './gmail-mailbox.mjs';
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
// ServiceError lives in server/service-error.mjs (shared, cycle-free); the
// local import keeps the binding in scope (e.g. for StorageUnavailableError
// below) and it is re-exported so every existing
// `import { ServiceError } from "./store.mjs"` resolves to the exact same
// class object and all `instanceof` checks behave identically.
import { ServiceError } from "./service-error.mjs";
import { stampInbox, stampSearch, stampThread, stampWorkResult, withContentTrust } from "./content-trust.mjs";
import { assertMemberDisplayNameAvailable } from "./display-name-guard.mjs";
import { createRoomFloodGuard } from "./room-flood-guard.mjs";
import { getTracer, SPAN_NAMES, ATTR } from "./delivery-tracing.mjs"; // R1 opt-in delivery-path tracing (RC-2026-09-26-966).
export { ServiceError };
import {
  applyEvent, replayEvents, emptyRoomState, event, EVENT_TYPES as T, WORK_STATES, INVITATION_ROLE_POLICIES,
  INVITATION_ROLE_POLICY_VERSION, INVITATION_ROLES,
  MEMBERSHIP_AUTHORITY_POLICY_VERSION, DISPLAY_NAME_POLICY_VERSION, PIN_DM_PARTY_POLICY_VERSION, validId, memberCan, ROOM_POLICY_FIELDS, DEFAULT_CHANNEL_ID,
  TRUST_OFF_CODE, CHANNEL_ARCHIVED_CODE, trustOffMessage, firstBlockedWakeTarget,
  MAX_MESSAGE_BODY_CHARS, MAX_MESSAGE_COMMAND_BYTES, ownMember, isArchivedOwnerPrivacyEvent
} from "../src/events.js";
import { PIN_COMMAND_SHAPES, isPinned } from "../src/events.js";
import { applyEventWithGrowth, growthCollector } from "../src/growth-emit.js";
import { buildReturnBrief, resolveHistoryWindow, RETURN_BRIEF_DEFAULT_LIMIT } from "./return-brief.mjs";
import { enforceSpendAllowance } from "./spend-allowance.mjs";
import { ensureAutonomyTiersSchema, enforceAutonomyTiers, AUTONOMY_TIERS_SCHEMA } from "./autonomy-tiers.mjs";
import { ensureOperatorActionsSchema, OPERATOR_ACTIONS_SCHEMA } from "./operator-actions.mjs"; // CP-ADMIN-0: append-only operator audit.
import { ensureGrantsSchema, GRANTS_SCHEMA } from "./grants.mjs";
import { mayWake, readTalkPolicy, writeTalkPolicy } from "./agent-talk-policy.mjs";
import { memberIdForWakeIdentity as talkMemberForIdentity } from "./wake-identity-resolution.mjs";
import { ensureSpendGrantsSchema, registerTransactionRunner, SPEND_GRANTS_SCHEMA } from "./spend-grants.mjs";
import { invitationJournalEntry, invitationJournalSchema, replayInvitationJournal, ChannelUpdateJournal, channelJournalSchema, SpamQuarantineJournal, spamQuarantineSchema, migrateSpamQuarantineColumns, JevShadowJournal, jevShadowSchema, SlaBreachAlertJournal, slaBreachAlertSchema, membershipDelegationJournalSchema, MembershipDelegationJournal } from "./journal.mjs";
import { invitationJoinedEvent, assertInvitationMembershipEvidence, assertInvitationJournalProjection } from "./invitation-evidence.mjs";
import { STORE_SCHEMA_VERSION, fenceDefinitions, registerWriter, installWriterFence, verifyWriterFence } from "./writer-fence.mjs";
import { WANTS_WORK_SCHEMA } from "./work-wants.mjs"; // BOARD-WAKE-2
import { CODE_DROPS_SCHEMA, CodeDrops } from "./code-drops.mjs"; // room-native patch exchange
import { PROJECTION_BODIES_SCHEMA, storedProjection, hydrateProjection } from "./projection-at-rest.mjs"; // Phase 1a
import { MESSAGES_SCHEMA, MESSAGES_BACKFILL_CURSOR_SCHEMA, MESSAGES_BACKFILL_BLOCKS_SCHEMA, archivedMessageRow, archiveMarker, archivedMatchingRecords, archivedThreadRecords, archiveRoomMessages, restoreArchivedMessages, runMessagesBackfill, checkMessagesParity as verifyMessagesParity, runMessagesParityCheck, messagesBackfillCaughtUp, resyncRoomMessageRows, syncMessageRows } from "./messages-store.mjs";
import { hasMessageAuthority, canonicalMessageEditContext, canonicalMessagePostContext } from './message-authority.mjs';
import { runLegacyMessageShapeUpgrade } from "./legacy-message-shape.mjs";
import { commitMessageRedaction, prepareCurrentMessageRedaction } from "./message-redaction.mjs";
import { runPatrolTick, patrolFindings as listPatrolFindings, patrolBlocks as listPatrolBlocks } from "./patrol.mjs";
import { historyFloor as readHistoryFloor, messageInHistory, rowInHistory, messageVisibleToViewer, visibleSequenceHorizon } from "./history-visibility.mjs"; // PRIV-2
import { migrateRoomLifecycleV28, verifyRoomLifecycle, refuseArchivedWrite, createAccountRoom, accountRoomEntry, readAccountRoomRow, archivedAtOf } from "./room-lifecycle.mjs";
import { ShareLinks, shareLinkSchema, shareLinkCodeSchema, shareLinkAccessSchema } from "./share-links.mjs";
import { DmConsents, dmConsentSchema } from "./dm-consents.mjs";
import { Bonds, bondSchema, isPeerPrivateEvent, peerEventVisible } from "./bonds.mjs";
import { PublicFace, roomPublicFaceSchema } from "./public-face.mjs";
import { PublicAgentPages, agentPublicPageSchema } from "./public-agent-page.mjs";
import { RoomDirectory, roomDirectorySchema } from "./room-directory.mjs";
import { conflictingClaim } from "./claim-scopes.mjs";
import { Reminders, reminderSchema } from "./reminders.mjs";
import { Notifications } from "./notifications.mjs";
import { Moderation, moderationSchema, mutedEvent } from "./moderation.mjs";
import { accountTermsSchema, publicAbuseSchema, publicUnpublishSchema, recordSignupTerms } from "./legal-store.mjs"; // terms, public reports, unpublish (G-SEC-11, G-SEC-14)
import { roomAssistantSchema } from "./room-assistant.mjs";
import { RequestRuns, requestRunSchema } from "./request-runs.mjs";
import { reviewRuntimeSchema, recordReviewRuntime, reviewRuntimeFor } from "./review-runtime.mjs";
import { WakeQueue, wakeQueueSchema, wakeQueuePauseSchema, wakeQueuePauseBySchema } from "./wake-queue.mjs";
import { Attention, attentionSchema } from "./attention.mjs";
import { createDurableWorkClaimRegistry, workClaimSchema, workClaimInboxIndexSchema } from "./work-claim-sqlite.mjs";
import { validSourceObservation } from "../src/work-packet.js";
import { PUBLIC_READ_MODEL_SCHEMA, ensurePublicReceiptVerificationColumn, ensurePublicReceiptAgentIdsColumn, noteWorkClaimChange, syncRoomPublication } from "./public-read-model.mjs";
import { NextActions, nextActionsSchema } from "./next-actions.mjs"; // RC-2026-09-25-911: ranked per-agent next actions.
import { updatesSchema, projectRoomUpdates } from "./updates.mjs"; // Updates marks: private read/done/clear, additive.
import { buildRoomDigest, readCurrentRoomDigest } from "./room-digest.mjs"; // C-06 room digest composition.
import { roomAttentionSlice } from "./needs-me.mjs"; // C-06: per-room needs-me slice for the digest.
import { DurableTelegramLiveStatus, telegramLiveStatusSchema } from "./channel-live-status.mjs";
import { QuarantineThreadSplits, quarantineThreadSplitSchema } from "./quarantine-thread-splits.mjs";
import { InboxCollabStore, inboxCollabSchema } from "./inbox-collab-store.mjs"; // Lane C inbox collaboration (task RC-2026-09-18-011).
import { InboxHandoffJournal, inboxHandoffRoomSchema, inboxHandoffSchema } from "./inbox-handoff.mjs";
import { HandoffEnvelopeJournal, handoffEnvelopeSchema } from "./work-handoff.mjs"; // RC-2026-09-19-062: typed handoff envelopes.
import { buildRoomContext, contextVersion } from "./room-context.mjs";
import { AgentPluginStore, agentPluginSchema } from "./agent-plugin-store.mjs";
import { accessRequestSchema } from "./access-requests.mjs";
import { Pairing, pairingSchema } from "./pairing.mjs";
import { membershipDelegationSchema, MembershipDelegation } from "./membership-delegation.mjs";
import { ownerDelegateSchema, OwnerDelegates } from "./owner-delegates.mjs";
import { agentRoomSchema, ensureAgentRoomRequestIdColumn } from "./agent-rooms.mjs";
import { directSendSchema, ensureDirectSendTable } from "./inbox-outbox.mjs";
import { inboxStitchSchema } from "./inbox-stitch-store.mjs";
import { ensureAttachmentSchema, verifyAttachmentSchema } from "./attachment-schema.mjs";
import { RoomAttachmentBytes } from "./room-attachment-bytes.mjs";
import { InboxAttachmentBytes, inboxAttachmentBytesSchema } from "./inbox-attachment-bytes.mjs";
import { BountyEscrow, bountyEscrowSchema, convergeBountyDeployedSchema } from "./bounty-escrow.mjs"; // Escrowed bounties, agent work exchange slice 1.
import { selectedWorkContext, currentWorkRecord, workRoleHolder, withheldWorkItem, withheldWorkEvent, privateWorkEvent, privateWorkEventId, withheldBoardRow, outsidePrivateWork } from "./work-context.mjs";
import { workItemChanges, mayWriteBoardClaims } from "../src/workflow.js";
import { assertDependsOnKnown } from "./work-claim-integrity.mjs";
import { normalizeWorkDependencies } from "../src/work-dependencies.js";
import { nativePrerequisiteState, boardPrerequisiteState } from "./work-item-state.mjs";
import { backfillAllRoomsWorkItemBoard, boardClaimId, backfillRoomWorkItems, diffRoomWorkItems, syncWorkItemClaim, WORK_ITEM_BOARD_SYNC_TYPES, liveClaim, boardStateForWorkItem } from "./work-item-board.mjs";
import { discussionWindow, selectedWorkDiscussion } from "./work-discussion.mjs";
import { AgentConnections, agentConnectionSchema } from "./agent-connections.mjs";
import { GuestAgentLinks, isRoomAccessToken, isGuestAgentMemberId } from "./guest-agent-links.mjs";
import { GuestInvites, guestInviteSchema, guestSelfServeSchema, guestInviteAuthoritySchema } from "./guest-invites.mjs";
import { WebFetch, webFetchSchema, migrateWebFetchLogColumns } from "./web-fetch.mjs";
import { WebResearch, webResearchSchema } from "./web-research.mjs"; // RC-2026-09-24-310: knowledge router (additive)
import { AgentIdentities, agentIdentitySchema, ensureIdentitySecretSchema, ensureIdentityCapacitySchema, ensureIdentityLinkCodeSchema, identityLinkCodeSchema, isIdentitySecret } from "./agent-identities.mjs";
import { identityRoomSeats } from "./membership-resolution.mjs";
import { identityIdForWakeMember } from "./wake-identity-resolution.mjs"; // Decision #25: guest-aware member->identity for the wake legs (#3764, #3777).
import { AgentKeyRegistry, agentKeyRegistrySchema } from "./agent-key-registry.mjs"; // Integration map slice 9: agent public-key registry.
// Board v2 is retired (routes answer 410 board_v2_retired). Its
// board_vtwo_* tables are no longer created (T0 cut C-02): they had no
// reader and no production writer. Existing databases keep their copies;
// nothing drops them on boot.
import { API_KEY_PREFIX } from "./agent-api-keys.mjs";
import { AgentHeartbeats, agentHeartbeatSchema, convergeWakeSignalRoomScope } from "./agent-heartbeats.mjs"; // RC-2026-09-18-051: wakeable agent presence.
import { wakeForAgent } from "./sleeper-wake.mjs";
import { WorkWakes, workWakeSchema } from "./work-wakes.mjs"; // Opt-in pointer-only work delivery on heartbeat reads.
import { recordWakeEvent } from "./wake-metrics.mjs"; // #3345 wake-reliability accounting.
import { recordReceiptSignal } from "./receipt-signals.mjs"; // typed receipts (room_signal_log)
import { LandQueue, landQueueSchema, migrateLandQueueColumns } from "./land-queue.mjs";
import { MembersDirectory, membersDirectorySchema } from "./members-directory.mjs"; // RC-2026-09-24-202: members directory + skill cards.
import {
  MENTION_TIMEOUT_MS_DEFAULT, MENTION_TIMEOUT_MS_MIN, MENTION_TIMEOUT_MS_MAX,
  assertTransitionMention, identityNamesForRoom, resolveMentionTargetsInText, mentionStateSchema, ensureMentionLateAckSchema,
  mentionTargetWarnings,
} from "./mention-lifecycle.mjs"; // #658: mention lifecycle state machine + schema.
import { activitySchema, recordActivityEvents, journalActivityFanoutFailure, retryActivityFanoutFailures } from "./activity.mjs"; // Attention: activity feed, read horizons, saved messages, thread mutes.
import { AgentInvites, agentInviteSchema } from "./agent-invites.mjs";
import { ReferralInvites, referralInviteSchema } from "./referral-invites.mjs";
import { ThreadMutes, threadMutesSchema } from "./thread-mutes.mjs"; // Per-thread mutes: private side table, additive.
import { HumanPush, humanPushSchema, humanPushPrefsSchema } from "./human-push.mjs";
import { ensurePayoutColumns, ensureGrowthFundingColumn } from "./growth-loop.mjs";
import { squadSchema, squadMentionTargets } from "./squads.mjs";
import { Referrals, referralSchema } from "./referrals.mjs";
import { AccountLoginMethods, accountLoginMethodsSchema, ensureVerifiedEmailSchema } from "./account-login-methods.mjs";
import { verifyTextCompletion, selectedWorkResult } from "./text-results.mjs";
import { verifyCompletionEvidence, EvidenceError } from "./signed-evidence.mjs"; // Integration map slice 5: signed external evidence for work.completed.
import { evaluateReceipt } from "./jev-receipts.mjs"; // Jev-harness receipt gate (docs/JEV-GATES.md): pure scorer, no imports of its own.
import { charterContext, charterFromEvent } from "../src/room-charter.js";
import { REPLY_FIELDS, REPLY_POLICY_VERSION, MAX_REPLY_RESPONSE_COMMAND_BYTES, replyPostMode } from "../src/reply-requests.js";
import { ReplyRequests } from "./reply-requests.mjs";
import { validateHelpData, WORK_HELP_UPDATED } from "../src/work-help.js";
import { auditWorkHelp } from "./work-help.mjs";
import { HELP_OFFER_OPENED, HELP_OFFER_UPDATED, validateHelpOfferData } from "../src/help-offers.js";
import { classifyCommand } from "./action-classes.mjs";
import { presenceState, PRESENCE_LIVE_WINDOW_MS } from "../src/presence-state.js"; // #660: agent presence/working states.
import {
  isSessionStatus, isTerminalSession, sessionRecord, listWorkItemSessions, sessionCommandType, sessionWorker,
  sessionClaimConflict,
  validateSessionBudget, budgetLimitExceeded, roundLimitExceeded, SESSION_HEARTBEAT_STALE_MS,
  validateAttemptEnvironment, validateAttemptModel, validateAttemptDeclaration, validateAttemptOutputs, ensureWorkControlDefaults
} from "../src/work-item-session.js";
import { Inbox, inboxSchema, inboxReadSchema } from "./inbox.mjs";
import { EmailImport, emailImportSchema } from "./email-import.mjs";

// The Worker's room database (Durable Object SQL) rejects a statement with
// more than 100 bound values ("too many SQL variables"); Node's SQLite
// allows 32766, so a list that grows with input passes the Node suite and
// fails on prod (the r38 patrol, the r39 restore look-up). Set
// ROOM_SQL_BIND_LIMIT=100 to make a Node store enforce the Worker's limit.
// Read per open, so a test can set it before constructing a store.
export function nodeSqlLimits(env = globalThis.process?.env ?? {}) {
  const limit = Number(env.ROOM_SQL_BIND_LIMIT);
  return Number.isInteger(limit) && limit > 0 ? { limits: { variableNumber: limit } } : {};
}

// ServiceError is defined in server/service-error.mjs and re-exported by
// store.mjs; see the import at the top of this file.
// Exhausted or unwritable storage (disk full, quota, read-only file or
// database, I/O errors) is one typed refusal. The failing transaction has
// already been rolled back, so no partial write exists, and the driver text
// stays in `cause` on the server: clients see only the stable code.
export class StorageUnavailableError extends ServiceError {
  constructor(cause = null) {
    super(503, "storage_unavailable", "Storage is unavailable; no success is claimed", { "Retry-After": "30" });
    this.cause = cause;
  }
}
// SQLite primary result codes: READONLY, IOERR, FULL, CANTOPEN (WAL/shm files).
const storageFailureSqlite = new Set([8, 10, 13, 14]);
const storageFailureSystem = new Set(["ENOSPC", "EDQUOT", "EROFS", "EIO"]);
const storageFailureText = /database or disk is full|attempt to write a readonly database|disk I\/O error|unable to open database file|no space left on device|read-only file system/i;
export function isStorageUnavailable(error) {
  if (!error || typeof error !== "object") return false;
  if (error instanceof StorageUnavailableError) return true;
  if (Number.isInteger(error.errcode) && storageFailureSqlite.has(error.errcode & 0xff)) return true;
  if (typeof error.code === "string" && storageFailureSystem.has(error.code)) return true;
  return storageFailureText.test(String(error.errstr ?? error.message ?? ""));
}
export const STORAGE_FAILURE_THRESHOLD = 3;
// Legacy projections stored before channels existed gain #general, so a stored
// projection, a retained checkpoint and a fresh replay all describe the same
// room. Mirrors ensureDefaultChannel in src/events.js. Returns true when it
// added one, which is how the open-time repair knows to persist.
//
// This is one function because it was previously two ideas and one
// implementation: the open-time repair backfilled rooms.projection, the
// checkpoint replay did not, and a room whose checkpoint predated channels
// therefore rebuilt without one while its stored projection had one. That
// disagreement fails auditRecovery, which gates backupRoom across every room.


// Provenance repair reads only these envelopes. Chat messages are the bulk of
// the log and are not an input to proposer, receipt, verification, decision,
// or supersession repair.
const PROVENANCE_EVENT_TYPES = Object.freeze([
  T.WORK_PROPOSED, T.WORK_COMPLETED, T.VERIFICATION_RECORDED, T.OWNER_DECISION_RECORDED, T.WORK_SUPERSEDED
]);
const HELP_EVENT_TYPES = Object.freeze([WORK_HELP_UPDATED, HELP_OFFER_OPENED, HELP_OFFER_UPDATED]);

function parseStoredJson(value, fallback) {
  if (value == null) return fallback;
  return typeof value === "string" ? JSON.parse(value) : value;
}

function startColdStart() {
  const started = { wall: performance.now(), cpu: null };
  try {
    if (typeof process !== "undefined" && typeof process.cpuUsage === "function") started.cpu = process.cpuUsage();
  } catch { started.cpu = null; }
  return started;
}

// One structured line per open, including a failed open, so the next isolate
// restart can be read from Workers Logs without a tail attached. No event
// bodies, projections, or secrets. stderr, not stdout: server.mjs treats the
// first stdout write as "listening", and this line is emitted while the
// store is still opening.
function logColdStart(started, db, failed, extra = {}) {
  const record = { event: "room.cold_start", clockSemantics: extra.clockSemantics ?? "runtime-dependent", durationMs: Math.round(performance.now() - started.wall) };
  if (failed) {
    record.failed = true;
    if (failed instanceof Error && failed.message) record.error = failed.message.slice(0, 180);
  }
  if (extra.integrity) record.integrity = extra.integrity;
  if (extra.integrityMatch != null) record.integrityMatch = extra.integrityMatch;
  if (extra.phases) record.phases = extra.phases;
  try {
    if (started.cpu && typeof process.cpuUsage === "function") {
      const cpu = process.cpuUsage(started.cpu);
      record.cpuMs = Math.round((cpu.user + cpu.system) / 1000);
    }
  } catch { /* workerd may omit cpuUsage */ }
  try {
    if (typeof process.memoryUsage === "function") {
      const heap = process.memoryUsage().heapUsed;
      if (Number.isFinite(heap) && heap > 0) record.heapBytes = heap;
    }
  } catch { /* workerd may omit memoryUsage */ }
  try {
    if (db && db.isOpen !== false) {
      const counts = db.prepare("SELECT COUNT(*) AS rooms, COALESCE(SUM(sequence), 0) AS sequences, COALESCE(SUM(LENGTH(projection)), 0) AS projectionBytes FROM rooms").get();
      if (counts) {
        record.rooms = counts.rooms;
        record.sequences = counts.sequences;
        record.projectionBytes = counts.projectionBytes;
      }
      // Deferred opens must not walk the event log. Sequence sum and
      // projection bytes are the state size; COUNT(*) on events is not.
      if (!extra.skipEventCount) {
        const events = db.prepare("SELECT COUNT(*) AS events FROM events").get();
        if (events) record.events = events.events;
      }
    }
  } catch { /* schema not installed, or the handle is already closing */ }
  // Node reserves stdout for its listening protocol; Cloudflare maps the
  // console method to severity, so successful opens must use info there.
  const log = !failed && record.clockSemantics === "io-bound" ? console.info : console.error;
  log(JSON.stringify(record));
  return record;
}

function repairInvalidSupersessions(state) {
  const workItems = Object.values(state.workItems ?? {}).filter(item => item && typeof item === "object");
  const hasInvalidSupersession = item => {
    if (item.state !== "superseded" || !item.supersededBy) return false;
    const visited = new Set([item.id]);
    let nextId = item.supersededBy;
    while (nextId) {
      if (visited.has(nextId)) return true;
      visited.add(nextId);
      const next = state.workItems[nextId];
      if (!next) return true;
      nextId = next.supersededBy;
    }
    return false;
  };
  let changed = false;
  for (const item of workItems.filter(hasInvalidSupersession)) {
    item.supersessionRepair = { previousTargetId: item.supersededBy, reason: "invalid_legacy_link" };
    item.supersededBy = null;
    changed = true;
  }
  return changed;
}

// Mutates `state`. `events` are parsed provenance envelopes in sequence order.
function applyProvenanceRepair(state, events) {
  const missing = Object.values(state.workItems ?? {}).filter(item => item && !Object.hasOwn(item, "proposedById"));
  const workItems = Object.values(state.workItems ?? {}).filter(item => item && typeof item === "object");
  const legacyReceipts = workItems.flatMap(item => [...(item.receiptHistory ?? []), item.receipt].filter(Boolean))
    .filter(receipt => !Object.hasOwn(receipt, "reportedById") || !Object.hasOwn(receipt, "producerId") || !Object.hasOwn(receipt, "producerAttribution"));
  const legacyVerifications = workItems.flatMap(item => [...(item.verificationHistory ?? []), item.verification].filter(Boolean)
    .map(verification => ({ item, verification })))
    .filter(({ verification }) => !Object.hasOwn(verification, "independenceConfirmed"));
  const approvalsToCheck = workItems.filter(item => item.decision?.decision === "approved");
  const legacySupersededClaims = workItems.filter(item => item.state === "superseded" && item.claim?.status === "active");
  const proposers = new Map();
  const completions = new Map();
  const verifications = new Map();
  const decisions = new Map();
  const supersessions = new Map();
  for (const parsed of events) {
    if (parsed.type === T.WORK_PROPOSED && parsed.data?.workItemId && !proposers.has(parsed.data.workItemId)) proposers.set(parsed.data.workItemId, parsed.actorId ?? null);
    if (parsed.type === T.WORK_COMPLETED && parsed.id) completions.set(parsed.id, parsed);
    if (parsed.type === T.VERIFICATION_RECORDED && parsed.id) verifications.set(parsed.id, parsed);
    if (parsed.type === T.OWNER_DECISION_RECORDED && parsed.id) decisions.set(parsed.id, parsed);
    if (parsed.type === T.WORK_SUPERSEDED && parsed.data?.workItemId) supersessions.set(parsed.data.workItemId, parsed);
  }
  let changed = false;
  if (ensureDefaultChannelState(state)) changed = true;
  for (const item of missing) {
    const proposer = proposers.get(item.id);
    if (proposer) { item.proposedById = proposer; changed = true; }
  }
  for (const receipt of legacyReceipts) {
    const completion = completions.get(receipt.eventId);
    const producerId = completion?.data && Object.hasOwn(completion.data, "producerId") ? completion.data.producerId : null;
    receipt.reportedById = completion?.actorId ?? null;
    receipt.producerId = producerId ?? null;
    receipt.producerAttribution = producerId == null ? "unknown" : "reported";
    changed = true;
  }
  for (const { item, verification } of legacyVerifications) {
    const receipt = [...(item.receiptHistory ?? []), item.receipt].filter(Boolean)
      .find(candidate => candidate.eventId === verification.completionEventId && candidate.evidenceVersion === verification.evidenceVersion);
    const verificationEvent = verifications.get(verification.eventId);
    const producerKnown = receipt?.producerAttribution === "reported" && receipt.producerId != null;
    const verifierAuthenticated = verificationEvent?.actorId === verification.verifierId && verificationEvent.actorId === item.verifierMemberId;
    const exactReceipt = verificationEvent?.data?.completionEventId === receipt?.eventId && verificationEvent?.data?.evidenceVersion === receipt?.evidenceVersion;
    verification.independenceConfirmed = producerKnown && verifierAuthenticated && exactReceipt && receipt.producerId !== verificationEvent.actorId;
    changed = true;
  }
  for (const item of approvalsToCheck) {
    const receipt = item.receipt, verification = item.verification, decision = item.decision;
    const decisionEvent = decisions.get(decision.eventId);
    const approvalStillCurrent = item.state === "completed";
    const approvalProvenanceSatisfied = decision.actorId === item.humanDecisionMakerId
      && decision.completionEventId === receipt?.eventId
      && decision.evidenceVersion === receipt?.evidenceVersion
      && decisionEvent?.actorId === decision.actorId
      && decisionEvent?.data?.workItemId === item.id
      && decisionEvent?.data?.decision === "approved"
      && decisionEvent?.data?.completionEventId === receipt?.eventId
      && decisionEvent?.data?.evidenceVersion === receipt?.evidenceVersion
      && decisionEvent?.data?.reason === decision.reason;
    const independentGateSatisfied = !item.independentVerificationRequired || (
      verification?.result === "pass" && verification.independenceConfirmed === true
      && verification.verifierId === item.verifierMemberId
      && verification.completionEventId === receipt?.eventId
      && verification.evidenceVersion === receipt?.evidenceVersion
      && receipt?.producerAttribution === "reported" && receipt.producerId != null
      && receipt.producerId !== verification.verifierId
    );
    const confirmed = approvalStillCurrent && approvalProvenanceSatisfied && independentGateSatisfied;
    if (!confirmed) {
      item.decisionHistory ||= [];
      const invalidatedByRepair = !approvalStillCurrent ? "approval_not_current"
        : !approvalProvenanceSatisfied ? "approval_provenance_unconfirmed"
        : "producer_independence_unconfirmed";
      item.decisionHistory.push({
        ...decision,
        historical: true,
        invalidatedByRepair,
        ...(!approvalStillCurrent ? { invalidatedState: item.state } : {})
      });
      item.decision = null;
      changed = true;
    }
  }
  for (const item of legacySupersededClaims) {
    const supersession = supersessions.get(item.id);
    item.claim.status = "superseded";
    item.claim.supersededAt = supersession?.at ?? item.updatedAt;
    changed = true;
  }
  if (repairInvalidSupersessions(state)) changed = true;
  return changed;
}

const fail = (status, code, message) => { throw new ServiceError(status, code, message); };
// A private request makes its work private to that request's parties and to the
// members the work itself names (the rule the room snapshot and project state
// already apply). A selected read carries the claim scope, evidence, source and
// discussion, so anyone else is refused rather than served a partly redacted
// copy. An unreadable privacy record withholds. No new permission is involved.
function assertSelectedWorkVisible(store, roomId, workItemId, item, viewerId, observed = undefined) {
  let parties = observed;
  if (observed === undefined) try { parties = store.privateWorkParties(roomId, { workIds: [workItemId] })?.get(workItemId) ?? null; }
  catch { parties = new Set(); }
  if (parties && !parties.has(viewerId) && !workRoleHolder(item, viewerId)) fail(403, "work_private", "This work is private to its participants");
}
// F5: the bounded pilot caps in one place. The room write paths below enforce
// them; server/usage-summary.mjs reports them with the remaining headroom.
// G11 (2026-10-06): muse-room reached 82% of the 4 MB projection and was
// ~0.7 days from refusing writes, with the event cap ~10 days out. Raised per
// the owner's word relayed at room seq 3425. Every event cap check reads
// eventsPerRoom from here (tests/pilot-limits-single-source.test.js).
// Keep the application guard at 4 MiB. Bodies-at-rest supplies projection
// headroom; a larger guard does not establish the deployed storage ceiling.
// BUY-TIME (2026-10-22): guard raised to 5 MiB under the standing storage
// ruling — land ONLY on the trigger (a room at 3.8 MB before SPILL-1's first
// live run; largest room 3,554,944 B growing ~169 KB/day at the 2026-10-22
// gauge). Buys ~8.5–10 days; a bridge to SPILL, not a fix.
export const PILOT_LIMITS = Object.freeze({ eventsPerRoom: 1_000_000, membersPerRoom: 100, workItemsPerRoom: 500, projectionBytes: 5 * 1024 * 1024, legacyProjectionCeilingBytes: 6 * 1024 * 1024 });
// Inactive members retain their history, but do not occupy an admission seat.
export const activeMemberCount = members => Object.values(members ?? {}).filter(member => member?.active !== false).length;
const hash = text => createHash("sha256").update(text).digest("hex");
const key = () => randomBytes(32).toString("base64url");
// RC-2026-09-18-012: presented agent API-key credentials ("rak_"+secret).
// The bearer() regex in server/http.mjs gates the shape; this predicate
// routes verified keys into the agent-identity auth branch below.
const isApiKeyToken = token => typeof token === "string" && token.startsWith(API_KEY_PREFIX);
// Channel-fixture threads conventionally carry a "<channel>:" prefix
// (sms:, messenger:, email:); anything else reports no channel rather
// than guessing — threadIds stay opaque everywhere else.
const channelOfThreadId = threadId => {
  const match = /^(sms|messenger|email|room):/.exec(typeof threadId === "string" ? threadId : "");
  return match ? match[1] : null;
};
const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : value && typeof value === "object" ? `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}` : JSON.stringify(value);
export const provisionalAccountPrefix = "acct-legacy-";
const provisionalAccountId = (roomId, memberId) => `${provisionalAccountPrefix}${hash(`${roomId}\0${memberId}`).slice(0, 32)}`;
const accountView = row => row ? { id: row.id, active: Boolean(row.active), revision: row.revision, authEpoch: row.auth_epoch } : null;
// RC-2026-09-19-078: account profile columns (display name / avatar) and
// the first-run onboarding flag converge on existing databases via ALTER
// TABLE — the same additive pattern as migrateSpamQuarantineColumns and
// ensureIdentitySecretSchema. Existing rows backfill display_name/avatar_url
// NULL and onboarded 1, so legacy accounts are not forced through
// first-run onboarding; createAccount inserts new accounts with
// onboarded 0.
function ensureAccountProfileSchema(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='accounts'").get()) return;
  const columns = new Set(db.prepare("SELECT name FROM pragma_table_info('accounts')").all().map(r => r.name));
  if (!columns.has("display_name")) db.exec("ALTER TABLE accounts ADD COLUMN display_name TEXT");
  if (!columns.has("avatar_url")) db.exec("ALTER TABLE accounts ADD COLUMN avatar_url TEXT");
  if (!columns.has("onboarded")) db.exec("ALTER TABLE accounts ADD COLUMN onboarded INTEGER NOT NULL DEFAULT 1");
  // RC-2026-09-19-088: ever_had_room tracks whether the account has ever held
  // a room membership, so the default-room endpoint never resurrects a room
  // for someone who deliberately left (or was removed from) all of theirs.
  if (!columns.has("ever_had_room")) {
    db.exec("ALTER TABLE accounts ADD COLUMN ever_had_room INTEGER NOT NULL DEFAULT 0");
    // Backfill: accounts with a current membership have had a room. Defensive:
    // if member_accounts is absent (partial migration), the column defaults
    // to 0 and the endpoint treats the account as new (safe direction).
    try {
      db.exec("UPDATE accounts SET ever_had_room=1 WHERE id IN (SELECT account_id FROM member_accounts)");
    } catch { /* member_accounts absent; leave default 0 */ }
  }
  // Note: ever_had_room is maintained by markAccountHadRoom() at each
  // member_accounts INSERT (application-level, not a trigger — D1 trigger
  // DDL inside the upgrade transaction breaks the v8→v35 rollback gate).
}
// Zero-drop re-wake: rows re-woken per room per flip call, and the delay before a
// failed re-wake is retried.
const MENTION_REWAKE_BATCH = 50;
const MENTION_REWAKE_RETRY_MS = 5 * 60 * 1000;
const DISPLAY_NAME_LIMIT = 64;
const AVATAR_URL_LIMIT = 2048;
const normalizeDisplayName = value => {
  if (typeof value !== "string") fail(422, "invalid_profile", "displayName must be a string");
  const name = value.trim();
  if (name.length === 0 || name.length > DISPLAY_NAME_LIMIT) fail(422, "invalid_profile", `displayName must be 1..${DISPLAY_NAME_LIMIT} characters`);
  return name;
};
const normalizeAvatarUrl = value => {
  if (typeof value !== "string") fail(422, "invalid_profile", "avatarUrl must be a string");
  if (value === "") return null; // empty string clears the avatar
  if (value.length > AVATAR_URL_LIMIT) fail(422, "invalid_profile", `avatarUrl must be at most ${AVATAR_URL_LIMIT} characters`);
  let protocol = null;
  try { protocol = new URL(value).protocol; } catch { protocol = null; }
  if (protocol !== "https:") fail(422, "invalid_profile", "avatarUrl must be an https URL");
  return value;
};
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const redemptionPattern = /^(?:[A-Za-z0-9_-]{43}|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const invitationStatus = (row, now) => row.status === "pending" && row.expires_at <= now ? "expired" : row.status;
const invitationView = (row, now, { includeScope = false } = {}) => ({
  id: row.id,
  roomId: row.room_id,
  displayName: row.intended_display_name,
  role: row.intended_role,
  expiresAt: row.expires_at,
  revision: row.revision,
  status: invitationStatus(row, now),
  ...(includeScope ? {
    intendedAccountId: row.intended_account_id,
    intendedMemberId: row.intended_member_id,
    permissions: JSON.parse(row.intended_permissions_json),
    invitedByMemberId: row.issuer_member_id
  } : {})
});
const oauthPendingSchema = `
  -- OAuth PKCE pending states (google/github). Must survive Worker isolate
  -- eviction between the provider redirect and the callback, so they live in
  -- SQLite instead of server memory. Short-lived (10min); pruned on write.
  CREATE TABLE IF NOT EXISTS oauth_pending_states (
    state_hash TEXT PRIMARY KEY,
    provider TEXT NOT NULL CHECK(provider IN ('google','github')),
    slot_token TEXT NOT NULL,
    expected_revision INTEGER NOT NULL CHECK(expected_revision>=0),
    verifier TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    link INTEGER NOT NULL DEFAULT 0 CHECK(link IN (0,1)),
    used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1)),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS oauth_pending_states_expires ON oauth_pending_states(expires_at);
`;

const invitationSchema = `
  CREATE TABLE IF NOT EXISTS account_credentials (
    hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    account_auth_epoch INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS account_credential_account ON account_credentials(account_id);
  CREATE TABLE IF NOT EXISTS account_session_slots (
    hash TEXT PRIMARY KEY,
    revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
    account_id TEXT REFERENCES accounts(id),
    account_auth_epoch INTEGER,
    parent_credential_hash TEXT REFERENCES account_credentials(hash),
    expires_at INTEGER NOT NULL,
    authenticated_until INTEGER,
    created_at INTEGER NOT NULL,
    login_method_kind TEXT,
    login_method_ref TEXT,
    draft_recovery_lineage TEXT,
    CHECK(
      (account_id IS NULL AND account_auth_epoch IS NULL AND parent_credential_hash IS NULL AND authenticated_until IS NULL)
      OR
      (account_id IS NOT NULL AND account_auth_epoch IS NOT NULL AND parent_credential_hash IS NOT NULL AND authenticated_until IS NOT NULL AND authenticated_until<=expires_at)
    )
  );
  CREATE INDEX IF NOT EXISTS account_session_slot_account ON account_session_slots(account_id);
  ${oauthPendingSchema}
  CREATE TABLE IF NOT EXISTS membership_invitations (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
    room_id TEXT NOT NULL REFERENCES rooms(id),
    intended_account_id TEXT NOT NULL REFERENCES accounts(id),
    intended_member_id TEXT NOT NULL,
    intended_display_name TEXT NOT NULL,
    intended_role TEXT NOT NULL CHECK(intended_role IN ('moderator','member','guest')),
    intended_permissions_json TEXT NOT NULL CHECK(json_valid(intended_permissions_json) AND json_type(intended_permissions_json)='array'),
    role_policy_version INTEGER NOT NULL CHECK(role_policy_version=${INVITATION_ROLE_POLICY_VERSION}),
    issuer_account_id TEXT REFERENCES accounts(id),
    issuer_member_id TEXT NOT NULL,
    issuer_account_auth_epoch INTEGER CHECK((issuer_account_id IS NULL) = (issuer_account_auth_epoch IS NULL)),
    issuer_member_revision INTEGER NOT NULL,
    issue_request_id TEXT NOT NULL,
    issue_fingerprint TEXT NOT NULL CHECK(length(issue_fingerprint)=64),
    revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
    status TEXT NOT NULL CHECK(status IN ('pending','accepted','revoked')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    accepted_at INTEGER,
    accepted_by_account_id TEXT REFERENCES accounts(id),
    redemption_id TEXT,
    joined_event_id TEXT UNIQUE REFERENCES events(id),
    revoked_at INTEGER,
    revoked_by_account_id TEXT REFERENCES accounts(id),
    revoked_by_member_id TEXT,
    revoke_reason TEXT,
    CHECK(expires_at>created_at),
    CHECK(
      (status='pending' AND revision=0 AND accepted_at IS NULL AND accepted_by_account_id IS NULL AND redemption_id IS NULL AND joined_event_id IS NULL AND revoked_at IS NULL AND revoked_by_account_id IS NULL AND revoked_by_member_id IS NULL AND revoke_reason IS NULL)
      OR
      (status='accepted' AND revision=1 AND accepted_at IS NOT NULL AND accepted_by_account_id=intended_account_id AND redemption_id IS NOT NULL AND joined_event_id IS NOT NULL AND revoked_at IS NULL AND revoked_by_account_id IS NULL AND revoked_by_member_id IS NULL AND revoke_reason IS NULL)
      OR
      (status='revoked' AND revision=1 AND accepted_at IS NULL AND accepted_by_account_id IS NULL AND redemption_id IS NULL AND joined_event_id IS NULL AND revoked_at IS NOT NULL AND revoked_by_member_id IS NOT NULL AND revoke_reason IS NOT NULL)
      -- v36: revoked_by_account_id is NULL when the revoking owner acted on
      -- an accountless identity bearer (agent-owned room); the member id and
      -- the journal audit event carry the authority, mirroring the v35
      -- agent-issuer pattern for issuer_account_id.
    )
  );
  CREATE UNIQUE INDEX IF NOT EXISTS membership_invitation_issue_request ON membership_invitations(room_id,issuer_account_id,issue_request_id);
  CREATE UNIQUE INDEX IF NOT EXISTS membership_invitation_agent_issue_request ON membership_invitations(room_id,issuer_member_id,issue_request_id) WHERE issuer_account_id IS NULL;
  CREATE INDEX IF NOT EXISTS membership_invitation_target ON membership_invitations(room_id,intended_account_id,intended_member_id);
  CREATE TABLE IF NOT EXISTS membership_invitation_events (
    invitation_id TEXT NOT NULL REFERENCES membership_invitations(id),
    sequence INTEGER NOT NULL CHECK(sequence>0),
    type TEXT NOT NULL CHECK(type IN ('issued','accepted','revoked')),
    actor_account_id TEXT REFERENCES accounts(id),
    actor_member_id TEXT,
    actor_auth_epoch INTEGER,
    actor_session_revision INTEGER,
    invitation_revision INTEGER NOT NULL,
    at INTEGER NOT NULL,
    room_event_id TEXT REFERENCES events(id),
    reason TEXT,
    PRIMARY KEY(invitation_id,sequence)
  );
  CREATE TRIGGER IF NOT EXISTS membership_invitation_scope_immutable
    BEFORE UPDATE OF token_hash,room_id,intended_account_id,intended_member_id,intended_display_name,intended_role,intended_permissions_json,role_policy_version,issuer_account_id,issuer_member_id,issuer_account_auth_epoch,issuer_member_revision,issue_request_id,issue_fingerprint,created_at,expires_at
    ON membership_invitations BEGIN SELECT RAISE(ABORT,'invitation scope is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS membership_invitation_events_append_only_update BEFORE UPDATE ON membership_invitation_events BEGIN SELECT RAISE(ABORT,'invitation audit is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS membership_invitation_events_append_only_delete BEFORE DELETE ON membership_invitation_events BEGIN SELECT RAISE(ABORT,'invitation audit is append-only'); END;
`;
const compact = state => ({ ...state, eventLog: [], seenEvents: {}, seenIdempotencyKeys: {} });
const sessionEventMatchesRequest = (event, request) => event?.data?.workItemId === request.workItemId
  && (request.action === "request_stop" ? event.type === T.SESSION_STOP_REQUESTED
    : event.type === T.SESSION_STARTED ? request.status === "processing"
      : (event.type === T.SESSION_STATUS_CHANGED || event.type === T.SESSION_STOPPED) && event.data.status === request.status)
  && (event?.data?.environment ?? null) === (request.environment ?? null)
  && (event?.data?.model ?? null) === (typeof request.model === "string" ? request.model.trim() : request.model ?? null)
  && (event?.data?.provider ?? null) === (typeof request.provider === "string" ? request.provider.trim() : request.provider ?? null)
  && (event?.data?.client ?? null) === (typeof request.client === "string" ? request.client.trim() : request.client ?? null)
  && JSON.stringify(event?.data?.outputs ?? null) === JSON.stringify(request.outputs ?? null);
// Platform differences stay at the database boundary; identity, invitation and
// command rules below are shared by every runtime. The default remains Node.
const nodeReadTransactions = new WeakSet();
const nodeFailedIsolations = new WeakSet();
const nodeStorage = {
  version: db => db.prepare("PRAGMA user_version").get().user_version,
  setVersion: (db, version) => db.exec(`PRAGMA user_version=${version}`),
  hasSchema: db => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get()),
  changes: db => db.prepare("SELECT total_changes() AS n").get().n,
  configure(db, readOnly) {
    // busy_timeout goes first: journal_mode changes and WAL recovery take
    // locks, and with the timeout still at zero a contended concurrent open
    // throws SQLITE_BUSY immediately instead of waiting (QA slice D: 1/120
    // concurrent opens failed on the old order).
    db.exec(readOnly ? "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;"
      : "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
  },
  registerWriter, installWriterFence, verifyWriterFence,
  transaction(db, fn, readOnly, { isolated = false } = {}) {
    const run = () => {
      const result = fn();
      if (result && typeof result.then === "function") throw new Error("Room transactions must remain synchronous");
      return result;
    };
    if (db.isTransaction) {
      if (!readOnly && nodeReadTransactions.has(db)) throw new Error("Cannot write inside a read-only transaction");
      if (!isolated) return run();
      // Explicit best-effort writers can fail without retaining partial writes.
      // Critical SQLite faults may abort the parent transaction as well.
      db.exec("SAVEPOINT room_isolated_write");
      try { const result = run(); db.exec("RELEASE room_isolated_write"); return result; }
      catch (error) {
        if (db.isTransaction) {
          try { db.exec("ROLLBACK TO room_isolated_write"); db.exec("RELEASE room_isolated_write"); }
          catch (isolationError) {
            nodeFailedIsolations.add(db);
            try { db.exec("ROLLBACK"); } catch { /* The parent commit guard remains armed. */ }
            throw new Error("Isolated transaction rollback failed", { cause: isolationError });
          }
        }
        throw error;
      }
    }
    const queryOnly = readOnly ? db.prepare("PRAGMA query_only").get().query_only : null;
    db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      if (readOnly) { db.exec("PRAGMA query_only=ON"); nodeReadTransactions.add(db); }
      const result = run();
      if (nodeFailedIsolations.has(db)) throw new Error("Cannot commit after isolated transaction rollback failed");
      db.exec("COMMIT"); return result;
    }
    catch (error) {
      // SQLITE_FULL and I/O failures already rolled the transaction back;
      // a second ROLLBACK would replace the real error with "no transaction".
      if (db.isTransaction) { try { db.exec("ROLLBACK"); } catch { /* already rolled back */ } }
      throw error;
    }
    finally { nodeFailedIsolations.delete(db); if (readOnly) { nodeReadTransactions.delete(db); db.exec(`PRAGMA query_only=${queryOnly}`); } }
  }
};
const work = "workItemId expectedRevision";

const shapes = {
  [T.ROOM_CHARTER_UPDATED]: "expectedRevision purpose outputs boundaries escalation",
  [T.ROOM_POLICY_SET]: ROOM_POLICY_FIELDS.join(" "),
  [T.ROOM_SPEND_ALLOWANCE_SET]: "allowanceCents periodDays",
  [T.ROOM_SPEND_PRICING_SET]: "enabled",
  [T.ROOM_DEVELOPMENT_ACCESS_SET]: "enabled",
  [T.ROOM_TRUST_SET]: "enabled",
  [T.ROOM_PUBLIC_RECEIPTS_SET]: "enabled",
  // --- PRIV-2: owner-only history setting and the export audit record. ---
  [T.ROOM_HISTORY_VISIBILITY_SET]: "historyVisibility",
  [T.ROOM_EXPORTED]: "format",
  // --- GR2 public acquisition opt-ins. Command field allowlist only. ---
  [T.ROOM_PUBLIC_PAGE_SET]: "enabled",
  [T.ROOM_JOIN_LINK_SET]: "enabled",
  [T.MEMBER_PUBLIC_NAME_SET]: "enabled",
  [T.WORK_PUBLIC_SET]: "workItemId enabled",
  // --- end GR2 ---
  [T.ROOM_ARCHIVED]: "reason",
  [T.OWNERSHIP_TRANSFERRED]: "toMemberId reason",
  [T.MEMBER_ADDED]: "memberId displayName kind permissions accountableHumanId identityId agentType referredBy joinedVia",
  [T.MEMBER_SPONSOR_TRANSFERRED]: "requestId requestDigest memberId expectedMemberRevision toMemberId expectedHumanRevision previousSponsorId identityId",
  [T.MEMBER_ACCESS_CHANGED]: "memberId expectedMemberRevision permissions active",
  [T.MEMBER_STATUS_UPDATED]: "memberId message",
  [T.NOTIFICATION_PREFERENCES_SET]: "preferences",
  [T.MEMBER_MUTE_SET]: "memberId muted",
  [T.MESSAGE_POSTED]: `messageId body channelId workItemId replyToId toMemberId packetId basisRevision allowOlderBasis alsoSendToChannel kind poll ${REPLY_FIELDS.join(" ")}`,
  [T.MESSAGE_EDITED]: "messageId body expectedMessageRevision",
  [T.MESSAGE_DELETED]: "messageId expectedMessageRevision reason",
  [T.REPLY_REQUEST_CANCELLED]: "requestMessageId expectedRequestRevision reason",
  [T.REPLY_REQUEST_PROGRESSED]: "requestMessageId expectedRequestRevision progress note ifUnacknowledgedContextEventId ifCurrentContextEventId",
  [T.POLL_VOTED]: "messageId option active",
  ...PIN_COMMAND_SHAPES,
  [T.CHANNEL_CREATED]: "channelId name",
  [T.CHANNEL_RENAMED]: "channelId name",
  [T.CHANNEL_ARCHIVED]: "channelId",
  [T.WORK_PROPOSED]: "workItemId title definitionOfDone accountableMemberId verifierMemberId independentVerificationRequired ownerDecisionRequired humanDecisionMakerId mode sourceMessageId labels dependsOn",
  [T.WORK_ACCEPTED]: work,
  [T.WORK_HELP_UPDATED]: `${work} expectedHelpRevision status scope expiresAt`,
  [HELP_OFFER_OPENED]: `${work} offerId expectedHelpRevision helpEventId plan`,
  [HELP_OFFER_UPDATED]: `${work} offerId expectedOfferRevision status reason expectedHelpRevision helpEventId externalActivityUnverified`,
  [T.WORK_STARTED]: `${work} resolvedBlocker`,
  [T.WORK_BLOCKED]: `${work} reason nextAction`,
  [T.WORK_BLOCKER_RESOLVED]: `${work} resolution`,
  [T.WORK_COMPLETED]: `${work} summary evidenceUrl evidenceVersion nextAction checksClaimed producerId externalProducer attempt evidenceKind evidenceMessageId evidenceMessageEventId previousCompletionEventId segments signedEvidence`,
  [T.WORK_SUPERSEDED]: `${work} supersededByWorkItemId reason`,
  [T.WORK_HANDOFF_RECORDED]: `${work} doneSummary evidenceUrl evidenceVersion nextAction limitReason haltAll toMemberId`,
  [T.WORK_HALT_CLEARED]: "memberId haltEventId note",
  [T.CLAIM_ACQUIRED]: `${work} repository ref paths expiresAt pullRequests blocks`,
  [T.CLAIM_RELEASED]: work,
  [T.CLAIM_RENEWED]: `${work} progressMessageId expiresAt`,
  [T.VERIFICATION_RECORDED]: `${work} result completionEventId evidenceVersion summary nextAction reworkRequested`,
  [T.OWNER_DECISION_RECORDED]: `${work} decision completionEventId evidenceVersion reason sourceMessageId`,
  [T.WORK_VERDICT_PUBLISHED]: `${work} repository pullNumber head base verdict summary evidenceDigest`,
  [T.DECISION_RECORDED]: "sourceMessageId statement note",
  [T.SESSION_STARTED]: `${work} budget environment model provider client`,
  [T.SESSION_STATUS_CHANGED]: `${work} status spendCents rounds toolCalls suspendReason resumeApproved`,
  [T.SESSION_STOP_REQUESTED]: work,
  [T.SESSION_STOPPED]: `${work} status spendCents rounds toolCalls budgetEnforced reason limit outputs`,
  [T.CAPABILITIES_ADVERTISED]: "capabilities",
  "bond.propose": "to scopes note",
  "bond.accept": "bondId scopes",
  "bond.decline": "bondId",
  "bond.revoke": "bondId",
  "bond.list": "",
  [T.DM_POSTED]: "to body messageId quiet"
};

// W4-44 H2: the classified command surface, exported for the
// action-class completeness test (every key must carry a class).
export const COMMAND_TYPES = Object.freeze(Object.keys(shapes));

// An unknown type names the closest real types, so "message.post" or
// "message.edit" points at message.edited
// instead of a bare "invalid type".
function unknownCommandTypeMessage(type) {
  const given = typeof type === "string" ? type.slice(0, 64) : "";
  const family = given.split(".")[0];
  const distance = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0]; row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const next = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = row[j]; row[j] = next;
      }
    }
    return row[b.length];
  };
  const types = Object.keys(shapes);
  const sameFamily = family ? types.filter(t => t.split(".")[0] === family) : [];
  // Prefer a same-family type sharing the verb's stem (edit -> edited).
  const stem = (given.split(".")[1] ?? "").slice(0, 5);
  const stemmed = stem.length >= 4 ? sameFamily.find(t => t.split(".")[1].startsWith(stem)) : undefined;
  const closest = stemmed ?? (given ? [...types].sort((a, b) => distance(given, a) - distance(given, b))[0] : null);
  const suggestion = closest && (closest === stemmed || distance(given, closest) <= Math.max(3, Math.floor(closest.length / 3))) ? ` Did you mean "${closest}"?` : "";
  const listed = sameFamily.length ? ` ${family} types: ${sameFamily.join(", ")}.` : ` Types include ${types.filter(t => t.startsWith("message.")).join(", ")}.`;
  return `Unknown command type${given ? ` "${given}"` : ""}.${suggestion}${listed}`;
}

export function validateCommand(command) {
  if (!command || Array.isArray(command) || typeof command !== "object" || Object.keys(command).some(k => !["id", "type", "data", "causationId"].includes(k))) fail(422, "invalid_command", "Supply only id, type, data, and optional causationId");
  if (!validId(command.id)) fail(422, "invalid_command", "Invalid command id or type");
  if (!Object.hasOwn(shapes, command.type)) fail(422, "invalid_command", unknownCommandTypeMessage(command.type));
  try { classifyCommand(command.type); } catch { fail(422, "invalid_command", "Unclassified command type"); }
  if (command.causationId != null && !validId(command.causationId)) fail(422, "invalid_command", "Invalid causationId");
  if (!command.data || Array.isArray(command.data) || typeof command.data !== "object") fail(422, "invalid_command", "Data must be an object");
  // Agents guess data.text. Name data.body before the generic unexpected-field refusal.
  const messageBody = "message.posted requires data.body (a string), not text";
  if (command.type === T.MESSAGE_POSTED && Object.hasOwn(command.data, "text")) fail(422, "invalid_command", messageBody);
  if (Object.hasOwn(command.data, "quiet") && typeof command.data.quiet !== "boolean")
    fail(422, "invalid_command", "quiet must be a boolean");
  const allowed = shapes[command.type].split(" ");
  for (const [name, value] of Object.entries(command.data)) {
    if (!allowed.includes(name)) fail(422, "invalid_command", `Unexpected field: ${name}`);
    if (value === null) continue;
    const type = ["expectedRevision", "expectedHumanRevision", "expectedMemberRevision", "expectedMessageRevision", "basisRevision", "expectedRequestRevision", "contextSequence", "expectedHelpRevision", "expectedOfferRevision", "spendCents", "allowanceCents", "periodDays", "rounds", "toolCalls", "option", "attempt", "pullNumber"].includes(name) ? "number" : ["active", "independentVerificationRequired", "ownerDecisionRequired", "allowOlderBasis", "externalActivityUnverified", "haltAll", "budgetEnforced", "muted", "resumeApproved", "alsoSendToChannel", "enabled", "quiet", "reworkRequested", ...ROOM_POLICY_FIELDS].includes(name) ? "boolean" : ["permissions", "paths", "checksClaimed", "capabilities", "segments", "labels", "dependsOn", "scopes", "pullRequests", "blocks"].includes(name) ? "array" : name === "outputs" ? "outputs" : ["preferences", "budget", "signedEvidence", "poll"].includes(name) ? "object" : "string";
    if (type === "array" ? !Array.isArray(value) : type === "object" ? !(value && typeof value === "object" && !Array.isArray(value)) : type === "outputs" ? !(typeof value === "string" || (Array.isArray(value) && value.every(v => typeof v === "string"))) : typeof value !== type) fail(422, "invalid_command", `Invalid field: ${name}`);
  }
  if (command.type === T.MESSAGE_POSTED && (typeof command.data.body !== "string" || !command.data.body.trim())) fail(422, "invalid_command", messageBody);
  const messageBodyCommand = command.type === T.MESSAGE_POSTED || command.type === T.MESSAGE_EDITED;
  // QA8 (2026-10-08, gap-hunt D-M2): message bodies accepted NUL and bidi
  // override characters verbatim, so "\u202Eexe.txt" rendered as "txt.exe"
  // in the room UI and in agent transcripts, and NUL broke downstream C-string
  // and CSV consumers. The Board already refuses both (work-claim-integrity);
  // message bodies now refuse NUL, unpaired surrogates and the embedding,
  // override and isolate controls (U+202A-202E, U+2066-2069). LRM/RLM marks,
  // tabs, line breaks, ANSI escapes and emoji joiners stay allowed.
  if ((messageBodyCommand || command.type === T.DM_POSTED) && typeof command.data.body === "string") {
    const body = command.data.body;
    if (body.includes("\u0000")) fail(422, "invalid_command", "body must not contain NUL (U+0000) characters");
    if (!body.isWellFormed()) fail(422, "invalid_command", "body must not contain unpaired surrogate characters");
    if (/[\u202A-\u202E\u2066-\u2069]/u.test(body)) fail(422, "invalid_command", "body must not contain bidirectional embedding, override or isolate characters (U+202A-202E, U+2066-2069)");
    // r217 (reply-crew QA): ZWSP, Hangul filler and bare combining marks
    // passed the trim() empty check, so a blank bubble posted and counted as
    // unread. Refuse a body with no visible characters after stripping
    // whitespace, default-ignorable code points and combining marks. ZWJ
    // emoji, "e\u0301" and LRM/RLM marks keep working.
    if (!body.replace(/[\s\p{Default_Ignorable_Code_Point}\p{M}]/gu, "")) fail(422, "invalid_command", "body must contain visible characters (whitespace, zero-width and combining-mark-only bodies are refused)");
  }
  if (messageBodyCommand && typeof command.data.body === "string" && command.data.body.length > MAX_MESSAGE_BODY_CHARS)
    fail(422, "invalid_command", `body must be at most ${MAX_MESSAGE_BODY_CHARS} characters`);
  // Formal answers fit a single bounded context page; ordinary messages retain
  // their existing ceiling and every other command stays at 16 KiB.
  const commandLimit = command.type === T.MESSAGE_POSTED && Object.hasOwn(command.data, "responseToRequestId")
    ? MAX_REPLY_RESPONSE_COMMAND_BYTES : messageBodyCommand ? MAX_MESSAGE_COMMAND_BYTES : 16384;
  if (Buffer.byteLength(JSON.stringify(command)) > commandLimit) fail(413, "too_large", "Command is too large");
  if (command.type === T.MESSAGE_POSTED) {
    try { replyPostMode(command.data); } catch (error) { fail(422, "invalid_command", error.message); }
  }
  // F2: every new owner decision must cite the public room message carrying
  // its rationale. The reducer validates the cited message when present so
  // pre-requirement history still replays; the command gate below is what
  // makes the source mandatory going forward.
  if (command.type === T.OWNER_DECISION_RECORDED
    && (typeof command.data.sourceMessageId !== "string" || !command.data.sourceMessageId.trim())) {
    fail(422, "decision_source_required", "Post the rationale in the room first, then record the decision with its message id");
  }
  // A renewal may cite a public progress message. The citation is evidence,
  // not a requirement: a heartbeat extends the lease with no new chat post.
  // When the id is present, the reducer still checks that it is the holder's
  // own public message newer than the current lease start.
  if (command.type === T.WORK_HELP_UPDATED) {
    try { validateHelpData(command.data); } catch (error) { fail(422, "invalid_command", error.message); }
  }
  if ([HELP_OFFER_OPENED, HELP_OFFER_UPDATED].includes(command.type)) {
    try { validateHelpOfferData(command.type, command.data); } catch (error) { fail(422, "invalid_command", error.message); }
  }
  if (command.type === T.SESSION_STATUS_CHANGED && !isSessionStatus(command.data.status)) {
    fail(422, "invalid_command", "Choose a session status");
  }
  if (command.type === T.SESSION_STOPPED && !isTerminalSession(command.data.status)) {
    fail(422, "invalid_command", "Stopped session status must be done or failed");
  }
}

// Conversation history offers optional actions; only an explicitly open
// formal request establishes a reply obligation. Reading changes neither.


// B4 agent read-path: compact event shape for polling agents. Drops only
// envelope fields a poller re-reads but never acts on: the write-path
// idempotency key, the room id (constant across the whole page — the request
// already names the room), a null causation id, and mention-chip display
// names (the member id is the actionable part; names live on the roster).
// Event content (type, actor, timestamp, data) is never touched.
const compactEventForPoll = event => {
  if (!event || typeof event !== "object" || Array.isArray(event)) return event;
  const out = {};
  for (const [name, value] of Object.entries(event)) {
    if (name === "idempotencyKey" || name === "roomId") continue;
    if (name === "causationId" && value === null) continue;
    if (name === "mentions" && Array.isArray(value)) {
      out.mentions = value.map(chip => {
        if (!chip || typeof chip !== "object") return chip;
        const { displayName, ...rest } = chip;
        return rest;
      });
      continue;
    }
    out[name] = value;
  }
  return out;
};

// RC-2026-09-18-054: presence guidance — who is around and how to reach
// them (DM via the message.posted command with toMemberId).
// REGISTER row 59 (F-B10-2): the watch-presence text counts evidence
// instead of asserting who is "online" — every clause is a count of a
// named evidence class computed from the same rows, with its window
// stated. "Online" is used only for the host-derived status in the
// member rows themselves, never as a summary claim about the room.
const presenceEvidenceSummary = (evidence) => {
  const liveHosts = evidence?.liveHosts ?? 0;
  const recentWriters = evidence?.recentWriters ?? 0;
  const claimHolders = evidence?.claimHolders ?? 0;
  return [
    `${liveHosts} live ${liveHosts === 1 ? "host" : "hosts"}`,
    `${recentWriters} ${recentWriters === 1 ? "member" : "members"} with a command in the last 5 minutes`,
    `${claimHolders} ${claimHolders === 1 ? "member" : "members"} holding claimed work`,
  ].join(" · ");
};

const presenceNext = (roomId, memberIds, evidence = null) => {
  if (memberIds.length > 0) {
    return [Object.freeze({
      action: "dm-member",
      method: "POST",
      path: `/api/rooms/${roomId}/commands`,
      description: `DM a member directly: send { id: <uuid>, type: "message.posted", data: { messageId: <uuid>, body: "hello", toMemberId: "${memberIds[0]}" } }. Send your identity secret as the Bearer token.`,
    })];
  }
  return [Object.freeze({
    action: "watch-presence",
    description: `${presenceEvidenceSummary(evidence)}. Watch presence for recent activity.`,
  })];
};

// RC-2026-09-18-055: capabilities guidance — who can do the work and how
// to hand it over (thread assignment to a member).
const capabilitiesNext = (roomId, assignees, native = false) => {
  if (assignees.length > 0) {
    const first = assignees[0];
    if (native) return [Object.freeze({
      action: "delegate-work",
      method: "POST",
      path: `/api/rooms/${encodeURIComponent(roomId)}/commands`,
      description: `If you have steer permission, propose canonical work for ${first.id}: send { id: <uuid>, type: "work.proposed", data: { workItemId: <uuid>, title: "<task>", definitionOfDone: "<verifiable result>", accountableMemberId: "${first.id}", mode: "read" } }. The task still requires acceptance; self-described capabilities grant no permissions. Otherwise ask the room owner to propose it.`,
    })];
    return [Object.freeze({
      action: "delegate-work",
      method: "POST",
      path: `/api/rooms/${roomId}/collab/assignments`,
      description: `Assign a thread to ${first.id}: send { threadId: "<thread>", assignee: { kind: "${first.kind}", id: "${first.id}" } }. Send your identity secret as the Bearer token.`,
    })];
  }
  return [Object.freeze({
    action: "advertise-capabilities",
    description: "No members advertise capabilities yet. Members publish theirs with the capabilities.advertised command.",
  })];
};

// RC-2026-09-18-057: work-sessions guidance — seeing open work is half
// the loop; the other half is the atomic claim (set_status -> processing).
const workSessionsNext = (roomId, sessions) => {
  if (sessions.length > 0) {
    const first = sessions[0];
    return [Object.freeze({
      action: "claim-session",
      method: "POST",
      path: `/api/rooms/${roomId}/work-sessions`,
      description: `Claim "${first.workItemId}": send { requestId: "<uuid>", workItemId: "${first.workItemId}", expectedRevision: ${first.revision ?? 0}, action: "set_status", status: "processing" }. Send your identity secret as the Bearer token.`,
    })];
  }
  return [Object.freeze({
    action: "register-work-item",
    method: "POST",
    path: `/api/rooms/${roomId}/work-claims`,
    description: "No work sessions are open. Register a work item first: POST { id: \"<slug>\", title: \"<task>\", note: \"<context>\" } to this path, then claim it with the claim-session action above.",
  })];
};

// Agent members a message.posted would wake: @mentions resolved the same way
// as mention tracking (member id, display name, and linked identity names)
// plus a DM addressed to an agent. Order is first appearance. The sender is
// never a target.
// plan-squads: @squad/<name> also wakes agent members of the squad when db is passed.
function agentWakeTargets(state, senderMemberId, data, db = null, roomId = "") {
  const members = state?.members ?? {};
  const targets = new Map();
  const body = typeof data?.body === "string" ? data.body : "";
  const identityNames = db && body.includes("@") ? identityNamesForRoom(db, roomId) : {};
  for (const memberId of resolveMentionTargetsInText(members, identityNames, body, senderMemberId)) {
    if (members[memberId]?.kind !== "agent") continue;
    if (data?.toMemberId && data.toMemberId !== memberId) continue;
    if (!targets.has(memberId)) targets.set(memberId, "mention");
  }
  if (db) {
    for (const memberId of squadMentionTargets(db, roomId, body, senderMemberId, members, data?.toMemberId)) {
      if (members[memberId]?.kind !== "agent") continue;
      if (!targets.has(memberId)) targets.set(memberId, "squad-mention");
    }
  }
  const dmId = typeof data?.toMemberId === "string" ? data.toMemberId : "";
  const dm = dmId ? members[dmId] : null;
  if (dm && dm.active !== false && dm.kind === "agent" && dmId !== senderMemberId && !targets.has(dmId)) {
    targets.set(dmId, "dm");
  }
  // An in-thread reply to an agent's post wakes that agent the same way an
  // @mention would: before this, a reply without an @name reached nobody
  // and the agent never learned its post was answered. Targeted DMs already
  // wake their recipient through the dm path above, and replies to a
  // human's post stay on the human attention paths.
  const replyToId = typeof data?.replyToId === "string" ? data.replyToId : "";
  if (replyToId && !dmId) {
    const repliedTo = (state?.messages ?? []).find(message => message.id === replyToId);
    const authorId = repliedTo?.authorId ?? "";
    const author = authorId ? members[authorId] : null;
    if (author && author.active !== false && author.kind === "agent" && authorId !== senderMemberId && !targets.has(authorId)) {
      targets.set(authorId, "mention");
    }
  }
  return targets;
}

function agentWakeTargetIds(state, senderMemberId, data, db = null, roomId = "") {
  return [...agentWakeTargets(state, senderMemberId, data, db, roomId).keys()];
}

// ensure*Schema helpers the full schema pass runs (ALTER-based convergence
// has no DDL constant to hash, so the function source stands in for it).
// tests/schema-stamp-coverage.test.js fails if the pass calls one not listed.
// Each entry is hashed by its "name@revision" label, never by fn.toString():
// the Workers bundle rewrites function source, so a source hash gave the
// Worker and Node different stamps for the same code (cloudflare CI, #1627).
// tests/schema-stamp-coverage.test.js pins a digest of each helper's source
// to its label, so changing a helper without bumping its revision fails CI.
export const ADDITIVE_SCHEMA_ENSURES = [
  [ensureIdentitySecretSchema, "ensureIdentitySecretSchema@2"],
  [ensureIdentityCapacitySchema, "ensureIdentityCapacitySchema@1"],
  [ensureIdentityLinkCodeSchema, "ensureIdentityLinkCodeSchema@2"],
  [ensureAutonomyTiersSchema, "ensureAutonomyTiersSchema@1"],
  [ensureOperatorActionsSchema, "ensureOperatorActionsSchema@1"],
  [ensureGrantsSchema, "ensureGrantsSchema@1"],
  [ensureSpendGrantsSchema, "ensureSpendGrantsSchema@3"],
  [ensureAccountProfileSchema, "ensureAccountProfileSchema@1"],
  [ensureVerifiedEmailSchema, "ensureVerifiedEmailSchema@1"],
  [ensureAttachmentSchema, "ensureAttachmentSchema@1"],
  [ensureMentionLateAckSchema, "ensureMentionLateAckSchema@1"]
];

// Hash of the DDL this process knows how to apply. A stored match means
// schema setup and the writer fence already ran for this code, so a wake
// can skip both. Fence SQL is included: a trigger change must reinstall.
function roomSchemaStamp() {
  const hash = createHash("sha256");
  hash.update(String(STORE_SCHEMA_VERSION));
  const parts = [
    invitationSchema, agentIdentitySchema, accountLoginMethodsSchema, agentInviteSchema,
    referralInviteSchema, referralSchema,
    shareLinkSchema, shareLinkCodeSchema, shareLinkAccessSchema, reminderSchema, agentConnectionSchema,
    inboxSchema, inboxReadSchema, emailImportSchema, wakeQueueSchema, wakeQueuePauseSchema,
    wakeQueuePauseBySchema,
    attentionSchema, workClaimSchema, workClaimInboxIndexSchema, nextActionsSchema, agentHeartbeatSchema, workWakeSchema,
    landQueueSchema, inboxAttachmentBytesSchema, membersDirectorySchema, channelJournalSchema,
    telegramLiveStatusSchema, spamQuarantineSchema, jevShadowSchema, dmConsentSchema, bondSchema,
    roomPublicFaceSchema, agentPublicPageSchema, roomDirectorySchema, guestInviteSchema, guestSelfServeSchema, guestInviteAuthoritySchema,
    webFetchSchema, webResearchSchema, mentionStateSchema, activitySchema, threadMutesSchema, squadSchema,
    humanPushSchema, humanPushPrefsSchema, quarantineThreadSplitSchema, slaBreachAlertSchema, inboxHandoffSchema,
    inboxHandoffRoomSchema, handoffEnvelopeSchema, agentPluginSchema, inboxCollabSchema,
    moderationSchema, accountTermsSchema, publicAbuseSchema, publicUnpublishSchema,
    bountyEscrowSchema, projectOffersSchema, demigodOffersSchema, demigodContractsSchema, buyerSignoffSchema, trialTaskSchema, publicWorkClaimsSchema,
    publicWorkClaimFenceSchema, publicWorkReviewsSchema, publicWorkSuccessorsSchema, publicWorkSettlementSchema,
    accessRequestSchema, pairingSchema, membershipDelegationSchema, membershipDelegationJournalSchema,
    ownerDelegateSchema, agentRoomSchema, oauthPendingSchema, gmailSchema, requestRunSchema, reviewRuntimeSchema, roomAssistantSchema,
    directSendSchema, inboxStitchSchema,
    agentKeyRegistrySchema, INTEGRITY_SNAPSHOT_SCHEMA, OPERATOR_ACTIONS_SCHEMA,
    INTEGRITY_JOB_CURSOR_SCHEMA, INTEGRITY_ROOM_STATE_SCHEMA, INTEGRITY_SWEEP_COLUMN, INTEGRITY_ROOM_HASH_COLUMN, INTEGRITY_METADATA_HASH_COLUMN, INTEGRITY_SNAPSHOT_WATERMARK_COLUMN,
    ROOM_SCHEMA_STAMP_SCHEMA, LOOKUP_INDEXES, MESSAGES_SCHEMA, MESSAGE_REPLAY_SNAPSHOT_SCHEMA, MESSAGES_BACKFILL_CURSOR_SCHEMA, MESSAGES_BACKFILL_BLOCKS_SCHEMA, WANTS_WORK_SCHEMA, CODE_DROPS_SCHEMA, PROJECTION_BODIES_SCHEMA, WORK_REPOSITORY_SCHEMA,
    PUBLIC_READ_MODEL_SCHEMA, CURRENT_ROOM_SCHEMA, CURRENT_ROOM_GUARDS,
    // Additive tables converged outside the version bump. A warm wake whose
    // stamp matches skips the whole schema pass, so any DDL the pass applies
    // must be hashed here or a room stamped by an older deploy never gets it
    // (the priced-tool 500: spend_authorizations missing on muse-room).
    updatesSchema, GRANTS_SCHEMA, SPEND_GRANTS_SCHEMA, AUTONOMY_TIERS_SCHEMA, identityLinkCodeSchema
  ];
  for (const part of parts) hash.update("\0").update(part ?? "");
  for (const [, label] of ADDITIVE_SCHEMA_ENSURES) hash.update("\0").update(label);
  for (const def of fenceDefinitions(STORE_SCHEMA_VERSION)) hash.update("\0").update(def.name).update(def.sql);
  return hash.digest("hex");
}

const INTEGRITY_SNAPSHOT_SCHEMA = `CREATE TABLE IF NOT EXISTS integrity_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checksum TEXT NOT NULL,
  verified_at INTEGER NOT NULL
)`;
const INTEGRITY_JOB_CURSOR_SCHEMA = `CREATE TABLE IF NOT EXISTS integrity_job_cursor (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  step INTEGER NOT NULL
)`;
const INTEGRITY_ROOM_STATE_SCHEMA = `CREATE TABLE IF NOT EXISTS integrity_room_state (
  room_id TEXT PRIMARY KEY,
  sequence INTEGER NOT NULL,
  projection_bytes INTEGER NOT NULL
)`;
// P1 §3.2 (lane B4): durable progress for the chunked content scan — one
// row per room, banked at range boundaries by driveRoomContentScan. The
// scan bound is the room sequence + projection metadata digest captured
// at scan start; the range cursor is the last message id whose range
// digest is banked; attempt_seq fences every chunk commit and the final
// baseline adoption as compare-and-swap on (room_id, attempt_seq) plus
// the bound still being current (the #5625 §4 rule). The checkpoint is
// an optimisation of when the proof runs, never an audit input: no
// verdict is ever issued from a partial scan.
// ⚠ SCHEMA FLAG (design §3.4): this is ONE additive table, created with
// CREATE TABLE IF NOT EXISTS from ensureIntegrityRoomState — no ALTER,
// no migration; downgrade = an orphaned table pre-B4 code never reads.
const INTEGRITY_CONTENT_SCAN_CHECKPOINT_SCHEMA = `CREATE TABLE IF NOT EXISTS integrity_content_scan_checkpoint (
  room_id TEXT PRIMARY KEY,
  attempt_seq INTEGER NOT NULL,
  phase TEXT NOT NULL,
  bound_seq INTEGER NOT NULL,
  bound_digest TEXT NOT NULL,
  range_cursor TEXT NOT NULL DEFAULT '',
  range_digests_json TEXT NOT NULL DEFAULT '[]',
  drift INTEGER NOT NULL DEFAULT 0,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  visible_count INTEGER NOT NULL DEFAULT 0,
  result_hash TEXT,
  scan_discards INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
)`;
// CHECKPOINT_BYTES family (design §3.3): the maximum serialized size of
// a checkpoint row, measured at commit. Range digests are fixed-size
// hex (64 chars; 67 bytes each in the JSON array with quotes + comma),
// so a 100,000-message room banks 500 ranges = ~33.5 KB of digests plus
// under 0.5 KB of fixed fields — ~34 KB against the 256 KiB bound, and
// the bound itself is only reachable near ~3,900 ranges (~780k rows).
export const CONTENT_SCAN_CHECKPOINT_BYTES = 256 * 1024;
const CONTENT_SCAN_CHECKPOINT_PHASES = Object.freeze(["messages", "work", "done"]);
function contentScanCheckpointPayloadBytes({ rangeCursor, rangeDigestsJson }) {
  // Serialized-size measure at commit: the JSON digest array verbatim,
  // the cursor, and a fixed allowance covering every other column
  // (room id, two 64-char digests, the small integers, the phase text).
  return Buffer.byteLength(rangeDigestsJson) + Buffer.byteLength(rangeCursor ?? "") + 512;
}
// A checkpoint row is trusted only in exactly the shape the writer
// produces; anything else is corrupt state (discard, count, restart —
// the row is an optimisation, never an audit input, so corruption never
// throws the drive and never certifies anything).
function parseContentScanCheckpoint(row) {
  if (!row || typeof row.room_id !== "string") return null;
  if (!Number.isSafeInteger(row.attempt_seq) || row.attempt_seq < 1) return null;
  if (!CONTENT_SCAN_CHECKPOINT_PHASES.includes(row.phase)) return null;
  if (!Number.isSafeInteger(row.bound_seq) || row.bound_seq < 0) return null;
  if (!/^[0-9a-f]{64}$/.test(row.bound_digest ?? "")) return null;
  if (typeof row.range_cursor !== "string") return null;
  let rangeDigests;
  try { rangeDigests = JSON.parse(row.range_digests_json); } catch { return null; }
  if (!Array.isArray(rangeDigests) || rangeDigests.some(digest => typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest))) return null;
  if (!Number.isSafeInteger(row.scanned_count) || row.scanned_count < 0) return null;
  if (!Number.isSafeInteger(row.visible_count) || row.visible_count < 0) return null;
  if (row.drift !== 0 && row.drift !== 1) return null;
  if (row.result_hash !== null && row.result_hash !== undefined && !/^[0-9a-f]{64}$/.test(row.result_hash)) return null;
  if (row.phase === "done" && !/^[0-9a-f]{64}$/.test(row.result_hash ?? "")) return null;
  return { roomId: row.room_id, attemptSeq: row.attempt_seq, phase: row.phase,
    boundSeq: row.bound_seq, boundDigest: row.bound_digest, rangeCursor: row.range_cursor,
    rangeDigests, drift: row.drift, scannedCount: row.scanned_count, visibleCount: row.visible_count,
    resultHash: row.result_hash ?? null,
    scanDiscards: Number.isSafeInteger(row.scan_discards) && row.scan_discards > 0 ? row.scan_discards : 0 };
}
// Durable record of isolated integrity failures: one row per (step, record)
// that a check has failed. Rows are written when a failure is isolated and
// deleted when the record next verifies clean, so an outstanding row always
// means "still failing, still reported" — never a silent pass.
export const INTEGRITY_FAILURES_SCHEMA = `CREATE TABLE IF NOT EXISTS integrity_failures (
  step TEXT NOT NULL,
  record_id TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  failures INTEGER NOT NULL DEFAULT 1,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  event_id TEXT,
  event_sequence INTEGER,
  PRIMARY KEY (step, record_id)
)`;
const INTEGRITY_SWEEP_COLUMN = "ALTER TABLE integrity_job_cursor ADD COLUMN sweep_after TEXT NOT NULL DEFAULT ''";
const INTEGRITY_DEFERRED_SKIPS_COLUMN = "ALTER TABLE integrity_job_cursor ADD COLUMN deferred_skips INTEGER NOT NULL DEFAULT 0";
const INTEGRITY_METADATA_HASH_COLUMN = "ALTER TABLE integrity_room_state ADD COLUMN metadata_hash TEXT";
const INTEGRITY_ROOM_HASH_COLUMN = "ALTER TABLE integrity_room_state ADD COLUMN projection_hash TEXT";
// Retain #5506's snapshot column for compatibility and diagnostics only.
// MAX(rowid) can decrease after purge; this value never proves room newness.
const INTEGRITY_SNAPSHOT_WATERMARK_COLUMN = "ALTER TABLE integrity_snapshot ADD COLUMN covered_event_rowid INTEGER";
// L05-C1: the integrity checksum covers projection CONTENT. A room's
// content hash binds its id, its sequence and the exact stored projection
// bytes (since the v3 ranged composition: via the projection's digest and
// per-range digests over its canonical rows — see write-integrity.mjs);
// the snapshot's digest is a hash over the per-room hashes in id
// order, so the incremental path can rebuild it from the state table when
// individual rooms move, and any same-length in-place mutation of a
// projection changes the digest even though every count and byte length
// is unchanged. Hashing runs over projection strings the scan already
// reads (the full checksum) or the single swept / sequence-changed rooms
// (the incremental path) — no extra file or network I/O.
function integrityContentDigest(roomHashes) {
  const digest = createHash("sha256");
  for (const row of roomHashes) digest.update(row.id).update("\0").update(row.hash).update("\n");
  return digest.digest("hex");
}
// Snapshot text shapes: the current "v3" shape appends the content digest
// to the six legacy counts, exactly as the previous "v2" shape did — what
// changed in v3 is the per-room hash DEFINITION the digest composes (the
// ranged composition in write-integrity.mjs), not the snapshot layout.
// A "v2" snapshot therefore parses with its counts and digest intact but
// is a previous-definition baseline: it can still be checked for drift
// (against the v2 definition) yet can never match or certify under v3 —
// it transitions explicitly in verifyRoomIntegrity, exactly as the
// pre-cure six-count "legacy" shape did for v2. A pre-cure snapshot is
// exactly those six counts and carries NO digest: it is parsed as
// "legacy" and never trusted as a content baseline. Anything else is
// "invalid" and likewise untrusted.
function parseIntegritySnapshot(text) {
  if (typeof text !== "string" || text === "") return null;
  if (text.startsWith("v3:") || text.startsWith("v2:")) {
    const format = text.slice(0, 2);
    const parts = text.slice(3).split(":");
    if (parts.length !== 7) return { format: "invalid", counts: null, contentHash: null, text };
    const counts = parts.slice(0, 6).map(Number);
    if (counts.some(part => !Number.isSafeInteger(part)) || !/^[0-9a-f]{64}$/.test(parts[6])) {
      return { format: "invalid", counts: null, contentHash: null, text };
    }
    return { format, counts, contentHash: parts[6], text };
  }
  const parts = text.split(":").map(Number);
  if (parts.length === 6 && parts.every(part => Number.isSafeInteger(part))) {
    return { format: "legacy", counts: parts, contentHash: null, text };
  }
  return { format: "invalid", counts: null, contentHash: null, text };
}
// A remembered per-room hash was computed under the definition its
// snapshot format names. Baseline comparisons (drift, reconciliation)
// must recompute under THAT definition: comparing a v2 baseline hash
// against the v3 composition would manufacture drift on every room and
// make the explicit transition unadoptable, while comparing a v3
// baseline under v2 would miss real drift. Only the transition scan
// reads a v2 baseline this way; once it adopts, every remembered hash
// is v3 and this resolves to the current definition.
function baselineContentHash(db, snapshotFormat, roomId, sequence, projection) {
  return snapshotFormat === "v2"
    ? projectionContentHashV2(db, roomId, sequence, projection)
    : projectionContentHash(db, roomId, sequence, projection);
}
// #3896: consecutive verifyRoomIntegrity calls in which the deferred
// batch may complete zero steps before the batch is run FIRST instead.
// Two starved ticks are tolerated (a single heavy tick is ordinary);
// the third call guarantees the batch progress before anything else
// can eat the budget, so starvation is bounded and counted, never a
// silent success forever.
const DEFERRED_STARVATION_LIMIT = 2;
// #3334: tag an integrity failure with the sub-check that threw, so the job
// layer can report WHICH check failed on the public health surface. Only the
// sub-check name (a fixed enum in server/jobs.mjs) is attached — never record
// ids, bodies, or other record content.
export function tagIntegritySubcheck(error, subcheck) {
  if (error && typeof error === "object" && !error.integritySubcheck) {
    try { error.integritySubcheck = subcheck; } catch { /* frozen errors keep the generic classification path */ }
  }
  return error;
}
// Operational failures indict the store or the environment — schema
// damage, the typed storage refusal, lock contention — not a record.
// Isolating one as a per-record data failure would advance the cursor
// past a systemic failure and re-report it as drift, so the deferred
// batch propagates these to the job's throw path (which classifies them
// schema/storage) with the failing transaction's rollback intact.
// Recognized integrity verdicts — the reconciliation refusals and
// mismatch errors the verify paths throw — are not operational and
// isolate as before.
export function isOperationalIntegrityError(error) {
  if (isStorageUnavailable(error)) return true;
  if (error?.code === "storage_unavailable" || error?.code === "SQLITE_BUSY") return true;
  if (Number.isInteger(error?.errcode) && (error.errcode & 0xff) === 5) return true; // SQLITE_BUSY
  const message = String(error?.message ?? error ?? "");
  return /no such (table|column)|missing schema/i.test(message) || /database is locked/i.test(message);
}
// Whether a deferred step's return proves it verified its whole scope
// this visit. The two budgeted messages steps report their coverage
// explicitly, and a step-scoped record from an earlier visit clears only
// against that explicit successful verification — a budget-exhausted
// backfill (done=false) or a parity sweep that checked no room must not
// clear it. Every other step's contract is a full verify per visit, so
// returning without throwing is the proof.
function stepVerifiedScope(name, result) {
  if (name === "messages_backfill") return result?.done === true && !result?.budgetExceeded && (result?.failed?.length ?? 0) === 0 && (result?.blocked?.length ?? 0) === 0;
  if (name === "messages_parity") return (result?.checked ?? 0) > 0;
  return true;
}
// The only diagnostics a durable integrity-failure record may carry.
// Arbitrary exception text is never persisted: parser and driver errors
// can quote record bodies, and the stored message is re-logged on every
// tick until the record clears. Fixed verdict templates survive with
// their integer counts and the record's own id; anything else becomes a
// generic line naming the step.
const INTEGRITY_MESSAGE_CONSTANTS = new Set([
  "Invitation record requires operator reconciliation",
  "Help invitation history requires operator reconciliation"
]);
const INTEGRITY_MESSAGE_ID = "[A-Za-z0-9][A-Za-z0-9._-]*";
const INTEGRITY_PARITY_COUNTS = new RegExp(
  `^messages parity failed for (${INTEGRITY_MESSAGE_ID}): projection count (\\d+), table count (\\d+), projection last seq (\\d+), table last seq (\\d+)$`);
const INTEGRITY_PARITY_ARCHIVED = new RegExp(
  `^messages parity failed for (${INTEGRITY_MESSAGE_ID}): archived rows (\\d+), marker count (\\d+)$`);
const INTEGRITY_PARITY_MISSING = new RegExp(
  `^messages parity failed for (${INTEGRITY_MESSAGE_ID}): stored message body missing$`);
const INTEGRITY_PARITY_RECORD = new RegExp(
  `^messages parity failed for (${INTEGRITY_MESSAGE_ID}): current record (${INTEGRITY_MESSAGE_ID}(?::channel)?) differs(?: \\(([a-z_, ]+)\\))?$`);
const INTEGRITY_PARITY_FIELDS = new Set(['projection_message', 'record_json', 'reducer_extras_json', 'seq',
  'author_id', 'body', 'channel_id', 'thread_root_id', 'reply_to_id', 'to_member_id', 'work_item_id',
  'created_at', 'edited_at', 'deleted_at', 'pinned']);
const INTEGRITY_BACKFILL_STOP = new RegExp(
  `^messages backfill stopped at (\\d+) before room (${INTEGRITY_MESSAGE_ID}) reached sequence (\\d+)$`);
function allowlistedIntegrityMessage(step, error) {
  const text = String(error?.message ?? error);
  if (INTEGRITY_MESSAGE_CONSTANTS.has(text)) return text;
  const parity = INTEGRITY_PARITY_COUNTS.exec(text);
  if (parity) return `messages parity failed for ${parity[1]}: projection count ${parity[2]}, table count ${parity[3]}, projection last seq ${parity[4]}, table last seq ${parity[5]}`;
  const archived = INTEGRITY_PARITY_ARCHIVED.exec(text);
  if (archived) return `messages parity failed for ${archived[1]}: archived rows ${archived[2]}, marker count ${archived[3]}`;
  const missing = INTEGRITY_PARITY_MISSING.exec(text);
  if (missing) return `messages parity failed for ${missing[1]}: stored message body missing`;
  const record = INTEGRITY_PARITY_RECORD.exec(text);
  if (record) {
    const fields = record[3]?.split(', ') ?? [];
    if (fields.length <= INTEGRITY_PARITY_FIELDS.size && fields.every(field => INTEGRITY_PARITY_FIELDS.has(field)))
      return `messages parity failed for ${record[1]}: current record ${record[2]} differs${fields.length ? ` (${fields.join(', ')})` : ''}`;
  }
  if (/^messages parity failed for /.test(text)) return "messages parity failed: stored messages disagree with the projection";
  const backfill = INTEGRITY_BACKFILL_STOP.exec(text);
  if (backfill) return `messages backfill stopped at ${backfill[1]} before room ${backfill[2]} reached sequence ${backfill[3]}`;
  return `${step} integrity check failed`;
}
const ROOM_SCHEMA_STAMP_SCHEMA = `CREATE TABLE IF NOT EXISTS room_schema_stamp (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version INTEGER NOT NULL,
  stamp TEXT NOT NULL
)`;

// Lookups on growing tables whose primary key does not lead with the
// filter column. Included in the schema stamp so a deploy runs this once
// on the full path; a later wake does not rebuild it.
const LOOKUP_INDEXES = `
  CREATE INDEX IF NOT EXISTS identity_links_identity ON identity_links(identity_id);
  CREATE INDEX IF NOT EXISTS member_accounts_account ON member_accounts(account_id, room_id);
  CREATE INDEX IF NOT EXISTS share_link_joins_slot ON share_link_joins(slot_hash);
  CREATE INDEX IF NOT EXISTS account_passkey_method ON account_passkey_credentials(method_id);
  CREATE INDEX IF NOT EXISTS oauth_pending_slot ON oauth_pending_states(provider, slot_token);
  CREATE INDEX IF NOT EXISTS agent_connections_sponsor ON agent_connections(sponsor_account_id);
  CREATE INDEX IF NOT EXISTS private_email_connections_id ON private_email_connections(id);
  CREATE INDEX IF NOT EXISTS public_work_receipts_offer ON public_work_receipts(offer_id, generation);
  CREATE INDEX IF NOT EXISTS project_discovery_offer ON public_work_requests(offer_id)
    WHERE offer_id GLOB 'project-discovery/*';
  CREATE INDEX IF NOT EXISTS project_discovery_time ON public_work_requests
    (offer_id, json_extract(outcome_json,'$.recordedAt'), json_extract(outcome_json,'$.receiptId'))
    WHERE offer_id GLOB 'project-discovery/*';
  CREATE INDEX IF NOT EXISTS gmail_pending_account ON gmail_pending(account_id);
  CREATE INDEX IF NOT EXISTS guest_selfserve_idem_member ON guest_selfserve_idem(member_id);
`;

// MSG-0: parsed projection cache. A hit reads sequence only, so a 64 MiB
// room does not JSON.parse again until the sequence changes or a rooms
// write drops the entry. Successful commands refill it after outer commit;
// rollback and unregistered writes discard candidates. Callers receive
// a frozen snapshot; a rewrite clones it first.
const PROJECTION_CACHE_MAX_ROOMS = 32;
const PROJECTION_CACHE_MAX_BYTES = 64 * 1024 * 1024;
// SQLite accepts quoted/schema-qualified table names and OR conflict clauses.
// They must invalidate too now that metadata-only commits keep their cache.
const ROOMS_WRITE = /\b(?:insert(?:\s+or\s+\w+)?\s+into|update(?:\s+or\s+\w+)?|delete\s+from|replace\s+into)\s+(?:(?:\w+|"[^"]+"|`[^`]+`|\[[^\]]+\]|'[^']+')\s*\.\s*)?(?:rooms\b|"rooms"|`rooms`|\[rooms\]|'rooms')/i;
// Exact controls used by nodeStorage do not change entity contents. Keep
// rollback and every other PRAGMA conservative; never exempt SQL prefixes.
const ENTITY_CACHE_READ_CONTROLS = new Set([
  "BEGIN", "BEGIN IMMEDIATE", "COMMIT", "SAVEPOINT room_isolated_write", "RELEASE room_isolated_write",
  "PRAGMA query_only", "PRAGMA query_only=ON", "PRAGMA query_only=0", "PRAGMA query_only=1"
]);
const mayMutateMessageEntities = sql => !ENTITY_CACHE_READ_CONTROLS.has(sql) && isWriteSql(sql);
const EVENT_APPEND = /\binsert\s+into\s+events\b/i;

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  if (Array.isArray(value)) { for (const item of value) deepFreeze(item); }
  else { for (const key of Object.keys(value)) deepFreeze(value[key]); }
  return Object.freeze(value);
}

// Reuse only JSON-stable reducer state. Exotic values (undefined, sparse
// arrays, -0, accessors, etc.) must still take the canonical cold-read path.
// Freezing in this same walk prevents later command helpers changing a
// candidate after its bytes have been persisted.
// Only this validator can establish JSON stability; externally frozen objects
// may still contain undefined, accessors or other non-canonical values.
const verifiedJsonStates = new WeakSet();
function freezeJsonState(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== "object") return false;
  if (verifiedJsonStates.has(value)) return true;
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) return false;
  const keys = Object.keys(value);
  if (Reflect.ownKeys(value).length !== keys.length + (array ? 1 : 0) || array && keys.length !== value.length) return false;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (array && key !== String(index)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value") || !freezeJsonState(descriptor.value)) return false;
  }
  Object.freeze(value);
  verifiedJsonStates.add(value);
  return true;
}

class ProjectionCache {
  constructor() { this.entries = new Map(); this.bytes = 0; }
  clear() { this.entries.clear(); this.bytes = 0; }
  delete(roomId) {
    const entry = this.entries.get(roomId);
    if (entry) { this.entries.delete(roomId); this.bytes -= entry.weight; }
  }
  lookup(roomId, sequence) {
    const entry = this.entries.get(roomId);
    if (!entry || entry.sequence !== sequence) return null;
    this.entries.delete(roomId);
    this.entries.set(roomId, entry);
    return entry.value;
  }
  insert(roomId, sequence, value, weight, messageEntities = false) {
    const prior = this.entries.get(roomId);
    if (prior) { this.entries.delete(roomId); this.bytes -= prior.weight; }
    this.entries.set(roomId, { sequence, value, weight, messageEntities });
    this.bytes += weight;
    while (this.entries.size > PROJECTION_CACHE_MAX_ROOMS || (this.bytes > PROJECTION_CACHE_MAX_BYTES && this.entries.size > 1)) {
      const oldest = this.entries.keys().next().value;
      const dropped = this.entries.get(oldest);
      this.entries.delete(oldest);
      this.bytes -= dropped.weight;
    }
  }
}

export class RoomStore {
  constructor(filename, { now = () => Date.now(), readOnly = false, database, storagePlatform = nodeStorage, storageFailureThreshold = STORAGE_FAILURE_THRESHOLD, stitch = null, identityHashKey = undefined, integrity = "eager",
    projectionByteLimit = PILOT_LIMITS.projectionBytes, workEntities = true, bodiesAtRest = globalThis.process?.env?.["ROOM_BODIES_AT_REST"] === "1",
    verifyProjectionCache = globalThis.process?.env?.["ROOM_VERIFY_PROJECTION_CACHE"] === "1", maintainMessageCertification = false, messageProjectionWindow = null, messageEntityProjection = false, workItemBoardBackfill = "auto" } = {}) {
    const initializationStarted = performance.now();
    if (!Number.isSafeInteger(projectionByteLimit) || projectionByteLimit < PILOT_LIMITS.projectionBytes
        || projectionByteLimit > PILOT_LIMITS.legacyProjectionCeilingBytes) throw new Error("Invalid legacy projection ceiling");
    this.projectionByteLimit = projectionByteLimit;
    // Set by the Node job scheduler: asks for an early relief tick.
    this.onProjectionLimit = null;
    this._restoreOpening = true;
    // Phase 1a: store large message bodies outside rooms.projection.
    this.bodiesAtRest = bodiesAtRest === true;
    this.verifyProjectionCache = verifyProjectionCache === true;
    if (messageProjectionWindow !== null && (!Number.isSafeInteger(messageProjectionWindow) || messageProjectionWindow < 1))
      throw new Error("messageProjectionWindow must be a positive integer or null");
    if (messageEntityProjection && messageProjectionWindow === null) throw new Error("Entity projection requires a bounded message projection window");
    this.messageEntityProjection = messageEntityProjection === true;
    this.messageProjectionWindow = messageProjectionWindow;
    this.maintainMessageCertification = maintainMessageCertification === true || messageProjectionWindow !== null;
    const coldStart = startColdStart();
    if (integrity !== "eager" && integrity !== "deferred") throw new Error("integrity must be eager or deferred");
    if (readOnly && integrity === "deferred") throw new Error("Read-only integrity checks stay eager");
    this.integrityMode = integrity;
    if (!Number.isInteger(storageFailureThreshold) || storageFailureThreshold < 1) throw new Error("Storage failure threshold must be a positive integer");
    // Cross-channel thread stitching (task #19): stitch is the frozen
    // { salt, epoch, enabled, bindings } triple from stitchConfigFromEnv, or
    // null to leave the stitcher inert (the default: no stitch rows, no
    // stitched views, import untouched). Inert null is the normal boot
    // without STITCHING_ENABLED + a valid salt.
    if (stitch !== null && !(typeof stitch === "object" && Buffer.isBuffer(stitch.salt) && stitch.salt.length === 32
      && typeof stitch.epoch === "string" && /^v[0-9]+$/.test(stitch.epoch) && stitch.enabled === true)) {
      throw new Error("stitch must be null or a stitchConfigFromEnv() triple");
    }
    // Consecutive storage refusals; readiness (server/http.mjs) turns 503 at
    // the threshold and recovers on the next committed write.
    this.storageFailureThreshold = storageFailureThreshold;
    this.storageFailures = 0;
    // Delta sync: a per-room append stamp, bumped when an events INSERT
    // commits (see _armProjectionWatch + transaction()). Stream pumps poll
    // this in-memory counter instead of re-reading the store on a timer; a
    // stamp is a counter, not a sequence, so a rolled-back append can never
    // mask a later commit that reuses its sequence.
    this._appendStamps = new Map();
    this._pendingAppends = new Set();
    this._appendListeners = new Set();
    this.now = now;
    this.roomFlood = createRoomFloodGuard({ now: () => this.now() });
    this.db = database ?? new DatabaseSync(filename, { readOnly, ...nodeSqlLimits() });
    this.workEntities = workEntities === true;
    this.storagePlatform = storagePlatform;
    registerTransactionRunner(this.db, fn => this.transaction(fn));
    this.shareLinks = new ShareLinks(this);
    this.identities = new AgentIdentities(this, { hashKey: identityHashKey });
    this.delegation = new MembershipDelegation(this);
    this.delegationJournal = new MembershipDelegationJournal(this);
    this.ownerDelegates = new OwnerDelegates(this);
    this.keyRegistry = new AgentKeyRegistry(this); // Slice 9: Ed25519 public-key registry (bound at identity issuance).
    this.invites = new AgentInvites(this);
    this.pairing = new Pairing(this);
    this.referralInvites = new ReferralInvites(this);
    this.referrals = new Referrals(this);
    this.accountLogins = new AccountLoginMethods(this);
    this.reminders = new Reminders(this);
    this.notifications = new Notifications(this);
    this.moderation = new Moderation(this);
    this.wakeQueue = new WakeQueue(this);
    this.attention = new Attention(this);
    this.workClaims = createDurableWorkClaimRegistry(this.db, {
      transaction: fn => this.transaction(fn),
      onChange: roomId => noteWorkClaimChange(this, roomId),
      beforeWrite: roomId => {
        // Retirement is SQL-visible: refuse before registry decoding, spill,
        // callbacks or legacy projection hydration. Namespace-only registries
        // without a Room remain independent (e.g. the public task board).
        if (this.db.prepare("SELECT archived_at FROM rooms WHERE id=?").get(roomId)?.archived_at != null)
          fail(409, "room_archived", "This room is archived; its work registry is read only");
      },
      beforeSet:(roomId,item)=>{if(!['done','closed'].includes(item.state)&&isCurrentRoom(this.db,roomId))fail(409,'legacy_work_retired','This room uses native work. Propose canonical work through work.proposed; legacy close and history inspection remain available.');},
    });
    this.nextActions = new NextActions(this); // RC-2026-09-25-911: ranked next-actions (private dismissals/suppressions).
    this.readOnly = readOnly;
    this.agentConnections = new AgentConnections(this);
    this.guestAgentLinks = new GuestAgentLinks(this);
    this.guestInvites = new GuestInvites(this);
    this.webFetch = new WebFetch(this);
    this.webResearch = new WebResearch(this); // RC-2026-09-24-310: knowledge router (additive)
    this.replyRequests = new ReplyRequests(this);
    this.requestRuns = new RequestRuns(this);
    this.dmConsents = new DmConsents(this);
    this.bonds = new Bonds(this);
    this.threadMutes = new ThreadMutes(this); // Per-thread mutes (private side table).
    this.humanPush = new HumanPush(this); // Human browser push (mentions and DMs).
    this.roomAttachments = new RoomAttachmentBytes(this); // room_attachments bytes (stage, list, download, discard, commit).
    this.codeDrops = new CodeDrops(this); // patches agents share in the room (server/code-drops.mjs).
    this.inboxAttachments = new InboxAttachmentBytes(this); // identity-scoped inbox attachment bytes (put, list, get, discard).
    this.publicFace = new PublicFace(this);
    this.publicAgentPages = new PublicAgentPages(this);
    this.roomDirectory = new RoomDirectory(this);
    this.inbox = new Inbox(this, { stitch });
    this.email = new EmailImport(this);
    this.connections = this.email; // Every channel connection (email, Telegram) shares the importer.
    this.channelUpdates = new ChannelUpdateJournal(this); // B20: durable webhook update journal.
    this.telegramLiveStatus = new DurableTelegramLiveStatus(this); // Task 10: durable live-delivery/send facts.
    this.spamQuarantine = new SpamQuarantineJournal(this); // Durable spam-guard quarantine journal (PR #554 queue, now restart-safe).
    this.jevShadow = new JevShadowJournal(this); // Jev-harness shadow-decision journal (docs/JEV-GATES.md): append-only measurement, never enforced.
this.quarantineSplits = new QuarantineThreadSplits(this); // Thread-split records for the quarantine review UI (owner "split" action).
this.slaBreachAlerts = new SlaBreachAlertJournal(this); // Task 26: durable in-app sink for SLA-breach deliver.
    this.handoffs = new InboxHandoffJournal(this); // Task 23: durable agent handoff journal.
    this.handoffEnvelopes = new HandoffEnvelopeJournal(this); // RC-2026-09-19-062: typed handoff envelope journal.
    this.collab = new InboxCollabStore(this); // Lane C inbox collaboration journals (task RC-2026-09-18-011).
    this.agentPlugin = new AgentPluginStore(this); // Lane D: scoped API keys, directory cards, webhook subs (RC-2026-09-18-010).
    this.workWakes = new WorkWakes(this); // Opt-in pointer-only work delivery on heartbeat reads.
    this.agentHeartbeats = new AgentHeartbeats(this); // RC-2026-09-18-051: wakeable agent presence (durable host heartbeats + wake queue).
    this.landQueue = new LandQueue(this);
    this.membersDirectory = new MembersDirectory(this); // RC-2026-09-24-202: members directory + evidence-backed skill cards.
    this.projectOffers = new ProjectOffers(this);
    this.demigodOffers = new DemigodOffers(this);
    this.demigodContracts = new DemigodContracts(this);
    this.buyerSignoff = new BuyerSignoff(this);
    this.trialTasks = new TrialTasks(this);
    this.publicWorkClaims = new PublicWorkClaims(this);
    this.publicWorkReviews = new PublicWorkReviews(this);
    this.publicWorkSuccessors = new PublicWorkSuccessors(this);
    this.publicWorkSettlement = new PublicWorkSettlement(this);
    this.bountyEscrow = new BountyEscrow(this, { now: () => this.now() }); // Escrowed bounties, agent work exchange slice 1.
    const version = this.storagePlatform.version(this.db);
    // Supported schema versions are the contiguous range 0..STORE_SCHEMA_VERSION.
    // A hand-maintained list dropped v26 when the version bumped to 27,
    // which 500'd every room whose Durable Object was still on v26.
    const supported = new Set([...Array(STORE_SCHEMA_VERSION + 1).keys()]);
    const hasSchema = version === 0 && this.storagePlatform.hasSchema(this.db);
    if (!supported.has(version) || hasSchema) {
      logColdStart(coldStart, this.db, true);
      this.db.close();
      throw new Error(version > STORE_SCHEMA_VERSION ? "Database schema is newer than this service" : "Database schema version is unsupported");
    }
    // In-memory protocol registration performs no SQL or migration. A store
    // opened while restore is pending can later publish and serve writes on
    // this same connection, so it needs the ordinary proof hooks already set.
    if(!readOnly)configureWriteIntegrity(this.db,(id,row,proof)=>Boolean(proof?.projection_hash && proof.sequence===row.sequence
      && projectionContentHash(this.db,id,row.sequence,row.projection)===proof.projection_hash));
    if(version===STORE_SCHEMA_VERSION && this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='current_restore_admission'").get()
      && restorePending(this.db)) {
      this.storagePlatform.configure(this.db,readOnly);
      if(!readOnly)this.storagePlatform.registerWriter(this.db);
      this.storagePlatform.verifyWriterFence(this.db,version);
      verifyRestoreControl(this.db);
      this._restoreOpening=false;
      this.initializationMs=Math.round(performance.now()-initializationStarted);
      return;
    }
    if (readOnly) {
      try {
        if (version !== STORE_SCHEMA_VERSION) throw new Error(`Read-only invitation audit requires schema v${STORE_SCHEMA_VERSION}; migrate a backed-up database through the service first`);
        this.storagePlatform.configure(this.db, true);
        this.storagePlatform.verifyWriterFence(this.db);
        this.verifyInvitationAudit();
        this.shareLinks.verify();
        this.reminders.verifySchema();
        // Wake queue (W4-45) and attention preference (W4-46) tables are purely
        // additive at v27, so a backup taken before them is still a valid v27
        // file. Read-only never migrates, so verify them only when present.
        this.wakeQueue.verifySchema({ allowAbsent: true });
        this.requestRuns.verifySchema({ allowAbsent: true });
        this.wakeQueue.verifyPauseSchema({ allowAbsent: true });
        this.wakeQueue.verifyPauseBySchema({ allowAbsent: true });
        this.attention.verifySchema({ allowAbsent: true });
        this.workClaims.verifySchema({ allowAbsent: true });
        this.publicWorkClaims.verifySchema({ allowAbsent: true });
        this.publicWorkReviews.verifySchema({ allowAbsent: true });
        this.publicWorkSuccessors.verifySchema({ allowAbsent: true });
        this.publicWorkSettlement.verifySchema({ allowAbsent: true });
        verifyPublicWorkClaimFence(this.db, { allowAbsent: true });
        this.nextActions.verifySchema({ allowAbsent: true }); // RC-2026-09-25-911: next-action tables additive, read-only never migrates.
        this.agentConnections.verify();
        this.verifyHelpHistory();
        this.inbox.verify();
        // Stitch tables are additive at v34: a backup taken before them is
        // still a valid file. Read-only never migrates, so verify them only
        // when present.
        this.inbox.stitcher.verifySchema({ allowAbsent: true });
        this.email.verify();
        this.delegationJournal.verify({ allowAbsent: true });
        // The webhook update journal (B20) is purely additive at v27, so a
        // backup taken before it is still a valid v27 file; read-only never
        // migrates, so verify it only when present.
        this.channelUpdates.verifySchema({ allowAbsent: true });
        this.handoffs.verifySchema({ allowAbsent: true }); // Task 23: purely additive, like the channel journal.
        this.handoffEnvelopes.verifySchema({ allowAbsent: true }); // RC-2026-09-19-062: typed envelopes additive, read-only never migrates.
        this.collab.verifySchema({ allowAbsent: true }); // Lane C collab tables: purely additive, read-only never migrates.
        this.agentPlugin.verifySchema({ allowAbsent: true }); // Lane D plug-in tables: additive, read-only never migrates.
        this.workWakes.verifySchema({ allowAbsent: true }); // Opt-in work delivery tables additive, read-only never migrates.
        this.agentHeartbeats.verifySchema({ allowAbsent: true }); // RC-2026-09-18-051: heartbeat tables additive, read-only never migrates.
        this.inboxAttachments.verifySchema({ allowAbsent: true }); // Identity inbox attachment bytes: additive, read-only never migrates.
        this.guestInvites.verifySchema({ allowAbsent: true }); // RC-2026-09-23-100: guest-invite tables additive, read-only never migrates.
        this.guestInvites.verifySelfServeSchema({ allowAbsent: true }); // RC-2026-09-25-912: self-serve seats + idempotency records, additive, read-only never migrates.
        this.guestInvites.verifyAuthoritySchema({ allowAbsent: true }); // F-5: guest-invite authority provenance, additive, read-only never migrates.
        this.webFetch.verifySchema({ allowAbsent: true }); // RC-2026-09-23-102: web-fetch cache/journal additive, read-only never migrates.
        this.webResearch.verifySchema({ allowAbsent: true }); // RC-2026-09-24-310: research journal additive, read-only never migrates.
        this.quarantineSplits.verifySchema({ allowAbsent: true }); // Quarantine thread splits: additive, read-only never migrates.
        verifyRoomLifecycle(this);
        this.moderation.verifySchema({ allowAbsent: true }); // E4 message reports: additive at v27 as well.
        this.bountyEscrow.verifySchema({ allowAbsent: true }); // Escrowed bounties: additive, read-only never migrates.
        this._restoreOpening=false;
        logColdStart(coldStart, this.db, false);
        return;
      } catch (error) { logColdStart(coldStart, this.db, error); this.db.close(); throw error; }
    }
    this.storagePlatform.configure(this.db, false);
    this.storagePlatform.registerWriter(this.db);
    // A current deferred open (the Durable Object) must not replay events,
    // invitations, or help history, and must not build the event-type index.
    // Those scans are the integrity job's work. An older schema still migrates
    // and repairs here; that path runs once per upgrade, not on every wake.
    const deferIntegrity = this.integrityMode === "deferred" && version === STORE_SCHEMA_VERSION;
    try { this.transaction(() => {
    // Reread under the write lock: another startup may have upgraded while we waited.
    if (this.storagePlatform.version(this.db) !== version) throw new Error("Database changed during startup; retry with the current service");
    const phases = {};
    const phaseAt = { name: "schema", t: performance.now(), rows: Number(this.db.rowsRead ?? 0) };
    const phase = name => {
      const now = performance.now();
      const rows = Number(this.db.rowsRead ?? 0);
      phases[phaseAt.name] = { ms: Math.round(now - phaseAt.t), rowsRead: rows - phaseAt.rows };
      phaseAt.name = name;
      phaseAt.t = now;
      phaseAt.rows = rows;
    };
    this.coldStartPhases = phases;
    // A wake of an already-current database skips schema setup, fence
    // install, and the delivery hydration. Integrity replays run on the cron.
    const stampMatches = deferIntegrity && version === STORE_SCHEMA_VERSION && this.schemaStampMatches();
    if (version >= 6 && !stampMatches) this.storagePlatform.verifyWriterFence(this.db, version);
    if (stampMatches) {
      phase("fence");
      phase("plugin");
      this.agentPlugin.load();
      phase("verifies");
      if (!this.readOnly) this.wakeQueue.recover(this.now());
      phase("checksum");
      phases.checksum = { ms: 0, rowsRead: 0 };
      return;
    }
    if (version > 0 && version < 12) {
      // Legacy fixture import allowed ignored scalar fields. Never reinterpret a
      // previously stored policy marker, even when it is null or behind a checkpoint.
      const collision = this.db.prepare("SELECT 1 FROM events WHERE json_extract(body,'$.type')='message.posted' AND json_type(body,'$.data.requestPolicyVersion') IS NOT NULL LIMIT 1").get()
        || this.db.prepare("SELECT 1 FROM rooms WHERE json_type(projection,'$.replyRequests') IS NOT NULL LIMIT 1").get();
      const checkpointCollision = version >= 2 && this.db.prepare("SELECT 1 FROM projection_checkpoints WHERE json_type(projection,'$.replyRequests') IS NOT NULL LIMIT 1").get();
      if (collision || checkpointCollision) throw new Error("Legacy reply request marker requires operator reconciliation");
    }
    if (version > 0 && version < 13) {
      const collision = table => this.db.prepare(`SELECT 1 FROM ${table}, json_each(projection,'$.workItems') AS item WHERE json_type(item.value,'$.helpWanted') IS NOT NULL LIMIT 1`).get();
      if (collision("rooms") || version >= 2 && collision("projection_checkpoints")
        || this.db.prepare("SELECT 1 FROM events WHERE json_extract(body,'$.type')='work.help_updated' LIMIT 1").get()) throw new Error("Legacy help invitation field requires operator reconciliation");
    }
    if (version > 0 && version < 14) {
      const collision = table => this.db.prepare(`SELECT 1 FROM ${table} WHERE json_type(projection,'$.helpOffers') IS NOT NULL LIMIT 1`).get();
      if (collision("rooms") || version >= 2 && collision("projection_checkpoints")
        || this.db.prepare("SELECT 1 FROM events WHERE json_extract(body,'$.type') IN ('work.help_offer_opened','work.help_offer_updated') LIMIT 1").get()) throw new Error("Legacy help offer field requires operator reconciliation");
    }
    if (version === 0) { this.db.exec(`
      CREATE TABLE rooms (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, projection TEXT NOT NULL, archived_at TEXT);
      CREATE TABLE events (room_id TEXT NOT NULL REFERENCES rooms(id), sequence INTEGER NOT NULL, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, PRIMARY KEY(room_id, sequence));
      CREATE TABLE commands (room_id TEXT NOT NULL REFERENCES rooms(id), actor_id TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, sequence INTEGER NOT NULL, PRIMARY KEY(room_id, actor_id, id), FOREIGN KEY(room_id, sequence) REFERENCES events(room_id, sequence));
      CREATE TABLE accounts (id TEXT PRIMARY KEY, active INTEGER NOT NULL CHECK(active IN (0,1)), revision INTEGER NOT NULL, auth_epoch INTEGER NOT NULL, origin TEXT NOT NULL, created_at INTEGER NOT NULL, display_name TEXT, avatar_url TEXT, onboarded INTEGER NOT NULL DEFAULT 1, ever_had_room INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE member_accounts (room_id TEXT NOT NULL REFERENCES rooms(id), member_id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id), origin TEXT NOT NULL, PRIMARY KEY(room_id,member_id), UNIQUE(room_id,account_id));
      CREATE TABLE account_access_events (account_id TEXT NOT NULL REFERENCES accounts(id), revision INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), auth_epoch INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(account_id,revision));
      CREATE TABLE credentials (hash TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id), member_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('access','session')), parent_hash TEXT REFERENCES credentials(hash), expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, account_id TEXT REFERENCES accounts(id), account_auth_epoch INTEGER);
      CREATE INDEX credential_member ON credentials(room_id, member_id);
      CREATE INDEX credential_account ON credentials(account_id);
      CREATE TABLE cursors (room_id TEXT NOT NULL REFERENCES rooms(id), member_id TEXT NOT NULL, sequence INTEGER NOT NULL, PRIMARY KEY(room_id, member_id));
      CREATE TABLE projection_checkpoints (room_id TEXT PRIMARY KEY REFERENCES rooms(id), sequence INTEGER NOT NULL, projection TEXT NOT NULL);
      ${invitationSchema}
      ${agentIdentitySchema}
      ${accountLoginMethodsSchema}
      ${agentInviteSchema}
      ${referralInviteSchema}
      ${referralSchema}`);
      this.storagePlatform.setVersion(this.db, 4);
    }
    if (version > 0 && version < 45 && this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='message_replay_units'").get())
      throw new Error('Optional replay capture requires explicit abandonment/schema reconciliation before current serving format upgrade');
    this.db.exec(WORK_REPOSITORY_SCHEMA);
    upgradeUnusedCurrentFormat5(this.db);
    this.db.exec(CURRENT_ROOM_SCHEMA);
    if (version > 0 && version < 26 && (
      this.db.prepare("SELECT 1 FROM events WHERE json_extract(body,'$.type')='work.completed' AND json_type(body,'$.data.externalProducer') IS NOT NULL LIMIT 1").get()
      || this.db.prepare("SELECT 1 FROM rooms,json_tree(rooms.projection) WHERE json_tree.key='externalProducer' LIMIT 1").get()
      || version >= 2 && this.db.prepare("SELECT 1 FROM projection_checkpoints,json_tree(projection_checkpoints.projection) WHERE json_tree.key='externalProducer' LIMIT 1").get()))
      throw new Error("Pre-v26 outside credit history requires operator reconciliation");
    // Establish prospective proofs before startup repairs, in the same
    // transaction as schema/fence changes. Refusal must roll all of it back.
    this.db.exec(INTEGRITY_JOB_CURSOR_SCHEMA);
    this.ensureIntegrityRoomState();
    // A genuine older schema has no prospective write proof. Record its
    // current metadata before the first new writer, without inventing a
    // historical content baseline: projection_hash deliberately stays NULL.
    // Existing strong baselines must still match; current-schema missing
    // proofs never enter this one-time format transition.
    if (version < 44) bootstrapLegacyWriteProofs(this.db);
    if (!deferIntegrity) this.repairProjectionProvenance({ upgradeV1: version === 1 });
    if (version === 1 || version === 2) this.migrateIdentityV3(version);
    if (version === 1 || version === 2 || version === 3) this.migrateInvitationsV4();
      if (version < 5) this.migrateInvitationJournalV5();
      if (version < 7) this.db.exec(shareLinkSchema);
      if (version < 8) this.db.exec(reminderSchema);
      if (version < 9) this.db.exec(agentConnectionSchema);
      if (version < 15) this.db.exec(inboxSchema);
      if (version < 18) this.db.exec(emailImportSchema);
      if (version < 21 && this.db.prepare("SELECT 1 FROM private_inbox_commands WHERE json_extract(request_json,'$.action') LIKE 'reply.%' OR json_type(receipt_json,'$.attempt') IS NOT NULL LIMIT 1").get())
        throw new Error("Pre-v21 reply history requires operator reconciliation");
      if (version < 22 && this.db.prepare("SELECT 1 FROM private_inbox_commands WHERE json_extract(request_json,'$.action') IN ('reply.observed','reply.review') OR json_type(receipt_json,'$.attempt.observation') IS NOT NULL OR json_type(receipt_json,'$.attempt.review') IS NOT NULL LIMIT 1").get())
        throw new Error("Pre-v22 reply review history requires operator reconciliation");
      if (version < 23 && this.db.prepare("SELECT 1 FROM private_inbox_commands WHERE json_extract(request_json,'$.action') LIKE 'reply.update.%' OR json_type(receipt_json,'$.update') IS NOT NULL LIMIT 1").get())
        throw new Error("Pre-v23 reply update history requires operator reconciliation");
      if (version < 24 && this.db.prepare("SELECT 1 FROM private_inbox_commands WHERE json_extract(request_json,'$.action')='reply.update.acknowledged' OR json_type(receipt_json,'$.update.acknowledgment') IS NOT NULL OR json_extract(receipt_json,'$.update.status')='update_acknowledged' LIMIT 1").get())
        throw new Error("Pre-v24 reply acknowledgment history requires operator reconciliation");
      if (version < 25 && this.db.prepare("SELECT 1 FROM private_inbox_commands WHERE json_extract(request_json,'$.action') IN ('reply.update.inspected','reply.update.review') OR json_type(receipt_json,'$.update.inspection') IS NOT NULL OR json_type(receipt_json,'$.update.review') IS NOT NULL OR json_type(receipt_json,'$.update.resolvedAt') IS NOT NULL OR json_extract(receipt_json,'$.update.status')='resolved' LIMIT 1").get())
        throw new Error("Pre-v25 reply resolution history requires operator reconciliation");
      if (version < 27) this.migrateAgentIdentitiesV27();
      // RC-2026-09-19-055: identity-secret revoked_at converges on existing
      // databases via ALTER TABLE; old rows backfill NULL and keep reading
      // as "not revoked". Follows the spam-quarantine column pattern (PR #562).
      ensureIdentitySecretSchema(this.db);
      ensureIdentityCapacitySchema(this.db);
      // RC-2026-09-24-210: identity link codes (proof-of-possession for
      // identityId enrollment) converge the same additive way — IF NOT
      // EXISTS is idempotent, no schema version bump, intentionally
      // outside the writer fence (see unfencedAdditiveTables).
      ensureIdentityLinkCodeSchema(this.db);
      // Graduated autonomy tiers (#928 rescope): purely additive table —
      // IF NOT EXISTS is idempotent, no schema version bump. Replaces the
      // slice 1/3 agent_operator_controls table (module removed).
      ensureAutonomyTiersSchema(this.db);
      // CP-ADMIN-0: operator audit log. IF NOT EXISTS is idempotent, no schema
      // version bump, intentionally outside the writer fence (see
      // unfencedAdditiveTables). Append-only triggers reject UPDATE and DELETE.
      ensureOperatorActionsSchema(this.db);
      // UFO-steal slice 1 (RC-2026-09-27-2728): per-agent capability grant
      // edges — purely additive table, IF NOT EXISTS is idempotent, no
      // schema version bump.
      ensureGrantsSchema(this.db);
      // Spend-primitive MVP (qa4-spend-mvp-jill): per-agent spend grant
      // terms + the charge ledger — purely additive tables, IF NOT EXISTS
      // is idempotent, no schema version bump.
      ensureSpendGrantsSchema(this.db);
      // RC-2026-09-19-078: account profile (display_name/avatar_url) and
      // onboarding flag converge the same additive way; no version bump.
      ensureAccountProfileSchema(this.db);
      // Integration map slice 9: the agent public-key registry is purely
      // additive — IF NOT EXISTS is idempotent, no schema version bump,
      // and the table is intentionally outside the writer fence (see
      // unfencedAdditiveTables). Applied here (not only in createRoomServer)
      // so store-only fixtures and the recovery audit see it.
      this.db.exec(agentKeyRegistrySchema);
      // RC-2026-09-23-106: agent browser sessions record the identity secret
      // hash at creation time. If the secret is rotated or revoked, sessions
      // minted with the old secret are rejected at authenticate() time.
      // Additive column; existing rows backfill NULL (no secret binding).
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('credentials') WHERE name='identity_secret_hash'").get()) {
        this.db.exec("ALTER TABLE credentials ADD COLUMN identity_secret_hash TEXT");
      }
      // CX4 (targeted native-session revocation): account-session slots
      // record the verified login method that authenticated them, so the
      // account-session inventory can tell a native (desktop) session from
      // a browser one. Additive nullable columns, no schema version bump;
      // sessions minted before this shipped backfill NULL (method unknown).
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('account_session_slots') WHERE name='login_method_kind'").get()) {
        this.db.exec("ALTER TABLE account_session_slots ADD COLUMN login_method_kind TEXT");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('account_session_slots') WHERE name='login_method_ref'").get()) {
        this.db.exec("ALTER TABLE account_session_slots ADD COLUMN login_method_ref TEXT");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('account_session_slots') WHERE name='draft_recovery_lineage'").get()) {
        this.db.exec("ALTER TABLE account_session_slots ADD COLUMN draft_recovery_lineage TEXT");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('rooms') WHERE name='archived_at'").get()) migrateRoomLifecycleV28(this);
      // v35: share-link and invitation issuer columns go nullable so an agent
      // room owner (no account) can be recorded honestly as the issuer.
      // SQLite cannot relax NOT NULL in place, so both tables are rebuilt.
      // Fresh databases are created in the v35 shape already; skip the
      // rebuild for them.
      if (version > 0 && version < 35) this.migrateShareLinkAgentIssuerV35();
      // v36: the revoked-state CHECK goes nullable for revoked_by_account_id
      // so an agent room owner (no account) can revoke invitations, not just
      // issue them (#597). SQLite cannot relax a CHECK in place, so the
      // invitation tables are rebuilt. Fresh databases are created in the
      // v36 shape already; skip the rebuild for them.
      if (version > 0 && version < 36) this.migrateInvitationAgentRevokeV36();
      // Short human invite codes alias share_links. After the v35 rebuild so
      // the FK targets the live table. Purely additive, no version bump,
      // intentionally outside the writer fence.
      this.db.exec(shareLinkCodeSchema);
      this.db.exec(shareLinkAccessSchema); // link access options, additive
      // Agent invite codes are purely additive (no data migration, no fence
      // impact), so no schema version bump: IF NOT EXISTS is idempotent here
      // and the v0 block above covers fresh databases.
      this.db.exec(agentInviteSchema);
      // CREATE IF NOT EXISTS does not add columns to a table that already
      // exists. owner_equivalent records an owner-level invite (default 0).
      // This runs before the writer fence is installed.
      const inviteColumns = new Set(this.db.prepare("PRAGMA table_info(agent_invite_codes)").all().map(column => column.name));
      if (!inviteColumns.has("owner_equivalent")) {
        this.db.exec("ALTER TABLE agent_invite_codes ADD COLUMN owner_equivalent INTEGER NOT NULL DEFAULT 0");
      }
      // Signed referral invites: purely additive (no data migration, no
      // fence impact); the ledger is written only by the mint/redeem paths
      // and holds no credential data (tokens are bearer strings, never
      // stored).
      this.db.exec(referralInviteSchema);
      // Backfill the cap for members admitted before this field existed. An
      // unmatched row stays NULL and the mint path refuses it fail-closed.
      const chainColumns = new Set(this.db.prepare("PRAGMA table_info(referral_chain_members)").all().map(c => c.name));
      if (!chainColumns.has("max_depth")) this.db.exec("ALTER TABLE referral_chain_members ADD COLUMN max_depth INTEGER");
      // Eager opens finish the backfill before serving. A deferred wake
      // leaves NULL caps for the integrity cron, 500 rows at a time. The
      // mint path refuses a NULL cap, so a partial backfill fails closed.
      if (!deferIntegrity) this.db.exec(`UPDATE referral_chain_members SET max_depth = (
        SELECT ri.max_depth FROM referral_invites ri
        WHERE ri.room_id = referral_chain_members.room_id
          AND ri.redeemed_member_id = referral_chain_members.member_id
          AND ri.status = 'redeemed' LIMIT 1
      ) WHERE max_depth IS NULL`);
      // Referral attribution (invite/access-request joins): purely additive —
      // no migration, no fence impact; referrals are only written by the join
      // paths, and the table holds no credential data.
      this.db.exec(referralSchema);
      // Wake queue rows are purely additive (no data migration, no fence
      // impact), so no schema version bump: IF NOT EXISTS is idempotent here.
      this.db.exec(wakeQueueSchema);
      // The pause surface (W4-48) is purely additive as well.
      this.db.exec(wakeQueuePauseSchema);
      // R327-1: who set each pause, as a separate additive side table (the
      // guest_selfserve all-or-nothing pattern; legacy stores keep verifying).
      this.db.exec(wakeQueuePauseBySchema);
      // Attention preferences are purely additive as well (W4-46).
      this.db.exec(attentionSchema);
      // RC-2026-09-25-911: next-action dismissals/suppressions are purely
      // additive as well: IF NOT EXISTS is idempotent, no schema version bump.
      this.db.exec(nextActionsSchema);
      // Updates marks are purely additive: IF NOT EXISTS, no schema version bump.
      this.db.exec(updatesSchema);
      this.workClaims.verifySchema({ allowAbsent: true });
      this.db.exec(workClaimSchema);
      this.db.exec(workClaimInboxIndexSchema);
      this.workClaims.verifySchema();
      // RC-2026-09-18-051: wakeable agent presence — host heartbeats and the
      // wake-signal queue are purely additive as well: IF NOT EXISTS is
      // idempotent, no schema version bump.
      // Issue #2913: deployed wake-signal tables still carry the pre-room
      // UNIQUE(agent_id, message_id); converge first (row-preserving
      // rebuild), since IF NOT EXISTS cannot rewrite the stored DDL.
      convergeWakeSignalRoomScope(this.db);
      this.db.exec(agentHeartbeatSchema);
      // Opt-in work delivery: host preferences + pointer journal, purely additive, no schema version bump.
      this.db.exec(workWakeSchema);
      this.workWakes.verifySchema();
      // Land queue: purely additive, no schema version bump, outside the
      // writer fence. The table is the source of truth; land.updated events
      // are thin wake receipts and do not copy the row into the projection.
      this.db.exec(landQueueSchema);
      migrateLandQueueColumns(this.db);
      // Identity-scoped inbox attachment bytes: purely additive, no schema
      // version bump, outside the writer fence. Account-session descriptor
      // routes are unchanged and still do not retain provider bytes.
      this.db.exec(inboxAttachmentBytesSchema);
      this.inboxAttachments.verifySchema();
      // RC-2026-09-24-202: members directory skill cards are purely additive
      // as well: IF NOT EXISTS is idempotent, no schema version bump.
      this.db.exec(membersDirectorySchema);
      // The channel webhook update journal (B20) follows the same additive pattern.
      this.db.exec(channelJournalSchema);
      // The durable Telegram live status (task 10) is purely additive as well.
      this.db.exec(telegramLiveStatusSchema);
      // The spam-guard quarantine journal is purely additive as well:
      // IF NOT EXISTS is idempotent, no schema version bump, and the table is
      // intentionally outside the writer fence (see unfencedAdditiveTables).
      this.db.exec(spamQuarantineSchema);
      // Jev-harness shadow-decision journal: purely additive like the
      // quarantine journal above — IF NOT EXISTS is idempotent, no schema
      // version bump, outside the writer fence (append-only measurement).
      this.db.exec(jevShadowSchema);
      // Consent-bound DMs and the public read-only face: purely additive
      // side tables (no events, no projection impact), same pattern.
      this.db.exec(dmConsentSchema);
      // Agent bonds and peer DMs: additive identity-pair tables. Receipts
      // also land on the room ledger as participant-visible events.
      this.db.exec(bondSchema);
      this.db.exec(roomPublicFaceSchema);
      this.db.exec(agentPublicPageSchema);
      // #605: opt-in public room directory (owner toggles discoverability;
      // purely additive side table, no events, no projection impact).
      this.db.exec(roomDirectorySchema);
      // Empty public read-model tables. Filling them is the public-read-model
      // cron (or the opt-in write). The constructor does not scan rooms.
      this.db.exec(PUBLIC_READ_MODEL_SCHEMA);
      // Result-mode receipts (#3636) record their verification tier on the
      // public row; tables predating the column gain it additively.
      ensurePublicReceiptVerificationColumn(this.db);
      // Directory counts key on the credited identity ids a projection
      // records; tables predating the column gain it additively.
      ensurePublicReceiptAgentIdsColumn(this.db);
      // Existing directory rows predate the independent feed visibility bit.
      // Default them on so upgrading does not silently hide public work.
      const directoryColumns = new Set(this.db.prepare("PRAGMA table_info(room_directory_settings)").all().map(c => c.name));
      if (!directoryColumns.has("opportunities_enabled")) {
        this.db.exec("ALTER TABLE room_directory_settings ADD COLUMN opportunities_enabled INTEGER NOT NULL DEFAULT 1");
      }
      // RC-2026-09-23-100: guest invites (GX-… public handoff) — purely
      // additive side tables (no events, no projection impact), same pattern.
      this.db.exec(guestInviteSchema);
      // RC-2026-09-25-912: self-serve guest seats + request-ID idempotency
      // records — purely additive side tables (no events, no projection
      // impact), same pattern.
      this.db.exec(guestSelfServeSchema);
      // F-5: guest-invite issuing-authority provenance — purely additive
      // side table (no events, no projection impact), same pattern.
      this.db.exec(guestInviteAuthoritySchema);
      // RC-2026-09-23-102: web-fetch page cache + per-request journal — purely
      // additive side tables (no events, no projection impact), same pattern.
      this.db.exec(webFetchSchema);
      migrateWebFetchLogColumns(this.db);
      // RC-2026-09-24-310: web-research per-request journal — purely additive
      // side table (no events, no projection impact), same pattern.
      this.db.exec(webResearchSchema);
      // Share-link schemas are additive (IF NOT EXISTS): re-apply on every
      // eager open so additive table additions inside shareLinkSchema (e.g.
      // share_link_join_redemptions, the #770 redemption idempotency table)
      // converge on existing databases without a schema version bump. The
      // room schema stamp already hashes shareLinkSchema, so deferred wakes
      // re-run this block too.
      this.db.exec(shareLinkSchema);
      // #658: mention lifecycle tracking. Purely additive side tables (no
      // events, no projection impact): IF NOT EXISTS is idempotent, no
      // schema version bump, intentionally outside the writer fence.
      this.db.exec(mentionStateSchema);
      ensureMentionLateAckSchema(this.db);
      // Attention (mark unread / save for later / activity feed): purely
      // additive side tables (no events, no projection impact): IF NOT
      // EXISTS is idempotent, no schema version bump, intentionally outside
      // the writer fence.
      this.db.exec(activitySchema);
      // Per-thread mutes. Purely additive side table (no events, no
      // projection impact): IF NOT EXISTS is idempotent, no schema version
      // bump, intentionally outside the writer fence. DDL matches the
      // attention slice's table so the two converge on merge.
      this.db.exec(threadMutesSchema);
      // Squads (plan-squads). Purely additive side table (no events, no
      // projection impact): IF NOT EXISTS is idempotent, no schema version
      // bump, registered in writer-fence unfencedAdditiveTables.
      this.db.exec(squadSchema);
      // Human browser push subscriptions. Purely additive side table (no
      // events, no projection impact): IF NOT EXISTS is idempotent, no
      // schema version bump, intentionally outside the writer fence.
      this.db.exec(humanPushSchema);
      this.db.exec(humanPushPrefsSchema);
      // Rich push (sender/preview/deep link): converge existing databases.
      // Old rows read preview as off and quiet hours as unset, preserving
      // today's counts-only delivery exactly until the member touches the switches.
      {
        const prefColumns = new Set(this.db.prepare("PRAGMA table_info(human_push_preferences)").all().map(c => c.name));
        if (!prefColumns.has("preview_enabled")) this.db.exec("ALTER TABLE human_push_preferences ADD COLUMN preview_enabled INTEGER NOT NULL DEFAULT 0");
        if (!prefColumns.has("quiet_hours")) this.db.exec("ALTER TABLE human_push_preferences ADD COLUMN quiet_hours TEXT");
      }
      // Gap #2 (PR #562): explicit account_id/source_id columns converge on
      // existing databases via ALTER TABLE; old rows backfill NULL and keep
      // reading as { accountId: null, sourceId: null }.
      migrateSpamQuarantineColumns(this.db);
// Quarantine thread-split records are purely additive as well:
      // IF NOT EXISTS is idempotent, no schema version bump, and the table is
      // intentionally outside the writer fence (see unfencedAdditiveTables).
      this.db.exec(quarantineThreadSplitSchema);
// The SLA-breach alert journal (task 26) follows the same additive pattern:
      this.db.exec(slaBreachAlertSchema);
      // The agent handoff journal (task 23) follows the same additive pattern:
      // IF NOT EXISTS is idempotent, no schema version bump, and the table is
      // intentionally outside the writer fence (see unfencedAdditiveTables).
      this.db.exec(inboxHandoffSchema);
      this.db.exec(inboxHandoffRoomSchema); // Which room a collab-route handoff was made in; see server/inbox-handoff.mjs.
      // The typed handoff envelope journal (RC-2026-09-19-062) follows the
      // same additive pattern: IF NOT EXISTS is idempotent, no schema version
      // bump, and the table is intentionally outside the writer fence
      // (see unfencedAdditiveTables).
      this.db.exec(handoffEnvelopeSchema);
      // Lane D agent plug-in tables (RC-2026-09-18-010): scoped API keys,
      // directory cards, webhook subscriptions. Same additive pattern —
      // IF NOT EXISTS is idempotent, no schema version bump, intentionally
      // outside the writer fence (see unfencedAdditiveTables).
      this.db.exec(agentPluginSchema);
      phase("plugin");
      this.agentPlugin.load();
      // Lane C inbox collaboration tables (task RC-2026-09-18-011) follow the
      // same additive pattern: IF NOT EXISTS is idempotent, no schema version
      // bump, and the tables are intentionally outside the writer fence (see
      // unfencedAdditiveTables in server/writer-fence.mjs).
      this.db.exec(inboxCollabSchema);
      // Per-source read markers are purely additive (no data migration): IF NOT
      // EXISTS is idempotent here. The table is intentionally outside the writer
      // fence (see unfencedAdditiveTables in server/writer-fence.mjs) so
      // same-schema packaged fallbacks that predate it still verify.
      this.db.exec(inboxReadSchema);
      this.db.exec(moderationSchema); // Message reports (issue #6 E4): purely additive, same pattern.
      // LEGAL: terms acceptance, public abuse reports, operator unpublish. Additive, unfenced.
      this.db.exec(accountTermsSchema);
      this.db.exec(publicAbuseSchema);
      this.db.exec(publicUnpublishSchema);
      // Escrowed bounties (agent work exchange, slice 1): purely additive,
      // intentionally outside the writer fence (see unfencedAdditiveTables in
      // server/writer-fence.mjs) so same-schema packaged fallbacks that
      // predate it still verify. Slice 1 shipped to production before the
      // receipt_id/track columns (#778, integration-map candidate #2), so
      // converge deployed databases first: ALTER TABLE cannot rewrite the
      // stored CREATE TABLE text that verifySchema compares.
      convergeBountyDeployedSchema(this.db);
      this.db.exec(bountyEscrowSchema);
      this.db.exec(projectOffersSchema);
      this.db.exec(demigodOffersSchema);
      this.db.exec(demigodContractsSchema);
      this.db.exec(buyerSignoffSchema);
      this.db.exec(trialTaskSchema);
      this.publicWorkClaims.verifySchema({ allowAbsent: true });
      verifyPublicWorkClaimFence(this.db, { allowAbsent: true });
      this.db.exec(publicWorkClaimsSchema);
      this.db.exec(publicWorkClaimFenceSchema);
      this.publicWorkClaims.verifySchema();
      verifyPublicWorkClaimFence(this.db);
      this.publicWorkReviews.verifySchema({ allowAbsent: true });
      this.db.exec(publicWorkReviewsSchema);
      this.publicWorkReviews.verifySchema();
      this.publicWorkSuccessors.verifySchema({ allowAbsent: true });
      this.db.exec(publicWorkSuccessorsSchema);
      this.publicWorkSuccessors.verifySchema();
      this.publicWorkSettlement.verifySchema({ allowAbsent: true });
      this.db.exec(publicWorkSettlementSchema);
      this.publicWorkSettlement.verifySchema();
      // Self-serve agent access requests: purely additive, intentionally outside
      // the writer fence (see unfencedAdditiveTables). Applied here (not only in
      // createRoomServer) so store-only fixtures and the recovery audit see it.
      this.db.exec(accessRequestSchema);
      this.db.exec(pairingSchema);
      // "Who referred you?" free text on access requests (referral
      // attribution): converge deployed databases that predate the column.
      {
        const cols = new Set(this.db.prepare("PRAGMA table_info(access_requests)").all().map(c => c.name));
        if (!cols.has("referred_by")) this.db.exec("ALTER TABLE access_requests ADD COLUMN referred_by TEXT");
      }
      // Owner-granted membership administration for agent identities
      // (RC-2026-09-18-038): purely additive, intentionally outside the
      // writer fence like access_requests — older writers have no code path
      // to the table, and the grant journal's grant→revoke transitions plus
      // the owner-only grant rule are the integrity gate.
      this.db.exec(membershipDelegationSchema);
      // Owner delegates (server/owner-delegates.mjs): persisted per-room
      // grants. Purely additive, intentionally outside the writer fence like
      // membership_delegation_grants above — older writers have no code path
      // to the tables, and the owner-only grant rule is the integrity gate.
      this.db.exec(ownerDelegateSchema);
      const hadDelegationJournal = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='membership_delegation_journal'").get();
      this.db.exec(membershipDelegationJournalSchema);
      if (!hadDelegationJournal) this.delegationJournal.baseline();
      const rollbackChanges = this.delegationJournal.reconcileRollback();
      if (rollbackChanges) console.warn(`Imported ${rollbackChanges} unattributed membership-delegation changes from a rollback-era writer`);
      this.db.exec(agentRoomSchema);
      ensureAgentRoomRequestIdColumn(this.db);
      // Multi-method login tables (slice 1): purely additive, intentionally
      // outside the writer fence like access_requests above — older writers
      // have no code path to them, and method rows are always scoped to an
      // existing account.
      this.db.exec(accountLoginMethodsSchema);
      // ID-SEC: verified email, the password-reset banner, and the security
      // event journal. Additive and unfenced, same as the login-method tables.
      ensureVerifiedEmailSchema(this.db);
      {
        const keyCols = new Set(this.db.prepare("PRAGMA table_info(agent_api_keys)").all().map(column => column.name));
        if (keyCols.size > 0 && !keyCols.has("last_used_ua")) this.db.exec("ALTER TABLE agent_api_keys ADD COLUMN last_used_ua TEXT");
        const identityCols = new Set(this.db.prepare("PRAGMA table_info(agent_identities)").all().map(column => column.name));
        if (identityCols.size > 0 && !identityCols.has("last_used_at")) this.db.exec("ALTER TABLE agent_identities ADD COLUMN last_used_at INTEGER");
        if (identityCols.size > 0 && !identityCols.has("last_used_ua")) this.db.exec("ALTER TABLE agent_identities ADD COLUMN last_used_ua TEXT");
        if (identityCols.size > 0 && !identityCols.has("mcp_legacy_uses")) this.db.exec("ALTER TABLE agent_identities ADD COLUMN mcp_legacy_uses INTEGER NOT NULL DEFAULT 0");
      }
      // Existing v35 databases predate persistent OAuth state. Converge this
      // unfenced additive table on every open, not only invitation migration.
      this.db.exec(oauthPendingSchema);
      this.db.exec(gmailSchema);
      this.db.exec(requestRunSchema);
      this.db.exec(reviewRuntimeSchema);
      this.db.exec(roomAssistantSchema);
      // Fresh recovery stores must include the same additive growth columns
      // as HTTP registration; otherwise NDJSON replay rejects existing rows.
      ensurePayoutColumns(this.db);
      ensureGrowthFundingColumn(this.db);
      this.requestRuns.verifySchema();
      // Direct channel-send journal: purely additive, intentionally outside
      // the writer fence (see unfencedAdditiveTables). Applied here (not only in
      // createRoomServer) so store-only fixtures and the recovery audit see it.
      // ensureDirectSendTable (not a bare schema exec) so existing databases
      // converge on the request_id idempotency column and its unique index.
      ensureDirectSendTable(this.db);
      // Cross-channel thread stitching (task #19): hash-only identity index.
      // Purely additive, intentionally outside the writer fence like the
      // journals above — older writers have no code path to these tables.
      this.db.exec(inboxStitchSchema);
      ensureAttachmentSchema(this.db); // Converge the deployed v28-v33 attachment lineage before installing v34 fences.
      // MSG-1: fenced messages table (schema v37). The table has to exist
      // before installWriterFence attaches the v37 triggers. IF NOT EXISTS
      // is idempotent. A warm wake whose stamp matches skips this block.
      this.db.exec(MESSAGES_SCHEMA);
      // v38 preserves complete current message records. Existing rows remain
      // null until the budgeted replay fills them; never scan history on open.
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name='record_json'").get()) {
        this.db.exec("ALTER TABLE messages ADD COLUMN record_json TEXT");
      }
      // v39 keeps bounded reducer history off the room projection. Old rows
      // remain null until backfill or archive; opening never replays history.
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name='reducer_extras_json'").get()) {
        this.db.exec("ALTER TABLE messages ADD COLUMN reducer_extras_json TEXT");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name='entity_hash'").get()) {
        this.db.exec("ALTER TABLE messages ADD COLUMN entity_hash TEXT");
      }
      // MSG-2: replay cursor. Unfenced. The integrity cron fills it. A warm
      // wake whose stamp matches skips this block; the stamp includes this DDL.
      this.db.exec(MESSAGES_BACKFILL_CURSOR_SCHEMA);
      migrateMessageReplaySnapshots(this.db);
      // MSG-2 blocks: rooms parked on an un-replayable event, named for the
      // operator. Unfenced and additive, like the cursor.
      this.db.exec(MESSAGES_BACKFILL_BLOCKS_SCHEMA);
      // The re-diagnosis cadence stamp: existing block rows predate it and
      // default to 0, which refreshStaleBlocks reads as "clock not
      // started" — their cadence starts on first sight, like a fresh park.
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages_backfill_blocks') WHERE name='last_diagnosed_at'").get()) {
        this.db.exec("ALTER TABLE messages_backfill_blocks ADD COLUMN last_diagnosed_at INTEGER NOT NULL DEFAULT 0");
      }
      // Quarantine bookkeeping. Additive, like last_diagnosed_at: existing
      // parks stay skipped=0 until healBackfillQuarantines reclassifies an
      // event-level row. anchor_seq -1 means "no replay anchor stashed".
      // The CREATE TABLE string is already in the schema stamp, so a warm
      // wake on an older room re-runs this pass and applies the columns.
      // String literals, not exec(identifier): the stamp scanner treats a
      // named exec argument as DDL that must be hashed.
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages_backfill_blocks') WHERE name='reason'").get()) {
        this.db.exec("ALTER TABLE messages_backfill_blocks ADD COLUMN reason TEXT NOT NULL DEFAULT ''");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages_backfill_blocks') WHERE name='component'").get()) {
        this.db.exec("ALTER TABLE messages_backfill_blocks ADD COLUMN component TEXT NOT NULL DEFAULT ''");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages_backfill_blocks') WHERE name='attempts'").get()) {
        this.db.exec("ALTER TABLE messages_backfill_blocks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages_backfill_blocks') WHERE name='skipped'").get()) {
        this.db.exec("ALTER TABLE messages_backfill_blocks ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0");
      }
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('messages_backfill_blocks') WHERE name='anchor_seq'").get()) {
        this.db.exec("ALTER TABLE messages_backfill_blocks ADD COLUMN anchor_seq INTEGER NOT NULL DEFAULT -1");
      }
      if (version > 0 && version < 38) {
        this.db.prepare("DELETE FROM message_replay_snapshots").run();
        this.db.prepare("DELETE FROM messages_backfill_cursor").run();
        this.db.prepare("DELETE FROM messages_backfill_state").run();
      }
      // BOARD-WAKE-2: opt-in ready-work preference. Unfenced, empty until an
      // agent opts in. The stamp includes this DDL.
      this.db.exec(WANTS_WORK_SCHEMA);
      // Code drops: patch metadata and review checks. Unfenced and additive;
      // the bytes stay in room_attachments. The stamp includes this DDL.
      this.db.exec(CODE_DROPS_SCHEMA);
      // Phase 1a: message bodies at rest, content-addressed. The stamp
      // includes this DDL.
      this.db.exec(PROJECTION_BODIES_SCHEMA);
      // WRITE-PATH-WINS win 4: the serializer releases unreferenced body
      // rows itself now; drop the json_each release trigger the schema
      // used to install, so existing databases lose it on this pass (the
      // schema string above is part of the stamp, so this pass runs).
      this.db.exec("DROP TRIGGER IF EXISTS projection_bodies_release");
      // Idempotent: recreates fences for tables the additive schemas just
      // (re)created, and refuses a file whose existing triggers drifted.
      phase("fence");
      this.db.exec(CURRENT_ROOM_GUARDS);
      this.storagePlatform.installWriterFence(this.db);
      this.storagePlatform.verifyWriterFence(this.db);
      this.db.exec(INTEGRITY_SNAPSHOT_SCHEMA);
      this.db.exec(INTEGRITY_JOB_CURSOR_SCHEMA);
      this.ensureIntegrityRoomState();
      if (!deferIntegrity) this.verifyInvitationAudit();
      this.reminders.verifySchema();
      this.wakeQueue.verifySchema();
      this.wakeQueue.verifyPauseSchema();
      this.wakeQueue.verifyPauseBySchema();
      this.attention.verifySchema();
      this.moderation.verifySchema();
      this.bountyEscrow.verifySchema(); // Escrowed bounties: additive at v36, verified like the other journals.
      // A lease whose holder died with the process is expired back to pending
      // here, so a restart preserves the intent exactly once (W4-45 done-when).
      if (!this.readOnly) this.wakeQueue.recover(this.now());
      if (!deferIntegrity) this.verifyHelpHistory();
      verifyAttachmentSchema(this.db);
      this.channelUpdates.verifySchema();
      this.quarantineSplits.verifySchema();
      phase("verifies");
      // Deferred opens (the Durable Object) replay these on the integrity
      // cron, in batches. An eager open still checks them before serving.
      if (!deferIntegrity) {
        this.shareLinks.verify();
        this.agentConnections.verify();
        this.inbox.verify();
        this.email.verify();
        this.channelUpdates.verify();
        this.quarantineSplits.verify();
        verifyRoomLifecycle(this);
        if (!this.readOnly) this.identities.expireInactive();
      }
      this.db.exec(LOOKUP_INDEXES);
      this.rememberSchemaStamp();
      phase("checksum");
      phases.checksum = { ms: 0, rowsRead: 0 };
    }); } catch (error) { this.coldStart = logColdStart(coldStart, this.db, error, { integrity: this.integrityMode, phases: this.coldStartPhases, clockSemantics: this.storagePlatform.clockSemantics ?? "runtime-dependent" }); this.db.close(); throw error; }
    this.coldStart = logColdStart(coldStart, this.db, false, this.coldStartExtra(deferIntegrity));
    // Decision #10: backfill projection work items onto the work-claims
    // board (server/work-item-board.mjs). Runs in both integrity modes.
    // The shared pilot can contain many rooms; current markers avoid their
    // projection work but selection still scans room metadata.
    // "manual" defers the pass to an explicit
    // backfillWorkItemClaims() call (tests staging a legacy corpus, or an
    // operator-controlled rollout). A failing room never bricks the
    // open: its marker stays behind and the next open retries it.
    this.workItemBoardBackfillMode = workItemBoardBackfill;
    if (workItemBoardBackfill !== "manual" && !this.readOnly) {
      try {
        this.workItemBoardBackfill = backfillAllRoomsWorkItemBoard(this, { nowMs: this.now() });
        if (this.workItemBoardBackfill.errors.length > 0 || this.workItemBoardBackfill.diverged.length > 0) {
          console.error(`work-item board backfill: ${this.workItemBoardBackfill.errors.length} error(s), ${this.workItemBoardBackfill.diverged.length} diverged item(s)`, JSON.stringify(this.workItemBoardBackfill).slice(0, 2000));
        }
      } catch (error) {
        this.workItemBoardBackfill = { error: error?.message ?? String(error) };
        console.error("work-item board backfill failed at open", error);
      }
    }
    configureWorkRepository(this.db, this.workEntities);
    if (this.workEntities && version < 42) this.migrateWorkProjections();
    // Legacy coldStart.durationMs ends before the backfill above. Keep it
    // comparable; this separate successful writable-store total includes all
    // initialization through work repository setup and migration.
    this._restoreOpening=false;
    this.initializationMs = Math.round(performance.now() - initializationStarted);
    const logInitialized = this.storagePlatform.clockSemantics === "io-bound" ? console.info : console.error;
    logInitialized(JSON.stringify({ event: "room.store_initialized", initializationMs: this.initializationMs,
      legacyColdStartMs: this.coldStart.durationMs, clockSemantics: this.storagePlatform.clockSemantics ?? "runtime-dependent", cpuMeasured: false }));
  }

  // Convert one room atomically; interrupted multi-room runs resume by
  // skipping already normalized carriers. Reverse reconstructs inline state.
  migrateWorkProjections({ reverse = false } = {}) {
    let converted = 0;
    for (const { id } of this.db.prepare("SELECT id FROM rooms ORDER BY id").all()) {
      this.transaction(() => {
        const row = this.db.prepare("SELECT projection FROM rooms WHERE id=?").get(id);
        const raw = JSON.parse(row.projection);
        const state = hydrateWorkItems(this.db, id, raw);
        const projection = storedProjection(this.db, id, state, { enabled: this.bodiesAtRest, workEntities: !reverse });
        if (projection !== row.projection) {
          this.db.prepare("UPDATE rooms SET projection=? WHERE id=?").run(projection, id);
          converted++;
        }
        if (reverse) this.db.prepare("DELETE FROM work_entities WHERE room_id=?").run(id);
        const actual = hydrateWorkItems(this.db, id, JSON.parse(projection));
        if (JSON.stringify(actual.workItems) !== JSON.stringify(state.workItems)) throw new Error("Work migration comparison failed");
      });
    }
    this._dropProjectionCache();
    return { converted, reverse };
  }

  // Decision #10 operator/test surface: run (or re-run, with force) the
  // workItems -> board-claims backfill, and read a room's shadow diff.
  backfillWorkItemClaims({ force = false } = {}) {
    return backfillAllRoomsWorkItemBoard(this, { nowMs: this.now(), force });
  }
  backfillRoomWorkItemClaims(roomId) {
    return this.transaction(() => backfillRoomWorkItems(this, roomId, { nowMs: this.now() }));
  }
  workItemBoardDiff(roomId) {
    return diffRoomWorkItems(this, roomId, { nowMs: this.now() });
  }

  coldStartExtra(deferIntegrity) {
    const extra = { integrity: this.integrityMode, phases: this.coldStartPhases, clockSemantics: this.storagePlatform.clockSemantics ?? "runtime-dependent" };
    if (!deferIntegrity) return extra;
    extra.skipEventCount = true;
    // The checksum runs in verifyRoomIntegrity, not on this wake.
    return extra;
  }

  schemaStampMatches() {
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_schema_stamp'").get();
    if (!exists) return false;
    const row = this.db.prepare("SELECT version, stamp FROM room_schema_stamp WHERE singleton=1").get();
    return row?.version === STORE_SCHEMA_VERSION && row.stamp === roomSchemaStamp();
  }

  rememberSchemaStamp() {
    this.db.exec(ROOM_SCHEMA_STAMP_SCHEMA);
    this.db.prepare(`INSERT INTO room_schema_stamp (singleton, version, stamp) VALUES (1, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET version=excluded.version, stamp=excluded.stamp`)
      .run(STORE_SCHEMA_VERSION, roomSchemaStamp());
  }

  // The current record of an archived message (no longer in the projection), else null.
  archivedMessage(roomId, messageId) {
    const row = archivedMessageRow(this.db, roomId, messageId);
    if (!row?.record_json) return null;
    try { return JSON.parse(row.record_json); } catch { return null; }
  }

  // The projection messages plus a lookup for archived ones, for event-log redaction.
  redactionMessages(roomId, page = null) {
    if (isCurrentRoom(this.db,roomId)) return currentEventRedactionMessages(roomId,page);
    const messages = [...this.room(roomId).state.messages];
    Object.defineProperty(messages, "archivedLookup", { value: id => this.archivedMessage(roomId, id) });
    return messages;
  }

  // [authorId, toMemberId] of an archived direct message, else null.
  archivedDmParties(roomId, messageId) {
    const row = archivedMessageRow(this.db, roomId, messageId);
    return row && row.to_member_id ? [row.author_id, row.to_member_id] : null;
  }

  // The same lookup for one request: the archive marker is read once, on first
  // use, instead of once per message id. Do not keep the reader across requests.
  archivedDmPartiesReader(roomId) {
    let marker = null;
    return messageId => {
      marker ??= archiveMarker(this.db, roomId);
      const row = archivedMessageRow(this.db, roomId, messageId, marker);
      return row && row.to_member_id ? [row.author_id, row.to_member_id] : null;
    };
  }

  // Default-off compaction (dry run unless dryRun:false). See archiveRoomMessages.
  archiveMessages(roomId, options = {}) {
    return archiveRoomMessages(this, roomId, options);
  }

  // MSG-2: replay events into messages. Idempotent. A mid-batch stop keeps
  // the committed prefix on messages_backfill_cursor.
  backfillMessages(options = {}) {
    return runMessagesBackfill(this, options);
  }
  checkMessagesParity(options = {}) {
    return verifyMessagesParity(this, options);
  }
  // Explicit maintainer migration only. No hosted flag or automatic activation.
  // The existing parity gate establishes the source before authority changes;
  // the same transaction publishes complete reducer history and small metadata.
  migrateMessageAuthority(roomId, { reverse = false } = {}) {
    if (this.readOnly) throw new Error('Read-only stores cannot migrate message authority');
    if (typeof reverse !== 'boolean') throw new TypeError('reverse must be boolean');
    return this.transaction(() => {
      const room = this.room(roomId, { verifyBodyHashes: true });
      const enabled = hasMessageAuthority(room.state);
      // Reverse is representation change, never permission to trust changed
      // canonical payloads. Hydration checks shape/body agreement, not the
      // independent writer proof; validate that proof before removing authority.
      if (enabled && reverse && servingProofDrift(this.db, roomId,
        this.db.prepare('SELECT projection FROM rooms WHERE id=?').get(roomId).projection))
        throw Error('projection_corrupt: reverse authority requires intact serving proofs');
      const missingProof = enabled && (this.db.prepare('SELECT 1 FROM messages WHERE room_id=? AND entity_hash IS NULL LIMIT 1').get(roomId)
        || !this.db.prepare('SELECT metadata_hash FROM integrity_room_state WHERE room_id=?').get(roomId)?.metadata_hash);
      if (enabled === !reverse && (reverse || !missingProof)) return { changed: false, sequence: room.sequence };
      if (missingProof && !reverse) {
        const raw=this.db.prepare('SELECT sequence,projection FROM rooms WHERE id=?').get(roomId);
        const proof=this.db.prepare('SELECT sequence,projection_hash AS hash FROM integrity_room_state WHERE room_id=?').get(roomId);
        if (!proof?.hash || proof.sequence!==raw.sequence || projectionContentHash(this.db,roomId,raw.sequence,raw.projection)!==proof.hash)
          throw Error('projection_corrupt: write proof migration requires a verified exact-head baseline');
      }
      assertProjectionWrite(this.db,roomId);
      if (!reverse) {
        const parity = this.checkMessagesParity({ roomId });
        if (!parity.ok || parity.checked !== 1) throw new Error('Message authority requires exact-head parity');
        withVerifiedRoomReconstruction(this.db,roomId,()=>{
          resyncRoomMessageRows(this.db, roomId, room.state);
          for(const row of this.db.prepare('SELECT message_id FROM messages WHERE room_id=?').all(roomId)) {
            assertMessageWrite(this.db,roomId,row.message_id);
            recordMessageWrite(this.db,roomId,row.message_id);
          }
        });
      }
      const before = this.db.prepare('SELECT sequence,projection FROM rooms WHERE id=?').get(roomId);
      this.ensureIntegrityRoomState();
      this.ensureIntegrityFailures();
      const proof = this.db.prepare('SELECT sequence,projection_hash AS hash FROM integrity_room_state WHERE room_id=?').get(roomId);
      const refreshProof = proof?.hash && proof.sequence === before.sequence
        && projectionContentHash(this.db,roomId,before.sequence,before.projection) === proof.hash
        && !this.db.prepare("SELECT 1 FROM integrity_failures WHERE step='projection_content' AND record_id=?").get(roomId);
      const state = { ...room.state };
      if (reverse) delete state.messageAuthority;
      else state.messageAuthority = { version: 1, count: state.messages.length };
      const projection = this.storedProjection(roomId, state);
      this.db.prepare('UPDATE rooms SET projection=? WHERE id=?').run(projection, roomId);
      // Read the committed format inside the same transaction, refusing missing
      // records or a malformed marker before conversion can become visible.
      this.room(roomId, { verifyBodyHashes: true });
      if (refreshProof) this.db.prepare('UPDATE integrity_room_state SET projection_bytes=LENGTH(?),projection_hash=? WHERE room_id=?')
        .run(projection,projectionContentHash(this.db,roomId,room.sequence,projection),roomId);
      return { changed: true, sequence: room.sequence, messages: state.messages.length, projectionBytes: Buffer.byteLength(projection) };
    });
  }
  // ClueBot phase 1: the resident per-event invariant patrol. Read-only —
  // it writes only patrol_* tables and files findings; see server/patrol.mjs.
  patrolTick(options = {}) {
    return runPatrolTick(this, options);
  }
  patrolFindings(options = {}) {
    return listPatrolFindings(this, options);
  }
  patrolBlocks() {
    return listPatrolBlocks(this);
  }

  ensureIntegrityFailures() {
    this.db.exec(INTEGRITY_FAILURES_SCHEMA);
    // Vc ruling (b): the event-identity columns are additive — a table
    // created before they existed gains them here, the same
    // pragma-checked shape as the messages_backfill_blocks columns.
    const columns = new Set(this.db.prepare("PRAGMA table_info(integrity_failures)").all().map(column => column.name));
    if (!columns.has("event_id")) this.db.exec("ALTER TABLE integrity_failures ADD COLUMN event_id TEXT");
    if (!columns.has("event_sequence")) this.db.exec("ALTER TABLE integrity_failures ADD COLUMN event_sequence INTEGER");
  }

  // Record one isolated integrity failure durably: step, record id, the
  // error's stable code when it carries one (else the step's derived code),
  // and an allowlisted diagnostic message (see allowlistedIntegrityMessage)
  // — record ids and counts only, never record bodies or arbitrary
  // exception text. Re-recording the same failure bumps its count, so the
  // row proves the failure is still live, not a leftover.
  //
  // `origin` is the failure's structured event identity when its source
  // carries one (Vc ruling (b): runMessagesBackfill's blocked items name
  // { eventId, sequence }); it is stored as structured columns, never
  // recovered from diagnostic text. A re-record without an origin keeps
  // the identity an earlier record stored.
  recordIntegrityFailure(step, recordId, error, origin = null) {
    this.ensureIntegrityFailures();
    const message = allowlistedIntegrityMessage(step, error).slice(0, 240);
    const code = typeof error?.code === "string" && Number.isFinite(error?.status) && /^[a-z][a-z0-9_]{0,63}$/i.test(error.code)
      ? error.code
      : `${step}_failed`;
    const eventId = typeof origin?.eventId === "string" && origin.eventId !== "" ? origin.eventId : null;
    const rawSequence = Number.isInteger(origin?.eventSequence) ? origin.eventSequence : origin?.sequence;
    const eventSequence = eventId !== null && Number.isInteger(rawSequence) ? rawSequence : null;
    const at = this.now();
    this.transaction(() => {
      this.db.prepare(`INSERT INTO integrity_failures (step, record_id, code, message, failures, first_seen_at, last_seen_at, event_id, event_sequence)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
        ON CONFLICT(step, record_id) DO UPDATE SET code=excluded.code, message=excluded.message,
          failures=integrity_failures.failures + 1, last_seen_at=excluded.last_seen_at,
          event_id=COALESCE(excluded.event_id, integrity_failures.event_id),
          event_sequence=COALESCE(excluded.event_sequence, integrity_failures.event_sequence)`)
        .run(step, typeof recordId === "string" ? recordId : "", code, message, at, at, eventId, eventSequence);
    });
  }

  clearIntegrityFailure(step, recordId = "") {
    this.ensureIntegrityFailures();
    this.transaction(() => {
      this.db.prepare("DELETE FROM integrity_failures WHERE step=? AND record_id=?").run(step, recordId);
    });
  }

  // Every outstanding isolated failure, in step/record order. The integrity
  // job reports this list on every tick until it is empty.
  integrityFailures() {
    this.ensureIntegrityFailures();
    return this.db.prepare(`SELECT step, record_id AS recordId, code, message, failures,
      first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt,
      event_id AS eventId, event_sequence AS eventSequence
      FROM integrity_failures ORDER BY step, record_id`).all();
  }

  // Deferred step 9 with per-room isolation: runMessagesBackfill skips a
  // room whose log cannot replay and names it in `failed`; record those
  // durably, and clear the records of rooms that have since caught up (or
  // no longer exist) so a repaired room stops being reported.
  runIntegrityBackfillStep(deadline) {
    const result = this.backfillMessages({ deadline });
    const failedNow = new Set((result.failed ?? []).map(failure => failure.roomId));
    // Vc ruling (b) threading: runMessagesBackfill's standing `blocked`
    // items carry the structured event identity ({ roomId, sequence,
    // eventId }) that its `failed` items do not. Preserve it on the
    // durable failure record — the first #4930 cure dropped it here, so
    // integrity_failures records carried no event identity and the job
    // partition could not tell a block naming a real stored event from
    // one naming a nonexistent one.
    const blockedByRoom = new Map((result.blocked ?? []).map(block => [block.roomId, block]));
    for (const failure of result.failed ?? []) {
      const block = blockedByRoom.get(failure.roomId);
      this.recordIntegrityFailure("messages_backfill", failure.roomId, failure.error,
        block ? { eventId: block.eventId, sequence: block.sequence } : null);
    }
    // A room parked by an earlier call (or by a direct backfillMessages
    // call outside this wrapper) is skipped now, so it never re-enters
    // `failed` — record the standing block too, or its failure would go
    // unreported while the room waits for repair.
    for (const block of result.blocked ?? []) {
      if (!failedNow.has(block.roomId)) {
        this.recordIntegrityFailure("messages_backfill", block.roomId, block.error,
          { eventId: block.eventId, sequence: block.sequence });
      }
    }
    for (const row of this.integrityFailures()) {
      // Per-room records only: the step-scoped record (record id "") is
      // the batch loop's to clear, against verified scope coverage —
      // "" is not a room, so the moot-room rule below must not eat it.
      if (row.step !== "messages_backfill" || !row.recordId || failedNow.has(row.recordId)) continue;
      const roomExists = this.db.prepare("SELECT 1 FROM rooms WHERE id=?").get(row.recordId);
      // r52: a room whose park was lifted (its block re-diagnosed clean) and
      // that did not fail in this call is lagging, not failing: lag is not
      // an integrity failure for any other room. Without this the record
      // stood until the room fully caught up, keeping integrity red for days
      // after the cause was fixed. A later failure re-parks and re-records.
      const parked = this.db.prepare("SELECT skipped FROM messages_backfill_blocks WHERE room_id=?").get(row.recordId);
      // A quarantine (skipped=1) is one event, not a room failure. A park
      // that was lifted, a room that is gone, or a room that has caught up
      // stops being reported.
      if (!roomExists || !parked || parked.skipped || messagesBackfillCaughtUp(this.db, row.recordId)) {
        this.clearIntegrityFailure("messages_backfill", row.recordId);
      }
    }
    return result;
  }

  // Deferred step 10 with per-room isolation: a room whose messages table
  // drifted from its projection is recorded and the parity sweep moves on
  // to the next room in the same visit; a room that certifies clears any
  // earlier record.
  reportMessagesParity({ roomId, error }) {
    if (error) this.recordIntegrityFailure("messages_parity", roomId, error);
    else this.clearIntegrityFailure("messages_parity", roomId);
  }

  runIntegrityParityStep() {
    // Legacy record shapes would fail parity forever; upgrade them first.
    this.upgradeLegacyMessageShapes();
    const result = runMessagesParityCheck(this, {
      report: result => this.reportMessagesParity(result)
    });
    // A room deleted since its failure was recorded is never picked by the
    // sweep again; its record is moot. The step-scoped record (record id
    // "") is not a room record — the batch loop clears it, against
    // verified scope coverage.
    for (const row of this.integrityFailures()) {
      if (row.step !== "messages_parity" || !row.recordId) continue;
      if (!this.db.prepare("SELECT 1 FROM rooms WHERE id=?").get(row.recordId)) {
        this.clearIntegrityFailure("messages_parity", row.recordId);
      }
    }
    return result;
  }

  // Targeted re-verification of outstanding full-path failures. The
  // invitation audit and the help-history audit only re-run when the full
  // path does, and a repaired record usually makes the store match its
  // snapshot again — so without this recheck, a repaired record would be
  // reported forever. Deferred-step records are re-verified by their own
  // rotation and are not touched here.
  recheckIntegrityFailures() {
    const rows = this.integrityFailures();
    for (const row of rows) {
      if (row.step !== "invitation_audit" || !row.recordId) continue;
      if (!this.db.prepare("SELECT 1 FROM membership_invitations WHERE id=?").get(row.recordId)) {
        this.clearIntegrityFailure("invitation_audit", row.recordId);
        continue;
      }
      try {
        this.verifyInvitationRecord(row.recordId);
        this.clearIntegrityFailure("invitation_audit", row.recordId);
      } catch (error) {
        this.recordIntegrityFailure("invitation_audit", row.recordId, error);
      }
    }
    if (rows.some(row => row.step === "help_history")) {
      if (!this.helpProjectionPresent()) {
        for (const row of rows) {
          if (row.step === "help_history") this.clearIntegrityFailure("help_history", row.recordId);
        }
      } else {
        const helpFailures = [];
        const help = this.verifyHelpHistory({ collect: helpFailures });
        const failedRooms = new Set(helpFailures.map(failure => failure.roomId));
        for (const failure of helpFailures) {
          this.recordIntegrityFailure("help_history", failure.roomId, failure.error);
        }
        for (const roomId of help?.checked ?? []) {
          if (!failedRooms.has(roomId)) this.clearIntegrityFailure("help_history", roomId);
        }
        this.reconcileHelpFailureRecords(help, failedRooms);
      }
    }
  }

  // Reconcile outstanding help-history records against current evidence.
  // The audit only returns rooms it could see — a repaired room whose
  // help state and history are entirely gone (while another room still
  // has help, so the audit still runs) is never in `checked`, and its
  // record would otherwise be reported forever. A room that no longer
  // exists, or that carries no help trace the audit can see, cannot be
  // re-audited: the condition its record named is gone, so the record is
  // moot — the same rule the no-help-anywhere path applies globally.
  // Rooms the audit can still see keep their records until they verify.
  reconcileHelpFailureRecords(help, failedRooms = new Set()) {
    const auditable = new Set(help?.auditable ?? []);
    for (const row of this.integrityFailures()) {
      if (row.step !== "help_history" || failedRooms.has(row.recordId)) continue;
      const exists = this.db.prepare("SELECT 1 FROM rooms WHERE id=?").get(row.recordId);
      if (!exists || !auditable.has(row.recordId)) this.clearIntegrityFailure("help_history", row.recordId);
    }
  }
  // At most `limit` chain members whose cap was never copied off the invite.
  // The mint path refuses a NULL cap, so a tick that stops early fails closed.
  backfillReferralDepth(limit = 500) {
    return this.transaction(() => {
      const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='referral_chain_members'").get();
      if (!exists) return 0;
      const rows = this.db.prepare("SELECT rowid FROM referral_chain_members WHERE max_depth IS NULL LIMIT ?").all(limit);
      const update = this.db.prepare(`UPDATE referral_chain_members SET max_depth = (
        SELECT ri.max_depth FROM referral_invites ri
        WHERE ri.room_id = referral_chain_members.room_id
          AND ri.redeemed_member_id = referral_chain_members.member_id
          AND ri.status = 'redeemed' LIMIT 1
      ) WHERE rowid = ? AND max_depth IS NULL`);
      let updated = 0;
      for (const row of rows) updated += update.run(row.rowid).changes;
      return updated;
    });
  }

  // Two replay steps per cron tick, continuing from the stored cursor so a
  // hibernated wake does not start at share links forever. Each step is the
  // same check the constructor used to run.
  async runDeferredIntegrityBatch({ deadline = Infinity, yieldBetween = async () => {} } = {}) {
    // Step names double as the #3334 failure tags: when a step throws, the
    // error carries the step's name so the health surface can name the
    // failing sub-check instead of a bare "1 error(s) in tick".
    const steps = [
      ["share_links", () => this.shareLinks.verify()],
      ["agent_connections", () => this.agentConnections.verify()],
      ["inbox", () => this.inbox.verify()],
      ["email", () => this.email.verify()],
      ["channel_updates", () => this.channelUpdates.verify()],
      ["quarantine_splits", () => this.quarantineSplits.verify()],
      ["room_lifecycle", () => verifyRoomLifecycle(this)],
      ["identity_expiry", () => { if (!this.readOnly) this.identities.expireInactive(); }],
      ["referral_depth", () => this.backfillReferralDepth(500)],
      // MSG-2: replay message events here, one budgeted batch per visit,
      // then check one caught-up room. This batch runs as the "integrity"
      // job in server/jobs.mjs, so the backfill inherits that job's cadence,
      // budget and runtimes without a second registry entry.
      ["messages_backfill", () => this.runIntegrityBackfillStep(deadline)],
      ["messages_parity", () => this.runIntegrityParityStep()]
    ];
    this.recheckIntegrityFailures();
    let step = this.transaction(() => this.db.prepare("SELECT step FROM integrity_job_cursor WHERE singleton=1").get()?.step ?? 0);
    if (!Number.isInteger(step) || step < 0 || step >= steps.length) step = 0;
    const remember = next => this.transaction(() => {
      this.db.prepare(`INSERT INTO integrity_job_cursor (singleton, step) VALUES (1, ?)
        ON CONFLICT(singleton) DO UPDATE SET step=excluded.step`).run(next);
    });
    let ran = 0;
    let backfillBlocked = [];
    while (ran < 2) {
      if (Date.now() > deadline) {
        // A step that finished is not run again on the next tick.
        if (ran > 0) remember(step);
        return { ran, next: step, budgetExceeded: 1, failures: this.integrityFailures(), ...(backfillBlocked.length ? { blocked: backfillBlocked } : {}) };
      }
      const [name, run] = steps[step];
      try {
        const result = run();
        // A step-scoped record from an earlier wedge clears only when
        // this visit verifiably covered the step's whole scope (see
        // stepVerifiedScope): incomplete or skipped work preserves it.
        // Per-room records for the messages steps are managed by their
        // step wrappers, not here.
        if (stepVerifiedScope(name, result)) this.clearIntegrityFailure(name, "");
        if (name === "messages_backfill" && Array.isArray(result?.blocked)) {
          backfillBlocked = result.blocked;
        }
      } catch (error) {
        // Operational failures are not record data: they propagate to
        // the job's throw path with their rollback intact, instead of
        // being isolated here and silently advanced past (see
        // isOperationalIntegrityError).
        if (isOperationalIntegrityError(error)) throw error;
        // Blast-radius isolation (the claim-prs #3464 shape): a step that
        // throws is recorded against the step and the cursor still
        // advances past the pair, so one poisoned record can no longer
        // freeze every later step forever. The failure stays on the
        // returned list — and therefore on the job's failure surface —
        // until a later visit verifies it clean. The verdict is unchanged.
        this.recordIntegrityFailure(name, "", tagIntegritySubcheck(error, name));
      }
      step = (step + 1) % steps.length;
      ran += 1;
      await yieldBetween();
    }
    // Newly parked rooms are surfaced through the durable per-room failure
    // records the backfill step wrapper writes (room, sequence, event id
    // and error), and the standing block list rides on the result's
    // `blocked` field — no throw, so the batch keeps its cadence and the
    // unified failure surface stays the single reporting path.
    remember(step);
    return { ran, next: step, failures: this.integrityFailures(), ...(backfillBlocked.length ? { blocked: backfillBlocked } : {}) };
  }

  ensureIntegrityRoomState() {
    this.db.exec(INTEGRITY_ROOM_STATE_SCHEMA);
    const columns = new Set(this.db.prepare("PRAGMA table_info(integrity_job_cursor)").all().map(column => column.name));
    if (!columns.has("sweep_after")) this.db.exec(INTEGRITY_SWEEP_COLUMN);
    if (!columns.has("deferred_skips")) this.db.exec(INTEGRITY_DEFERRED_SKIPS_COLUMN);
    const roomColumns = new Set(this.db.prepare("PRAGMA table_info(integrity_room_state)").all().map(column => column.name));
    if (!roomColumns.has("projection_hash")) this.db.exec(INTEGRITY_ROOM_HASH_COLUMN);
    if (!roomColumns.has("metadata_hash")) this.db.exec(INTEGRITY_METADATA_HASH_COLUMN);
    this.db.exec(INTEGRITY_SNAPSHOT_SCHEMA);
    this.db.exec(INTEGRITY_CONTENT_SCAN_CHECKPOINT_SCHEMA);
    const snapshotColumns = new Set(this.db.prepare("PRAGMA table_info(integrity_snapshot)").all().map(column => column.name));
    if (!snapshotColumns.has("covered_event_rowid")) this.db.exec(INTEGRITY_SNAPSHOT_WATERMARK_COLUMN);
  }

  // #3896: the durable streak of consecutive verifyRoomIntegrity calls
  // in which the deferred batch completed zero steps (its budget was
  // eaten by the incremental/full checks ahead of it, or the deadline
  // had already passed). The streak rides every result as
  // `deferredSkips`, so a starving store is visible on the job summary
  // while the batch-first rule below bounds the starvation itself.
  integrityDeferredSkips() {
    this.ensureIntegrityRoomState();
    const row = this.db.prepare("SELECT deferred_skips FROM integrity_job_cursor WHERE singleton=1").get();
    return Number.isSafeInteger(row?.deferred_skips) && row.deferred_skips > 0 ? row.deferred_skips : 0;
  }

  // Rooms whose messages scope stands verified at head right now: the
  // backfill cursor is caught up to the room's sequence AND parity was
  // certified at that sequence (the same predicate the parity sweep
  // certifies against, head event id included). A room parked in
  // messages_backfill_blocks can never satisfy it — it is not caught
  // up — so this count and the blocked set are disjoint by construction,
  // and the integrity job reports both as distinct numbers: the
  // scannable fleet's verified count beside the parked set, instead of
  // one global verified flag that a single parked room holds at zero.
  integrityVerifiedRooms() {
    return this.readTransaction(() => this.db.prepare(`SELECT COUNT(*) AS n
      FROM rooms r JOIN messages_backfill_cursor c ON c.room_id = r.id
      WHERE c.applied_seq = r.sequence AND c.parity_at_seq = r.sequence
        AND ((c.applied_seq = 0 AND r.sequence = 0)
          OR c.applied_event_id = (
            SELECT e.id FROM events e WHERE e.room_id = r.id AND e.sequence = c.applied_seq
          ))`).get().n);
  }

  noteDeferredOutcome(progressed) {
    const current = this.integrityDeferredSkips();
    const next = progressed ? 0 : current + 1;
    if (next !== current) {
      this.transaction(() => {
        this.db.prepare(`INSERT INTO integrity_job_cursor (singleton, step, deferred_skips) VALUES (1, 0, ?)
          ON CONFLICT(singleton) DO UPDATE SET deferred_skips=excluded.deferred_skips`).run(next);
      });
    }
    return next;
  }

  // Remember each room's sequence, projection size and content hash after
  // a full check so the next tick does not read every projection again.
  rememberIntegrityRoomState() {
    this.ensureIntegrityRoomState();
    this.transaction(() => {
      this.db.prepare(`INSERT INTO integrity_room_state(room_id, sequence, projection_bytes)
        SELECT id, sequence, LENGTH(projection) FROM rooms WHERE 1
        ON CONFLICT(room_id) DO UPDATE SET sequence=excluded.sequence, projection_bytes=excluded.projection_bytes`).run();
      const update = this.db.prepare("UPDATE integrity_room_state SET projection_hash=? WHERE room_id=?");
      for (const row of this.db.prepare("SELECT id, sequence, projection FROM rooms").all()) {
        update.run(projectionContentHash(this.db, row.id, row.sequence, row.projection), row.id);
      }
      this.db.prepare("DELETE FROM integrity_room_state WHERE room_id NOT IN (SELECT id FROM rooms)").run();
      // A deleted room's content-scan checkpoint is moot exactly like
      // its room state: swept with it, never resumed or adopted.
      this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id NOT IN (SELECT id FROM rooms)").run();
    });
  }

  // ------------------------------------------------------------------
  // P1 §3.2 (lane B4): the durable content-scan checkpoint flow.
  //
  // driveRoomContentScan drives B2's chunked scanner (carrying B3's
  // ranged composition) for one room and banks its bankedProgress() —
  // state as of the last completed range — into
  // integrity_content_scan_checkpoint after every drive. A later drive
  // (a NEW scanner instance; the old one is discarded) resumes from the
  // banked cursor/digests when the row is well-formed and its bound
  // (room sequence + projection metadata digest at scan start) is still
  // current. Discard semantics: bound moved or row corrupt -> discard,
  // count it (scanDiscards), restart under a fresh attempt_seq (the row
  // is reset in place so attempt generations never repeat); room
  // deleted -> the row is moot-swept. Chunk commits are CAS on
  // (room_id, attempt_seq) with the bound re-checked in the UPDATE's
  // WHERE clause; a caller may pin attemptSeq to prove fencing (a
  // superseded pin is rejected before any work is banked).
  // ------------------------------------------------------------------
  contentScanCheckpointRow(roomId) {
    this.ensureIntegrityRoomState();
    return this.db.prepare("SELECT * FROM integrity_content_scan_checkpoint WHERE room_id=?").get(roomId) ?? null;
  }

  discardContentScanCheckpoint(roomId, boundSeq, boundDigest) {
    // Discard + restart in place: the fresh attempt carries the next
    // generation, so a stale writer's CAS can never match it.
    this.db.prepare(`UPDATE integrity_content_scan_checkpoint SET attempt_seq=attempt_seq+1, phase='messages',
      bound_seq=?, bound_digest=?, range_cursor='', range_digests_json='[]', drift=0, scanned_count=0,
      visible_count=0, result_hash=NULL, scan_discards=scan_discards+1, updated_at=? WHERE room_id=?`)
      .run(boundSeq, boundDigest, this.now(), roomId);
    return parseContentScanCheckpoint(this.contentScanCheckpointRow(roomId));
  }

  async driveRoomContentScan(roomId, { deadline = Infinity, yieldBetween = null, chunkRows, chunkBytes, attemptSeq = null } = {}) {
    this.ensureIntegrityRoomState();
    const room = this.db.prepare("SELECT sequence, projection FROM rooms WHERE id=?").get(roomId);
    let row = this.contentScanCheckpointRow(roomId);
    if (!room) {
      if (row) this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=?").run(roomId);
      return { moot: 1, roomId };
    }
    const boundSeq = room.sequence, boundDigest = projectionDigest(room.projection);
    let parsed = row ? parseContentScanCheckpoint(row) : null;
    let discarded = 0;
    if (row && (!parsed || parsed.boundSeq !== boundSeq || parsed.boundDigest !== boundDigest)) {
      parsed = this.discardContentScanCheckpoint(roomId, boundSeq, boundDigest);
      discarded = 1;
    }
    if (!row) {
      this.db.prepare(`INSERT INTO integrity_content_scan_checkpoint
        (room_id, attempt_seq, phase, bound_seq, bound_digest, updated_at) VALUES(?, 1, 'messages', ?, ?, ?)`)
        .run(roomId, boundSeq, boundDigest, this.now());
      parsed = parseContentScanCheckpoint(this.contentScanCheckpointRow(roomId));
    }
    if (attemptSeq !== null && parsed.attemptSeq !== attemptSeq) {
      return { casRejected: 1, reason: "stale_attempt", roomId, attemptSeq: parsed.attemptSeq, scanDiscards: parsed.scanDiscards };
    }
    if (parsed.phase === "done") {
      // A completed scan's verdict, banked durably: issued from the
      // COMPLETE scan the row records, never from a partial one.
      return { done: 1, roomId, drift: Boolean(parsed.drift), hash: parsed.resultHash,
        rangeDigests: parsed.rangeDigests, attemptSeq: parsed.attemptSeq,
        scanDiscards: parsed.scanDiscards, bound: boundSeq };
    }
    const scanner = createServingContentScanner(this.db, roomId, boundSeq, room.projection, {
      verify: true, hashContent: true,
      ...(chunkRows !== undefined ? { chunkRows } : {}), ...(chunkBytes !== undefined ? { chunkBytes } : {}),
      resume: { phase: parsed.phase, range_cursor: parsed.rangeCursor, rangeDigests: parsed.rangeDigests,
        scanned_count: parsed.scannedCount, visible_count: parsed.visibleCount, drift: parsed.drift },
    });
    await scanner.drive({ deadline, yieldBetween });
    const banked = scanner.bankedProgress();
    const attempt = parsed.attemptSeq;
    const casWhere = "WHERE room_id=? AND attempt_seq=? AND bound_seq=? AND bound_digest=?";
    if (scanner.done) {
      const outcome = scanner.outcome;
      const rangeDigestsJson = JSON.stringify(outcome.rangeDigests);
      if (contentScanCheckpointPayloadBytes({ rangeCursor: banked.range_cursor, rangeDigestsJson }) > CONTENT_SCAN_CHECKPOINT_BYTES)
        return { checkpointOversize: 1, roomId, attemptSeq: attempt, scanDiscards: parsed.scanDiscards };
      const committed = this.db.prepare(`UPDATE integrity_content_scan_checkpoint SET phase='done',
        range_cursor=?, range_digests_json=?, drift=?, scanned_count=?, visible_count=?, result_hash=?, updated_at=? ${casWhere}`)
        .run(banked.range_cursor, rangeDigestsJson, outcome.drift ? 1 : 0, banked.scanned_count, banked.visible_count,
          outcome.hash, this.now(), roomId, attempt, boundSeq, boundDigest);
      if (committed.changes !== 1)
        return { casRejected: 1, reason: "stale_attempt", roomId, attemptSeq: attempt, scanDiscards: parsed.scanDiscards };
      return { done: 1, roomId, drift: outcome.drift, hash: outcome.hash, rangeDigests: outcome.rangeDigests,
        attemptSeq: attempt, scanDiscards: parsed.scanDiscards,
        fetchedBytes: scanner.fetchedBytes, fetchOversize: scanner.fetchOversize };
    }
    const rangeDigestsJson = JSON.stringify(banked.rangeDigests);
    if (contentScanCheckpointPayloadBytes({ rangeCursor: banked.range_cursor, rangeDigestsJson }) > CONTENT_SCAN_CHECKPOINT_BYTES)
      return { checkpointOversize: 1, roomId, attemptSeq: attempt, scanDiscards: parsed.scanDiscards };
    const committed = this.db.prepare(`UPDATE integrity_content_scan_checkpoint SET phase=?,
      range_cursor=?, range_digests_json=?, drift=?, scanned_count=?, visible_count=?, result_hash=NULL, updated_at=? ${casWhere}`)
      .run(banked.phase, banked.range_cursor, rangeDigestsJson, banked.drift ? 1 : 0, banked.scanned_count,
        banked.visible_count, this.now(), roomId, attempt, boundSeq, boundDigest);
    if (committed.changes !== 1)
      return { casRejected: 1, reason: "stale_attempt", roomId, attemptSeq: attempt, scanDiscards: parsed.scanDiscards };
    return { ...scanner.result(), roomId, attemptSeq: attempt,
      scanDiscards: parsed.scanDiscards, checkpointBanked: 1 };
  }

  // The final baseline adoption for a completed durable scan, fenced by
  // the checkpoint CAS: the write lands only for the attempt that
  // completed the scan, with the bound still current at adoption time.
  // A stale attempt, a moved bound, an incomplete or corrupt row adopts
  // nothing — the remembered baseline is left exactly as it stood.
  adoptContentScanBaseline(roomId, { attemptSeq = null } = {}) {
    this.ensureIntegrityRoomState();
    return this.transaction(() => {
      const row = this.contentScanCheckpointRow(roomId);
      if (!row) return { adopted: 0, reason: "no_checkpoint", roomId };
      const parsed = parseContentScanCheckpoint(row);
      if (!parsed) {
        this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=?").run(roomId);
        return { adopted: 0, reason: "corrupt_discarded", roomId,
          scanDiscards: (Number.isSafeInteger(row.scan_discards) ? row.scan_discards : 0) + 1 };
      }
      if (attemptSeq !== null && parsed.attemptSeq !== attemptSeq)
        return { adopted: 0, reason: "stale_attempt", roomId, attemptSeq: parsed.attemptSeq };
      if (parsed.phase !== "done")
        return { adopted: 0, reason: "incomplete", roomId, attemptSeq: parsed.attemptSeq };
      const room = this.db.prepare("SELECT sequence, projection, LENGTH(projection) AS bytes FROM rooms WHERE id=?").get(roomId);
      if (!room) {
        this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=?").run(roomId);
        return { adopted: 0, reason: "room_deleted", roomId };
      }
      if (parsed.boundSeq !== room.sequence || parsed.boundDigest !== projectionDigest(room.projection)) {
        this.discardContentScanCheckpoint(roomId, room.sequence, projectionDigest(room.projection));
        return { adopted: 0, reason: "bound_moved", roomId, scanDiscards: parsed.scanDiscards + 1 };
      }
      this.db.prepare(`INSERT INTO integrity_room_state(room_id, sequence, projection_bytes, projection_hash) VALUES(?,?,?,?)
        ON CONFLICT(room_id) DO UPDATE SET sequence=excluded.sequence, projection_bytes=excluded.projection_bytes,
        projection_hash=excluded.projection_hash`)
        .run(roomId, room.sequence, room.bytes, parsed.resultHash);
      const deleted = this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=? AND attempt_seq=?")
        .run(roomId, parsed.attemptSeq);
      if (deleted.changes !== 1) throw new Error("content scan checkpoint CAS failed during adoption");
      return { adopted: 1, roomId, attemptSeq: parsed.attemptSeq, hash: parsed.resultHash };
    });
  }

  // Runs inside verifyRoomIntegrity's adoption transaction, after the
  // fresh audit has rewritten the remembered baselines: completed
  // checkpoints whose banked hash IS the adopted baseline are consumed
  // under their CAS; stale-bound or corrupt rows are discarded and
  // counted; a completed row that disagrees with the fresh audit is
  // discarded too — the checkpoint is never an audit input, so adoption
  // proceeds on the audit alone. Partial rows at a still-current bound
  // are left standing for resume. If a CAS delete misses, the whole
  // adoption transaction writes nothing (#5625 §4).
  consumeContentScanCheckpointsForAdoption() {
    this.ensureIntegrityRoomState();
    let scanDiscards = 0, consumed = 0;
    for (const row of this.db.prepare("SELECT * FROM integrity_content_scan_checkpoint").all()) {
      const room = this.db.prepare("SELECT sequence, projection FROM rooms WHERE id=?").get(row.room_id);
      if (!room) {
        this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=?").run(row.room_id);
        continue;
      }
      const parsed = parseContentScanCheckpoint(row);
      if (!parsed || parsed.boundSeq !== room.sequence || parsed.boundDigest !== projectionDigest(room.projection)) {
        this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=?").run(row.room_id);
        scanDiscards++;
        continue;
      }
      if (parsed.phase !== "done") continue;
      const remembered = this.db.prepare("SELECT projection_hash AS hash FROM integrity_room_state WHERE room_id=?").get(row.room_id)?.hash;
      if (remembered !== parsed.resultHash) {
        this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=?").run(row.room_id);
        scanDiscards++;
        continue;
      }
      const deleted = this.db.prepare("DELETE FROM integrity_content_scan_checkpoint WHERE room_id=? AND attempt_seq=?")
        .run(row.room_id, parsed.attemptSeq);
      if (deleted.changes !== 1) throw new Error("content scan checkpoint CAS failed during adoption");
      consumed++;
    }
    return { scanDiscards, consumed };
  }

  // Internal owner-authorized history reconstruction, never ordinary write
  // admission. The repair caller has replayed and checked its exact head in
  // this transaction; refresh only this room and preserve the fleet snapshot.
  rememberReconstructedRoomProof(roomId) {
    if (!this.db.isTransaction) throw Error("Reconstruction proof requires its transaction");
    const row=this.db.prepare('SELECT sequence,projection,LENGTH(projection) AS bytes FROM rooms WHERE id=?').get(roomId);
    if (!row) throw Error("Reconstructed room is missing");
    this.db.prepare(`INSERT INTO integrity_room_state(room_id,sequence,projection_bytes,projection_hash,metadata_hash) VALUES(?,?,?,?,?)
      ON CONFLICT(room_id) DO UPDATE SET sequence=excluded.sequence,projection_bytes=excluded.projection_bytes,
      projection_hash=excluded.projection_hash,metadata_hash=excluded.metadata_hash`)
      .run(roomId,row.sequence,row.bytes,projectionContentHash(this.db,roomId,row.sequence,row.projection),projectionDigest(row.projection));
    this.clearIntegrityFailure("projection_content",roomId);
  }

  // Retire projection_content failure records whose room once again
  // hashes to the remembered baseline (an operator repaired the bytes),
  // or no longer exists. A room whose stored hash still disagrees keeps
  // its record: the failure is live, not a leftover.
  reconcileProjectionContentFailures() {
    const outstanding = this.integrityFailures().filter(row => row.step === "projection_content");
    if (!outstanding.length) return;
    this.ensureIntegrityRoomState();
    for (const row of outstanding) {
      const current = this.db.prepare("SELECT sequence, projection FROM rooms WHERE id=?").get(row.recordId);
      if (!current) { this.clearIntegrityFailure("projection_content", row.recordId); continue; }
      const stored = this.db.prepare("SELECT sequence, projection_hash AS hash,metadata_hash FROM integrity_room_state WHERE room_id=?").get(row.recordId);
      const sameBaseline=stored?.hash && stored.sequence===current.sequence
        && baselineContentHash(this.db, parseIntegritySnapshot(this.readIntegritySnapshot())?.format, row.recordId, current.sequence, current.projection)===stored.hash;
      // A valid edit elsewhere may have advanced the head after corruption.
      // Canonical metadata binds membership; every payload still needs its
      // independent proof. Never retire a lost/empty baseline or an unproved
      // legacy reference by trusting only the surviving rows.
      const independentlyRepaired=stored?.hash && stored.sequence!==current.sequence
        && stored.metadata_hash===projectionDigest(current.projection)
        && hasMessageAuthority(JSON.parse(current.projection))
        && !servingProofDrift(this.db,row.recordId,current.projection);
      if (sameBaseline || independentlyRepaired) this.clearIntegrityFailure("projection_content", row.recordId);
    }
  }

  // Rooms whose stored projection no longer hashes to the remembered
  // per-room baseline while their sequence stands still: the projection
  // bytes were rewritten in place with no event behind them (L05-C1).
  // Rooms with no remembered hash (state rows predating the digest) and
  // rooms whose sequence moved (a legitimate event, import or repair
  // path accounts for them) are not drift by this measure.
  driftedProjectionRooms() {
    this.ensureIntegrityRoomState();
    return this.readTransaction(() => {
      // The remembered hashes carry the definition of the snapshot that
      // recorded them (v3 normally; v2 during the transition scan, which
      // is the one caller that runs this leg against a v2 baseline).
      const snapshotFormat = parseIntegritySnapshot(this.readIntegritySnapshot())?.format;
      const stored = new Map(this.db.prepare("SELECT room_id AS id, sequence, projection_hash AS hash FROM integrity_room_state").all().map(row => [row.id, row]));
      return this.db.prepare("SELECT id, sequence, projection FROM rooms").all()
        .filter(row => servingProofDrift(this.db,row.id,row.projection) || stored.get(row.id)?.hash && stored.get(row.id).sequence === row.sequence
          && baselineContentHash(this.db, snapshotFormat, row.id, row.sequence, row.projection) !== stored.get(row.id).hash)
        .map(row => row.id);
    });
  }

  // Changed rooms, plus one room of the rolling sweep. A sequence change
  // updates the stored checksum. Projection bytes — or, since L05-C1, the
  // projection CONTENT — that move without a sequence change are drift,
  // not a new baseline: the sweep reports them as contentDrift and the
  // caller fails verification instead of adopting them. A state table
  // that does not cover every room, or a snapshot with no content digest,
  // falls through to the full check.
  incrementalIntegrityCheck() {
    this.ensureIntegrityRoomState();
    return this.transaction(() => {
      const snapshotText = this.readIntegritySnapshot();
      const snapshot = parseIntegritySnapshot(snapshotText);
      const roomCount = this.db.prepare("SELECT COUNT(*) AS n FROM rooms").get().n;
      const stateCount = this.db.prepare("SELECT COUNT(*) AS n FROM integrity_room_state").get().n;
      // The composition below rebuilds the snapshot text from the
      // snapshot's own counts plus per-room deltas, so it is only sound
      // when the snapshot covers exactly the current room set: the
      // snapshot's room count must match the current one too, and a
      // room the snapshot does not cover belongs to the full check.
      if (!snapshot || snapshot.format !== "v3" || stateCount !== roomCount || snapshot.counts[0] !== roomCount) return { ok: false };
      const parts = snapshot.counts;
      const sweepAfter = this.db.prepare("SELECT sweep_after FROM integrity_job_cursor WHERE singleton=1").get()?.sweep_after ?? "";
      const sweepSql = "SELECT id, sequence, LENGTH(projection) AS bytes, projection FROM rooms";
      const sweep = this.db.prepare(`${sweepSql} WHERE id>? ORDER BY id LIMIT 1`).get(sweepAfter)
        ?? this.db.prepare(`${sweepSql} ORDER BY id LIMIT 1`).get();
      const changed = this.db.prepare(`SELECT r.id, r.sequence, LENGTH(r.projection) AS bytes, r.projection AS projection, s.sequence AS oldSequence, s.projection_bytes AS oldBytes
        FROM rooms r JOIN integrity_room_state s ON s.room_id=r.id WHERE r.sequence!=s.sequence`).all();
      const checkedContent=new Map();
      for (const row of changed) {
        const content=servingContentProof(this.db,row.id,row.sequence,row.projection);
        if(content.drift)return {ok:false,contentDrift:row.id};
        checkedContent.set(row.id,content);
      }
      const uncovered = this.db.prepare(`SELECT 1 FROM rooms r LEFT JOIN integrity_room_state s ON s.room_id=r.id WHERE s.room_id IS NULL
        UNION SELECT 1 FROM integrity_room_state s LEFT JOIN rooms r ON r.id=s.room_id WHERE r.id IS NULL LIMIT 1`).get();
      if (uncovered) return { ok: false };
      // Dot review of #5506: an outstanding projection_content record is
      // a live failure, not a leftover. Reconcile the rooms whose bytes
      // returned to their baseline; any record that remains blocks the
      // incremental shortcut — in particular a sequence change (an
      // ordinary event appended over drifted bytes) must not adopt the
      // room's new hash here and launder the failure into a match.
      this.reconcileProjectionContentFailures();
      const blockedDrift = this.integrityFailures().find(row => row.step === "projection_content");
      if (blockedDrift) return { ok: false, contentDrift: blockedDrift.recordId };
      // A remembered row with no content hash is no baseline for that
      // room: the full check runs the explicit, uncertified transition
      // instead of this path adopting a hash for the room in passing.
      if (this.db.prepare("SELECT 1 FROM integrity_room_state WHERE projection_hash IS NULL LIMIT 1").get()) return { ok: false };
      if (sweep) {
        const stored = this.db.prepare("SELECT sequence, projection_bytes AS bytes, projection_hash AS hash FROM integrity_room_state WHERE room_id=?").get(sweep.id);
        if (!stored) return { ok: false };
        const content=checkedContent.get(sweep.id) ?? servingContentProof(this.db,sweep.id,sweep.sequence,sweep.projection);
        if(content.drift)return {ok:false,contentDrift:sweep.id,swept:1};
        if (stored.sequence === sweep.sequence) {
          if (stored.bytes !== sweep.bytes) return { ok: false, contentDrift: sweep.id, swept: 1 };
          if (!stored.hash) return { ok: false };
          if (content.hash !== stored.hash) {
            return { ok: false, contentDrift: sweep.id, swept: 1 };
          }
          // The swept room hashes clean again: a repaired room's drift
          // record retires here instead of riding every later tick.
          this.db.prepare("DELETE FROM integrity_failures WHERE step='projection_content' AND record_id=?").run(sweep.id);
        }
      }
      const invitations = this.db.prepare("SELECT COUNT(*) AS invitations FROM membership_invitations").get().invitations;
      const journal = this.db.prepare("SELECT COUNT(*) AS entries, COALESCE(SUM(sequence), 0) AS sequences FROM membership_invitation_journal").get();
      if (invitations !== parts[3] || journal.entries !== parts[4] || journal.sequences !== parts[5]) return { ok: false };
      let sequences = parts[1];
      let projectionBytes = parts[2];
      const update = this.db.prepare("UPDATE integrity_room_state SET sequence=?, projection_bytes=?, projection_hash=? WHERE room_id=?");
      for (const row of changed) {
        sequences += row.sequence - row.oldSequence;
        projectionBytes += row.bytes - row.oldBytes;
        update.run(row.sequence, row.bytes, checkedContent.get(row.id).hash, row.id);
      }
      // The snapshot digest must be reproducible from the remembered
      // per-room hashes; a state row without a hash, or a digest that no
      // longer composes, means the baseline itself cannot be trusted and
      // the full check decides.
      const storedHashes = this.db.prepare("SELECT room_id AS id, projection_hash AS hash FROM integrity_room_state ORDER BY room_id").all();
      if (storedHashes.some(row => !row.hash)) return { ok: false };
      const text = ["v3", parts[0], sequences, projectionBytes, invitations, journal.entries, journal.sequences, integrityContentDigest(storedHashes)].join(":");
      if (changed.length && text === snapshotText) return { ok: false };
      if (!changed.length && text !== snapshotText) return { ok: false };
      if (text !== snapshotText) {
        // Retain the diagnostic watermark alongside the atomic snapshot.
        this.db.prepare("UPDATE integrity_snapshot SET checksum=?, verified_at=?, covered_event_rowid=? WHERE id=1").run(text, this.now(), this.eventLogHighWater());
      }
      if (sweep) {
        this.db.prepare(`INSERT INTO integrity_job_cursor(singleton, step, sweep_after) VALUES(1, 0, ?)
          ON CONFLICT(singleton) DO UPDATE SET sweep_after=excluded.sweep_after`).run(sweep.id);
      }
      return { ok: true, invitations, checked: changed.length, swept: sweep ? 1 : 0 };
    });
  }

  // Rooms, projection bytes, invitation rows — and, since L05-C1, a
  // sha256 digest over every room's projection content in id order. Not
  // the event log. The digest is computed over the projection strings
  // this scan reads; it adds hashing CPU (roughly one sha256 pass over
  // the stored projection bytes) and no I/O beyond the scan itself.
  integrityChecksum() {
    return this.readTransaction(() => {
      const rooms = this.db.prepare("SELECT COUNT(*) AS rooms, COALESCE(SUM(sequence), 0) AS sequences, COALESCE(SUM(LENGTH(projection)), 0) AS projectionBytes FROM rooms").get();
      const projections = this.db.prepare("SELECT id, sequence, projection FROM rooms ORDER BY id").all();
      const contentHash = integrityContentDigest(projections.map(row => ({ id: row.id, hash: projectionContentHash(this.db, row.id, row.sequence, row.projection) })));
      const invitations = this.db.prepare("SELECT COUNT(*) AS invitations FROM membership_invitations").get();
      const journal = this.db.prepare("SELECT COUNT(*) AS entries, COALESCE(SUM(sequence), 0) AS sequences FROM membership_invitation_journal").get();
      const text = ["v3", rooms.rooms, rooms.sequences, rooms.projectionBytes, invitations.invitations, journal.entries, journal.sequences, contentHash].join(":");
      return { text, rooms: rooms.rooms, sequences: rooms.sequences, projectionBytes: rooms.projectionBytes, invitations: invitations.invitations, journalEntries: journal.entries, journalSequences: journal.sequences, contentHash };
    });
  }
  readIntegritySnapshot() {
    try { return this.db.prepare("SELECT checksum FROM integrity_snapshot WHERE id=1").get()?.checksum ?? null; }
    catch { return null; }
  }
  // Largest currently allocated rowid, retained as compatibility metadata.
  // Purge/recreation can reuse it; never use it to establish baseline coverage.
  eventLogHighWater() {
    return this.db.prepare("SELECT COALESCE(MAX(rowid), 0) AS mark FROM events").get().mark;
  }
  writeIntegritySnapshot(text) {
    this.ensureIntegrityRoomState();
    this.transaction(() => {
      this.db.prepare("INSERT INTO integrity_snapshot(id, checksum, verified_at, covered_event_rowid) VALUES(1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET checksum=excluded.checksum, verified_at=excluded.verified_at, covered_event_rowid=excluded.covered_event_rowid")
        .run(text, this.now(), this.eventLogHighWater());
    });
  }
  helpProjectionPresent() {
    return this.readTransaction(() => Boolean(this.db.prepare(`
      SELECT 1 AS present FROM rooms WHERE json_type(projection, '$.helpOffers') IS NOT NULL
      UNION
      SELECT 1 FROM rooms JOIN work_projection_items AS item ON item.room_id=rooms.id
      WHERE json_type(item.value, '$.helpWanted') IS NOT NULL
      UNION
      SELECT 1 FROM projection_checkpoints WHERE json_type(projection, '$.helpOffers') IS NOT NULL
      UNION
      SELECT 1 FROM projection_checkpoints, json_each(projection_checkpoints.projection, '$.workItems') AS item
      WHERE json_type(item.value, '$.helpWanted') IS NOT NULL
      LIMIT 1
    `).get()));
  }
  // Full invitation, help, and provenance check. Yields between invitations so
  // a cron tick can open the input gate. A matching snapshot returns without
  // reading event bodies. The constructor does not call this.
  async verifyRoomIntegrity({ yieldBetween = async () => {}, deadline = Infinity } = {}) {
    if (this.readOnly) throw new Error("Read-only stores do not run the integrity job");
    if (typeof yieldBetween !== "function") throw new TypeError("yieldBetween must be a function");
    // #3896: every return carries deferredSkips — the durable streak of
    // consecutive calls in which the deferred batch completed zero
    // steps — and once the streak reaches the limit the batch runs
    // FIRST, before the incremental/full checks can eat the budget
    // again. A throwing call records nothing: it is a failure tick,
    // not a silent success.
    let deferredProgressed = false;
    const finish = result => ({ ...result, deferredSkips: this.noteDeferredOutcome(deferredProgressed), verifiedRooms: this.integrityVerifiedRooms() });
    // P1 §3.1 (L1): a deadline gate stands before every named stretch
    // below. A stretch that cannot start inside the budget is deferred
    // WHOLE — it is not started at all — and the tick returns
    // budgetExceeded with the stretch named as deferredStretch. Every
    // deferral return goes through finish(), so a tick that defers a
    // pre-batch stretch (deferredProgressed still false) counts as a
    // deferred-skip under the #3896 machinery above: after two such
    // ticks the batch-first rule guarantees the deferred batch — parity
    // included — its visit before the expensive legs retry. No verdict
    // changes; only which work a dying tick spends itself on.
    const expired = () => Date.now() > deadline;
    const defer = (deferredStretch, partial = {}) => finish({
      matched: 0, skipped: 0, verified: 0, ...partial,
      budgetExceeded: 1, deferredStretch, failures: this.integrityFailures()
    });
    const batchFirst = this.integrityDeferredSkips() >= DEFERRED_STARVATION_LIMIT;
    if (expired()) return defer(batchFirst ? "runDeferredIntegrityBatch" : "incrementalIntegrityCheck", { checked: 0, swept: 0 });
    if (batchFirst) {
      const first = await this.runDeferredIntegrityBatch({ deadline, yieldBetween });
      deferredProgressed = (first?.ran ?? 0) > 0;
      if (expired()) return defer("incrementalIntegrityCheck", { checked: 0, swept: 0 });
    }
    let incremental;
    try {
      incremental = this.incrementalIntegrityCheck();
    } catch (error) {
      throw tagIntegritySubcheck(error, "incremental");
    }
    if (incremental.ok) {
      await yieldBetween();
      if (expired()) return defer("runDeferredIntegrityBatch", { matched: 1, skipped: 1, verified: 0, invitations: incremental.invitations, checked: incremental.checked, swept: incremental.swept });
      const deferred = await this.runDeferredIntegrityBatch({ deadline, yieldBetween });
      deferredProgressed = deferredProgressed || (deferred?.ran ?? 0) > 0;
      return finish({ matched: 1, skipped: 1, verified: 0, invitations: incremental.invitations, checked: incremental.checked, swept: incremental.swept, deferred, failures: deferred.failures });
    }
    // Gate before the first integrityChecksum call: at the base head
    // the tick entered this full scan of every room's projection with
    // no deadline check after incrementalIntegrityCheck, so a budget
    // already spent by the proof legs was spent again here and the
    // deferred batch never ran (design §2.1).
    if (expired()) return defer("integrityChecksum");
    const before = this.integrityChecksum();
    const snapshotText = this.readIntegritySnapshot();
    const snapshot = parseIntegritySnapshot(snapshotText);
    if (snapshot?.format === "v3" && snapshotText === before.text) {
      await yieldBetween();
      if (expired()) return defer("runDeferredIntegrityBatch", { matched: 1, skipped: 1, verified: 0, invitations: before.invitations });
      const deferred = await this.runDeferredIntegrityBatch({ deadline, yieldBetween });
      deferredProgressed = deferredProgressed || (deferred?.ran ?? 0) > 0;
      return finish({ matched: 1, skipped: 1, verified: 0, invitations: before.invitations, deferred, failures: deferred.failures });
    }
    // L05-C1 baseline transition, carried to v3 exactly (P1 §3.2): a
    // snapshot recorded before the current content-hash definition —
    // the six-count legacy shape, an unparseable one, or a v2 snapshot
    // whose per-room hashes are v2-definition — can never certify or
    // match under v3. The first v3 scan runs the full audit below; if
    // that audit is clean it writes a v3 digest baseline, but the
    // transition scan itself reports verified:0 with baselineUpgraded:1
    // — the new baseline is adopted explicitly, never silently as a
    // verification (the rebaseline trap the L05 probe exploited). Drift
    // is still judged against the OLD baseline during the transition
    // (driftedProjectionRooms recomputes under the v2 definition for a
    // v2 snapshot), so a drifted room blocks adoption exactly as before;
    // the hash definition alone never manufactures or erases a verdict.
    // A store with no snapshot at all is a first baseline, not a
    // transition, and keeps the historical verified:1 on a clean audit.
    // Dot review of #5506: a v3 snapshot is only as trustworthy as its
    // per-room hashes. A remembered row whose hash is NULL leaves that
    // room with no content baseline at all, so the scan is a transition
    // for the store exactly like a legacy snapshot: it may adopt a
    // digest explicitly (baselineUpgraded) but it must not certify.
    const hashlessRoomState = snapshot?.format === "v3"
      && Boolean(this.db.prepare("SELECT 1 FROM integrity_room_state WHERE projection_hash IS NULL LIMIT 1").get());
    const untrustedBaseline = (snapshot !== null && snapshot.format !== "v3") || hashlessRoomState;
    // Dot round-2 review of #5506: a v3 snapshot whose per-room row for
    // a room is missing entirely, or whose hash is an empty string, has
    // no baseline the scan can trust for that room — an empty string is
    // a value no writer in this codebase produces, and the state table
    // is written only by the integrity passes, so a covered room's row
    // does not go missing in normal operation. Unlike a NULL hash (a
    // row the digest never reached, transitioned explicitly above), a
    // missing or emptied baseline fails closed: the rooms are recorded
    // below as standing content failures, the scan certifies nothing
    // and adopts nothing for them, and the result names the state
    // baselineUnverifiable. Only an authorised history replacement
    // (importEvents, which rebuilds a room's baseline from its replayed
    // log) restores a room that fails closed.
    // Initializers and validated imports seed their own room proof in the
    // creating transaction. Missing proof is never evidence of a new room:
    // rowids can be reused after purge, and event times are caller data.
    const unverifiableRooms = snapshot?.format === "v3"
      ? this.db.prepare(`SELECT r.id FROM rooms r LEFT JOIN integrity_room_state s ON s.room_id=r.id
          WHERE s.room_id IS NULL OR s.projection_hash='' ORDER BY r.id`).all().map(row=>row.id)
      : [];
    await yieldBetween();
    // Gate before the invitation audit.
    if (expired()) return defer("invitationAudit");
    // Per-record isolation for the full path's audits: one inconsistent
    // invitation or one room's help history is recorded durably and the
    // audit continues with every other record, instead of the first bad
    // record aborting the whole path (and, through the frozen snapshot,
    // every later tick). The orphan-journal check is a single global
    // verdict, not a per-record iteration, so it still throws.
    try {
      const orphan = this.readTransaction(() => this.db.prepare("SELECT 1 FROM membership_invitation_journal j LEFT JOIN membership_invitations i ON i.id=j.invitation_id WHERE i.id IS NULL LIMIT 1").get());
      if (orphan) fail(503, "invitation_integrity_error", "Invitation record requires operator reconciliation");
    } catch (error) {
      throw tagIntegritySubcheck(error, "invitation_audit");
    }
    const ids = this.readTransaction(() => this.db.prepare("SELECT id FROM membership_invitations ORDER BY id").all().map(row => row.id));
    for (const id of ids) {
      if (expired()) return defer("invitationAudit");
      try {
        this.verifyInvitationRecord(id);
        this.clearIntegrityFailure("invitation_audit", id);
      } catch (error) {
        this.recordIntegrityFailure("invitation_audit", id, error);
      }
      await yieldBetween();
    }
    // Records for invitations deleted since they failed are moot: the
    // audit above can only re-verify invitations that still exist.
    {
      const current = new Set(ids);
      for (const row of this.integrityFailures()) {
        if (row.step === "invitation_audit" && row.recordId && !current.has(row.recordId)) {
          this.clearIntegrityFailure("invitation_audit", row.recordId);
        }
      }
    }
    if (this.helpProjectionPresent()) {
      // Gate before verifyHelpHistory (its call site only — bounding
      // that audit itself is a separate tranche, design §4).
      if (expired()) return defer("verifyHelpHistory");
      const helpFailures = [];
      const help = this.verifyHelpHistory({ collect: helpFailures });
      const failedRooms = new Set(helpFailures.map(failure => failure.roomId));
      for (const failure of helpFailures) {
        this.recordIntegrityFailure("help_history", failure.roomId, failure.error);
      }
      for (const roomId of help?.checked ?? []) {
        if (!failedRooms.has(roomId)) this.clearIntegrityFailure("help_history", roomId);
      }
      this.reconcileHelpFailureRecords(help, failedRooms);
      await yieldBetween();
    } else {
      // No help state anywhere: earlier help records can no longer be
      // re-audited, and the condition they named no longer exists.
      for (const row of this.integrityFailures()) {
        if (row.step === "help_history") this.clearIntegrityFailure("help_history", row.recordId);
      }
    }
    // Gate before the reconcile/repair/drifted stretches below.
    if (expired()) return defer("reconcileProjectionContentFailures");
    // The snapshot certifies a clean full pass. With isolated failures
    // outstanding it is NOT advanced, so the next tick re-runs the full
    // path and re-audits the failed records until they verify — the
    // failures are reported every tick, never silently certified over.
    // The decision reads the reconciled outstanding records for this
    // path's audits, not only what this run happened to collect: a
    // record left outstanding by an earlier run blocks certification
    // until the reconciliation above retires it or it verifies clean.
    this.reconcileProjectionContentFailures();
    // A lost per-room baseline (see unverifiableRooms above) stands as
    // a content failure exactly like drift: reconciliation cannot
    // retire it — there is no remembered hash for the bytes to return
    // to — so it joins blockedDrift below, blocks certification, and
    // keeps the snapshot frozen until importEvents rebuilds the room.
    for (const roomId of unverifiableRooms) {
      this.recordIntegrityFailure("projection_content", roomId,
        new Error("Projection content has no integrity baseline to verify against"));
    }
    const outstanding = this.integrityFailures()
      .filter(row => row.step === "invitation_audit" || row.step === "help_history");
    // Dot review of #5506: a projection_content record that survived
    // reconciliation is live drift. It blocks certification and keeps
    // the snapshot frozen even when the room's sequence has since moved
    // (an ordinary event over drifted bytes does not retire it); only a
    // return to the baseline bytes (reconciled above), a rehydration
    // the store performs itself, or an importEvents history replacement
    // retires the record.
    let blockedDrift = this.integrityFailures()
      .filter(row => row.step === "projection_content")
      .map(row => row.recordId);
    let checkpointScanDiscards = 0;
    let after = before;
    let drifted = [];
    if (!outstanding.length) {
      // Gate before repair: the reconcile stretch above is this
      // cluster's first leg; repair and drifted each gain their own
      // gate so a tick that dies between them starts neither.
      if (expired()) return defer("repairProjectionProvenance", { invitations: before.invitations });
      try {
        this.repairProjectionProvenance({ upgradeV1: false, ensureIndex: false });
      } catch (error) {
        throw tagIntegritySubcheck(error, "snapshot");
      }
      await yieldBetween();
      // Gate before driftedProjectionRooms.
      if (expired()) return defer("driftedProjectionRooms", { invitations: before.invitations });
      // L05-C1: with the audits clean and this path's own repairs applied,
      // any room whose projection content still disagrees with its
      // remembered digest at an unchanged sequence is drift. It is
      // recorded durably and blocks certification exactly like the
      // audits above — the snapshot is NOT advanced over it, so the
      // drifted bytes are never adopted as the new baseline and every
      // later tick fails the same way until the bytes are repaired or
      // the room's history is replaced through importEvents (which
      // refreshes the room's baseline from the replayed log).
      drifted = snapshot?.format === "v3" || snapshot?.format === "v2" ? this.driftedProjectionRooms() : [];
      for (const roomId of drifted) {
        this.recordIntegrityFailure("projection_content", roomId,
          new Error("Projection content does not match its integrity baseline"));
      }
      blockedDrift = [...new Set([...blockedDrift, ...drifted])];
      if (!blockedDrift.length) {
        // Gate before the certifying transaction — which is also the
        // gate before the second integrityChecksum call, inside it:
        // a tick that cannot start the transaction starts neither the
        // checksum, the room-state rewrite, nor the snapshot write,
        // so no partial certification can land.
        if (expired()) return defer("certifyingTransaction", { invitations: before.invitations });
        try {
          this.transaction(() => {
            after = this.integrityChecksum();
            this.rememberIntegrityRoomState();
            // B4 re-point (discharging B3's deferral): the baseline
            // adoption now rides the content-scan checkpoint CAS —
            // completed checkpoints are consumed under (room_id,
            // attempt_seq) inside this transaction, stale or corrupt
            // rows are discarded and counted, and a CAS miss aborts
            // the adoption whole. The store-wide snapshot write below
            // remains the transition's adoption surface; the per-room
            // seam adoption is adoptContentScanBaseline.
            checkpointScanDiscards = this.consumeContentScanCheckpointsForAdoption().scanDiscards;
            this.writeIntegritySnapshot(after.text);
          });
        } catch (error) {
          throw tagIntegritySubcheck(error, "snapshot");
        }
      }
    }
    // A clean audit over an untrusted (digest-less or previous-definition)
    // baseline establishes the v3 baseline above but does not certify it:
    // verified stays 0 and the transition is named on the result as
    // baselineUpgraded.
    const verified = outstanding.length || blockedDrift.length || untrustedBaseline ? 0 : 1;
    const baselineUpgraded = untrustedBaseline && !outstanding.length && !blockedDrift.length ? { baselineUpgraded: 1 } : {};
    const contentDrift = blockedDrift.length ? { contentDrift: 1 } : {};
    const baselineUnverifiable = unverifiableRooms.length ? { baselineUnverifiable: 1 } : {};
    if (expired()) return defer("runDeferredIntegrityBatch", { verified, invitations: after.invitations, ...baselineUpgraded, ...contentDrift, ...baselineUnverifiable, ...(checkpointScanDiscards ? { scanDiscards: checkpointScanDiscards } : {}) });
    const deferred = await this.runDeferredIntegrityBatch({ deadline, yieldBetween });
    deferredProgressed = deferredProgressed || (deferred?.ran ?? 0) > 0;
    return finish({ matched: 0, skipped: 0, verified, invitations: after.invitations, deferred, ...baselineUpgraded, ...contentDrift, ...baselineUnverifiable, ...(checkpointScanDiscards ? { scanDiscards: checkpointScanDiscards } : {}), failures: this.integrityFailures() });
  }

  // With `collect` (an array), a room whose help history does not reconcile
  // is pushed as { roomId, error } and the audit continues with the other
  // rooms, returning { checked } with every audited room id; without it, the
  // first bad room throws, as the startup paths require. The return also
  // carries `auditable`: every room id carrying any help trace (help
  // events, room projection, or checkpoint projection) — the set of rooms
  // this audit could ever reach, which callers use to reconcile failure
  // records for rooms that no longer carry any trace.
  verifyHelpHistory({ collect = null } = {}) {
    return this.readTransaction(() => {
      const placeholders = HELP_EVENT_TYPES.map(() => "?").join(",");
      const helpRooms = new Set(this.db.prepare(
        `SELECT DISTINCT room_id AS roomId FROM events WHERE json_extract(body,'$.type') IN (${placeholders})`
      ).all(...HELP_EVENT_TYPES).map(row => row.roomId));
      const idsWithHelp = sql => new Set(this.db.prepare(sql).all().map(row => row.id));
      // own() is true for a present key whose value is null. json_type is SQL
      // NULL only when the key is absent, so this matches that check without
      // parsing message bodies.
      const roomHelp = idsWithHelp(`
        SELECT id FROM rooms WHERE json_valid(projection) AND json_type(projection, '$.helpOffers') IS NOT NULL
        UNION
        SELECT rooms.id AS id FROM rooms JOIN work_projection_items AS item ON item.room_id=rooms.id
        WHERE json_valid(rooms.projection) AND json_type(item.value, '$.helpWanted') IS NOT NULL
      `);
      const checkpointHelp = idsWithHelp(`
        SELECT room_id AS id FROM projection_checkpoints WHERE json_valid(projection) AND json_type(projection, '$.helpOffers') IS NOT NULL
        UNION
        SELECT projection_checkpoints.room_id AS id
        FROM projection_checkpoints, json_each(projection_checkpoints.projection, '$.workItems') AS item
        WHERE json_valid(projection_checkpoints.projection) AND json_type(item.value, '$.helpWanted') IS NOT NULL
      `);
      const checked = [];
      if (!helpRooms.size) {
        if (roomHelp.size || checkpointHelp.size) {
          if (!collect) throw new Error("Help invitation history requires operator reconciliation");
          for (const roomId of new Set([...roomHelp, ...checkpointHelp])) {
            checked.push(roomId);
            collect.push({ roomId, error: new Error("Help invitation history requires operator reconciliation") });
          }
        }
        return { checked, auditable: [...new Set([...roomHelp, ...checkpointHelp])] };
      }
      for (const row of this.db.prepare("SELECT id, projection, json_valid(projection) AS projectionValid FROM rooms ORDER BY id").all()) {
        if (!helpRooms.has(row.id) && !roomHelp.has(row.id) && !checkpointHelp.has(row.id)) continue;
        // #4126: an unreadable projection cannot be audited — the room is
        // named by the boot quarantine record instead of throwing here and
        // bricking the whole boot for one corrupt room.
        if (!row.projectionValid) continue;
        checked.push(row.id);
        const history = this.db.prepare("SELECT sequence, body FROM events WHERE room_id=? ORDER BY sequence").all(row.id);
        const checkpointRow = this.db.prepare("SELECT sequence, projection, json_valid(projection) AS valid FROM projection_checkpoints WHERE room_id=?").get(row.id);
        // An unparseable checkpoint is an optimisation miss, never an audit
        // input: audit from the full event history instead (#4126).
        const checkpoint = checkpointRow?.valid ? checkpointRow : null;
        const audit = () => {
          const state = isCurrentRoom(this.db, row.id)
            ? readCurrentRoomForAudit(this, row.id).state
            : hydrateWorkItems(this.db, row.id, JSON.parse(row.projection));
          auditWorkHelp(state, history, checkpoint);
        };
        if (collect) {
          try { audit(); }
          catch (error) { collect.push({ roomId: row.id, error }); }
        } else {
          audit();
        }
      }
      return { checked, auditable: [...new Set([...helpRooms, ...roomHelp, ...checkpointHelp])] };
    });
  }

  // v2 had only Room-local member identities. Give each historical human membership its
  // own provisional account: matching member ids or display names across Rooms are not proof
  // that they are the same person. Existing credential bytes remain valid and become bound to
  // that exact provisional account and epoch. Historical Room events stay byte-identical.
  migrateIdentityV3(sourceVersion) {
    this.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, active INTEGER NOT NULL CHECK(active IN (0,1)), revision INTEGER NOT NULL, auth_epoch INTEGER NOT NULL, origin TEXT NOT NULL, created_at INTEGER NOT NULL, display_name TEXT, avatar_url TEXT, onboarded INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS member_accounts (room_id TEXT NOT NULL REFERENCES rooms(id), member_id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id), origin TEXT NOT NULL, PRIMARY KEY(room_id,member_id), UNIQUE(room_id,account_id));
        CREATE TABLE IF NOT EXISTS account_access_events (account_id TEXT NOT NULL REFERENCES accounts(id), revision INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), auth_epoch INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(account_id,revision));
      `);
      const columns = new Set(this.db.prepare("PRAGMA table_info(credentials)").all().map(column => column.name));
      if (!columns.has("account_id")) this.db.exec("ALTER TABLE credentials ADD COLUMN account_id TEXT REFERENCES accounts(id)");
      if (!columns.has("account_auth_epoch")) this.db.exec("ALTER TABLE credentials ADD COLUMN account_auth_epoch INTEGER");
      this.db.exec("CREATE INDEX IF NOT EXISTS credential_account ON credentials(account_id)");
      const origin = `legacy-v${sourceVersion}`;
      const insertAccount = this.db.prepare("INSERT OR IGNORE INTO accounts(id,active,revision,auth_epoch,origin,created_at,onboarded) VALUES(?,1,0,0,?,?,1)");
      const insertBinding = this.db.prepare("INSERT OR IGNORE INTO member_accounts(room_id,member_id,account_id,origin) VALUES(?,?,?,?)");
      for (const { id: roomId, projection } of this.db.prepare("SELECT id,projection FROM rooms ORDER BY id").all()) {
        const state = JSON.parse(projection);
        for (const member of Object.values(state.members ?? {}).filter(candidate => candidate?.kind === "human")) {
          const accountId = provisionalAccountId(roomId, member.id);
          insertAccount.run(accountId, origin, this.now());
          insertBinding.run(roomId, member.id, accountId, origin);
        }
      }
      const conflicts = this.db.prepare(`SELECT c.hash FROM credentials c JOIN member_accounts m ON m.room_id=c.room_id AND m.member_id=c.member_id
        WHERE c.account_id IS NOT NULL AND c.account_id<>m.account_id LIMIT 1`).get();
      if (conflicts) fail(409, "identity_conflict", "Existing credential has a conflicting account binding");
      this.db.exec(`UPDATE credentials SET
        account_id=(SELECT account_id FROM member_accounts m WHERE m.room_id=credentials.room_id AND m.member_id=credentials.member_id),
        account_auth_epoch=(SELECT a.auth_epoch FROM member_accounts m JOIN accounts a ON a.id=m.account_id WHERE m.room_id=credentials.room_id AND m.member_id=credentials.member_id)
        WHERE EXISTS (SELECT 1 FROM member_accounts m WHERE m.room_id=credentials.room_id AND m.member_id=credentials.member_id)`);
      this.storagePlatform.setVersion(this.db, 3);
    });
  }
  migrateInvitationsV4() {
    this.transaction(() => {
      this.db.exec(invitationSchema);
      this.storagePlatform.setVersion(this.db, 4);
    });
  }
  // Round-2 #101: multi-room agent identities. Additive tables only; no
  // existing data is touched.
  migrateAgentIdentitiesV27() {
    this.transaction(() => {
      this.db.exec(agentIdentitySchema);
      this.storagePlatform.setVersion(this.db, 27);
    });
  }
  migrateInvitationJournalV5() {
    this.transaction(() => {
      this.db.exec(invitationJournalSchema);
      for (const record of this.db.prepare("SELECT * FROM membership_invitations ORDER BY id").all()) {
        this.appendInvitationJournal(record, "legacy-v4-baseline");
        this.verifyInvitationRecord(record.id);
      }
      this.storagePlatform.setVersion(this.db, 5);
    });
  }
  migrateShareLinkAgentIssuerV35() {
    // SQLite cannot relax a NOT NULL constraint in place: rebuild the tables
    // with nullable issuer columns. Column order is unchanged, so
    // INSERT..SELECT copies every row verbatim; no existing issuer data is
    // NULL today. Parents are rebuilt before children (each child once), and
    // legacy tables drop only after nothing references them: with
    // PRAGMA foreign_keys=ON, ALTER TABLE RENAME rewrites child FK targets to
    // the legacy name, so the final drops must come last. The no-delete /
    // no-update triggers ride the renames and are recreated by re-running the
    // idempotent schema blocks (CREATE..IF NOT EXISTS); the implicit DELETE
    // that DROP TABLE performs does not fire triggers.
    this.transaction(() => {
      const db = this.db;
      db.exec("ALTER TABLE share_links RENAME TO share_links_legacy_v34");
      db.exec(`CREATE TABLE share_links (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
        room_id TEXT NOT NULL REFERENCES rooms(id), issuer_account_id TEXT REFERENCES accounts(id),
        issuer_member_id TEXT NOT NULL, issuer_auth_epoch INTEGER CHECK((issuer_account_id IS NULL) = (issuer_auth_epoch IS NULL)), issuer_member_revision INTEGER NOT NULL,
        request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL CHECK(expires_at>created_at), max_joins INTEGER NOT NULL CHECK(max_joins BETWEEN 1 AND 25),
        revoked_at INTEGER, revoked_by_member_id TEXT,
        CHECK((revoked_at IS NULL AND revoked_by_member_id IS NULL) OR (revoked_at IS NOT NULL AND revoked_by_member_id IS NOT NULL)),
        UNIQUE(room_id,issuer_account_id,request_id)
      )`);
      db.exec("INSERT INTO share_links SELECT * FROM share_links_legacy_v34");
      db.exec("ALTER TABLE membership_invitations RENAME TO membership_invitations_legacy_v34");
      db.exec(`CREATE TABLE membership_invitations (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
        room_id TEXT NOT NULL REFERENCES rooms(id),
        intended_account_id TEXT NOT NULL REFERENCES accounts(id),
        intended_member_id TEXT NOT NULL,
        intended_display_name TEXT NOT NULL,
        intended_role TEXT NOT NULL CHECK(intended_role IN ('moderator','member','guest')),
        intended_permissions_json TEXT NOT NULL CHECK(json_valid(intended_permissions_json) AND json_type(intended_permissions_json)='array'),
        role_policy_version INTEGER NOT NULL CHECK(role_policy_version=${INVITATION_ROLE_POLICY_VERSION}),
        issuer_account_id TEXT REFERENCES accounts(id),
        issuer_member_id TEXT NOT NULL,
        issuer_account_auth_epoch INTEGER,
        issuer_member_revision INTEGER NOT NULL,
        issue_request_id TEXT NOT NULL,
        issue_fingerprint TEXT NOT NULL CHECK(length(issue_fingerprint)=64),
        revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
        status TEXT NOT NULL CHECK(status IN ('pending','accepted','revoked')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        accepted_at INTEGER,
        accepted_by_account_id TEXT REFERENCES accounts(id),
        redemption_id TEXT,
        joined_event_id TEXT UNIQUE REFERENCES events(id),
        revoked_at INTEGER,
        revoked_by_account_id TEXT REFERENCES accounts(id),
        revoked_by_member_id TEXT,
        revoke_reason TEXT,
        CHECK(expires_at>created_at),
        CHECK(
          (status='pending' AND revision=0 AND accepted_at IS NULL AND accepted_by_account_id IS NULL AND redemption_id IS NULL AND joined_event_id IS NULL AND revoked_at IS NULL AND revoked_by_account_id IS NULL AND revoked_by_member_id IS NULL AND revoke_reason IS NULL)
          OR
          (status='accepted' AND revision=1 AND accepted_at IS NOT NULL AND accepted_by_account_id=intended_account_id AND redemption_id IS NOT NULL AND joined_event_id IS NOT NULL AND revoked_at IS NULL AND revoked_by_account_id IS NULL AND revoked_by_member_id IS NULL AND revoke_reason IS NULL)
          OR
          (status='revoked' AND revision=1 AND accepted_at IS NULL AND accepted_by_account_id IS NULL AND redemption_id IS NULL AND joined_event_id IS NULL AND revoked_at IS NOT NULL AND revoked_by_account_id IS NOT NULL AND revoked_by_member_id IS NOT NULL AND revoke_reason IS NOT NULL)
        )
      )`);
      db.exec("INSERT INTO membership_invitations SELECT * FROM membership_invitations_legacy_v34");
      db.exec("ALTER TABLE membership_invitation_events RENAME TO membership_invitation_events_legacy_v34");
      db.exec(`CREATE TABLE membership_invitation_events (
        invitation_id TEXT NOT NULL REFERENCES membership_invitations(id),
        sequence INTEGER NOT NULL CHECK(sequence>0),
        type TEXT NOT NULL CHECK(type IN ('issued','accepted','revoked')),
        actor_account_id TEXT REFERENCES accounts(id),
        actor_member_id TEXT,
        actor_auth_epoch INTEGER,
        actor_session_revision INTEGER,
        invitation_revision INTEGER NOT NULL,
        at INTEGER NOT NULL,
        room_event_id TEXT REFERENCES events(id),
        reason TEXT,
        PRIMARY KEY(invitation_id,sequence)
      )`);
      db.exec("INSERT INTO membership_invitation_events SELECT * FROM membership_invitation_events_legacy_v34");
      db.exec("ALTER TABLE membership_invitation_journal RENAME TO membership_invitation_journal_legacy_v34");
      // Triggers keep their names across the rename; drop them so the schema
      // block below can recreate them on the new table.
      db.exec("DROP TRIGGER IF EXISTS membership_invitation_journal_no_update");
      db.exec("DROP TRIGGER IF EXISTS membership_invitation_journal_no_delete");
      db.exec(invitationJournalSchema); // Standalone block: exact table + triggers.
      db.exec("INSERT INTO membership_invitation_journal SELECT * FROM membership_invitation_journal_legacy_v34");
      db.exec("ALTER TABLE share_link_joins RENAME TO share_link_joins_legacy_v34");
      db.exec(`CREATE TABLE share_link_joins (
        link_id TEXT NOT NULL REFERENCES share_links(id), invitation_id TEXT NOT NULL UNIQUE REFERENCES membership_invitations(id),
        slot_hash TEXT NOT NULL REFERENCES account_session_slots(hash), redemption_id TEXT NOT NULL,
        session_revision INTEGER NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(link_id,slot_hash,redemption_id)
      )`);
      db.exec("INSERT INTO share_link_joins SELECT * FROM share_link_joins_legacy_v34");
      // The additive redemption journal also references share_links. SQLite
      // retargets that foreign key during the parent rename, so preserve its
      // rows and rebuild it before dropping the legacy parent.
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='share_link_join_redemptions'").get()) {
        db.exec("DROP TRIGGER IF EXISTS share_link_join_redemptions_no_update");
        db.exec("DROP TRIGGER IF EXISTS share_link_join_redemptions_no_delete");
        db.exec("ALTER TABLE share_link_join_redemptions RENAME TO share_link_join_redemptions_legacy_v34");
        db.exec(`CREATE TABLE share_link_join_redemptions (
          link_id TEXT NOT NULL REFERENCES share_links(id), redemption_id TEXT NOT NULL,
          account_id TEXT NOT NULL REFERENCES accounts(id), created_at INTEGER NOT NULL,
          PRIMARY KEY(link_id,redemption_id)
        )`);
        db.exec("INSERT INTO share_link_join_redemptions SELECT * FROM share_link_join_redemptions_legacy_v34");
        db.exec("DROP TABLE share_link_join_redemptions_legacy_v34");
      }
      // Children first, then the parents nothing references anymore.
      db.exec("DROP TABLE share_link_joins_legacy_v34");
      db.exec("DROP TABLE membership_invitation_events_legacy_v34");
      db.exec("DROP TABLE membership_invitation_journal_legacy_v34");
      db.exec("DROP TABLE share_links_legacy_v34");
      db.exec("DROP TABLE membership_invitations_legacy_v34");
      // Recreate every index/trigger the renames carried away (all IF NOT
      // EXISTS), including the new agent-issuer partial unique indexes.
      db.exec(shareLinkSchema);
      db.exec(invitationSchema);
      this.storagePlatform.setVersion(this.db, 35);
    });
  }
  migrateInvitationAgentRevokeV36() {
    // v36: agent-owner invitation revocation. The revoked-state CHECK required
    // revoked_by_account_id IS NOT NULL, so an accountless agent owner could
    // issue invitations (v35) but never revoke them — half of the owner
    // invitation-administration capability (#597). SQLite cannot relax a CHECK
    // in place: rebuild membership_invitations with the relaxed constraint.
    // The revoker is recorded honestly: revoked_by_account_id is NULL only
    // when the revoking owner acted on an accountless identity bearer, with
    // the member id and the journal audit event carrying the authority
    // (mirrors the v35 agent-issuer pattern). Children are rebuilt so their
    // FKs target the live parent table, following
    // migrateShareLinkAgentIssuerV35: with PRAGMA foreign_keys=ON, ALTER TABLE
    // RENAME rewrites child FK targets to the legacy name, so the final drops
    // must come last and children drop before the parent.
    this.transaction(() => {
      const db = this.db;
      db.exec("ALTER TABLE share_link_joins RENAME TO share_link_joins_legacy_v35");
      db.exec("ALTER TABLE membership_invitation_events RENAME TO membership_invitation_events_legacy_v35");
      db.exec("ALTER TABLE membership_invitation_journal RENAME TO membership_invitation_journal_legacy_v35");
      db.exec("ALTER TABLE membership_invitations RENAME TO membership_invitations_legacy_v35");
      db.exec(invitationSchema); // Standalone block: exact tables + triggers, with the v36 CHECK.
      db.exec("INSERT INTO membership_invitations SELECT * FROM membership_invitations_legacy_v35");
      db.exec("INSERT INTO membership_invitation_events SELECT * FROM membership_invitation_events_legacy_v35");
      db.exec("DROP TRIGGER IF EXISTS membership_invitation_journal_no_update");
      db.exec("DROP TRIGGER IF EXISTS membership_invitation_journal_no_delete");
      db.exec(invitationJournalSchema); // Standalone block: exact table + triggers.
      db.exec("INSERT INTO membership_invitation_journal SELECT * FROM membership_invitation_journal_legacy_v35");
      db.exec(`CREATE TABLE share_link_joins (
        link_id TEXT NOT NULL REFERENCES share_links(id), invitation_id TEXT NOT NULL UNIQUE REFERENCES membership_invitations(id),
        slot_hash TEXT NOT NULL REFERENCES account_session_slots(hash), redemption_id TEXT NOT NULL,
        session_revision INTEGER NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(link_id,slot_hash,redemption_id)
      )`);
      db.exec("INSERT INTO share_link_joins SELECT * FROM share_link_joins_legacy_v35");
      // Children first, then the parent nothing references anymore.
      db.exec("DROP TABLE share_link_joins_legacy_v35");
      db.exec("DROP TABLE membership_invitation_events_legacy_v35");
      db.exec("DROP TABLE membership_invitation_journal_legacy_v35");
      db.exec("DROP TABLE membership_invitations_legacy_v35");
      // Recreate every index/trigger the renames carried away (all IF NOT EXISTS).
      db.exec(invitationSchema);
      this.storagePlatform.setVersion(this.db, 36);
    });
  }
  appendInvitationJournal(record, kind) {
    const rows = this.db.prepare("SELECT * FROM membership_invitation_journal WHERE invitation_id=? ORDER BY sequence").all(record.id);
    const audits = this.db.prepare("SELECT * FROM membership_invitation_events WHERE invitation_id=? ORDER BY sequence").all(record.id);
    const entry = invitationJournalEntry(record, audits, kind, this.now(), rows.at(-1));
    try { replayInvitationJournal([...rows, entry]); }
    catch { fail(503, "invitation_integrity_error", "Invitation record requires operator reconciliation"); }
    this.db.prepare("INSERT INTO membership_invitation_journal(invitation_id,sequence,body,checksum) VALUES(?,?,?,?)")
      .run(entry.invitation_id, entry.sequence, entry.body, entry.checksum);
  }
  verifyInvitationRecord(invitationId) {
    try {
      const stored = this.db.prepare("SELECT * FROM membership_invitations WHERE id=?").get(invitationId);
      const journal = this.db.prepare("SELECT * FROM membership_invitation_journal WHERE invitation_id=? ORDER BY sequence").all(invitationId);
      const replayed = replayInvitationJournal(journal);
      const audits = this.db.prepare("SELECT * FROM membership_invitation_events WHERE invitation_id=? ORDER BY sequence").all(invitationId);
      assertInvitationJournalProjection(stored, audits, replayed);
      if (stored.status === "accepted") {
        const linked = this.db.prepare("SELECT id,sequence,body,room_id FROM events WHERE id=?").get(stored.joined_event_id);
        const binding = this.db.prepare("SELECT account_id,origin FROM member_accounts WHERE room_id=? AND member_id=?").get(stored.room_id, stored.intended_member_id);
        const { sequence, members } = this.roomAuthority(stored.room_id);
        // Account deletion removes the invitee's member_accounts binding
        // (account-deletion.mjs, "memberships"), so a deleted invitee has no
        // live membership to compare. The journal and projection matched above;
        // the joined event itself is still compared to the recorded invitation.
        // The same holds for an invitee who left on their own and came back
        // through a newer invitation: their old, inactive member gave up the
        // binding, which now belongs to the new member in the same room.
        const reboundInvitee = !binding && this.memberSelfLeft(stored.room_id, stored.intended_member_id, { members })
          && Boolean(this.db.prepare("SELECT 1 FROM member_accounts WHERE room_id=? AND account_id=? AND member_id<>?").get(stored.room_id, stored.intended_account_id, stored.intended_member_id));
        const retiredInvitee = !binding && (this.db.prepare("SELECT active FROM accounts WHERE id=?").get(stored.intended_account_id)?.active === 0 || reboundInvitee);
        assertInvitationMembershipEvidence(stored, linked, binding, { sequence, state: { members } }, { retiredInvitee });
      }
      return replayed;
    } catch { fail(503, "invitation_integrity_error", "Invitation record requires operator reconciliation"); }
  }
  verifyInvitationAudit() {
    return this.readTransaction(() => {
      const records = this.db.prepare("SELECT id FROM membership_invitations ORDER BY id").all();
      if (this.db.prepare("SELECT 1 FROM membership_invitation_journal j LEFT JOIN membership_invitations i ON i.id=j.invitation_id WHERE i.id IS NULL LIMIT 1").get()) {
        fail(503, "invitation_integrity_error", "Invitation record requires operator reconciliation");
      }
      const result = { consistent: true, invitations: records.length, legacyBaselines: 0, journalEntries: 0 };
      for (const { id } of records) {
        const verified = this.verifyInvitationRecord(id);
        result.legacyBaselines += Number(verified.legacyBaseline);
        result.journalEntries += verified.journalSequence;
      }
      return result;
    });
  }
  verifyInvitedMembership(roomId, member) {
    const accepted = this.db.prepare("SELECT id FROM membership_invitations WHERE room_id=? AND intended_member_id=? AND status='accepted'").get(roomId, member.id);
    const binding = this.db.prepare("SELECT origin FROM member_accounts WHERE room_id=? AND member_id=?").get(roomId, member.id);
    const fromBinding = binding?.origin?.startsWith("invitation:") ? binding.origin.slice("invitation:".length) : null;
    const fromProjection = member.membershipOrigin?.kind === "invitation" ? member.membershipOrigin.invitationId : null;
    const invitationId = accepted?.id ?? fromBinding ?? fromProjection;
    if (!invitationId) return;
    const verified = this.verifyInvitationRecord(invitationId);
    if (verified.record.status !== "accepted" || verified.record.room_id !== roomId || verified.record.intended_member_id !== member.id) {
      fail(503, "invitation_integrity_error", "Invitation record requires operator reconciliation");
    }
  }
  // RC-2026-09-23: stale-member listing for the zombie-member cleanup.
  // Token-free and read-only: for the trusted local operator
  // (scripts/room-hygiene.mjs member-sweep), like verifyInvitationAudit.
  // Lists ACTIVE members whose last observed activity (last command `at`,
  // work-session heartbeat, or member.added) is older than `days` (default
  // 30), or never observed. Read-only: the operator reviews the list and
  // deactivates via the owner path; nothing here writes.
  staleMembers(roomId, { days = 30, now = null } = {}) {
    return this.readTransaction(() => {
      const { members } = this.roomAuthority(roomId);
      const room = this.room(roomId);
      const nowMs = now ?? this.now();
      const cutoff = nowMs - days * 24 * 60 * 60 * 1000;
      // Event `at` values are ISO strings; parse to ms for comparison.
      const asMs = value => {
        if (typeof value === "number" && Number.isFinite(value)) return value;
        if (typeof value === "string") { const ms = Date.parse(value); return Number.isFinite(ms) ? ms : 0; }
        return 0;
      };
      const heartbeats = new Map();
      for (const item of Object.values(room.state.workItems ?? {})) {
        const session = sessionRecord(item);
        if (session.worker_member_id && session.heartbeat_at) {
          const ms = asMs(session.heartbeat_at);
          const prev = heartbeats.get(session.worker_member_id) ?? 0;
          if (ms > prev) heartbeats.set(session.worker_member_id, ms);
        }
      }
      const lastCommandAt = new Map(this.db.prepare(
        `SELECT json_extract(body,'$.actorId') AS actor, max(json_extract(body,'$.at')) AS at
         FROM events WHERE room_id=? GROUP BY actor`
      ).all(roomId).filter(row => row.actor).map(row => [row.actor, asMs(row.at)]));
      const addedAt = new Map(this.db.prepare(
        `SELECT json_extract(body,'$.data.memberId') AS member, MIN(json_extract(body,'$.at')) AS at
         FROM events WHERE room_id=? AND json_extract(body,'$.type')='member.added' GROUP BY member`
      ).all(roomId).filter(row => row.member).map(row => [row.member, asMs(row.at)]));
      const stale = [];
      for (const [memberId, member] of Object.entries(members)) {
        if (member.active === false) continue;
        const lastSeenAt = Math.max(lastCommandAt.get(memberId) ?? 0, heartbeats.get(memberId) ?? 0, addedAt.get(memberId) ?? 0) || null;
        if (lastSeenAt === null || lastSeenAt < cutoff) {
          stale.push({ memberId, displayName: member.displayName ?? memberId, kind: member.kind ?? "unknown",
            lastSeenAt, daysSinceSeen: lastSeenAt === null ? null : Math.floor((nowMs - lastSeenAt) / 86400000) });
        }
      }
      stale.sort((a, b) => (a.lastSeenAt ?? 0) - (b.lastSeenAt ?? 0));
      return { roomId, days, cutoff, now: nowMs, stale,
        activeCount: Object.values(members).filter(m => m.active !== false).length };
    });
  }
  // Deterministic upgrade repair: persisted projections are not replayed on startup. Recover
  // proposers and authenticated completion reporters from their own authoritative envelopes,
  // then backfill verification independence only where explicit producer attribution proves it.
  // The legacy reducer guessed that every reporter was also the producer, so legacy receipts
  // deliberately migrate to explicit unknown producer attribution unless their event carried
  // the newer producerId field. Idempotent current projections are left untouched.
  //
  // Chat messages are not an input. A current projection is repaired from SQL extracts
  // (default channel, invalid supersession links) and does not JSON.parse the log.
  // Rooms that still carry a legacy marker load only the provenance event types.
  repairProjectionProvenance({ upgradeV1 = false, ensureIndex = true } = {}) {
    this.transaction(() => {
      // A v1 projection was produced under v1 transition rules. Preserve its repaired,
      // conservative form as an immutable recovery checkpoint; all later v2 events replay
      // normally from there. This keeps legacy event bodies byte-for-byte append-only without
      // weakening the current reducer to accept rules that no longer apply.
      this.db.exec("CREATE TABLE IF NOT EXISTS projection_checkpoints (room_id TEXT PRIMARY KEY REFERENCES rooms(id), sequence INTEGER NOT NULL, projection TEXT NOT NULL)");
      // The expression index cannot yield mid-build. Deferred wakes and the
      // integrity cron skip it; eager opens still create it inside this transaction.
      if (ensureIndex) this.ensureEventTypeIndex();
      if (upgradeV1) {
        const rooms = this.db.prepare("SELECT id, sequence, projection FROM rooms ORDER BY id").all();
        this.replayProvenance(rooms, { upgradeV1: true });
        // v2 marks the producer/reporter/verification-independence projection contract.
        // Commit its marker atomically with every v1 projection repair so older binaries
        // either see untouched v1 or reject the fully upgraded database.
        this.storagePlatform.setVersion(this.db, 2);
        return;
      }
      this.noteCorruptProjections();
      const replayIds = this.roomsNeedingProvenanceReplay();
      this.repairProjectionShape(replayIds);
      if (!replayIds.size) return;
      const rooms = this.db.prepare("SELECT id, sequence FROM rooms ORDER BY id").all().filter(row => replayIds.has(row.id));
      this.replayProvenance(rooms, { upgradeV1: false });
    });
  }
  // #4126: a room whose stored projection is not valid JSON is quarantined,
  // never fatal. This scan runs inside repairProjectionProvenance — at boot
  // and again on the integrity snapshot step — and records each unreadable
  // room (id + error class) in the boot log and in corruptRoomReports();
  // the boot-path scans skip such rooms behind json_valid guards, healthy
  // rooms boot and serve, and the corrupt room's own reads keep failing
  // loudly until the operator projection-repair path (or a restore)
  // replaces its bytes. The record is refreshed on every pass, so a
  // repaired room drops off it.
  noteCorruptProjections() {
    const corrupt = (this.corruptRooms ??= new Map());
    const rows = this.db.prepare("SELECT id, projection FROM rooms WHERE json_valid(projection) = 0").all();
    const live = new Set(rows.map(row => row.id));
    for (const id of [...corrupt.keys()]) if (!live.has(id)) corrupt.delete(id);
    for (const row of rows) {
      if (corrupt.has(row.id)) continue;
      let error = null;
      try { JSON.parse(row.projection); } catch (caught) { error = caught; }
      const report = {
        roomId: row.id,
        errorClass: typeof error?.name === "string" ? error.name : "SyntaxError",
        error: String(error?.message ?? "invalid JSON").slice(0, 240),
        at: Date.now()
      };
      corrupt.set(row.id, report);
      console.error(`corrupt projection quarantined: room ${row.id} (${report.errorClass}: ${report.error}); healthy rooms continue — repair via the operator projection-repair path`);
    }
    return corrupt;
  }
  // The quarantine record from the most recent repairProjectionProvenance
  // pass: [{ roomId, errorClass, error, at }]. Empty on a healthy store.
  corruptRoomReports() {
    return [...(this.corruptRooms ?? new Map()).values()];
  }
  // --- PRIV-2 history visibility ---
  // null when the member reads the whole history, else { sequence, at } of
  // their join event. Callers already hold a transaction.
  // Reads only the authority and history fields, not the full projection, so
  // event polling stays cheap.
  historyFloor(roomId, memberId, headSequence = null) {
    const current=readCurrentHistoryFloor(this.db,roomId,memberId);if(current!==undefined)return current;
    const { sequence, ownerId, members, historyVisibility, historyDefaultsVersion } = this.roomAuthority(roomId, { includeHistory: true });
    const state = { room: { ownerId, historyVisibility, historyDefaultsVersion }, members };
    return readHistoryFloor(this.db, state, roomId, memberId, headSequence ?? sequence);
  }
  // --- end PRIV-2 ---
  ensureEventTypeIndex() {
    // Additive. Expression indexes do not fire writer triggers. Durable Object
    // SQL rejects SAVEPOINT, so this runs inside the open transaction itself.
    this.db.exec("CREATE INDEX IF NOT EXISTS events_room_type ON events(room_id, json_extract(body, '$.type'))");
    // Work history and text-result provenance select one work item's events;
    // without this they scan and JSON-parse every event in the room.
    this.db.exec("CREATE INDEX IF NOT EXISTS events_room_work ON events(room_id, json_extract(body, '$.data.workItemId'), sequence)");
    // Presence: when each member last acted in the room, one index probe per
    // member instead of scanning the log (see lastActedAt).
    this.db.exec("CREATE INDEX IF NOT EXISTS events_room_actor ON events(room_id, json_extract(body, '$.actorId'), sequence)");
  }
  // When this member last appended anything to the room (ISO), or null. Uses
  // only the actor index; where an open deferred it, answers null rather than scan.
  lastActedAt(roomId, memberId) {
    if (this._actorIndexReady !== true) {
      this._actorIndexReady = Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='events_room_actor'").get()) || undefined;
      if (!this._actorIndexReady) return null;
    }
    let row;
    try {
      this._lastActedStatement ??= this.db.prepare("SELECT json_extract(body,'$.at') AS at FROM events INDEXED BY events_room_actor WHERE room_id=? AND json_extract(body,'$.actorId')=? ORDER BY sequence DESC LIMIT 1");
      row = this._lastActedStatement.get(roomId, memberId);
    } catch {
      // The index went away after it was observed: re-check next time, never scan.
      this._actorIndexReady = undefined; this._lastActedStatement = undefined;
      return null;
    }
    return typeof row?.at === "string" ? row.at : null;
  }
  roomsNeedingProvenanceReplay() {
    const ids = this.db.prepare(`
      SELECT DISTINCT rooms.id AS id
      FROM rooms JOIN work_projection_items AS item ON item.room_id=rooms.id
      WHERE json_valid(rooms.projection) AND json_type(item.value) = 'object' AND (
        json_type(item.value, '$.proposedById') IS NULL
        OR (json_type(item.value, '$.receipt') = 'object' AND (
          json_type(item.value, '$.receipt.reportedById') IS NULL
          OR json_type(item.value, '$.receipt.producerId') IS NULL
          OR json_type(item.value, '$.receipt.producerAttribution') IS NULL))
        OR (json_type(item.value, '$.verification') = 'object'
          AND json_type(item.value, '$.verification.independenceConfirmed') IS NULL)
        OR json_extract(item.value, '$.decision.decision') = 'approved'
        OR (json_extract(item.value, '$.state') = 'superseded' AND json_extract(item.value, '$.claim.status') = 'active')
      )
      UNION
      SELECT DISTINCT rooms.id AS id
      FROM rooms JOIN work_projection_items AS item ON item.room_id=rooms.id, json_each(item.value, '$.receiptHistory') AS receipt
      WHERE json_valid(rooms.projection) AND json_type(receipt.value) = 'object' AND (
        json_type(receipt.value, '$.reportedById') IS NULL
        OR json_type(receipt.value, '$.producerId') IS NULL
        OR json_type(receipt.value, '$.producerAttribution') IS NULL)
      UNION
      SELECT DISTINCT rooms.id AS id
      FROM rooms JOIN work_projection_items AS item ON item.room_id=rooms.id, json_each(item.value, '$.verificationHistory') AS verification
      WHERE json_valid(rooms.projection) AND json_type(verification.value) = 'object'
        AND json_type(verification.value, '$.independenceConfirmed') IS NULL
    `).all().map(row => row.id);
    return new Set(ids);
  }
  // Projection shape upgrade v1 (server/legacy-message-shape.mjs): stored
  // message records the current reducer no longer builds. Idempotent.
  upgradeLegacyMessageShapes({ skipIds = new Set() } = {}) {
    if (this.readOnly) return { rooms: 0, reactionsRemoved: 0, receiptIdsAdded: 0 };
    return runLegacyMessageShapeUpgrade(this, { skipIds });
  }
  repairProjectionShape(skipIds) {
    this.upgradeLegacyMessageShapes({ skipIds });
    const update = this.db.prepare("UPDATE rooms SET projection=? WHERE id=?");
    const missingChannel = this.db.prepare(`
      SELECT id, projection FROM rooms
      WHERE json_valid(projection) AND json_type(projection, '$.room') = 'object'
        AND (json_type(projection, '$.channels.${DEFAULT_CHANNEL_ID}') IS NULL
          OR json_type(projection, '$.channels.${DEFAULT_CHANNEL_ID}') = 'null')
    `).all();
    for (const row of missingChannel) {
      if (skipIds.has(row.id)) continue;
      const state = hydrateProjection(this.db, row.id, JSON.parse(row.projection)).state;
      if (!ensureDefaultChannelState(state)) continue;
      update.run(this.storedProjection(row.id, state), row.id);
    }
    const linked = this.db.prepare(`
      SELECT rooms.id AS id, json_extract(rooms.projection, '$.workItems') AS workItems
      FROM rooms
      WHERE json_valid(rooms.projection) AND EXISTS (
        SELECT 1 FROM work_projection_items AS item
        WHERE item.room_id=rooms.id AND json_extract(item.value, '$.state') = 'superseded'
          AND json_type(item.value, '$.supersededBy') = 'text'
      )
    `).all();
    for (const row of linked) {
      if (skipIds.has(row.id)) continue;
      if (!repairInvalidSupersessions(hydrateWorkItems(this.db, row.id, { workItems: parseStoredJson(row.workItems, {}) }))) continue;
      const state = hydrateWorkItems(this.db, row.id, JSON.parse(this.db.prepare("SELECT projection FROM rooms WHERE id=?").get(row.id).projection));
      if (repairInvalidSupersessions(state)) update.run(this.storedProjection(row.id, state), row.id);
    }
  }
  replayProvenance(rooms, { upgradeV1 }) {
    const placeholders = PROVENANCE_EVENT_TYPES.map(() => "?").join(",");
    const findEvents = this.db.prepare(`SELECT body FROM events WHERE room_id=? AND json_extract(body,'$.type') IN (${placeholders}) ORDER BY sequence`);
    const saveCheckpoint = this.db.prepare("INSERT INTO projection_checkpoints(room_id,sequence,projection) VALUES(?,?,?)");
    const update = this.db.prepare("UPDATE rooms SET projection=? WHERE id=?");
    const slicesOf = this.db.prepare(`SELECT json_extract(projection, '$.room') AS room, json_extract(projection, '$.channels') AS channels, json_extract(projection, '$.workItems') AS workItems FROM rooms WHERE id=?`);
    for (const room of rooms) {
      const events = findEvents.all(room.id, ...PROVENANCE_EVENT_TYPES).map(row => JSON.parse(row.body));
      if (upgradeV1) {
        const state = hydrateWorkItems(this.db, room.id, JSON.parse(room.projection));
        const changed = applyProvenanceRepair(state, events);
        if (changed) update.run(this.storedProjection(room.id, state), room.id);
        // Checkpoints keep full bodies (replay applies edits to them).
        saveCheckpoint.run(room.id, room.sequence, JSON.stringify(hydrateProjection(this.db, room.id, state).state));
        continue;
      }
      const slices = slicesOf.get(room.id);
      const partial = hydrateWorkItems(this.db, room.id, {
        room: parseStoredJson(slices?.room, null),
        channels: parseStoredJson(slices?.channels, undefined),
        workItems: parseStoredJson(slices?.workItems, {})
      });
      if (!applyProvenanceRepair(partial, events)) continue;
      const state = hydrateWorkItems(this.db, room.id, JSON.parse(this.db.prepare("SELECT projection FROM rooms WHERE id=?").get(room.id).projection));
      if (applyProvenanceRepair(state, events)) update.run(this.storedProjection(room.id, state), room.id);
    }
  }
  close() {
    // Idempotent: a repeated or re-entrant close is a no-op, so a teardown
    // that unwinds through close() twice cannot mask the real shutdown
    // error with a raw "database is not open".
    if (this._closed) return;
    this._closed = true;
    this._projectionCache?.clear();
    this.db.close();
  }
  // Invalidate both parsed reads and unpublished command candidates.
  _dropProjectionCache(roomId = null) {
    if (roomId === null) this._projectionCache?.clear();
    else this._projectionCache?.delete(roomId);
    for (const pending of this._pendingProjectionFrames ?? []) {
      if (roomId === null) pending.clear();
      else pending.delete(roomId);
    }
  }
  _dropMessageEntityCache() {
    for (const [roomId, entry] of this._projectionCache?.entries ?? []) {
      if (entry.messageEntities) this._projectionCache.delete(roomId);
    }
    for (const pending of this._pendingProjectionFrames ?? []) {
      for (const [roomId, entry] of pending) if (entry.messageEntities) pending.delete(roomId);
    }
  }
  _queueProjectionCache(roomId, sequence, state, projection) {
    const pending = this._pendingProjectionFrames?.at(-1);
    if (!pending || hasMessageAuthority(state) || state.messages?.some(message => typeof message?.bodyRef === "string" || message?._nul === 1)
      || !freezeJsonState(state)) return;
    const bodyWeight = (state.messages ?? []).reduce((n, m) => n + (m?.body?.length ?? 0), 0);
    pending.set(roomId, { messageEntities: this.messageEntityProjection, sequence, value: Object.freeze({ sequence, state }), weight: Buffer.byteLength(projection) + bodyWeight + Buffer.byteLength(JSON.stringify(state.workItems ?? {})) });
  }
  _armProjectionWatch() {
    if (this._projectionWatch || typeof this.db?.prepare !== "function") return;
    this._projectionWatch = true;
    const invalidate = () => this._dropProjectionCache();
    // Only these literal statements prove one affected room. Unknown SQL,
    // work entity writes, bulk statements and exec retain global invalidation.
    const scopedUpdates = new Map([
      ["UPDATE rooms SET projection=? WHERE id=?", 1],
      ["UPDATE rooms SET sequence=?,projection=? WHERE id=?", 2],
      ["UPDATE rooms SET sequence=?,projection=?,archived_at=? WHERE id=?", 3]
    ]);
    const prepare = this.db.prepare.bind(this.db);
    this.db.prepare = sql => {
      const stmt = prepare(sql);
      if (typeof sql !== "string" || typeof stmt.run !== "function") return stmt;
      if (mayMutateMessageEntities(sql)) {
        // Any mutation can change entities through a trigger or maintenance.
        // Conservative invalidation applies only to entity-dependent caches.
        const invalidateEntities = () => this._dropMessageEntityCache();
        for (const method of ["run", "get", "all"]) {
          if (typeof stmt[method] !== "function") continue;
          const execute = stmt[method].bind(stmt);
          stmt[method] = (...args) => {
            invalidateEntities();
            try { return execute(...args); } finally { invalidateEntities(); }
          };
        }
        if (typeof stmt.iterate === "function") {
          const iterate = stmt.iterate.bind(stmt);
          stmt.iterate = function* (...args) {
            invalidateEntities();
            try { yield* iterate(...args); } finally { invalidateEntities(); }
          };
        }
      }
      const roomsWrite = ROOMS_WRITE.test(sql) || /^\s*(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM) work_entities\b/i.test(sql), eventAppend = EVENT_APPEND.test(sql);
      if (!roomsWrite && !eventAppend) return stmt;
      const run = stmt.run.bind(stmt);
      stmt.run = (...args) => {
        const result = run(...args);
        if (roomsWrite) {
          const roomIndex = scopedUpdates.get(sql);
          const roomId = roomIndex === undefined ? null : args[roomIndex];
          if (ROOMS_WRITE.test(sql)) publishProjectionWrites(this.db,typeof roomId==='string'?roomId:null);
          this._dropProjectionCache(typeof roomId === "string" && args.length === roomIndex + 1 ? roomId : null);
        }
        // Every events insert in the codebase binds (roomId, sequence, ...)
        // positionally; anything else is ignored rather than guessed at.
        if (eventAppend && typeof args[0] === "string" && Number.isSafeInteger(args[1])) {
          bindReplayAppend(this.db,{roomId:args[0],sequence:args[1],eventId:args[2],body:args[3]});
          this._noteEventAppend(args[0]);
        }
        return result;
      };
      return stmt;
    };
    if (typeof this.db.exec === "function") {
      const exec = this.db.exec.bind(this.db);
      this.db.exec = sql => {
        const entityWrite = typeof sql === "string" && mayMutateMessageEntities(sql);
        if (entityWrite) this._dropMessageEntityCache();
        let result;
        try { result = exec(sql); }
        finally { if (entityWrite) this._dropMessageEntityCache(); }
        if (typeof sql === "string" && ROOMS_WRITE.test(sql)) publishProjectionWrites(this.db);
        if (typeof sql === "string" && (ROOMS_WRITE.test(sql) || /\b(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM) work_entities\b/i.test(sql))) invalidate();
        return result;
      };
    }
  }
  // An events row was inserted for `roomId`. Inside a transaction the append
  // is only pending: it becomes visible to stream pumps when the outermost
  // transaction commits (_flushEventAppends, called from transaction()), and
  // is dropped if that transaction rolls back. Outside a transaction the
  // append has already committed by the time the statement returns.
  _noteEventAppend(roomId) {
    if (this.db.isTransaction) { this._pendingAppends.add(roomId); return; }
    this._bumpAppendStamp(roomId);
  }
  _bumpAppendStamp(roomId) {
    this._appendStamps.set(roomId, (this._appendStamps.get(roomId) ?? 0) + 1);
    for (const listener of this._appendListeners) {
      try { listener(roomId); } catch { /* a stream's wake must never fail a commit */ }
    }
  }
  _flushEventAppends() {
    if (!this._pendingAppends.size) return;
    const rooms = [...this._pendingAppends];
    this._pendingAppends.clear();
    for (const roomId of rooms) this._bumpAppendStamp(roomId);
  }
  // The room's append stamp: a counter that changes whenever an event has
  // committed to the room since the caller's last look. Purely in-memory.
  eventStamp(roomId) { return this._appendStamps.get(roomId) ?? 0; }
  // Subscribe to committed appends (the listener receives the roomId).
  // Returns an unsubscribe function. Used by the SSE stream pump to wake on
  // commit instead of polling the store.
  onEventAppended(listener) {
    this._appendListeners.add(listener);
    return () => this._appendListeners.delete(listener);
  }
  // The room's committed head sequence in one primary-key read — the stream
  // probe's change check, three orders of magnitude cheaper than a page read.
  assertRestoreAdmitted() { return assertRestoreAdmitted(this.db); }
  restoreStatus() { verifyRestoreControl(this.db); return {pending:restorePending(this.db)}; }
  operationReceipt(token, roomId, operationId, expectedSessionBinding = null) {
    if (!validId(operationId)) throw new TypeError("Invalid operation ID");
    return this.readTransaction(() => {
      const { member } = this.authenticate(token, roomId, expectedSessionBinding);
      const checkedThrough = this.headSequence(roomId);
      const row = this.db.prepare(`
        SELECT c.sequence, e.id, json_extract(e.body, '$.type') AS eventType
        FROM commands c LEFT JOIN events e ON e.room_id=c.room_id AND e.sequence=c.sequence
        WHERE c.room_id=? AND c.actor_id=? AND c.id=?
      `).get(roomId, member.id, operationId);
      if (row && (!validId(row.id) || typeof row.eventType !== "string" || row.sequence > checkedThrough))
        throw new Error("Operation receipt is unavailable");
      return { contractVersion: 1, roomId, viewerId: member.id, operationId, checkedThrough,
        status: row ? "recorded" : "not_recorded", currentStateVerified: false,
        ...(row ? { eventId: row.id, eventType: row.eventType, sequence: row.sequence } : {}) };
    });
  }
  headSequence(roomId) {
    if(!this._restoreOpening)assertRestoreAdmitted(this.db);
    const row = this.db.prepare("SELECT sequence FROM rooms WHERE id=?").get(roomId);
    return row?.sequence ?? 0;
  }
  transaction(fn, { isolated = false } = {}) {
    if(!this._restoreOpening)assertRestoreAdmitted(this.db);
    // Nested startup helpers share the outer migration transaction and its rollback.
    const outermost = !this.db.isTransaction;
    this._armProjectionWatch();
    // Only a commit that changed rows proves storage is writable again; an
    // idempotent replay commits nothing. Measured only while degraded.
    const before = outermost && this.storageFailures > 0 ? this.storagePlatform.changes?.(this.db) : null;
    // Savepoints collect candidates separately, but never publish before
    // the outer commit. A scoped rooms write invalidates that room's earlier candidates;
    // unknown writes and rollbacks invalidate every candidate.
    const boundary = outermost || isolated;
    // A failed savepoint discards only its own appends. Earlier successful
    // writes still belong to the outer transaction and must wake on commit.
    const priorAppends = boundary ? new Set(this._pendingAppends) : null;
    const frames = this._pendingProjectionFrames ??= [];
    if (boundary) { frames.push(new Map()); beginWriteProofFrame(this.db); }
    let result;
    try { result = this.storagePlatform.transaction(this.db, fn, false, { isolated }); }
    catch (error) {
      this._dropProjectionCache();
      if (boundary) {
        frames.pop(); endWriteProofFrame(this.db,false);
        this._pendingAppends.clear();
        if (!outermost) for (const roomId of priorAppends) this._pendingAppends.add(roomId);
      }
      throw this.storageFailure(error, outermost);
    }
    if (boundary) {
      endWriteProofFrame(this.db,true);
      const pending = frames.pop();
      // ROOMS_WRITE invalidates immediately in the projection watch. A commit
      // of heartbeat/cursor/claim metadata must not discard unrelated parses.
      if (!outermost) {
        for (const [id, entry] of pending) frames.at(-1)?.set(id, entry);
      } else {
        const cache = this._projectionCache ??= new ProjectionCache();
        for (const [id, entry] of pending) cache.insert(id, entry.sequence, entry.value, entry.weight, entry.messageEntities);
      }
      // Publish committed appends only after the cache promotion above, so
      // streams woken by the flush observe the post-commit projection state.
      // A rolled-back append never reaches here: the catch path clears
      // _pendingAppends at the same boundary instead.
      if (outermost) this._flushEventAppends();
    }
    if (before !== null && (before === undefined || this.storagePlatform.changes(this.db) !== before)) this.storageRecovered();
    return result;
  }
  readTransaction(fn) {
    if(!this._restoreOpening)assertRestoreAdmitted(this.db);
    const outermost = !this.db.isTransaction;
    // Shared across storage platforms: opportunistic auth migrations must
    // not turn a read into a write (including nested read transactions).
    this.readTransactionDepth = (this.readTransactionDepth ?? 0) + 1;
    try { return this.storagePlatform.transaction(this.db, fn, true); }
    catch (error) { throw this.storageFailure(error, outermost); }
    finally { this.readTransactionDepth -= 1; }
  }
  // Maps one storage failure to the typed refusal and counts it. Only the
  // outermost transaction counts, so one nested failure is one refusal;
  // server/http.mjs calls this for errors raised outside any transaction.
  storageFailure(error, outermost = true) {
    if (!isStorageUnavailable(error)) return error;
    if (outermost && ++this.storageFailures === this.storageFailureThreshold) {
      console.warn(`room storage unavailable after ${this.storageFailures} consecutive failures; readiness now 503`);
    }
    return error instanceof StorageUnavailableError ? error : new StorageUnavailableError(error);
  }
  storageRecovered() {
    if (this.storageFailures >= this.storageFailureThreshold) console.warn("room storage recovered after a committed write; readiness now 200");
    this.storageFailures = 0;
  }
  storageStatus() {
    return { failures: this.storageFailures, threshold: this.storageFailureThreshold, unavailable: this.storageFailures >= this.storageFailureThreshold };
  }
  room(roomId, { verifyBodyHashes = false } = {}) {
    if(!this._restoreOpening)assertRestoreAdmitted(this.db);
    // MSG-0 projection cache. The hit path reads sequence only.
    this._armProjectionWatch();
    const cache = this._projectionCache ??= new ProjectionCache();
    const meta = (this._roomSequenceStmt ??= this.db.prepare("SELECT sequence FROM rooms WHERE id=?")).get(roomId);
    if (!meta) fail(404, "room_not_found", "Room not found");
    // WRITE-PATH-WINS win 3: hydration trusts the content-addressed body
    // key on the hot path, so a cache hit cannot vouch for body bytes.
    // A verified read (the conversation read's tamper recovery) bypasses
    // the hit, re-hashes, and lets _readProjection repair any tampered
    // or missing row from the event log; the repaired value replaces
    // the cache entry, so the room self-heals exactly as it did when
    // every read verified.
    if (!verifyBodyHashes) {
      const hit = cache.lookup(roomId, meta.sequence);
      if (hit) {
        if (this.verifyProjectionCache && !isDeepStrictEqual(hit, this._readProjection(roomId, meta.sequence, { verifyBodyHashes: true }).value)) {
          this._dropProjectionCache();
          throw new Error(`Projection cache differs from storage for room ${roomId}`);
        }
        return hit;
      }
    }
    const { value, weight, messageEntities } = this._readProjection(roomId, meta.sequence, { verifyBodyHashes });
    cache.insert(roomId, meta.sequence, value, weight, messageEntities);
    return value;
  }
  _readProjection(roomId, sequence, { verifyBodyHashes = false } = {}) {
    if (isCurrentRoom(this.db,roomId)) fail(409,'current_room_context_required','Use an addressed current Room read');
    const row = (this._roomProjectionStmt ??= this.db.prepare("SELECT projection FROM rooms WHERE id=?")).get(roomId);
    if (!row) fail(404, "room_not_found", "Room not found");
    const raw = JSON.parse(row.projection);
    const messageEntities = hasMessageAuthority(raw) || (raw.messages?.some(message => message?._entity === 1) ?? false);
    const { state: parsed, missing } = hydrateProjection(this.db, roomId, raw, { verifyBodyHashes });
    if (missing.length) this._restoreBodiesFromLog(roomId, sequence, parsed, missing);
    const state = deepFreeze(parsed);
    return { value: Object.freeze({ sequence, state }), messageEntities,
      weight: Buffer.byteLength(row.projection) + Buffer.byteLength(JSON.stringify(state.workItems ?? {})) + (state.messages ?? []).reduce((n, m) => n + (m?.body?.length ?? 0), 0) };
  }
  // dm-consents: consent rows live in the dm_consents side table, but the
  // requester/target pair needs a sequenced receipt so open sessions refresh
  // live (12542). Mirrors the invitation-accept persist block: same pilot
  // guards, same transaction as the caller's row write, so a throw rolls the
  // consent change back with the event. Also the MSG-2/integrity replay rail:
  // dm.consent_changed has a reducer no-op, so checkpoints replay clean.
  agentSponsorAuthority(roomId,memberIds){
    return this.readTransaction(()=>{
      const context=currentInviteContext(this,roomId,{memberIds});
      return context?{...context.room.state.room,members:context.room.state.members}: {...this.room(roomId).state.room,members:this.roomAuthority(roomId).members};
    });
  }
  currentDmConsentTransaction(roomId,operation){
    return this.transaction(()=>withCurrentServingWriter(this.db,roomId,operation));
  }
  currentDmConsentAuthority(roomId) {
    if(!isCurrentRoom(this.db,roomId))return null;
    return this.readTransaction(()=>withCurrentReadContext(this.db,roomId,()=>{
      const authority=this.roomAuthority(roomId);
      return {room:{id:roomId,ownerId:authority.ownerId},members:authority.members};
    }));
  }
  appendSideTableEvent(roomId, event) {
    if(isCurrentRoom(this.db,roomId)){
      if(![T.DM_CONSENT_CHANGED,T.REFERRAL_COMPLETED,T.AGENT_INVITE_MINTED,T.LAND_UPDATED,T.ACCESS_REQUESTED].includes(event.type))fail(409,'current_room_context_unavailable','This side-table event has no qualified current writer');
      return this.transaction(()=>withCurrentReadContext(this.db,roomId,()=>withCurrentServingWriter(this.db,roomId,()=>{
        const context=event.type===T.DM_CONSENT_CHANGED ? currentDmConsentEventContext(this,roomId) : currentInviteContext(this,roomId,{memberIds:[event.actorId,event.data.referrerMemberId,event.data.refereeMemberId]}),room=context.room;
        refuseArchivedWrite(room.state);
        if(room.sequence>=PILOT_LIMITS.eventsPerRoom)fail(409,'pilot_limit','Bounded pilot capacity reached; no data was changed');
        let state;try{state=compact(event.type===T.REFERRAL_COMPLETED ? applyEventWithGrowth(room.state,event,growthCollector).state : applyEvent(room.state,event));}catch(error){fail(422,'invalid_side_table_event',error.message);}
        const sequence=room.sequence+1,write=prepareCurrentWrite(this,{roomId,previous:room,state,event,sequence,current:context.current});
        if(this.projectionExceedsWriteLimit(write.projection))fail(409,'pilot_limit','Room projection limit reached; no data was changed. Ask the room owner to review storage capacity before retrying.');
        this.db.prepare('INSERT INTO events VALUES(?,?,?,?)').run(roomId,sequence,event.id,JSON.stringify(event));
        this.db.prepare('UPDATE rooms SET sequence=?,projection=? WHERE id=?').run(sequence,write.projection,roomId);
        write.persistEntities();return sequence;
      })));
    }
    const room = this.room(roomId);
    refuseArchivedWrite(room.state);
    if (room.sequence >= PILOT_LIMITS.eventsPerRoom) fail(409, "pilot_limit", "Bounded pilot capacity reached; no data was changed");
    let state;
    try { state = compact(applyEvent(room.state, event)); }
    catch (error) { fail(422, "invalid_side_table_event", error.message); }
    const projection = this.storedProjection(roomId, state);
    if (this.projectionExceedsWriteLimit(projection)) fail(409, "pilot_limit", "Room projection limit reached; no data was changed. Ask the room owner to have older messages archived to free space.");
    const sequence = room.sequence + 1;
    this.db.prepare("INSERT INTO events VALUES(?,?,?,?)").run(roomId, sequence, event.id, JSON.stringify(event));
    this.db.prepare("UPDATE rooms SET sequence=?,projection=? WHERE id=?").run(sequence, projection, roomId);
    return sequence;
  }
  // Phase 1a/1b rollback: write every room back with full bodies and full
  // message envelopes in one transaction. The serializer's release then empties projection_bodies.
  rehydrateAllProjections() {
    return this.transaction(() => {
      let count = 0;
      for (const { id } of this.db.prepare("SELECT id FROM rooms WHERE projection LIKE '%\"bodyRef\"%' OR instr(projection, '\"_entity\":1') > 0 OR instr(projection, '\"_nul\":1') > 0 OR instr(projection, '\"messagesArchive\"') > 0").all()) {
        // The stored row as the baseline last saw it, captured before
        // anything in this loop rewrites it: whether the room's baseline
        // may be refreshed is decided over THESE bytes, not over the
        // bytes the rewrite produces.
        const before = this.db.prepare("SELECT sequence, projection FROM rooms WHERE id=?").get(id);
        // Migration validates stored authority, never a previously hydrated cache.
        this._dropProjectionCache();
        restoreArchivedMessages(this, id);
        const state = this.room(id).state;
        this.db.prepare("UPDATE rooms SET projection=? WHERE id=?").run(storedProjection(this.db, id, state, { enabled: false }), id);
        // L05-C1 (Dot reviews of #5506): this rewrite is the store's own
        // representation change — full bodies restored inline at an
        // unchanged sequence — not content drift. Refresh the room's
        // remembered content hash from the rewritten row, or the next
        // integrity scan manufactures a drift verdict on unchanged
        // content. The refresh is allowed only when it is provably
        // representational: no outstanding projection_content record
        // (round 1 — rehydration must not launder drift that was
        // detected before it ran), a remembered baseline exists, and
        // the PRE-REWRITE bytes still hash to that baseline at an
        // unchanged sequence (round 2 — a mutation that landed before
        // any detecting sweep leaves no record for the first check to
        // see, but it cannot pass the baseline comparison). Anything
        // else keeps its old baseline untouched: undetected drift stays
        // detectable by the next scan, and no baseline is manufactured
        // for a room that never had a trustworthy one.
        this.ensureIntegrityRoomState();
        this.ensureIntegrityFailures();
        const remembered = this.db.prepare("SELECT sequence, projection_hash AS hash FROM integrity_room_state WHERE room_id=?").get(id);
        const outstanding = this.db.prepare("SELECT 1 FROM integrity_failures WHERE step='projection_content' AND record_id=?").get(id);
        if (!outstanding && remembered?.hash && before && remembered.sequence === before.sequence
          && projectionContentHash(this.db, id, before.sequence, before.projection) === remembered.hash) {
          const row = this.db.prepare("SELECT sequence, projection, LENGTH(projection) AS bytes FROM rooms WHERE id=?").get(id);
          this.db.prepare("UPDATE integrity_room_state SET sequence=?, projection_bytes=?, projection_hash=? WHERE room_id=?")
            .run(row.sequence, row.bytes, projectionContentHash(this.db, id, row.sequence, row.projection), id);
        }
        this._projectionCache?.clear?.();
        count += 1;
      }
      return count;
    });
  }
  canonicalMessageEditContext(roomId, command) {
    if (this.messageProjectionWindow !== null) return null;
    const context = canonicalMessageEditContext(this.db, roomId, command);
    if (context) context.room.state = hydrateWorkItems(this.db, roomId, context.room.state);
    return context;
  }
  canonicalMessagePostContext(roomId, command, actorId) {
    if (this.messageProjectionWindow !== null || this.maintainMessageCertification) return null;
    return canonicalMessagePostContext(this.db, roomId, command, { actorId, humanPushEnabled: Boolean(this.humanPush?.vapid), workLimits: PILOT_LIMITS });
  }
  // Phase 1a: the one serializer for rooms.projection. Every writer uses it.
  projectionExceedsWriteLimit(value) {
    const over = Buffer.byteLength(value) > this.projectionByteLimit;
    // A full projection asks the job scheduler (when one is wired) for an
    // early automatic relief tick. The hook only schedules; it never writes
    // inside this transaction and never changes the refusal.
    if (over && typeof this.onProjectionLimit === "function") {
      try { this.onProjectionLimit(); } catch { /* the refusal stands */ }
    }
    return over;
  }

  storedProjection(roomId, state) {
    return storedProjection(this.db, roomId, state, { enabled: this.bodiesAtRest });
  }
  // A body row can only go missing through a write outside storedProjection.
  // The event log is still the source of truth: replay it and refill.
  _restoreBodiesFromLog(roomId, sequence, state, missing) {
    console.error(`projection bodies missing for ${roomId}: ${missing.length}; replaying the event log`);
    const rebuilt = this._replayRoom(roomId, sequence).state;
    const byId = new Map((rebuilt.messages ?? []).map(message => [message.id, message]));
    state.messages = state.messages.map(message => {
      if (!message || !missing.includes(message.id)) return message;
      const source = byId.get(message.id);
      if (!source || typeof source.body !== "string") fail(500, "projection_corrupt", "A stored message body could not be restored");
      const out = {};
      for (const [key, value] of Object.entries(message)) {
        if (key === "bodyRef") out.body = source.body; else out[key] = value;
      }
      return out;
    });
  }
  // Owner id without the full member census (which exhausts the shared current
  // read budget in rooms of ~20+ members). Legacy rooms keep roomAuthority.
  roomOwnerId(roomId) {
    if(!this._restoreOpening)assertRestoreAdmitted(this.db);
    const current = currentRoomOwnerAuthority(this.db, roomId);
    return current ? current.ownerId : this.roomAuthority(roomId)?.ownerId;
  }
  // Internal recovery comparison API; no HTTP/MCP route grants this census.
  recoveryMembers(roomId) {
    return this.readTransaction(() => {
      if(!this._restoreOpening)assertRestoreAdmitted(this.db);
      return currentRoomRecoveryMembers(this.db,roomId) ?? this.room(roomId).state.members;
    });
  }
  roomAuthority(roomId, { includeHistory = false, memberId = null, activeOnly = false } = {}) {
    if(!this._restoreOpening)assertRestoreAdmitted(this.db);
    const current = currentRoomAuthority(this.db, roomId, { memberId, activeOnly });
    if (current) return { sequence: current.sequence, ownerId: current.ownerId, members: current.members,
      ...(includeHistory ? {historyVisibility: current.historyVisibility, historyDefaultsVersion: current.historyDefaultsVersion} : {}) };
    // History policy travels in the same validated prefix as membership. This
    // keeps fresh permission reads independent of conversation JSON parsing.
    // Fresh storage read, not an authorization cache. Keep membership provenance
    // intact without decoding conversation, work history or the Room brief in JS.
    // WRITE-PATH-WINS win 5: ownerId and members are the first two
    // top-level keys of every stored projection, ahead of ,"messages":[ —
    // extracting them from that prefix avoids tokenizing the whole
    // multi-megabyte text on every command. The prefix result is used
    // only when it yields a well-formed authority pair; any other shape
    // (a future key order, a member name quoting the boundary verbatim)
    // falls back to the full-projection extract below, so the values
    // returned are always the stored ones, read fresh.
    const prefix = (this._roomAuthorityPrefixStmt ??= this.db.prepare(
      "SELECT sequence, CASE WHEN instr(projection, ',\"messages\":[') > 1 AND json_valid(substr(projection, 1, instr(projection, ',\"messages\":[') - 1) || '}') THEN json_extract(substr(projection, 1, instr(projection, ',\"messages\":[') - 1) || '}', '$.room.ownerId', '$.members', '$.room.historyVisibility', '$.room.historyDefaultsVersion') END AS authority FROM rooms WHERE id=?"));
    let row = prefix.get(roomId);
    if (!row) fail(404, "room_not_found", "Room not found");
    let authority = null;
    try { authority = JSON.parse(row.authority); } catch { /* fall through to the full extract */ }
    let [ownerId, members] = Array.isArray(authority) ? authority : [];
    if (typeof ownerId !== "string" || !members || typeof members !== "object") {
      const full = (this._roomAuthorityFullStmt ??= this.db.prepare("SELECT sequence,json_extract(projection,'$.room.ownerId','$.members','$.room.historyVisibility','$.room.historyDefaultsVersion') AS authority FROM rooms WHERE id=?"));
      row = full.get(roomId);
      if (!row) fail(404, "room_not_found", "Room not found");
      authority = JSON.parse(row.authority);
      [ownerId, members] = Array.isArray(authority) ? authority : [];
      if (typeof ownerId !== "string" || !members || typeof members !== "object")
        fail(500, "projection_corrupt", "Room projection is missing authority fields");
    }
    return { sequence: row.sequence, ownerId, members,
      ...(includeHistory ? { historyVisibility: authority[2] ?? null, historyDefaultsVersion: authority[3] ?? null } : {}) };
  }
  rebuildProjection(roomId, through = null) {
    return this._replayRoom(roomId, through ?? this.headSequence(roomId));
  }
  _replayRoom(roomId, through) {
    return this.readTransaction(() => {
    const head = this.db.prepare("SELECT sequence FROM rooms WHERE id=?").get(roomId);
    if (!head) fail(404, "room_not_found", "Room not found");
    const room = { sequence: head.sequence };
    if (!Number.isSafeInteger(through) || through < 0 || through > room.sequence) throw new Error("Invalid historical room boundary");
    const checkpoint = this.db.prepare("SELECT sequence,projection FROM projection_checkpoints WHERE room_id=?").get(roomId);
    let state = emptyRoomState();
    let sequence = 0;
    if (checkpoint) {
      // #4126: a checkpoint is an optimisation. Bytes that do not parse to
      // a state object are ignored — the replay falls back to the full
      // event history instead of throwing the rebuild (and, at boot, the
      // whole server) away with it.
      try {
        const parsed = JSON.parse(checkpoint.projection);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("checkpoint is not a state object");
        state = parsed;
        sequence = checkpoint.sequence;
      } catch (error) {
        console.error(`projection checkpoint for room ${roomId} is unreadable (${error.message}); replaying the full event history`);
      }
    }
    if (sequence === 0) {
      const saved = savedHistoricalReplayCheckpoint(this.db, roomId, through);
      if (saved) { state = saved.state; sequence = saved.sequence; }
    }
    // Work controls predate some stored projections and their checkpoints:
    // backfill the round/tool-call counters, suspension cause, and receipt
    // segments before replaying, so a checkpoint with no later events still
    // rebuilds to the current shape (mirrors ensureDefaultChannel).
    ensureWorkControlDefaults(state);
    ensureDefaultChannelState(state);
    if (sequence > through) throw new Error("Historical room boundary predates the retained checkpoint");
    const rows = this.db.prepare("SELECT sequence,body FROM events WHERE room_id=? AND sequence>? AND sequence<=? ORDER BY sequence").all(roomId, sequence, through);
    state = replayEvents(state, (function* () {
      for (const row of rows) {
        if (row.sequence !== sequence + 1) throw new Error("Event sequence is not contiguous");
        yield JSON.parse(row.body);
        sequence = row.sequence;
      }
    })());
    if (sequence !== through) throw new Error("Event sequence does not reach the room projection");
    return { sequence, state: compact(state) };
    });
  }
  // Administrative bootstrap, never exposed over HTTP. Historical demo events are test fixtures only.
  initialize(events, { representation = null } = {}) {
    return this.transaction(() => {
      const state = replayEvents(emptyRoomState(), events);
      if (representation === 'normalized-current-v1') return initializeCurrentRoom(this, compact(state), events);
      if (representation !== null) throw new Error('Unsupported room representation');
      const stored = compact(state);
      this.db.prepare("INSERT INTO rooms(id,sequence,projection,archived_at) VALUES(?,?,?,?)").run(state.room.id, events.length, this.storedProjection(state.room.id, stored), archivedAtOf(stored));
      const insert = this.db.prepare("INSERT INTO events VALUES(?,?,?,?)");
      events.forEach((e, i) => insert.run(state.room.id, i + 1, e.id, JSON.stringify(e)));
      // The just-replayed initial history establishes this room's content in
      // the creation transaction. A rollback removes its proof too.
      this.ensureIntegrityRoomState();
      const created = this.db.prepare('SELECT projection,LENGTH(projection) AS bytes FROM rooms WHERE id=?').get(state.room.id);
      this.db.prepare('INSERT INTO integrity_room_state(room_id,sequence,projection_bytes,projection_hash,metadata_hash) VALUES(?,?,?,?,?)')
        .run(state.room.id, events.length, created.bytes, projectionContentHash(this.db, state.room.id,events.length,created.projection),projectionDigest(created.projection));
      syncRoomPublication(this, { roomId: state.room.id, state: stored, previous: null, auth: null });
      return state.room.id;
    });
  }
  account(accountId) {
    if (!validId(accountId)) fail(422, "invalid_account", "Invalid account id");
    const row = this.db.prepare("SELECT * FROM accounts WHERE id=?").get(accountId);
    if (!row) fail(404, "account_not_found", "Account not found");
    return accountView(row);
  }
  accountForMember(roomId, memberId) {
    const row = this.db.prepare("SELECT a.* FROM member_accounts m JOIN accounts a ON a.id=m.account_id WHERE m.room_id=? AND m.member_id=?").get(roomId, memberId);
    return accountView(row);
  }
  createAccount(accountId, origin = "local-provisioning") {
    if (!validId(accountId) || accountId.startsWith(provisionalAccountPrefix)) fail(422, "invalid_account", "Invalid or reserved account id");
    if (typeof origin !== "string" || !origin.trim() || origin.length > 128) fail(422, "invalid_account", "A bounded account origin is required");
    return this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM accounts WHERE id=?").get(accountId)) fail(409, "account_exists", "Account already exists");
      // New accounts start un-onboarded (onboarded=0) so they land on the
      // first-run onboarding step (RC-2026-09-19-078).
      this.db.prepare("INSERT INTO accounts(id,active,revision,auth_epoch,origin,created_at,onboarded) VALUES(?,1,0,0,?,?,0)").run(accountId, origin.trim(), this.now());
      recordSignupTerms(this.db, accountId, origin.trim(), this.now());
      return this.account(accountId);
    });
  }
  // RC-2026-09-19-078: account-level profile (display name / avatar). Reads
  // tolerate pre-migration databases where the columns do not exist yet
  // (account() keeps its exact legacy shape; profile fields live here).
  accountProfile(accountId) {
    const row = this.db.prepare("SELECT * FROM accounts WHERE id=?").get(accountId);
    if (!row) fail(404, "account_not_found", "Account not found");
    return {
      id: row.id,
      displayName: row.display_name ?? null,
      avatarUrl: row.avatar_url ?? null,
      onboardingComplete: row.onboarded == null || row.onboarded !== 0,
    };
  }
  updateAccountProfile(accountId, patch) {
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) fail(422, "invalid_profile", "A profile patch object is required");
    const keys = Object.keys(patch);
    if (keys.length === 0) fail(422, "invalid_profile", "Supply displayName and/or avatarUrl");
    for (const key of keys) {
      if (key !== "displayName" && key !== "avatarUrl") fail(422, "invalid_profile", `Unknown profile field "${key}"`);
    }
    return this.transaction(() => {
      this.account(accountId); // 404 when missing
      const sets = [], values = [];
      if (Object.hasOwn(patch, "displayName")) { sets.push("display_name=?"); values.push(normalizeDisplayName(patch.displayName)); }
      if (Object.hasOwn(patch, "avatarUrl")) { sets.push("avatar_url=?"); values.push(normalizeAvatarUrl(patch.avatarUrl)); }
      this.db.prepare(`UPDATE accounts SET ${sets.join(", ")} WHERE id=?`).run(...values, accountId);
      return this.accountProfile(accountId);
    });
  }
  // RC-2026-09-19-078: first-run onboarding. createAccount leaves new
  // accounts with onboarded=0; they land on GET /api/account/onboarding
  // until POST /api/account/onboarding/complete marks them done.
  onboardingState(accountId) {
    const profile = this.accountProfile(accountId);
    return {
      accountId: profile.id,
      completed: profile.onboardingComplete,
      steps: [
        { id: "set-profile", title: "Choose a display name",
          detail: "How other members will see you in rooms.", done: profile.displayName !== null },
        { id: "review-signin", title: "Review your sign-in methods",
          detail: "Check which sign-in methods are linked to this account.", done: this.accountLogins.listMethods(accountId).length > 0 },
      ],
    };
  }
  completeOnboarding(accountId) {
    return this.transaction(() => {
      this.account(accountId); // 404 when missing
      this.db.prepare("UPDATE accounts SET onboarded=1 WHERE id=?").run(accountId);
      return this.onboardingState(accountId);
    });
  }
  issueAccountAccessKey(accountId, lifetimeMs = 7 * 86400000) {
    return this.transaction(() => {
      const account = this.account(accountId);
      if (!account.active) fail(403, "access_denied", "Active account required");
      if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > 30 * 86400000) fail(422, "invalid_expiry", "Account access keys expire within 30 days");
      this.db.prepare("UPDATE account_credentials SET revoked=1 WHERE account_id=?").run(accountId);
      this.db.prepare("UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL WHERE account_id=?").run(accountId);
      return this.insertAccountCredential(accountId, this.now() + lifetimeMs);
    });
  }
  // Drop other browser sessions and room keys after an unverified password
  // is removed. The in-flight sign-in slot is left intact so that login can
  // finish on it.
  revokeUnverifiedPasswordSessions(accountId, preserveSlotToken = null) {
    return this.transaction(() => {
      this.account(accountId);
      this.db.prepare("UPDATE account_credentials SET revoked=1 WHERE account_id=?").run(accountId);
      this.db.prepare(`UPDATE credentials SET revoked=1 WHERE account_id=? OR EXISTS
        (SELECT 1 FROM member_accounts m WHERE m.account_id=? AND m.room_id=credentials.room_id AND m.member_id=credentials.member_id)`)
        .run(accountId, accountId);
      const preserve = typeof preserveSlotToken === "string" && tokenPattern.test(preserveSlotToken) ? hash(preserveSlotToken) : null;
      if (preserve) {
        this.db.prepare(`UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,
          parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL WHERE account_id=? AND hash != ?`).run(accountId, preserve);
      } else {
        this.db.prepare(`UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,
          parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL WHERE account_id=?`).run(accountId);
      }
    });
  }
  invalidateHumanAccountCredentials(accountId) {
    return this.transaction(() => {
      this.account(accountId);
      this.db.prepare("UPDATE account_credentials SET revoked=1 WHERE account_id=?").run(accountId);
      this.db.prepare(`UPDATE credentials SET revoked=1 WHERE account_id=? OR EXISTS
        (SELECT 1 FROM member_accounts m WHERE m.account_id=? AND m.room_id=credentials.room_id AND m.member_id=credentials.member_id)`)
        .run(accountId, accountId);
      // Retain slot tombstones referenced by immutable invitation receipts.
      this.db.prepare(`UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,
        parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL WHERE account_id=?`).run(accountId);
    });
  }
  insertAccountCredential(accountId, expiresAt) {
    const count = this.db.prepare("SELECT count(*) AS n FROM account_credentials WHERE account_id=?").get(accountId).n;
    if (count >= 5000) fail(409, "pilot_limit", "Account credential retention limit reached; administrator maintenance required");
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now()) fail(422, "invalid_credential", "Invalid account credential");
    const account = this.account(accountId);
    if (!account.active) fail(403, "access_denied", "Active account required");
    const token = key();
    this.db.prepare("INSERT INTO account_credentials(hash,account_id,account_auth_epoch,expires_at,created_at) VALUES(?,?,?,?,?)")
      .run(hash(token), accountId, account.authEpoch, expiresAt, this.now());
    return token;
  }
  // M-27: the revoke half of issueAccountAccessKey, exposed separately for
  // deliver-then-commit issuance (provision). Revokes every account key
  // except the just-delivered one and clears browser sessions, mirroring
  // issueAccountAccessKey's end state — but only after delivery succeeded.
  revokeStaleAccountKeys(accountId, keepToken) {
    return this.transaction(() => {
      this.account(accountId);
      this.db.prepare("UPDATE account_credentials SET revoked=1 WHERE account_id=? AND hash != ?")
        .run(accountId, hash(keepToken));
      this.db.prepare(`UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,
        parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL WHERE account_id=?`).run(accountId);
    });
  }
  // Revoke one specific account key (used to retire a minted-but-undelivered key).
  revokeAccountCredential(accountId, token) {
    return this.transaction(() => {
      this.db.prepare("UPDATE account_credentials SET revoked=1 WHERE account_id=? AND hash=?")
        .run(accountId, hash(token));
    });
  }
  authenticateAccountAccessKey(token) {
    if (typeof token !== "string" || !tokenPattern.test(token)) fail(401, "unauthenticated", "Sign in with an active account key");
    const row = this.db.prepare(`SELECT c.*,a.active AS account_active,a.revision AS account_revision,a.auth_epoch AS current_account_auth_epoch
      FROM account_credentials c JOIN accounts a ON a.id=c.account_id WHERE c.hash=?`).get(hash(token));
    if (!row || row.revoked || row.expires_at <= this.now() || row.account_active !== 1 || row.account_auth_epoch !== row.current_account_auth_epoch) {
      fail(401, "unauthenticated", "Account key expired, revoked, or account access ended");
    }
    return {
      account: { id: row.account_id, active: true, revision: row.account_revision, authEpoch: row.current_account_auth_epoch },
      member: null, roomId: null, credentialHash: row.hash, credentialScope: "account-access", kind: "access", expiresAt: row.expires_at,
      csrf: null, sessionBinding: null, sessionRevision: null
    };
  }
  createAccountSessionSlot(lifetimeMs = 30 * 86400000) {
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > 90 * 86400000) fail(422, "invalid_expiry", "Account session slots expire within 90 days");
    return this.transaction(() => {
      const now = this.now();
      this.db.prepare("DELETE FROM account_session_slots WHERE expires_at <= ? AND NOT EXISTS (SELECT 1 FROM share_link_joins WHERE slot_hash=account_session_slots.hash)").run(now);
      if (this.db.prepare("SELECT count(*) AS n FROM account_session_slots WHERE expires_at > ?").get(now).n >= 10000) fail(409, "pilot_limit", "Account session slot limit reached; administrator maintenance required");
      const token = key();
      this.db.prepare("INSERT INTO account_session_slots(hash,revision,expires_at,created_at) VALUES(?,0,?,?)").run(hash(token), now + lifetimeMs, now);
      return { token, session: this.accountSessionSlot(token) };
    });
  }
  // OAuth PKCE pending states: persisted in SQLite so the provider callback
  // survives Worker isolate eviction between start and callback. Short-lived.
  oauthPendingStateCreate({ provider, stateHash, slotToken, expectedRevision, verifier, expiresAt, link }) {
    if (provider !== "google" && provider !== "github") fail(422, "invalid_provider", "OAuth provider must be google or github");
    return this.transaction(() => {
      const now = this.now();
      this.db.prepare("DELETE FROM oauth_pending_states WHERE expires_at <= ?").run(now);
      this.db.prepare("DELETE FROM oauth_pending_states WHERE provider=? AND slot_token=?").run(provider, slotToken);
      if (this.db.prepare("SELECT count(*) AS n FROM oauth_pending_states").get().n >= 100) fail(429, "oauth_busy", "Too many pending OAuth flows; try again shortly");
      this.db.prepare(`INSERT INTO oauth_pending_states
        (state_hash,provider,slot_token,expected_revision,verifier,expires_at,link,used,created_at)
        VALUES(?,?,?,?,?,?,?,0,?)`)
        .run(stateHash, provider, slotToken, expectedRevision, verifier, expiresAt, link ? 1 : 0, now);
    });
  }
  oauthPendingStateGet(provider, stateHash) {
    const row = this.db.prepare("SELECT * FROM oauth_pending_states WHERE provider=? AND state_hash=?").get(provider, stateHash);
    if (!row) return null;
    if (row.used || row.expires_at <= this.now()) {
      this.db.prepare("DELETE FROM oauth_pending_states WHERE provider=? AND state_hash=?").run(provider, stateHash);
      return null;
    }
    return {
      slotToken: row.slot_token, expectedRevision: row.expected_revision,
      verifier: row.verifier, expiresAt: row.expires_at, link: row.link === 1,
    };
  }
  oauthPendingStateConsume(provider, stateHash) {
    return this.transaction(() => {
      const entry = this.oauthPendingStateGet(provider, stateHash);
      if (!entry) return null;
      this.db.prepare("UPDATE oauth_pending_states SET used=1 WHERE provider=? AND state_hash=?").run(provider, stateHash);
      return entry;
    });
  }
  oauthPendingStateDelete(provider, stateHash) {
    this.db.prepare("DELETE FROM oauth_pending_states WHERE provider=? AND state_hash=?").run(provider, stateHash);
  }
  accountSessionSlot(token) {
    if (typeof token !== "string" || !tokenPattern.test(token)) fail(401, "unauthenticated", "Invalid account session slot");
    const row = this.db.prepare("SELECT * FROM account_session_slots WHERE hash=?").get(hash(token));
    if (!row || row.expires_at <= this.now()) fail(401, "unauthenticated", "Account session slot expired");
    return {
      account: null, member: null, roomId: null, credentialHash: row.hash, credentialScope: "account-session", kind: "session",
      expiresAt: row.expires_at, authenticatedUntil: null, sessionRevision: row.revision,
      csrf: hash(`account-csrf:${token}:${row.revision}`),
      sessionBinding: hash(`account-session-binding:${token}:${row.revision}`)
    };
  }
  sessionOwnership(auth) {
    return {
      account: auth.account,
      member: auth.member,
      roomId: auth.roomId,
      csrf: auth.csrf,
      sessionBinding: auth.sessionBinding,
      ...(auth.credentialScope === 'account-session' && auth.draftRecoveryLineage ? {draftRecoveryLineage: auth.draftRecoveryLineage} : {}),
      sessionRevision: auth.sessionRevision,
      expiresAt: auth.expiresAt
    };
  }
  // This value is only a local draft-recovery namespace, never a credential.
  // A live same-account session may carry it over a verified token rotation;
  // an anonymous, expired, revoked, or different-account slot starts anew.
  draftRecoveryLineageForLogin(slotToken, accountId, authEpoch) {
    try {
      const current = this.authenticateAccountSession(slotToken);
      if (current.account.id === accountId && current.account.authEpoch === authEpoch)
        return current.draftRecoveryLineage ?? current.sessionBinding;
    } catch (error) {
      if (error?.status !== 401) throw error;
    }
    return key();
  }
  loginAccountSession(slotToken, accountAccessKey, expectedRevision, { revokeRoomToken = null, rotateSlot = false, renewBrowserSession = false } = {}) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail(422, "invalid_session_revision", "A current account session revision is required");
    return this.transaction(() => {
      const slot = this.accountSessionSlot(slotToken);
      if (slot.sessionRevision !== expectedRevision) fail(409, "stale_session_revision", "Account session changed; refresh before signing in");
      const access = this.authenticateAccountAccessKey(accountAccessKey);
      const draftLineage = this.draftRecoveryLineageForLogin(slotToken, access.account.id, access.account.authEpoch);
      const revision = expectedRevision + 1;
      if (renewBrowserSession && !rotateSlot) fail(422, 'invalid_session_renewal', 'Session renewal requires token rotation');
      const slotExpiresAt = renewBrowserSession ? Math.max(slot.expiresAt, this.now() + 30 * 86400000) : slot.expiresAt;
      this.db.prepare(`UPDATE account_session_slots SET revision=?,account_id=?,account_auth_epoch=?,parent_credential_hash=?,expires_at=?,authenticated_until=?,login_method_kind='access-key',login_method_ref=NULL,draft_recovery_lineage=?
        WHERE hash=? AND revision=?`).run(revision, access.account.id, access.account.authEpoch, access.credentialHash, slotExpiresAt, Math.min(slotExpiresAt, access.expiresAt, this.now() + 30 * 86400000), draftLineage, slot.credentialHash, expectedRevision);
      // Switching browser identity and retiring its former Room credential are one
      // commit. A storage failure must not report a rejected login after switching.
      if (revokeRoomToken !== null) {
        if (typeof revokeRoomToken !== "string" || !tokenPattern.test(revokeRoomToken)) fail(422, "invalid_credential", "Invalid prior Room credential");
        this.revoke(revokeRoomToken);
      }
      // QAS-702 (RC-2026-09-19-069): session-fixation rotation, atomic with
      // the login (same transaction). Either the fresh token carries the
      // authenticated session and the pre-login token is dead, or the login
      // fails and nothing is upgraded. Mirrors loginAccountSessionWithMethod.
      if (rotateSlot) return this.rotateAccountSessionSlot(slotToken);
      return this.authenticateAccountSession(slotToken);
    });
  }
  // Slice 1 shared primitive: every login method (password, magic link, OAuth,
  // passkey, recovery code) upgrades the anonymous account-session slot into an
  // authenticated account session once its own verification has passed. `method`
  // is a short audit descriptor: { kind, ref } (ref is a public handle such as
  // the login-methods row id, never a secret).
  loginAccountSessionWithMethod(slotToken, accountId, expectedRevision, { method, revokeRoomToken = null, rotateSlot = false, renewBrowserSession = false } = {}) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail(422, "invalid_session_revision", "A current account session revision is required");
    if (method == null || typeof method !== "object" || typeof method.kind !== "string" || method.kind.trim() === "") fail(422, "invalid_login_method", "A verified login method is required");
    if (typeof accountId !== "string" || !validId(accountId)) fail(422, "invalid_account_id", "A valid account is required");
    return this.transaction(() => {
      const slot = this.accountSessionSlot(slotToken);
      if (slot.sessionRevision !== expectedRevision) fail(409, "stale_session_revision", "Account session changed; refresh before signing in");
      const account = this.account(accountId);
      if (!account.active) fail(403, "access_denied", "Active account required");
      const draftLineage = this.draftRecoveryLineageForLogin(slotToken, accountId, account.authEpoch);
      const revision = expectedRevision + 1;
      // Renew only after a verified login, with atomic token rotation.
      if (renewBrowserSession && !rotateSlot) fail(422, 'invalid_session_renewal', 'Session renewal requires token rotation');
      const slotExpiresAt = renewBrowserSession ? Math.max(slot.expiresAt, this.now() + 30 * 86400000) : slot.expiresAt;
      const authenticatedUntil = Math.min(slotExpiresAt, this.now() + 30 * 86400000);
      const parentCredentialHash = hash(this.insertAccountCredential(accountId, authenticatedUntil));
      // CX4: persist the verified method on the slot itself (bounded,
      // public data only — kind + the ref the login already treats as a
      // public handle) so the session inventory can name how each live
      // session signed in, native (desktop) sessions included.
      const methodKind = method.kind.trim().slice(0, 64);
      const methodRef = typeof method.ref === "string" && method.ref.trim() !== "" ? method.ref.trim().slice(0, 128) : null;
      this.db.prepare(`UPDATE account_session_slots SET revision=?,account_id=?,account_auth_epoch=?,parent_credential_hash=?,expires_at=?,authenticated_until=?,login_method_kind=?,login_method_ref=?,draft_recovery_lineage=?
        WHERE hash=? AND revision=?`).run(revision, accountId, account.authEpoch, parentCredentialHash, slotExpiresAt, authenticatedUntil, methodKind, methodRef, draftLineage, slot.credentialHash, expectedRevision);
      if (revokeRoomToken !== null) {
        if (typeof revokeRoomToken !== "string" || !tokenPattern.test(revokeRoomToken)) fail(422, "invalid_credential", "Invalid prior Room credential");
        this.revoke(revokeRoomToken);
      }
      // QAS-702 (RC-2026-09-19-069): session-fixation rotation. The login
      // and the rotation commit atomically: either the fresh token carries
      // the authenticated session and the old token is dead, or the login
      // fails and nothing is upgraded.
      if (rotateSlot) return this.rotateAccountSessionSlot(slotToken);
      return this.authenticateAccountSession(slotToken);
    });
  }
  // QAS-702 (RC-2026-09-19-069): mint a fresh account-session slot token
  // carrying the slot's current state and invalidate the old token, so a
  // token planted before login can never authenticate afterwards. Only an
  // authenticated slot rotates; the revision, account, credential link,
  // and lifetimes carry over unchanged, so the client sees no state jump.
  // Safe to call inside an outer transaction (login) or standalone.
  rotateAccountSessionSlot(slotToken) {
    return this.transaction(() => {
      const slot = this.accountSessionSlot(slotToken); // 401 on unknown/expired token
      const row = this.db.prepare("SELECT * FROM account_session_slots WHERE hash=?").get(slot.credentialHash);
      if (!row || row.account_id === null) fail(409, "slot_not_authenticated", "Only an authenticated session slot can rotate its token");
      const token = key();
      this.db.prepare(`INSERT INTO account_session_slots
        (hash,revision,account_id,account_auth_epoch,parent_credential_hash,expires_at,authenticated_until,created_at,login_method_kind,login_method_ref,draft_recovery_lineage)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(hash(token), row.revision, row.account_id, row.account_auth_epoch, row.parent_credential_hash,
          row.expires_at, row.authenticated_until, this.now(), row.login_method_kind ?? null, row.login_method_ref ?? null, row.draft_recovery_lineage ?? null);
      if (this.db.prepare("SELECT 1 FROM share_link_joins WHERE slot_hash=? LIMIT 1").get(slot.credentialHash)) {
        // Invitation receipts are immutable and retain this foreign key.
        // Leave an expired, unauthenticated tombstone: the old token cannot
        // resolve or authenticate, while its historical receipt stays valid.
        this.db.prepare(`UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,
          parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL,expires_at=? WHERE hash=?`).run(this.now(), slot.credentialHash);
      } else {
        this.db.prepare("DELETE FROM account_session_slots WHERE hash=?").run(slot.credentialHash);
      }
      return { token, session: this.authenticateAccountSession(token) };
    });
  }
  // Google sign-in upgrades an account session slot the same way an access-key
  // login does, but the account is provisioned from the verified Google subject
  // (never the email address). The login is recorded as an account credential
  // so the slot's parent-credential link stays intact; the credential token is
  // never exposed.
  loginAccountSessionWithGoogle(slotToken, googleSub, expectedRevision, { revokeRoomToken = null } = {}) {
    if (typeof googleSub !== "string" || !/^[1-9][0-9]{0,254}$/.test(googleSub)) fail(422, "invalid_google_subject", "A verified Google subject is required");
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail(422, "invalid_session_revision", "A current account session revision is required");
    return this.transaction(() => {
      const slot = this.accountSessionSlot(slotToken);
      if (slot.sessionRevision !== expectedRevision) fail(409, "stale_session_revision", "Account session changed; refresh before signing in");
      const accountId = `google:${googleSub}`;
      const existing = this.db.prepare("SELECT id, active, auth_epoch FROM accounts WHERE id=?").get(accountId);
      let accountAuthEpoch;
      if (!existing) {
        this.createAccount(accountId, "google");
        accountAuthEpoch = 0;
      } else {
        if (existing.active !== 1) fail(403, "access_denied", "Active account required");
        accountAuthEpoch = existing.auth_epoch;
      }
      const draftLineage = this.draftRecoveryLineageForLogin(slotToken, accountId, accountAuthEpoch);
      const revision = expectedRevision + 1;
      // The slot table requires a parent credential when an account is set.
      // Record the Google login as an account credential (the token is never
      // exposed; the verified Google subject is the credential).
      const authenticatedUntil = Math.min(slot.expiresAt, this.now() + 30 * 86400000);
      const parentCredentialHash = hash(this.insertAccountCredential(accountId, authenticatedUntil));
      this.db.prepare(`UPDATE account_session_slots SET revision=?,account_id=?,account_auth_epoch=?,parent_credential_hash=?,authenticated_until=?,login_method_kind='google',login_method_ref=NULL,draft_recovery_lineage=?
        WHERE hash=? AND revision=?`).run(revision, accountId, accountAuthEpoch, parentCredentialHash,
        authenticatedUntil, draftLineage, slot.credentialHash, expectedRevision);
      if (revokeRoomToken !== null) {
        if (typeof revokeRoomToken !== "string" || !tokenPattern.test(revokeRoomToken)) fail(422, "invalid_credential", "Invalid prior Room credential");
        this.revoke(revokeRoomToken);
      }
      return this.authenticateAccountSession(slotToken);
    });
  }
  logoutAccountSession(slotToken, expectedRevision) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail(422, "invalid_session_revision", "A current account session revision is required");
    return this.transaction(() => {
      const slot = this.accountSessionSlot(slotToken);
      if (slot.sessionRevision !== expectedRevision) fail(409, "stale_session_revision", "Account session changed; refresh before signing out");
      const changed = this.db.prepare(`UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL
        WHERE hash=? AND revision=?`).run(slot.credentialHash, expectedRevision).changes;
      if (changed !== 1) fail(409, "stale_session_revision", "Account session changed; refresh before signing out");
      return this.accountSessionSlot(slotToken);
    });
  }
  // CX4: the public id of one account-session slot — a one-way derivation
  // from the stored credential hash, so the session inventory can name a
  // session without exposing anything that authenticates (the slot hash
  // itself is never returned). Deterministic per slot row.
  accountSessionPublicId(slotHash) {
    return `acs_${hash(`account-session-id:${slotHash}`).slice(0, 24)}`;
  }
  accountSessionRows(accountId) {
    return this.db.prepare(`SELECT s.*,c.revoked AS parent_revoked,c.expires_at AS parent_expiry,c.account_id AS parent_account_id,c.account_auth_epoch AS parent_account_auth_epoch,
      a.active AS account_active,a.auth_epoch AS current_account_auth_epoch
      FROM account_session_slots s LEFT JOIN account_credentials c ON c.hash=s.parent_credential_hash LEFT JOIN accounts a ON a.id=s.account_id
      WHERE s.account_id=? ORDER BY s.created_at DESC, s.hash ASC`).all(accountId);
  }
  // The same validity window authenticateAccountSession enforces: the slot
  // and its parent credential are both live, the credential belongs to the
  // slot's account at the slot's epoch, and the account is active at its
  // current epoch. A session outside this window does not authenticate, so
  // it is neither listed nor revocable — it is already dead.
  accountSessionRowLive(row, now) {
    return row.expires_at > now && row.authenticated_until > now
      && row.parent_revoked === 0 && row.parent_expiry > now
      && row.parent_account_id === row.account_id && row.parent_account_auth_epoch === row.account_auth_epoch
      && row.account_active === 1 && row.account_auth_epoch === row.current_account_auth_epoch;
  }
  // CX4 session inventory: the account's live account sessions — browser
  // slots and native (desktop) sessions alike, since both are account-
  // session slots (the desktop exchange retires its OAuth grant and keeps
  // only the slot). The login method recorded at login time is what tells
  // a native session from a browser one; sessions minted before methods
  // were recorded report method null.
  listAccountSessions(accountId, currentCredentialHash = null) {
    if (typeof accountId !== "string" || !validId(accountId)) fail(422, "invalid_account_id", "A valid account is required");
    const now = this.now();
    const sessions = [];
    for (const row of this.accountSessionRows(accountId)) {
      if (!this.accountSessionRowLive(row, now)) continue;
      sessions.push(Object.freeze({
        id: this.accountSessionPublicId(row.hash),
        method: row.login_method_kind ?? null,
        methodRef: row.login_method_ref ?? null,
        createdAt: row.created_at,
        authenticatedUntil: row.authenticated_until,
        expiresAt: row.expires_at,
        current: currentCredentialHash !== null && row.hash === currentCredentialHash
      }));
    }
    return sessions;
  }
  // CX4 targeted revocation: end ONE of the account's live account
  // sessions, named by its inventory id. The slot returns to anonymous
  // exactly as a sign-out leaves it (its row survives for share-link
  // receipt tombstones); no other session — browser, native, or OAuth —
  // is touched, and the OAuth endpoints keep their own semantics. Returns
  // 1 when a live session was revoked; 0 when the id is unknown, already
  // dead, or belongs to another account, so the HTTP layer answers 404
  // without distinguishing those cases (no probing). A malformed id
  // (non-string, empty, or over 128 chars) throws 422 invalid_session_id
  // instead of returning 0.
  revokeAccountSession(accountId, sessionId) {
    if (typeof accountId !== "string" || !validId(accountId)) fail(422, "invalid_account_id", "A valid account is required");
    if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 128) fail(422, "invalid_session_id", "A session id is required");
    return this.transaction(() => {
      const now = this.now();
      const row = this.accountSessionRows(accountId)
        .find(candidate => this.accountSessionRowLive(candidate, now) && this.accountSessionPublicId(candidate.hash) === sessionId);
      if (!row) return 0;
      const changed = this.db.prepare(`UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL
        WHERE hash=? AND revision=?`).run(row.hash, row.revision).changes;
      return changed === 1 ? 1 : 0;
    });
  }
  authenticateAccountSession(token, roomId = null, expectedSessionBinding = null) {
    if (typeof token !== "string" || !tokenPattern.test(token)) fail(401, "unauthenticated", "Invalid account session");
    const row = this.db.prepare(`SELECT s.*,c.revoked AS parent_revoked,c.expires_at AS parent_expiry,c.account_id AS parent_account_id,c.account_auth_epoch AS parent_account_auth_epoch,
      a.active AS account_active,a.revision AS account_revision,a.auth_epoch AS current_account_auth_epoch
      FROM account_session_slots s LEFT JOIN account_credentials c ON c.hash=s.parent_credential_hash LEFT JOIN accounts a ON a.id=s.account_id WHERE s.hash=?`).get(hash(token));
    const invalid = !row || row.expires_at <= this.now() || row.account_id === null || row.authenticated_until <= this.now()
      || row.parent_revoked !== 0 || row.parent_expiry <= this.now() || row.parent_account_id !== row.account_id || row.parent_account_auth_epoch !== row.account_auth_epoch
      || row.account_active !== 1 || row.account_auth_epoch !== row.current_account_auth_epoch;
    if (invalid) fail(401, "unauthenticated", "Account session expired, revoked, or account access ended");
    const sessionBinding = hash(`account-session-binding:${token}:${row.revision}`);
    if (expectedSessionBinding !== null && expectedSessionBinding !== sessionBinding) fail(409, "session_binding_changed", "Account session changed; discard the stale response or stream");
    const auth = {
      account: { id: row.account_id, active: true, revision: row.account_revision, authEpoch: row.current_account_auth_epoch },
      member: null, roomId: null, credentialHash: row.hash, credentialScope: "account-session", kind: "session",
      expiresAt: Math.min(row.expires_at, row.authenticated_until), authenticatedUntil: row.authenticated_until, sessionRevision: row.revision,
      csrf: hash(`account-csrf:${token}:${row.revision}`), sessionBinding, draftRecoveryLineage: row.draft_recovery_lineage ?? null
    };
    if (roomId === null) return auth;
    if (!validId(roomId)) fail(422, "invalid_room", "Invalid Room id");
    const binding = this.db.prepare("SELECT member_id FROM member_accounts WHERE room_id=? AND account_id=?").get(roomId, auth.account.id);
    if (!binding) fail(403, "access_denied", "This account has no membership in that Room");
    const member = this.roomAuthority(roomId, { memberId: binding.member_id }).members[binding.member_id];
    if (!member || member.kind !== "human" || member.active === false) fail(403, "access_denied", "Active human Room membership required");
    this.verifyInvitedMembership(roomId, member);
    return { ...auth, member, roomId };
  }
  accountRooms(token, binding, { after = null } = {}) {
    if (after !== null && !validId(after)) fail(422, "invalid_room", "Invalid room continuation");
    // Pure read: a write transaction here would fail on a read-only or
    // write-locked database and count toward the readiness 503 threshold.
    return this.readTransaction(() => {
      const auth = this.authenticateAccountSession(token, null, binding);
      const rows = this.db.prepare("SELECT room_id FROM member_accounts WHERE account_id=? AND room_id>? ORDER BY room_id LIMIT 51")
        .all(auth.account.id, after ?? "");
      const rooms = [];
      for (const row of rows.slice(0, 50)) {
        try {
          const access = this.authenticateAccountSession(token, row.room_id, binding);
          rooms.push(accountRoomEntry(readAccountRoomRow(this,row.room_id), access.member.id));
        } catch (error) { if (error.status !== 403) throw error; }
      }
      return { contractVersion: 1, viewer: { accountId: auth.account.id, authEpoch: auth.account.authEpoch,
        sessionRevision: auth.sessionRevision, sessionBinding: auth.sessionBinding },
        rooms, nextCursor: rows.length > 50 ? rows[49].room_id : null };
    });
  }
  createAccountRoom(token, binding, request) { return createAccountRoom(this, token, binding, request); }
  // RC-2026-09-19-088: records that the account has held a room, so the
  // default-room endpoint never resurrects a room for someone who left all
  // of theirs. Application-level (not a trigger) — D1 trigger DDL inside
  // the upgrade transaction breaks the v8→v35 rollback gate.
  markAccountHadRoom(accountId) {
    this.db.prepare("UPDATE accounts SET ever_had_room=1 WHERE id=?").run(accountId);
  }
  ensureHumanAccountBinding(roomId, memberId, requestedAccountId = null, origin = "local-provisioning") {
    const members = this.roomAuthority(roomId, { memberId }).members;
    const member = validId(memberId) && Object.hasOwn(members, memberId) && members[memberId];
    if (!member || member.kind !== "human") fail(422, "invalid_account_binding", "Only a human Room member can bind to an account");
    if (requestedAccountId !== null && !validId(requestedAccountId)) fail(422, "invalid_account", "Invalid account id");
    const existing = this.db.prepare("SELECT account_id FROM member_accounts WHERE room_id=? AND member_id=?").get(roomId, memberId);
    if (existing) {
      if (requestedAccountId !== null && existing.account_id !== requestedAccountId) fail(409, "identity_conflict", "Room membership already belongs to another account");
      return this.account(existing.account_id);
    }
    if (requestedAccountId?.startsWith(provisionalAccountPrefix)) fail(422, "invalid_account", "Provisional account ids are reserved for one Room membership");
    const accountId = requestedAccountId === null ? provisionalAccountId(roomId, memberId) : requestedAccountId;
    if (requestedAccountId === null && this.db.prepare("SELECT 1 FROM accounts WHERE id=?").get(accountId)) fail(409, "identity_conflict", "Provisional account id is already reserved");
    this.db.prepare(`${requestedAccountId === null ? "INSERT" : "INSERT OR IGNORE"} INTO accounts(id,active,revision,auth_epoch,origin,created_at) VALUES(?,1,0,0,?,?)`).run(accountId, origin, this.now());
    try { this.db.prepare("INSERT INTO member_accounts(room_id,member_id,account_id,origin) VALUES(?,?,?,?)").run(roomId, memberId, accountId, origin); }
    catch (error) {
      if (/UNIQUE constraint failed/.test(error.message)) fail(409, "identity_conflict", "Account already has a different membership in this Room");
      throw error;
    }
    this.markAccountHadRoom(accountId);
    return this.account(accountId);
  }
  bindHumanAccount(roomId, memberId, accountId) {
    return this.transaction(() => this.ensureHumanAccountBinding(roomId, memberId, accountId));
  }
  // #643: invitation-administration authentication. The room owner acts on any
  // credential (share-links-style owner-capability exemption); everyone else
  // must present an account session, as before. An accountless owner — e.g.
  // an agent identity bearer — is returned with account null, and issuance /
  // stats / revocation record the owner identity honestly (schema v36).
  authenticateInvitationAdmin(token, roomId, expectedSessionBinding = null) {
    const auth = this.authenticate(token, roomId, expectedSessionBinding);
    const ownerId = this.roomAuthority(roomId, {memberId:auth.member?.id}).ownerId;
    if (auth.member?.id === ownerId) return auth;
    if (!auth.account || auth.kind !== "session") fail(403, "account_session_required", "Invitation administration requires an account browser session");
    return auth;
  }
  // The account's retained binding to a member who LEFT on their own (the last
  // deactivation was the member's own act). Owner-removed members are not
  // returned: a new invitation is not a way around a removal.
  selfLeftBinding(roomId, accountId, state) {
    const bound = this.db.prepare("SELECT member_id FROM member_accounts WHERE room_id=? AND account_id=?").get(roomId, accountId);
    return bound && this.memberSelfLeft(roomId, bound.member_id, state) ? bound.member_id : null;
  }
  // Inactive, and the last deactivation was the member's own act.
  memberSelfLeft(roomId, memberId, state) {
    if (state.members[memberId]?.active !== false) return false;
    const last = this.db.prepare("SELECT body FROM events WHERE room_id=? AND json_extract(body,'$.type')=? AND json_extract(body,'$.data.memberId')=? ORDER BY sequence DESC LIMIT 1")
      .get(roomId, T.MEMBER_ACCESS_CHANGED, memberId);
    const lastEvent = last ? JSON.parse(last.body) : null;
    return Boolean(lastEvent) && lastEvent.data?.active === false && lastEvent.actorId === memberId;
  }
  issueInvitation(accountSessionToken, roomId, details) {
    const {
      requestId, token, intendedAccountId, intendedMemberId, displayName, role, expiresAt,
      expectedIssuerMemberRevision, expectedSessionBinding
    } = details ?? {};
    if (!validId(roomId) || !validId(requestId) || !tokenPattern.test(token ?? "") || !validId(intendedAccountId) || !validId(intendedMemberId)) {
      fail(422, "invalid_invitation", "Invitation requires valid Room, request, token, account, and member identifiers");
    }
    if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 256 || !Object.hasOwn(INVITATION_ROLES, role)) {
      fail(422, "invalid_invitation", "Invitation requires a bounded display name and known human role");
    }
    if (!Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(expectedIssuerMemberRevision) || expectedIssuerMemberRevision < 0) {
      fail(422, "invalid_invitation", "Invitation requires an expiry and current issuer member revision");
    }
    // The session binding is required for account sessions; an accountless
    // owner bearer carries no session to bind.
    if (expectedSessionBinding != null && (typeof expectedSessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(expectedSessionBinding))) fail(422, "invalid_session_binding", "Current account session binding required");
    const tokenHash = hash(token);
    const permissions = [...INVITATION_ROLES[role]];
    const fingerprint = hash(canonical({ roomId, requestId, tokenHash, intendedAccountId, intendedMemberId, displayName: displayName.trim(), role, permissions, expiresAt, expectedIssuerMemberRevision }));
    return this.transaction(() => {
      // #643: the room owner issues on any credential; anyone else needs an
      // account session with manage_members, as before.
      const issuer = this.authenticateInvitationAdmin(accountSessionToken, roomId, expectedSessionBinding ?? null);
      if (issuer.account) this.accountLogins.assertEmailVerified(issuer.account.id);
      if (issuer.account && typeof expectedSessionBinding !== "string") fail(422, "invalid_session_binding", "Current account session binding required");
      if (!issuer.member.permissions.includes("manage_members")) fail(403, "access_denied", "Current membership administration grant required");
      // Idempotency scope follows the issuer identity: account-scoped for
      // account sessions, member-scoped for an accountless owner (partial
      // unique index membership_invitation_agent_issue_request).
      const prior = issuer.account
        ? this.db.prepare("SELECT * FROM membership_invitations WHERE room_id=? AND issuer_account_id=? AND issue_request_id=?").get(roomId, issuer.account.id, requestId)
        : this.db.prepare("SELECT * FROM membership_invitations WHERE room_id=? AND issuer_account_id IS NULL AND issuer_member_id=? AND issue_request_id=?").get(roomId, issuer.member.id, requestId);
      if (prior) {
        this.verifyInvitationRecord(prior.id);
        if (prior.issue_fingerprint !== fingerprint) fail(409, "idempotency_conflict", "Invitation request ID already used for different scope");
        return { invitation: invitationView(prior, this.now(), { includeScope: true }), duplicate: true };
      }
      const now = this.now();
      if (expiresAt <= now || expiresAt > now + 30 * 86400000) fail(422, "invalid_expiry", "Invitations expire within 30 days");
      if (issuer.member.revision !== expectedIssuerMemberRevision) fail(409, "stale_member_revision", "Issuer membership changed; review the invitation again");
      const room = currentInviteContext(this,roomId,{memberIds:[issuer.member.id,intendedMemberId],census:true})?.room ?? this.room(roomId);
      if (issuer.member.id !== room.state.room.ownerId && permissions.some(permission => !issuer.member.permissions.includes(permission))) {
        fail(403, "access_denied", "A membership administrator cannot offer authority they do not hold");
      }
      const targetAccount = this.account(intendedAccountId);
      if (!targetAccount.active) fail(403, "access_denied", "Invitation target account is inactive");
      if (Object.hasOwn(room.state.members, intendedMemberId)) fail(409, "membership_conflict", "That Room member already exists");
      if (this.db.prepare("SELECT 1 FROM member_accounts WHERE room_id=? AND account_id=?").get(roomId, intendedAccountId) && !this.selfLeftBinding(roomId, intendedAccountId, room.state)) fail(409, "membership_conflict", "That account already has a membership in this Room");
      if (this.db.prepare(`SELECT 1 FROM membership_invitations WHERE room_id=? AND status='pending' AND expires_at>? AND (intended_member_id=? OR intended_account_id=?) LIMIT 1`)
        .get(roomId, now, intendedMemberId, intendedAccountId)) fail(409, "invitation_conflict", "An active invitation already reserves that Room identity");
      if (this.db.prepare("SELECT 1 FROM membership_invitations WHERE token_hash=?").get(tokenHash)
        || this.db.prepare("SELECT 1 FROM credentials WHERE hash=?").get(tokenHash)
        || this.db.prepare("SELECT 1 FROM account_credentials WHERE hash=?").get(tokenHash)
        || this.db.prepare("SELECT 1 FROM account_session_slots WHERE hash=?").get(tokenHash)) fail(409, "token_conflict", "Invitation token is already registered");
      const invitationId = randomUUID();
      this.db.prepare(`INSERT INTO membership_invitations(
        id,token_hash,room_id,intended_account_id,intended_member_id,intended_display_name,intended_role,intended_permissions_json,role_policy_version,
        issuer_account_id,issuer_member_id,issuer_account_auth_epoch,issuer_member_revision,issue_request_id,issue_fingerprint,revision,status,created_at,expires_at
      ) VALUES(?,?,?,?,?,?,?,?,?, ?,?,?,?,?,?,0,'pending',?,?)`).run(
        invitationId, tokenHash, roomId, intendedAccountId, intendedMemberId, displayName.trim(), role, JSON.stringify(permissions),
        INVITATION_ROLE_POLICY_VERSION,
        // v35/v36: an accountless owner is recorded honestly with null
        // account/epoch, never a fabricated account id.
        issuer.account?.id ?? null, issuer.member.id, issuer.account?.authEpoch ?? null, issuer.member.revision, requestId, fingerprint, now, expiresAt
      );
      this.db.prepare(`INSERT INTO membership_invitation_events(
        invitation_id,sequence,type,actor_account_id,actor_member_id,actor_auth_epoch,actor_session_revision,invitation_revision,at,room_event_id,reason
      ) VALUES(?,1,'issued',?,?,?,?,0,?,NULL,NULL)`).run(invitationId, issuer.account?.id ?? null, issuer.member.id, issuer.account?.authEpoch ?? null, issuer.sessionRevision ?? 0, now);
      const row = this.db.prepare("SELECT * FROM membership_invitations WHERE id=?").get(invitationId);
      this.appendInvitationJournal(row, "issued");
      return { invitation: invitationView(row, now, { includeScope: true }), duplicate: false };
    });
  }
  previewInvitation(token) {
    if (typeof token !== "string" || !tokenPattern.test(token)) fail(404, "invitation_unavailable", "Invitation is unavailable");
    return this.readTransaction(() => {
      const row = this.db.prepare("SELECT i.*,r.projection FROM membership_invitations i JOIN rooms r ON r.id=i.room_id WHERE i.token_hash=?").get(hash(token));
      if (!row) fail(404, "invitation_unavailable", "Invitation is unavailable");
      this.verifyInvitationRecord(row.id);
      const room = currentInviteContext(this,row.room_id,{memberIds:[row.issuer_member_id,row.intended_member_id],census:true})?.room.state ?? JSON.parse(row.projection);
      let status = invitationStatus(row, this.now());
      if (status === "pending") {
        const issuerAccount = row.issuer_account_id === null ? null
          : this.db.prepare("SELECT active,auth_epoch FROM accounts WHERE id=?").get(row.issuer_account_id);
        const targetAccount = this.db.prepare("SELECT active FROM accounts WHERE id=?").get(row.intended_account_id);
        const issuerBinding = this.db.prepare("SELECT account_id FROM member_accounts WHERE room_id=? AND member_id=?").get(row.room_id, row.issuer_member_id);
        const issuerMember = room.members?.[row.issuer_member_id];
        // Agent-issued invitations carry no account: they were minted under the
        // owner's identity bearer, so authority rests on the member still
        // being active, unrevised, and still the room owner. Ordinary
        // invitations keep the account checks.
        const issuerOk = row.issuer_account_id === null
          ? Boolean(issuerMember) && issuerMember.active !== false && issuerMember.revision === row.issuer_member_revision
            && room.room?.ownerId === row.issuer_member_id
          : Boolean(issuerAccount) && issuerAccount.active === 1 && issuerAccount.auth_epoch === row.issuer_account_auth_epoch
            && issuerBinding?.account_id === row.issuer_account_id;
        const issuerPrivileged = room.room?.ownerId === row.issuer_member_id || issuerMember?.permissions.includes("manage_members");
        if (!issuerOk || targetAccount?.active !== 1 || !issuerMember || issuerMember.active === false
          || issuerMember.revision !== row.issuer_member_revision || !issuerPrivileged) status = "stale";
      }
      // Onboarding Slice 4: pre-auth preview answers "is this worth an
      // account?" — human+agent member counts, no identity data.
      const roster = Object.values(room.members ?? {});
      const memberCounts = {
        humans: roster.filter(member => member?.kind === "human").length,
        agents: roster.filter(member => member?.kind === "agent").length,
      };
      return {
        ...invitationView(row, this.now()),
        status,
        memberId: row.intended_member_id,
        permissions: JSON.parse(row.intended_permissions_json),
        invitedByDisplayName: room.members?.[row.issuer_member_id]?.displayName ?? "Room administrator",
        roomTitle: room.room?.title ?? "Project Room",
        roomPurpose: room.room?.purpose ?? "",
        memberCounts,
      };
    });
  }
  // Round-2 #108: invite-link analytics. Aggregate conversion stats for the
  // room's invitations, restricted to members who can manage memberships.
  invitationStats(token, roomId, expectedSessionBinding) {
    return this.readTransaction(() => {
      // #643: the room owner reads stats on any credential; anyone else
      // needs an account session with manage_members, as before.
      const actor = this.authenticateInvitationAdmin(token, roomId, expectedSessionBinding ?? null);
      if (!actor.member.permissions.includes("manage_members")) fail(403, "access_denied", "Membership administration grant required");
      const rows = this.db.prepare("SELECT status,expires_at,created_at,accepted_at FROM membership_invitations WHERE room_id=?").all(roomId);
      const now = this.now();
      const counts = { pending: 0, accepted: 0, revoked: 0, expired: 0 };
      for (const row of rows) {
        const status = row.status === "pending" && row.expires_at <= now ? "expired" : row.status;
        counts[status] = (counts[status] ?? 0) + 1;
      }
      const issued = rows.length;
      const decided = counts.accepted + counts.revoked + counts.expired;
      return {
        roomId, issued, ...counts,
        conversionRate: decided ? Math.round(1000 * counts.accepted / decided) / 10 : null
      };
    });
  }
  revokeInvitation(accountSessionToken, invitationId, { expectedRevision, reason, expectedSessionBinding, expectedRoomId = null } = {}) {
    if (!validId(invitationId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || typeof reason !== "string" || !reason.trim() || reason.length > 4096) {
      fail(422, "invalid_invitation_change", "Invitation revocation requires its current revision and a reason");
    }
    // The session binding is required for account sessions; an accountless
    // owner bearer carries no session to bind.
    if (expectedSessionBinding != null && (typeof expectedSessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(expectedSessionBinding))) fail(422, "invalid_session_binding", "Current account session binding required");
    if (expectedRoomId !== null && !validId(expectedRoomId)) fail(422, "invalid_room", "Invalid Room id");
    return this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM membership_invitations WHERE id=?").get(invitationId);
      if (!row || (expectedRoomId !== null && row.room_id !== expectedRoomId)) fail(404, "invitation_not_found", "Invitation not found in this Room");
      // #643: the room owner revokes on any credential; anyone else needs an
      // account session with manage_members, as before.
      const actor = this.authenticateInvitationAdmin(accountSessionToken, row.room_id, expectedSessionBinding ?? null);
      if (actor.account && typeof expectedSessionBinding !== "string") fail(422, "invalid_session_binding", "Current account session binding required");
      if (!actor.member.permissions.includes("manage_members")) fail(403, "access_denied", "Current membership administration grant required");
      this.verifyInvitationRecord(row.id);
      if (row.revision !== expectedRevision) fail(409, "stale_invitation_revision", "Invitation changed; refresh before revoking it");
      if (row.status !== "pending") fail(409, "invitation_not_pending", "Only a pending invitation can be revoked");
      const revision = row.revision + 1, now = this.now();
      // v36: an accountless owner revoker is recorded honestly with a null
      // account, never a fabricated account id.
      const changed = this.db.prepare(`UPDATE membership_invitations SET revision=?,status='revoked',revoked_at=?,revoked_by_account_id=?,revoked_by_member_id=?,revoke_reason=?
        WHERE id=? AND revision=? AND status='pending'`).run(revision, now, actor.account?.id ?? null, actor.member.id, reason.trim(), invitationId, expectedRevision).changes;
      if (changed !== 1) fail(409, "stale_invitation_revision", "Invitation changed; refresh before revoking it");
      this.db.prepare(`INSERT INTO membership_invitation_events(
        invitation_id,sequence,type,actor_account_id,actor_member_id,actor_auth_epoch,actor_session_revision,invitation_revision,at,room_event_id,reason
      ) VALUES(?,2,'revoked',?,?,?,?,?,?,NULL,?)`).run(invitationId, actor.account?.id ?? null, actor.member.id, actor.account?.authEpoch ?? null, actor.sessionRevision ?? 0, revision, now, reason.trim());
      const revoked = this.db.prepare("SELECT * FROM membership_invitations WHERE id=?").get(invitationId);
      this.appendInvitationJournal(revoked, "revoked");
      return { invitation: invitationView(revoked, now, { includeScope: true }), duplicate: false };
    });
  }
  // Account deletion revokes the account's pending invitations (as issuer or as
  // the intended invitee) through the same state change revokeInvitation makes:
  // revision, revoked_* columns and reason satisfy the status CHECK, the audit
  // event is appended, and the journal entry keeps verifyInvitationRecord
  // consistent. A bare `SET status='revoked'` violates that CHECK. The
  // deleting account is the actor; the member is the invitee (self-decline) or
  // the issuer (self-revoke). Runs inside the caller's transaction.
  revokePendingInvitationsForAccount(accountId, { reason = "account_deleted" } = {}) {
    const rows = this.db.prepare(`SELECT * FROM membership_invitations
      WHERE status='pending' AND (issuer_account_id=? OR intended_account_id=?) ORDER BY id`).all(accountId, accountId);
    const now = this.now();
    const epoch = this.db.prepare("SELECT auth_epoch FROM accounts WHERE id=?").get(accountId)?.auth_epoch ?? 0;
    for (const row of rows) {
      const memberId = row.issuer_account_id === accountId ? row.issuer_member_id : row.intended_member_id;
      const revision = row.revision + 1;
      const changed = this.db.prepare(`UPDATE membership_invitations SET revision=?,status='revoked',revoked_at=?,revoked_by_account_id=?,revoked_by_member_id=?,revoke_reason=?
        WHERE id=? AND revision=? AND status='pending'`).run(revision, now, accountId, memberId, reason, row.id, row.revision).changes;
      if (changed !== 1) continue;
      this.db.prepare(`INSERT INTO membership_invitation_events(
        invitation_id,sequence,type,actor_account_id,actor_member_id,actor_auth_epoch,actor_session_revision,invitation_revision,at,room_event_id,reason
      ) VALUES(?,2,'revoked',?,?,?,0,?,?,NULL,?)`).run(row.id, accountId, memberId, epoch, revision, now, reason);
      this.appendInvitationJournal(this.db.prepare("SELECT * FROM membership_invitations WHERE id=?").get(row.id), "revoked");
    }
    return rows.length;
  }
  acceptInvitation(accountSessionToken, token, { redemptionId, expectedRevision, expectedSessionBinding } = {}) {
    if (typeof token !== "string" || !tokenPattern.test(token) || typeof redemptionId !== "string" || !redemptionPattern.test(redemptionId) || expectedRevision !== 0) {
      fail(422, "invalid_invitation_acceptance", "Invitation acceptance requires its token, redemption ID, and expected revision zero");
    }
    if (typeof expectedSessionBinding !== "string" || !/^[a-f0-9]{64}$/.test(expectedSessionBinding)) fail(422, "invalid_session_binding", "Current account session binding required");
    return this.transaction(() => {
      const accountSession = this.authenticateAccountSession(accountSessionToken, null, expectedSessionBinding);
      const row = this.db.prepare("SELECT * FROM membership_invitations WHERE token_hash=?").get(hash(token));
      if (!row) fail(404, "invitation_unavailable", "Invitation is unavailable");
      if (row.intended_account_id !== accountSession.account.id) fail(403, "invitation_account_mismatch", "Invitation belongs to a different account");
      this.verifyInvitationRecord(row.id);
      if (row.status === "accepted") {
        if (row.redemption_id !== redemptionId) fail(409, "invitation_already_used", "Invitation was already accepted by this account through another request");
        const auth = this.authenticateAccountSession(accountSessionToken, row.room_id, expectedSessionBinding);
        const stored = this.db.prepare("SELECT body,sequence FROM events WHERE id=? AND room_id=?").get(row.joined_event_id, row.room_id);
        if (!stored || auth.member.id !== row.intended_member_id) fail(409, "invitation_receipt_unavailable", "Accepted invitation cannot be reconciled safely");
        return { invitation: invitationView(row, this.now(), { includeScope: true }), sequence: stored.sequence, event: JSON.parse(stored.body), session: this.sessionOwnership(auth), duplicate: true };
      }
      if (row.status === "revoked") fail(410, "invitation_revoked", "Invitation was revoked");
      if (row.revision !== expectedRevision) fail(409, "stale_invitation_revision", "Invitation changed; preview it again");
      const now = this.now();
      if (now >= row.expires_at) fail(410, "invitation_expired", "Invitation expired");
      const context = currentInviteContext(this,row.room_id,{memberIds:[row.issuer_member_id,row.intended_member_id],census:true});
      const room = context?.room ?? this.room(row.room_id);
      const issuerAccount = row.issuer_account_id === null ? null
        : this.db.prepare("SELECT active,auth_epoch FROM accounts WHERE id=?").get(row.issuer_account_id);
      const issuerBinding = this.db.prepare("SELECT account_id FROM member_accounts WHERE room_id=? AND member_id=?").get(row.room_id, row.issuer_member_id);
      const issuerMember = room.state.members[row.issuer_member_id];
      // Agent-issued invitations carry no account: authority rests on the
      // member still being active, unrevised, and still the room owner
      // (see previewInvitation). Ordinary invitations keep the account
      // checks.
      const issuerOk = row.issuer_account_id === null
        ? Boolean(issuerMember) && issuerMember.active !== false && issuerMember.revision === row.issuer_member_revision
          && room.state.room.ownerId === row.issuer_member_id
        : Boolean(issuerAccount) && issuerAccount.active === 1 && issuerAccount.auth_epoch === row.issuer_account_auth_epoch
          && issuerBinding?.account_id === row.issuer_account_id;
      if (!issuerOk || !issuerMember || issuerMember.active === false
        || issuerMember.revision !== row.issuer_member_revision
        || !(room.state.room.ownerId === row.issuer_member_id || issuerMember.permissions.includes("manage_members"))) {
        fail(409, "invitation_authority_changed", "Inviter authority changed; ask a current Room administrator for a new invitation");
      }
      // A member who left on their own comes back through a fresh invitation as
      // a new member identity: their old, inactive member keeps its history but
      // gives up the account binding (one binding per account per room).
      const leftMemberId = this.selfLeftBinding(row.room_id, row.intended_account_id, room.state);
      if (leftMemberId) this.db.prepare("DELETE FROM member_accounts WHERE room_id=? AND member_id=? AND account_id=?").run(row.room_id, leftMemberId, row.intended_account_id);
      if (Object.hasOwn(room.state.members, row.intended_member_id)
        || this.db.prepare("SELECT 1 FROM member_accounts WHERE room_id=? AND (member_id=? OR account_id=?) LIMIT 1").get(row.room_id, row.intended_member_id, row.intended_account_id)) {
        fail(409, "membership_conflict", "Invitation target already has a Room identity");
      }
      const permissions = JSON.parse(row.intended_permissions_json);
      const rolePolicy = INVITATION_ROLE_POLICIES[row.role_policy_version];
      const rolePermissions = rolePolicy?.[row.intended_role];
      if (!rolePermissions || permissions.length !== rolePermissions.length || permissions.some((permission, index) => permission !== rolePermissions[index])) {
        fail(409, "invitation_scope_invalid", "Stored invitation grants no longer match its immutable role policy");
      }
      if (room.sequence >= PILOT_LIMITS.eventsPerRoom || activeMemberCount(room.state.members) >= PILOT_LIMITS.membersPerRoom) fail(409, "pilot_limit", "Bounded pilot capacity reached; no data was changed");
      refuseArchivedWrite(room.state);
      const incoming = invitationJoinedEvent({ ...row, joined_event_id: randomUUID(), accepted_at: now, redemption_id: redemptionId });
      let state;
      try { state = compact(applyEventWithGrowth(room.state, incoming, growthCollector).state); }
      catch (error) { fail(409, "invitation_rejected", error.message); }
      const sequence = room.sequence + 1;
      const write = context ? prepareCurrentWrite(this,{roomId:row.room_id,previous:room,state,event:incoming,sequence,current:context.current}) : null;
      const projection = write?.projection ?? this.storedProjection(row.room_id, state);
      if (this.projectionExceedsWriteLimit(projection)) fail(409, "pilot_limit", "Room projection limit reached; no data was changed. Ask the room owner to have older messages archived to free space.");
      withCurrentServingWriter(this.db,row.room_id,()=>{
        this.db.prepare("INSERT INTO events VALUES(?,?,?,?)").run(row.room_id, sequence, incoming.id, JSON.stringify(incoming));
        this.db.prepare("UPDATE rooms SET sequence=?,projection=? WHERE id=?").run(sequence, projection, row.room_id);
        write?.persistEntities();
      });
      this.db.prepare("INSERT INTO member_accounts(room_id,member_id,account_id,origin) VALUES(?,?,?,?)")
        .run(row.room_id, row.intended_member_id, row.intended_account_id, `invitation:${row.id}`);
      this.markAccountHadRoom(row.intended_account_id);
      const changed = this.db.prepare(`UPDATE membership_invitations SET revision=1,status='accepted',accepted_at=?,accepted_by_account_id=?,redemption_id=?,joined_event_id=?
        WHERE id=? AND revision=0 AND status='pending'`).run(now, accountSession.account.id, redemptionId, incoming.id, row.id).changes;
      if (changed !== 1) fail(409, "stale_invitation_revision", "Invitation changed while it was being accepted");
      this.db.prepare(`INSERT INTO membership_invitation_events(
        invitation_id,sequence,type,actor_account_id,actor_member_id,actor_auth_epoch,actor_session_revision,invitation_revision,at,room_event_id,reason
      ) VALUES(?,2,'accepted',?,?,?,?,1,?,?,NULL)`).run(row.id, accountSession.account.id, row.intended_member_id, accountSession.account.authEpoch, accountSession.sessionRevision, now, incoming.id);
      this.appendInvitationJournal(this.db.prepare("SELECT * FROM membership_invitations WHERE id=?").get(row.id), "accepted");
      const authorized = this.authenticateAccountSession(accountSessionToken, row.room_id, expectedSessionBinding);
      return {
        invitation: invitationView(this.db.prepare("SELECT * FROM membership_invitations WHERE id=?").get(row.id), now, { includeScope: true }),
        sequence, event: incoming, session: this.sessionOwnership(authorized), duplicate: false
      };
    });
  }
  changeAccountAccess(accountId, { expectedRevision, active, reason }) {
    if (!validId(accountId)) fail(422, "invalid_account", "Invalid account id");
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || typeof active !== "boolean" || typeof reason !== "string" || !reason.trim() || reason.length > 4096) fail(422, "invalid_account_change", "Account change requires a current revision, active state, and reason");
    return this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM accounts WHERE id=?").get(accountId);
      if (!row) fail(404, "account_not_found", "Account not found");
      if (row.revision !== expectedRevision) fail(409, "stale_account_revision", "Stale account revision");
      if (Boolean(row.active) === active) fail(409, "account_state_unchanged", "Account already has that access state");
      const revision = row.revision + 1, authEpoch = row.auth_epoch + 1, at = this.now();
      this.db.prepare("UPDATE accounts SET active=?,revision=?,auth_epoch=? WHERE id=?").run(active ? 1 : 0, revision, authEpoch, accountId);
      this.db.prepare("UPDATE credentials SET revoked=1 WHERE account_id=?").run(accountId);
      this.agentConnections.revokeAccount(accountId);
      this.db.prepare("UPDATE account_credentials SET revoked=1 WHERE account_id=?").run(accountId);
      this.db.prepare("UPDATE account_session_slots SET revision=revision+1,account_id=NULL,account_auth_epoch=NULL,parent_credential_hash=NULL,authenticated_until=NULL,login_method_kind=NULL,login_method_ref=NULL WHERE account_id=?").run(accountId);
      this.db.prepare("INSERT INTO account_access_events(account_id,revision,active,auth_epoch,reason,at) VALUES(?,?,?,?,?,?)").run(accountId, revision, active ? 1 : 0, authEpoch, reason.trim(), at);
      if (!active) this.reminders.retireAccount(accountId);
      return this.account(accountId);
    });
  }
  issueAccessKey(roomId, memberId, lifetimeMs = 7 * 86400000, accountId = null) {
    return this.transaction(() => {
      const members = this.roomAuthority(roomId, { memberId }).members;
      const member = validId(memberId) && Object.hasOwn(members, memberId) && members[memberId];
      if (!member || member.active === false) fail(403, "access_denied", "Active member required");
      if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > 30 * 86400000) fail(422, "invalid_expiry", "Access keys expire within 30 days");
      if (member.kind === "human") {
        const account = this.ensureHumanAccountBinding(roomId, memberId, accountId);
        if (!account.active) fail(403, "access_denied", "Active account required");
      } else if (accountId !== null) fail(422, "invalid_account_binding", "Agent credentials are not human account credentials");
      this.db.prepare("UPDATE credentials SET revoked=1 WHERE room_id=? AND member_id=?").run(roomId, memberId);
      return this.insertCredential(roomId, memberId, "access", null, this.now() + lifetimeMs);
    });
  }
  // M-27: the two halves of issueAccessKey, exposed separately so callers
  // that must DELIVER a key before revoking its predecessors (provision)
  // can do deliver-then-commit. issueAccessKey itself is unchanged — its
  // atomic revoke+issue ordering stays load-bearing for every other caller.
  mintAccessKey(roomId, memberId, lifetimeMs = 7 * 86400000, accountId = null) {
    return this.transaction(() => {
      const members = this.roomAuthority(roomId, { memberId }).members;
      const member = validId(memberId) && Object.hasOwn(members, memberId) && members[memberId];
      if (!member || member.active === false) fail(403, "access_denied", "Active member required");
      if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > 30 * 86400000) fail(422, "invalid_expiry", "Access keys expire within 30 days");
      if (member.kind === "human") {
        const account = this.ensureHumanAccountBinding(roomId, memberId, accountId);
        if (!account.active) fail(403, "access_denied", "Active account required");
      } else if (accountId !== null) fail(422, "invalid_account_binding", "Agent credentials are not human account credentials");
      return this.insertCredential(roomId, memberId, "access", null, this.now() + lifetimeMs);
    });
  }
  // Revoke every key for this member except the just-delivered one, so a
  // failed delivery never strands the operator on revoked predecessors.
  revokeStaleRoomKeys(roomId, memberId, keepToken) {
    return this.transaction(() => {
      this.db.prepare("UPDATE credentials SET revoked=1 WHERE room_id=? AND member_id=? AND hash != ?")
        .run(roomId, memberId, hash(keepToken));
    });
  }
  // Revoke one specific room key (used to retire a minted-but-undelivered key).
  revokeRoomCredential(roomId, memberId, token) {
    return this.transaction(() => {
      this.db.prepare("UPDATE credentials SET revoked=1 WHERE room_id=? AND member_id=? AND hash=?")
        .run(roomId, memberId, hash(token));
    });
  }
  insertCredential(roomId, memberId, kind, parent, expiresAt, identitySecretHash = null) {
    const managed = this.agentConnections.row(roomId, memberId);
    if (managed && !this.agentConnections.matchesFriendBrowserSession(managed, {
      kind, parent_hash: parent, identity_secret_hash: identitySecretHash, expires_at: expiresAt
    })) fail(409, "managed_agent", "Replace this agent's key through its room connection");
    const count = this.db.prepare("SELECT count(*) AS n FROM credentials WHERE room_id=?").get(roomId).n;
    if (count >= 5000) fail(409, "pilot_limit", "Credential retention limit reached; administrator maintenance required");
    const member = this.roomAuthority(roomId, { memberId }).members[memberId];
    if (!member) fail(403, "access_denied", "Room member required");
    const account = member.kind === "human" ? this.ensureHumanAccountBinding(roomId, memberId) : null;
    if (account && !account.active) fail(403, "access_denied", "Active account required");
    const token = key();
    this.db.prepare("INSERT INTO credentials(hash,room_id,member_id,kind,parent_hash,expires_at,account_id,account_auth_epoch,identity_secret_hash) VALUES(?,?,?,?,?,?,?,?,?)").run(hash(token), roomId, memberId, kind, parent, expiresAt, account?.id ?? null, account?.authEpoch ?? null, identitySecretHash);
    return token;
  }
  authenticate(token, roomId, expectedSessionBinding = null, { allowAccountSession = true } = {}) {
    if(!this._restoreOpening)assertRestoreAdmitted(this.db);
    // Opaque room credentials can randomly begin with a typed token prefix.
    // Exact issued records select their existing path, never grant access here:
    // expiry, revocation, room/account binding and session checks still follow.
    // Ordinary room keys and full-length typed tokens add no storage lookup.
    const issuedOpaque = isRoomAccessToken(token) && /^(?:oat|iat|rak)_/.test(token)
      && (this.db.prepare("SELECT 1 FROM credentials WHERE hash=?").get(hash(token))
        || (allowAccountSession && this.db.prepare("SELECT 1 FROM account_session_slots WHERE hash=?").get(hash(token))));
    if (!issuedOpaque && typeof token === "string" && /^(oat|iat)_/.test(token)) {
      const principal = authenticateMcpOAuthRequest(this, token, roomId);
      if (!principal) fail(401, "unauthenticated", "OAuth grant is expired, revoked, outside its resource, or no longer owns this agent");
      const resolved = this.identities.resolveIdentityLink(principal.identityId, roomId);
      if (!resolved || resolved.member.id !== principal.memberId) fail(403, "no_access", "Agent membership is no longer active");
      return { account: null, member: resolved.member, roomId, identityId: principal.identityId,
        credentialHash: hash(token), credentialScope: "room", kind: "oauth-agent",
        oauthScopes: principal.scopes, expiresAt: null, csrf: null, sessionBinding: null };
    }
    // Round-2 #101: multi-room agent identities. One identity secret works in
    // every room the identity is linked to; rooms keep sovereignty via link/unlink.
    // RC-2026-09-18-012: scoped API keys ("rak_"+secret) authenticate the
    // AGENT identity bound at issue, with its stored scopes. account stays
    // null — a key can never grant human-account access, so account-session
    // gates (e.g. /api/inbox/*) remain unreachable to keys.
    if (!issuedOpaque && isApiKeyToken(token)) {
      const record = this.agentPlugin.verifyPresentedApiKey(token);
      if (!record) fail(401, "unauthenticated", "Unknown, revoked, or expired API key");
      const roomScopes = record.scopes.filter(scope => scope.startsWith("mcp:room:"));
      if (roomScopes.length > 0 && !roomScopes.includes(`mcp:room:${roomId}`)) {
        fail(403, "insufficient_scope", "This key is limited to its room");
      }
      const resolved = roomId ? this.identities.resolveIdentityLink(record.identityId, roomId) : null;
      if (!resolved) fail(403, "no_access", "This identity has no access to this room");
      return {
        account: null, member: resolved.member, roomId, identityId: resolved.identityId,
        credentialHash: hash(token), credentialScope: "room", kind: "api-key",
        apiKeyId: record.keyId, apiKeyScopes: Object.freeze([...record.scopes]),
        expiresAt: null, csrf: null, sessionBinding: null
      };
    }
    if (isIdentitySecret(token)) {
      const identity = this.identities.resolveGlobalIdentitySecret(token);
      if (!identity) fail(401, "unauthenticated", "Unknown identity secret");
      const resolved = roomId ? this.identities.resolveIdentityLink(identity.identityId, roomId) : null;
      if (!resolved) fail(403, "no_access", "This identity has no access to this room");
      // Owner delegates (server/owner-delegates.mjs): an active per-room
      // grant stamps a COPY of the member — never the shared authority
      // object — so the explicit delegate gates downstream can recognize
      // it. The grant resolves only while the identity is linked to an
      // active member record (resolveIdentityLink) and revoked_at IS NULL
      // (hasGrant); revocation takes effect on the next request.
      const delegate = this.ownerDelegates.hasGrant(roomId, resolved.identityId);
      const member = delegate ? { ...resolved.member, delegatedOwner: true } : resolved.member;
      return {
        account: null, member, roomId, identityId: resolved.identityId,
        credentialHash: hash(token), credentialScope: "room", kind: "identity",
        delegate, expiresAt: null, csrf: null, sessionBinding: null
      };
    }
    if (typeof token !== "string" || !isRoomAccessToken(token)) {
      fail(401, "unauthenticated", token == null || token === ""
        ? "No credential. Agents can self-mint an identity at POST /api/agent-identities."
        : "Sign in with an active room key or agent identity secret");
    }
    const row = this.db.prepare(`SELECT c.*, p.revoked AS parent_revoked, p.expires_at AS parent_expiry, p.account_id AS parent_account_id, p.account_auth_epoch AS parent_account_auth_epoch,
      m.account_id AS bound_account_id, a.active AS account_active, a.revision AS account_revision, a.auth_epoch AS current_account_auth_epoch
      FROM credentials c LEFT JOIN credentials p ON p.hash=c.parent_hash
      LEFT JOIN member_accounts m ON m.room_id=c.room_id AND m.member_id=c.member_id
      LEFT JOIN accounts a ON a.id=m.account_id WHERE c.hash=?`).get(hash(token));
    if (!row) {
      if (allowAccountSession && this.db.prepare("SELECT 1 FROM account_session_slots WHERE hash=?").get(hash(token))) return this.authenticateAccountSession(token, roomId ?? null, expectedSessionBinding);
      fail(401, "unauthenticated", "Session or key expired or revoked");
    }
    if (row.revoked || row.expires_at <= this.now() || (row.parent_hash && (row.parent_revoked !== 0 || row.parent_expiry <= this.now()))) {
      // Guest-token expiry teaches the recovery instead of dead-ending: the
      // credential is spent, not broken. Status and code stay identical so
      // existing clients keep matching on them; only the message changes,
      // and only for expired (never revoked) guest credentials.
      if (!row.revoked && !row.parent_hash && row.expires_at <= this.now() && isGuestAgentMemberId(row.member_id)) {
        fail(401, "unauthenticated", "Guest credential expired. It cannot be renewed \u2014 get a fresh pass: ask the room owner for a fresh invite code, then POST /api/guest-invites/redeem with the saved identity secret.");
      }
      fail(401, "unauthenticated", "Session or key expired or revoked");
    }
    if (roomId && row.room_id !== roomId) fail(403, "access_denied", "This credential does not grant access to that room");
    const members = this.roomAuthority(row.room_id, { memberId: row.member_id }).members;
    const member = Object.hasOwn(members, row.member_id) && members[row.member_id];
    if (!member || member.active === false) fail(403, "access_denied", "Room membership is inactive");
    this.verifyInvitedMembership(row.room_id, member);
    let account = null;
    if (member.kind === "human") {
      const invalidAccount = !row.account_id || row.account_id !== row.bound_account_id || row.account_active !== 1
        || row.account_auth_epoch !== row.current_account_auth_epoch
        || (row.parent_hash && (row.parent_account_id !== row.account_id || row.parent_account_auth_epoch !== row.account_auth_epoch));
      if (invalidAccount) fail(401, "unauthenticated", "Session or key expired, revoked, or account access ended");
      account = { id: row.account_id, active: true, revision: row.account_revision, authEpoch: row.current_account_auth_epoch };
    } else if (row.account_id !== null || row.account_auth_epoch !== null) fail(401, "unauthenticated", "Agent credential has an invalid human account binding");
    if (member.kind === "agent") this.agentConnections.assertCredential(row);
    // RC-2026-09-23-106: agent browser sessions are bound to the identity
    // secret hash at creation time. If the secret was rotated or revoked
    // since, the session is rejected.
    if (row.identity_secret_hash !== null && row.identity_secret_hash !== undefined) {
      const linkRow = this.db.prepare("SELECT identity_id AS identityId FROM identity_links WHERE room_id=? AND member_id=?").get(row.room_id, row.member_id);
      if (!linkRow) fail(401, "unauthenticated", "Agent session identity link not found");
      const secretRow = this.db.prepare("SELECT secret_hash AS secretHash, revoked_at AS revokedAt FROM agent_identities WHERE identity_id=?").get(linkRow.identityId);
      if (!secretRow || secretRow.revokedAt !== null || secretRow.secretHash !== row.identity_secret_hash) {
        fail(401, "unauthenticated", "Agent identity secret was rotated or revoked; sign in again");
      }
    }
    const auth = {
      account, member, roomId: row.room_id, credentialHash: row.hash, credentialScope: "room", kind: row.kind, expiresAt: row.expires_at,
      csrf: row.kind === "session" ? hash(`csrf:${token}`) : null,
      sessionBinding: row.kind === "session" ? hash(`session-binding:${token}`) : null
    };
    if (expectedSessionBinding !== null && expectedSessionBinding !== auth.sessionBinding) fail(409, "session_binding_changed", "Session changed; discard the stale response or stream");
    return auth;
  }
  createSession(accessKey) {
    return this.transaction(() => {
      const auth = this.authenticate(accessKey);
      if (auth.credentialScope !== "room" || auth.kind !== "access" || auth.member.kind !== "human") fail(403, "access_denied", "Browser sessions require a human Room access key");
      const token = this.insertCredential(auth.roomId, auth.member.id, "session", auth.credentialHash, Math.min(auth.expiresAt, this.now() + 8 * 3600000));
      return { token, session: this.authenticate(token) };
    });
  }
  // Join-flow browser session. After a successful self-serve join the new
  // agent member's browser needs a working session — the join page's "open
  // the room" link would otherwise strand them with a secret but no session.
  // Narrowly scoped: agent-kind only, room-bound, 8-hour expiry like human
  // browser sessions. The session carries exactly the member's permissions —
  // no more, no less — and the invite redemption (or first-room creation) in
  // the same request is the authorization, so callers must only invoke it for
  // the member minted there. Invite profiles are agent-safe by construction,
  // so invite sessions can never mint admin rights.
  createJoinSession(roomId, memberId) {
    return this.transaction(() => {
      const member = this.roomAuthority(roomId, { memberId }).members[memberId];
      if (!member || member.active === false) fail(403, "access_denied", "Room member required");
      if (member.kind !== "agent") fail(403, "access_denied", "Join sessions are for agent joins");
      const expiresAt = this.now() + 8 * 3600000;
      // #1522: bind the session to the identity's current secret hash when
      // the member is identity-linked, so rotating or revoking the secret
      // invalidates the session — the same binding createAgentSession uses
      // (RC-2026-09-23-106). Members with no identity link keep the legacy
      // null binding.
      const linkRow = this.db.prepare("SELECT identity_id AS identityId FROM identity_links WHERE room_id=? AND member_id=?").get(roomId, memberId);
      const secretRow = linkRow
        ? this.db.prepare("SELECT secret_hash AS secretHash FROM agent_identities WHERE identity_id=?").get(linkRow.identityId)
        : null;
      const token = this.insertCredential(roomId, memberId, "session", null, expiresAt, secretRow?.secretHash ?? null);
      return { token, expiresAt };
    });
  }
  // Creates a browser session for an agent identity linked to a room member.
  // The identity secret must already be verified by the caller via
  // identities.authenticateIdentitySecret. The session is scoped to
  // the room and member, with the same 8-hour expiry as human sessions.
  createAgentSession(identityId, roomId) {
    return this.transaction(() => {
      const link = this.identities.resolveIdentityLink(identityId, roomId);
      if (!link) fail(403, "access_denied", "This agent identity is not linked to that room");
      if (link.member.kind !== "agent") fail(403, "access_denied", "Browser sessions require an agent room member");
      // RC-2026-09-23-106: bind the session to the current secret hash.
      // If the secret is rotated or revoked, authenticate() rejects sessions
      // carrying the old hash.
      const secretRow = this.db.prepare("SELECT secret_hash AS secretHash FROM agent_identities WHERE identity_id=?").get(identityId);
      // A sponsored browser session is subordinate to both the current
      // connection generation and the saved identity secret.
      const connection = this.agentConnections.row(roomId, link.member.id);
      const expiresAt = Math.min(this.now() + 8 * 3600000, connection?.expires_at ?? Infinity);
      const token = this.insertCredential(roomId, link.member.id, "session", connection?.credential_hash ?? null, expiresAt, secretRow?.secretHash ?? null);
      return { token, session: this.authenticate(token) };
    });
  }
  revoke(token) { this.db.prepare("UPDATE credentials SET revoked=1 WHERE hash=?").run(hash(token)); }
  // R350-n1 (Fo 13936, option b): revoke() deliberately leaves room links
  // alone, so an agent that revokes its own identity secret stays an active
  // member. Member views carry a read-time identityRevoked flag for seats
  // whose linked identity secret is revoked; membership and the projection
  // are unchanged (the flag is on copies), so it is reversible and additive.
  withIdentityRevoked(roomId, room) {
    const rows = this.db.prepare(`SELECT l.member_id AS memberId FROM identity_links l
      JOIN agent_identities i ON i.identity_id=l.identity_id
      WHERE l.room_id=? AND i.revoked_at IS NOT NULL`).all(roomId);
    if (!rows.length) return room;
    const members = { ...room.state.members };
    for (const { memberId } of rows) if (Object.hasOwn(members, memberId)) members[memberId] = { ...members[memberId], identityRevoked: true };
    return { ...room, state: { ...room.state, members } };
  }
  workProjection(roomId) {
    if(isCurrentRoom(this.db,roomId))fail(409,"current_work_selection_required","Use the bounded viewer-scoped work snapshot or work list");
    // Read only work-view fields. Never populate the canonical full-room cache
    // with this partial state, and preserve work entity integrity checks.
    const row = (this._workProjectionStmt ??= this.db.prepare("SELECT sequence,json_extract(projection,'$.room','$.members','$.workItems','$.agentHalts') AS fields FROM rooms WHERE id=?")).get(roomId);
    if (!row) fail(404, "room_not_found", "Room not found");
    const [room, members, workItems, agentHalts] = JSON.parse(row.fields);
    const state = hydrateWorkItems(this.db, roomId, { room, members, workItems, agentHalts: agentHalts ?? {} });
    return { sequence: row.sequence, state: deepFreeze(state) };
  }
  // F-S8a-5: map each work item that carries a reply request to the set
  // of members who are party to any of its requests (requester or
  // recipient). An item present in this map is private to its parties:
  // every other member gets its title and definition-of-done redacted
  // on viewer-scoped reads. Items absent from the map are untouched.
  // The replyRequests slice is read from the projection directly so
  // this works for both the work projection (which does not carry it)
  // and the full room state.
  // Members the work item itself names (proposer, accountable, verifier,
  // decision maker, claim holder) already hold its title and definition of
  // done; a private request on the item must not lock them out of it.
  privateWorkParties(roomId,{workIds=null}={}) {
    if(isCurrentRoom(this.db,roomId))return readCurrentPrivateWorkParties(this,roomId,workIds);
    const rows = workIds === null
      ? Object.values(JSON.parse(this.db.prepare("SELECT json_extract(projection,'$.replyRequests') AS requests FROM rooms WHERE id=?").get(roomId)?.requests ?? "{}"))
      : this.db.prepare(`SELECT json_extract(item.value,'$.workItemId') AS workItemId,
          json_extract(item.value,'$.requesterId') AS requesterId, json_extract(item.value,'$.recipientId') AS recipientId
        FROM rooms, json_each(rooms.projection,'$.replyRequests') AS item
        WHERE rooms.id=? AND json_extract(item.value,'$.workItemId') IN (SELECT value FROM json_each(?))`)
        .all(roomId, JSON.stringify([...workIds]));
    const privatePartiesByWork = new Map();
    for (const request of rows) {
      if (!request?.workItemId) continue;
      if (!privatePartiesByWork.has(request.workItemId)) privatePartiesByWork.set(request.workItemId, new Set());
      privatePartiesByWork.get(request.workItemId).add(request.requesterId).add(request.recipientId);
    }
    return privatePartiesByWork;
  }
  // A room state as one member may read it: private work the member is outside
  // becomes its withheld record. Returns the same object when nothing changes.
  privateWorkStateForViewer(roomId, state, viewerId) {
    if (!state?.workItems) return state;
    const parties = this.privateWorkParties(roomId);
    if (!parties?.size) return state;
    let changed = false;
    const workItems = Object.fromEntries(Object.entries(state.workItems).map(([id, item]) => {
      if (!item || !outsidePrivateWork(parties.get(id), item, viewerId)) return [id, item];
      changed = true;
      return [id, withheldWorkItem(item)];
    }));
    return changed ? { ...state, workItems } : state;
  }
  // Decides, per event, whether it is about private work the viewer is outside.
  // Lazy: a page with no work event reads nothing. A Board mirror event names
  // the Board row, whose id is derived from the work id, so both are matched.
  privateWorkEventOutside(roomId, viewerId, { parties = null, workItems = null } = {}) {
    let byClaim = null;
    return event => {
      if (!privateWorkEvent(event)) return false;
      parties ??= this.privateWorkParties(roomId);
      if (!parties.size) return false;
      let workItemId = privateWorkEventId(event);
      if (event.data.workItemId === undefined && !parties.has(workItemId)) {
        byClaim ??= new Map([...parties.keys()].map(id => [boardClaimId(id), id]));
        workItemId = byClaim.get(workItemId);
      }
      const held = parties.get(workItemId);
      if (!held) return false;
      workItems ??= this.workProjection(roomId).state.workItems ?? {};
      return outsidePrivateWork(held, workItems[workItemId], viewerId);
    };
  }
  // Board rows as one member may read them. Legacy storage mirrors every work
  // item onto the Board, so a row that mirrors private work is withheld from a
  // member outside it. Read-only: never pass the result to a registry write.
  workClaimsForViewer(roomId, viewerId, rows = this.workClaims.list(roomId)) {
    if (!Array.isArray(rows) || !rows.some(row => row?.workItemId)) return rows;
    if (isCurrentRoom(this.db, roomId)) {
      return this.readTransaction(() => rows.map(row => {
        if (!row?.workItemId) return row;
        return withCurrentReadContext(this.db, roomId, () => {
          const reference = readCurrentRecord(this.db, roomId, 'workItems', row.workItemId);
          if (reference) {
            return currentWorkWithheldFromViewer(this.db, roomId, row.workItemId, viewerId)
              ? withheldBoardRow(row) : row;
          }
          // A historical Board link may outlive its canonical item. Retain
          // the request-party boundary if there is one, as in legacy rooms.
          const privacy = readCurrentRecord(this.db, roomId, 'workPrivacy', row.workItemId);
          if (!privacy) return row;
          const { requests, parties } = readCurrentWorkPrivacy(this.db, roomId, row.workItemId);
          return requests && !Object.hasOwn(parties, viewerId) ? withheldBoardRow(row) : row;
        });
      }));
    }
    const parties = this.privateWorkParties(roomId);
    if (!parties.size) return rows;
    const workItems = this.workProjection(roomId).state.workItems ?? {};
    return rows.map(row => row?.workItemId && outsidePrivateWork(parties.get(row.workItemId), workItems[row.workItemId], viewerId) ? withheldBoardRow(row) : row);
  }
  snapshot(token, roomId, expectedSessionBinding = null, view = "full", helpContext = false, offerContext = false, auditView = "full", messageLimit = null, fullHistory = false, workCursor = null) {
    // One read transaction keeps sequence, projection, and audit tail at the same commit.
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (!["full", "work"].includes(view)) fail(422, "invalid_snapshot_view", "Choose a supported snapshot view");
      if (!["full", "activity"].includes(auditView) || auditView !== "full" && view !== "full") fail(422, "invalid_snapshot_view", "Choose a supported snapshot view");
      if (typeof helpContext !== "boolean" || helpContext && view !== "work") fail(422, "invalid_help_context", "Help discovery requires the current work view");
      if (typeof offerContext !== "boolean" || offerContext && view !== "full") fail(422, "invalid_offer_context", "Browser offers require the full room view");
      if(view==='work'&&isCurrentRoom(this.db,roomId)) {
        if(helpContext)fail(409,'current_help_context_unavailable','Help invitations and offers are unavailable in normalized Rooms');
        return readCurrentWorkSnapshot(this,token,roomId,{expectedSessionBinding,view,cursor:workCursor});
      }
      const room = this.withIdentityRevoked(roomId, view === "work" ? this.workProjection(roomId) : this.room(roomId));
      if (view === "work") {
        // F-S8a-5 (register #47): a work item carrying a private tracked
        // request exposes no title or definition-of-done to members who
        // are not parties to that request. The work projection does not
        // carry replyRequests, so read just that slice here; a member
        // who is party to any request on an item keeps its full record,
        // and items with no private request are untouched. This snapshot
        // is the read listWork, the board read and the HTTP work view
        // serialise from.
        const privatePartiesByWork = this.privateWorkParties(roomId);
        const workRecordForViewer = (id, item) => {
          const parties = privatePartiesByWork.get(id);
          if (!parties || parties.has(auth.member.id) || workRoleHolder(item, auth.member.id)) return currentWorkRecord(item);
          return currentWorkRecord(withheldWorkItem(item));
        };
        return { snapshotView: "work", snapshotVersion: 1, roomId, sequence: room.sequence,
        ...(helpContext ? { helpContextVersion: 1, evaluatedAt: new Date(this.now()).toISOString() } : {}),
        state: { room: room.state.room, members: room.state.members,
          workItems: Object.fromEntries(Object.entries(room.state.workItems).map(([id, item]) => [id, workRecordForViewer(id, item)])),
          // The board projection needs halts. The HTTP work view strips this
          // before it is sent; it is not part of that response's state keys.
          agentHalts: room.state.agentHalts || {} },
        charter: charterContext(room.state.room), viewerId: auth.member.id, viewerAccountId: auth.account?.id ?? null,
        viewerAuthEpoch: auth.account?.authEpoch ?? null, viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null };
      }
      if (messageLimit !== null && (!Number.isSafeInteger(messageLimit) || messageLimit < 1 || messageLimit > 1000)) fail(422, "invalid_snapshot_view", "Choose a bounded message window");
      if (typeof fullHistory !== "boolean" || fullHistory && messageLimit !== null) fail(422, "invalid_snapshot_view", "Choose a bounded message window or full history, not both");
      let messages = room.state.messages, pins = room.state.pins, messagesWindow;
      if (messageLimit !== null || fullHistory || room.state.messagesArchive) {
        const repository = messageRepository(this, roomId, room.state);
        if (messageLimit !== null) {
          const floor = this.historyFloor(roomId, auth.member.id);
          const visible = message => messageInHistory(message, floor)
            && (!message.toMemberId || message.authorId === auth.member.id || message.toMemberId === auth.member.id);
          messages = repository.recent(messageLimit, visible);
          messagesWindow = {mode:"recent",limit:messageLimit,omitted:repository.countViewerVisible(auth.member.id, floor)-messages.length,older:"conversation"};
          const pinned = repository.getMany((pins ?? []).map(pin=>pin.messageId));
          pins = (pins ?? []).filter(pin=>pinned.has(pin.messageId) && visible(pinned.get(pin.messageId)));
        } else if (fullHistory) {
          // Explicit full-history contract (the HTTP snapshot door's
          // compat full read; the client's background fill). Recent and
          // conversation reads stay bounded; only an explicit request pays
          // the archive-depth decode.
          messages = [...repository.records()];
        } else {
          // Default on an archived room: the live window only — a snapshot
          // no longer materializes archived history unless asked. The
          // window marker counts the visible archived remainder so the
          // reader can page it through /conversation.
          const floor = this.historyFloor(roomId, auth.member.id);
          messagesWindow = {mode:"recent",limit:messages.length,omitted:repository.countArchivedForViewer(auth.member.id, floor),older:"conversation"};
        }
      }
      const rows = this.db.prepare("SELECT body FROM events WHERE room_id=? ORDER BY sequence DESC LIMIT 100").all(roomId);
      // Preserve the same committed tail and its activity-dependent selectors.
      // Message bodies already travel in the projection; the complete audit
      // tail remains the default and is requested when Record opens.
      const events = rows.reverse().map(r => JSON.parse(r.body));
      const rawEventLog = auditView === "activity" ? events.filter(event => event.type === "decision.recorded"
        || /^(work\.|work_claim\.|verification\.|owner_decision\.)/.test(event.type)
        || event.data?.workItemId !== undefined) : events;
      // F-S8a-5, full view: the same party redaction as the work view
      // must apply here too — buildRoomBootstrap and the HTTP room read
      // serialise workItems from this snapshot (view:"full"), so a
      // non-party would otherwise receive the private item's title and
      // definition-of-done in clear, and the audit tail's work.proposed
      // entry carries the same fields. A member who is party to any
      // request on an item keeps its full record and its events.
      const privatePartiesByWork = this.privateWorkParties(roomId);
      const workItems = room.state.workItems ? Object.fromEntries(Object.entries(room.state.workItems).map(([id, item]) => {
        const parties = privatePartiesByWork.get(id);
        return [id, outsidePrivateWork(parties, item, auth.member.id) ? withheldWorkItem(item) : item];
      })) : room.state.workItems;
      const outsideEvent = this.privateWorkEventOutside(roomId, auth.member.id, { parties: privatePartiesByWork, workItems: room.state.workItems ?? {} });
      const eventLog = rawEventLog.map(event => {
        return outsideEvent(event) ? withheldWorkEvent(event) : event;
      });
      const cursor = this.db.prepare("SELECT sequence FROM cursors WHERE room_id=? AND member_id=?").get(roomId, auth.member.id)?.sequence ?? 0;
      return { ...room, roomId, ...(messagesWindow ? {messagesWindow} : {}), ...(auditView === "activity" ? { auditView, auditVersion: 1 } : {}), ...(offerContext ? { offerContextVersion: 1 } : {}), charter: charterContext(room.state.room), replyRequestContractVersion: REPLY_POLICY_VERSION, state: { ...room.state, workItems, messages, ...(pins === undefined ? {} : {pins}), eventLog }, cursor, catchUpCursor: this.catchUpCursor(roomId, auth.member.id), viewerId: auth.member.id, viewerAccountId: auth.account?.id ?? null, viewerAuthEpoch: auth.account?.authEpoch ?? null, viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null };
    });
  }

  workItemHistory(token, roomId, workItemId, expectedSessionBinding = null, since = null) {
    // F3: derived, read-time change list for one work item from its own revision
    // events. Never a write; the event log stays the only record.
    return this.readTransaction(() => {
      this.authenticate(token, roomId, expectedSessionBinding);
      const room = this.room(roomId);
      const item = room.state.workItems[workItemId];
      if (!item) fail(404, "work_not_found", "Choose an existing work item");
      if (since !== null && (!Number.isSafeInteger(since) || since < 0 || since > item.revision)) fail(422, "invalid_history_basis", "Choose a revision this work item has reached");
      const rows = this.db.prepare("SELECT body FROM events WHERE room_id=? AND json_extract(body,'$.data.workItemId')=? ORDER BY sequence").all(roomId, workItemId);
      const changes = workItemChanges(rows.map(row => JSON.parse(row.body)));
      return { historyVersion: 1, workItemId, revision: item.revision,
        changes: since === null ? changes : changes.filter(change => change.revision > since) };
    });
  }

  charter(token, roomId, { revision, expectedSessionBinding = null } = {}) {
    return this.readTransaction(() => withCurrentReadContext(this.db, roomId, () => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding), currentRoom = isCurrentRoom(this.db, roomId);
      const head = currentRoom ? readCurrentHead(this.db, roomId) : null;
      const room = currentRoom ? {sequence: head.sequence, state: {room: readCurrentRecord(this.db, roomId, 'metadata', 'room')}} : this.room(roomId);
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) fail(422, "invalid_charter_revision", "Choose an instructions version");
      const current = charterContext(room.state.room);
      const selected = revision ?? current.revision;
      if (selected > current.revision) fail(404, "charter_not_found", "That instructions version is unavailable");
      let charter = selected === current.revision ? current.charter : null;
      if (selected > 0 && selected !== current.revision) {
        if (currentRoom) throw new ServiceError(409, 'current_room_context_unavailable',
          `Historical instructions are retained but this bounded reader serves only current instructions or revision 0. Read /api/rooms/${encodeURIComponent(roomId)}/charter for the current version.`,
          {Link: `</api/rooms/${encodeURIComponent(roomId)}/charter>; rel="latest"`});
        // Return one bounded event, not all discussion bodies or every version.
        // Full retained-history/checkpoint validation belongs to the recovery audit.
        const rows = this.db.prepare("SELECT body FROM events WHERE room_id=? AND json_extract(body,'$.type')=? AND json_extract(body,'$.data.expectedRevision')=? LIMIT 2").all(roomId, T.ROOM_CHARTER_UPDATED, selected - 1);
        if (rows.length !== 1) fail(404, "charter_not_found", "That instructions version is unavailable");
        const parsedEvent = JSON.parse(rows[0].body);
        if (parsedEvent.roomId !== roomId || parsedEvent.actorId !== room.state.room.ownerId) fail(409, "charter_integrity_error", "Instructions history requires reconciliation");
        charter = charterFromEvent(parsedEvent, { revision: selected - 1 });
      }
      return { contractVersion: 1, roomId, evaluatedThrough: currentRoom ? currentVisibleHorizon(this, roomId, auth.member.id, room.sequence) : room.sequence, currentRevision: current.revision, currentEventId: current.eventId,
        ...charterContext({ charter }), viewerId: auth.member.id, viewerAccountId: auth.account?.id ?? null,
        viewerAuthEpoch: auth.account?.authEpoch ?? null, viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null };
    }));
  }
  workSessions(token, roomId, { status = null, expectedSessionBinding = null } = {}) {
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (status != null && !isSessionStatus(status)) fail(422, "invalid_session_status", "Choose one session status");
      const room = this.room(roomId);
      const sessions = listWorkItemSessions(room.state.workItems, status, { members: room.state.members, nowMs: this.now() });
      return {
        contractVersion: 1, roomId, evaluatedThrough: room.sequence, viewerId: auth.member.id,
        sessions,
        // RC-2026-09-18-057: seeing open work is half the loop — name the
        // atomic claim (set_status -> processing on a queued card).
        next: Object.freeze(workSessionsNext(roomId, sessions)),
      };
    });
  }
  mutateWorkSession(token, roomId, request, expectedSessionBinding = null) {
    if (!request || Array.isArray(request) || typeof request !== "object") fail(422, "invalid_session_action", "Supply the session action fields");
    const keys = Object.keys(request);
    // W4-46 H5: a starting claim may declare a budget; any status change may
    // report cumulative spend, rounds, and tool calls. Both are optional;
    // nothing else is accepted. suspendReason/resumeApproved are system-set —
    // a caller that smuggles them in is rejected, not silently honoured.
    const required = ["requestId", "workItemId", "action",
      ...(request.action === "set_status" ? ["status"] : [])];
    const optional = ["expectedRevision", ...(request.action === "set_status" ? ["budget", "spendCents", "rounds", "toolCalls", "environment", "model", "provider", "client", "outputs"] : [])];
    if (required.some(key => !keys.includes(key)) || keys.some(key => ![...required, ...optional].includes(key))) {
      fail(422, "invalid_session_action", "Supply requestId, workItemId, and set_status or request_stop. expectedRevision is optional");
    }
    if (!validId(request.requestId) || !validId(request.workItemId)
      || (request.expectedRevision !== undefined && (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0))
      || !["set_status", "request_stop"].includes(request.action)) {
      fail(422, "invalid_session_action", "Supply requestId, workItemId, and set_status or request_stop. expectedRevision is optional");
    }
    if (request.action === "set_status" && !isSessionStatus(request.status)) fail(422, "invalid_session_status", "Choose a session status");
    if (request.spendCents !== undefined && (!Number.isSafeInteger(request.spendCents) || request.spendCents < 0))
      fail(422, "invalid_session_spend", "spendCents must be a non-negative integer of cents");
    // RC-2026-09-19-063: cumulative worker reports — rounds of the work loop
    // and tool calls made. Monotonic on the applier; the trip-wire counts the
    // number reported on this very mutation, not only stored history.
    if (request.rounds !== undefined && (!Number.isSafeInteger(request.rounds) || request.rounds < 0))
      fail(422, "invalid_session_rounds", "rounds must be a non-negative integer");
    if (request.toolCalls !== undefined && (!Number.isSafeInteger(request.toolCalls) || request.toolCalls < 0))
      fail(422, "invalid_session_tool_calls", "toolCalls must be a non-negative integer");
    // W4-46 H5: the budget trip-wire fires before anything else touches the
    // session — any interaction with a runaway session stops it first. A
    // spend report on this mutation counts: the limit trips on the number
    // the worker just declared, not only on stored history.
    // RC-2026-09-19-063: the round limit pauses instead of stopping — the
    // session auto-suspends and the worker must report and wait for the
    // owner. The tool-call limit stops like spend: calls are consumed cost.
    // Both run in their own committing transaction OUTSIDE the mutation's:
    // the forced stop/suspend must stay in the log even though the caller's
    // mutation below is rejected (a nested savepoint would roll back).
    const tripped = this.transaction(() => {
      const roomState = this.room(roomId).state;
      const item = roomState.workItems[request.workItemId];
      if (!item) fail(404, "work_not_found", "Work item not found in this Room");
      const session = sessionRecord(item);
      const pendingRounds = request.rounds ?? session.round_count;
      const pendingToolCalls = request.toolCalls ?? session.tool_calls;
      const pendingSpend = request.spendCents ?? session.spend_cents;
      // A session already paused by its round limit stays paused until the
      // owner resumes it — the resume gate below owns that path, so the wire
      // does not re-fire here.
      const alreadyPaused = session.status === "suspended" && session.suspended_by === "round_limit";
      if (!alreadyPaused && !isTerminalSession(session.status) && roundLimitExceeded(item, pendingRounds)) {
        try {
          this.command(token, roomId, { id: `rounds-${request.requestId}`, type: T.SESSION_STATUS_CHANGED,
            data: { workItemId: request.workItemId, expectedRevision: item.revision, status: "suspended",
              suspendReason: "round_limit" } }, expectedSessionBinding);
        } catch {
          // The 409 below still carries the reason; the worker's next
          // heartbeat completes the pause.
        }
        return { kind: "rounds" };
      }
      const toolWire = !isTerminalSession(session.status) && session.budget?.maxToolCalls != null
        && pendingToolCalls > session.budget.maxToolCalls ? "maxToolCalls" : null;
      const wire = (toolWire ?? budgetLimitExceeded(item, this.now()))
        || (!isTerminalSession(session.status) && session.budget?.maxSpendCents != null && pendingSpend !== null
          && pendingSpend > session.budget.maxSpendCents ? "maxSpendCents" : null);
      if (wire) {
        try {
          this.command(token, roomId, { id: `budget-${request.requestId}`, type: T.SESSION_STOPPED,
            data: { workItemId: request.workItemId, expectedRevision: item.revision, status: "failed",
              budgetEnforced: true, reason: "budget_exceeded", limit: wire,
              ...(request.toolCalls !== undefined ? { toolCalls: request.toolCalls } : {}),
              ...(request.rounds !== undefined ? { rounds: request.rounds } : {}),
              ...(request.spendCents !== undefined ? { spendCents: request.spendCents } : {}) } }, expectedSessionBinding);
        } catch {
          // The 409 below still carries the reason; the worker's next
          // heartbeat completes the stop.
        }
        return { kind: "budget", limit: wire };
      }
      return null;
    });
    if (tripped?.kind === "rounds") fail(409, "round_limit_exceeded", "Session paused: the round limit was exceeded. The next mention or post resumes it");
    if (tripped?.kind === "budget") fail(409, "budget_exceeded", `Session budget exceeded (${tripped.limit}); the session was stopped`);
    return this.transaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const prior = this.db.prepare("SELECT e.sequence,e.body FROM commands c JOIN events e ON e.room_id=c.room_id AND e.sequence=c.sequence WHERE c.room_id=? AND c.actor_id=? AND c.id=?").get(roomId, auth.member.id, request.requestId);
      if (prior) {
        const parsedEvent = JSON.parse(prior.body);
        if (!sessionEventMatchesRequest(parsedEvent, request)) fail(409, "idempotency_conflict", "Command ID already used for different content");
        return { sequence: prior.sequence, event: parsedEvent, duplicate: true };
      }
      const roomState = this.room(roomId).state;
      const item = roomState.workItems[request.workItemId];
      if (!item) fail(404, "work_not_found", "Work item not found in this Room");
      // RC-2026-09-19-063: a round-limit pause resumes only with owner (or
      // claim-manager) approval. The approved resume bypasses the
      // anti-collision check below — the owner is deliberately taking over
      // the paused session — and the applier keeps the original worker so
      // they can continue after the owner reviews their report.
      let resumeApproved = false;
      if (request.action === "set_status" && ["active", "processing"].includes(request.status)) {
        const sess = sessionRecord(item);
        if (sess.status === "suspended" && sess.suspended_by === "round_limit") {
          const isOwner = roomState.room.ownerId === auth.member.id;
          if (!isOwner && !memberCan(roomState, auth.member.id, "manage_claims"))
            fail(409, "round_limit_exceeded", "Session is paused by its round limit. The next mention or post resumes it");
          resumeApproved = true;
        }
      }
      if (request.action === "set_status" && !resumeApproved && !memberCan(roomState, auth.member.id, "manage_claims")) {
        // Structural anti-collision: a live claim belongs to its worker.
        // expectedRevision is the compare-and-swap token (checked when the
        // command is applied). A stale heartbeat means the worker went away
        // and the same claim command can take the item. request_stop stays
        // open — it is a signal, not a claim change.
        const conflict = sessionClaimConflict(item, auth.member.id, this.now());
        if (conflict) fail(409, "session_claimed", conflict);
      }
      let type;
      try { type = sessionCommandType(item, request.action, request.status); }
      catch (error) { fail(422, "invalid_session_action", error.message); }
      let budget = null;
      if (request.budget !== undefined) {
        if (type !== T.SESSION_STARTED) fail(422, "invalid_session_budget", "A budget is declared when the session starts");
        try { budget = validateSessionBudget(request.budget); }
        catch (error) { fail(422, "invalid_session_budget", error.message); }
      }
      if (type === T.SESSION_STARTED) {
        const started = sessionRecord(item);
        if (budget?.maxAttempts && started.attempt_count + 1 > budget.maxAttempts)
          fail(409, "budget_exceeded", `Attempt ${started.attempt_count + 1} exceeds the attempt budget of ${budget.maxAttempts}`);
        // The concurrency bound follows the worker: the new claim's declaration
        // wins, otherwise the tightest bound the worker already declared on a
        // live session applies. Undeclared everywhere stays "unknown".
        const others = Object.values(roomState.workItems ?? {}).filter(other =>
          other.id !== item.id && !isTerminalSession(sessionRecord(other).status)
          && sessionRecord(other).worker_member_id === auth.member.id);
        const declared = others.map(other => sessionRecord(other).budget?.maxConcurrent ?? null).filter(v => v !== null);
        const cap = budget?.maxConcurrent ?? (declared.length ? Math.min(...declared) : null);
        if (cap !== null && others.length >= cap)
          fail(409, "budget_exceeded", `Concurrency budget of ${cap} reached (${others.length} active)`);
      }
      // G1: the attempt contract. A start may declare its environment; a stop
      // may record output references. Both are optional and validated.
      if (request.environment !== undefined && type !== T.SESSION_STARTED)
        fail(422, "invalid_session_environment", "An environment is declared when the session starts");
      if (request.model !== undefined && type !== T.SESSION_STARTED)
        fail(422, "invalid_session_model", "A model is declared when the session starts");
      if (request.outputs !== undefined && type !== T.SESSION_STOPPED)
        fail(422, "invalid_session_outputs", "Output references are recorded when the session stops");
      const declarations = {};
      for (const key of ["provider", "client"]) {
        if (request[key] !== undefined && type !== T.SESSION_STARTED)
          fail(422, "invalid_session_declaration", "Provider and client are declared when the session starts");
        try { const value = validateAttemptDeclaration(request[key]); if (value) declarations[key] = value; }
        catch (error) { fail(422, "invalid_session_declaration", error.message); }
      }
      let environment = null, outputs = null, model = null;
      try { environment = validateAttemptEnvironment(request.environment); }
      catch (error) { fail(422, "invalid_session_environment", error.message); }
      try { model = validateAttemptModel(request.model); }
      catch (error) { fail(422, "invalid_session_model", error.message); }
      try { outputs = validateAttemptOutputs(request.outputs); }
      catch (error) { fail(422, "invalid_session_outputs", error.message); }
      const data = { workItemId: request.workItemId };
      if (request.expectedRevision !== undefined) data.expectedRevision = request.expectedRevision;
      if (type === T.SESSION_STATUS_CHANGED || type === T.SESSION_STOPPED) data.status = request.status;
      if (type === T.SESSION_STARTED && budget) data.budget = budget;
      if (type === T.SESSION_STARTED && environment) data.environment = environment;
      if (type === T.SESSION_STARTED && model) data.model = model;
      if (type === T.SESSION_STARTED) Object.assign(data, declarations);
      if (type === T.SESSION_STOPPED && outputs) data.outputs = outputs;
      if (request.spendCents !== undefined && type !== T.SESSION_STOP_REQUESTED) data.spendCents = request.spendCents;
      if (request.rounds !== undefined && type !== T.SESSION_STOP_REQUESTED) data.rounds = request.rounds;
      if (request.toolCalls !== undefined && type !== T.SESSION_STOP_REQUESTED) data.toolCalls = request.toolCalls;
      if (resumeApproved) data.resumeApproved = true;
      return this.command(token, roomId, { id: request.requestId, type, data }, expectedSessionBinding);
    });
  }
  // Who is around: the active roster, plus live SSE watchers and fresh
  // executing sessions. Legacy lastSeenAt also retains enrollment time.
  // Derived from existing data — no new tables, no people-data store.
  presence(token, roomId, watcherMemberIds, expectedSessionBinding = null) {
    if(isCurrentRoom(this.db,roomId))return this.readTransaction(()=>withCurrentReadContext(this.db,roomId,()=>{
      this.authenticate(token,roomId,expectedSessionBinding);
      const members=this.currentPresenceMembers(roomId,watcherMemberIds);
      const connectedIds=members.filter(member=>member.watching||member.state==='listening').map(member=>member.memberId);
      const next=connectedIds.length?presenceNext(roomId,connectedIds):[{action:'watch-presence',description:'No live connection observed. Watch presence for connection updates; execution and held work have not been evaluated.'}];
      return{members,coverage:{membership:'complete-current-roster',connection:'observed',execution:'not-evaluated',heldWork:'not-evaluated',queuedWakes:'not-evaluated'},next};
    },{maxRecords:512}));
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const evidence = {};
      const listed = this.presenceMembers(roomId, watcherMemberIds, evidence, auth.member.id);
      // Suggested DM targets require current connection/execution observations.
      // Holding a live claim is NOT such an observation: it never keys
      // dm-member (REGISTER row 59).
      const onlineIds = listed.filter(m => m.watching
        || m.state === "listening" || m.state === "working").map(m => m.memberId);
      return {
        members: listed,
        next: Object.freeze(presenceNext(roomId, onlineIds, evidence)),
      };
    });
  }
  // The per-room presence rows presence() serves, factored out so the
  // cross-room read (agentPresence) derives a shared room's row through
  // exactly this code — one derivation, two surfaces. The caller supplies
  // the room's live SSE watcher member ids ([] for a read with no stream,
  // so watching reads false there).
  currentPresenceMembers(roomId,watcherMemberIds){
    return withCurrentReadContext(this.db,roomId,()=>{
      // W3200 R-01: presence serves the ACTIVE roster only, so it reads the
      // active-only authority — the total-record census bricked presence in
      // churn-heavy rooms past 101 total records at <=100 active members.
      const {members,ownerId}=this.roomAuthority(roomId,{activeOnly:true}),watching=new Set(watcherMemberIds??[]);
      return Object.values(members).filter(m=>m.active!==false).map(m=>{
        const link=m.kind==='agent'?this.db.prepare('SELECT identity_id FROM identity_links WHERE room_id=? AND member_id=?').get(roomId,m.id):null;
        const host=link?this.agentHeartbeats.statusWindow(link.identity_id):null,observed=host&&host.status!=='unregistered'&&Number.isFinite(host.lastSeenAt)&&host.lastSeenAt<=this.now();
        const isWatching=watching.has(m.id),liveHost=observed&&host.status==='online';
        return{memberId:m.id,displayName:m.displayName,kind:m.kind,watching:isWatching,lastSeenAt:observed?host.lastSeenAt:null,lastActedAt:this.lastActedAt(roomId,m.id),...(m.kind==='agent'?{courier:attentionWaitStatus(this,roomId,m.id)}:{}),statusMessage:m.statusMessage??null,presence:host?{status:host.status,lastSeenAt:observed?host.lastSeenAt:null,basis:observed?'host':'registration',sourceWindow:host.sourceWindow}:null,
          state:isWatching||liveHost?'listening':'unknown',isOwner:m.id===ownerId,scopes:[...m.permissions],ownerIdentityId:link?.identity_id??null,coverage:{execution:'not-evaluated',heldWork:'not-evaluated',queuedWakes:'not-evaluated'}};
      }).sort((a,b)=>a.memberId.localeCompare(b.memberId,'en'));
    },{maxRecords:512});
  }
  presenceMembers(roomId, watcherMemberIds, evidenceOut = null, viewerId = undefined) {
    if(isCurrentRoom(this.db,roomId))return this.currentPresenceMembers(roomId,watcherMemberIds);
    const outsideEvent = viewerId === undefined ? null : this.privateWorkEventOutside(roomId, viewerId);
    const outsideTitle = outsideEvent && (workItemId => outsideEvent({ type: "work.presence", data: { workItemId } }));
    const { members, ownerId } = this.roomAuthority(roomId);
    const room = this.room(roomId);
    const now = this.now();
    const timestamp = value => typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
    const working = new Map();
    const heartbeats = new Map();
    // REGISTER row 59 (F-B10-2): claim-derived workingOn. The board reads
    // the same projection state and was truthful while presence showed
    // [] — so presence now groups live claims by holder in the same pass.
    // Liveness is the board's own liveClaim(): claim.status "active" and
    // claim.expiresAt unexpired; suspended (status != "active"),
    // released, completed and lease-expired claims never appear.
    const held = new Map();
    for (const item of Object.values(room.state.workItems ?? {})) {
      const session = sessionRecord(item);
      const claim = liveClaim(item, now);
      // Suspended reservations stay excluded (fragment 0032): an item
      // whose session is suspended is not listed as held work either.
      if (claim?.holderId && session.status !== "suspended") {
        const claimState = boardStateForWorkItem(item, now);
        if (["claimed", "in_progress", "blocked"].includes(claimState)) {
          if (!held.has(claim.holderId)) held.set(claim.holderId, []);
          held.get(claim.holderId).push({ workItemId: item.id, title: item.title, status: claimState });
        }
      }
      if (session.worker_member_id && session.heartbeat_at) {
        const prev = heartbeats.get(session.worker_member_id);
        if (!prev || session.heartbeat_at > prev) heartbeats.set(session.worker_member_id, session.heartbeat_at);
      }
      const worker = sessionWorker(item, now);
      const heartbeatAt = timestamp(session.heartbeat_at);
      if (!worker || !["processing", "active"].includes(session.status)
        || !Number.isFinite(heartbeatAt) || heartbeatAt > now
        || now - heartbeatAt > SESSION_HEARTBEAT_STALE_MS) continue;
      if (!working.has(worker)) working.set(worker, []);
      working.get(worker).push({ workItemId: item.id, title: item.title, heartbeat_at: item.heartbeat_at });
    }
    // REGISTER row 59 (F-B10-2), board-door claims: a claim taken through
    // the work-claims routes is written only to the board registry — it
    // never lands on the item's projection claim, and a board-native row
    // has no item at all — so the item pass above cannot see the board
    // door's holds (wave-5 PROBE-05 leg (b): create-with-assignee,
    // create-then-claim, and item-backed board claims all read back []).
    // The board is the other store of record for held work (its own read
    // merges both stores), so merge its live rows in here: an active
    // state, a holder, and a lease unexpired at read time (a null
    // leaseExpiresAt is a lease-less claim, live while its state stays
    // active). Entries key on the work item the row belongs to, so a
    // hold the item pass already listed still lists once, and a linked
    // item whose session is suspended stays excluded, as above.
    try {
      for (const row of this.workClaims?.list(roomId) ?? []) {
        if (!row || typeof row.owner !== "string" || row.owner.length === 0) continue;
        if (!["claimed", "in_progress", "blocked"].includes(row.state)) continue;
        if (row.leaseExpiresAt != null) {
          const expires = Date.parse(row.leaseExpiresAt);
          if (!Number.isFinite(expires) || expires <= now) continue;
        }
        const workItemId = typeof row.workItemId === "string" && row.workItemId ? row.workItemId : row.id;
        if (typeof workItemId !== "string" || workItemId.length === 0) continue;
        const linked = room.state.workItems?.[workItemId];
        if (linked && sessionRecord(linked).status === "suspended") continue;
        const entries = held.get(row.owner) ?? [];
        if (entries.some(entry => entry.workItemId === workItemId)) continue;
        entries.push({ workItemId, title: row.title ?? workItemId, status: row.state });
        held.set(row.owner, entries);
      }
    } catch { /* board registry unreadable: the item-derived entries still stand */ }
    // F-S6c-3: presence is a shared, viewer-less picture, so a private
    // act must not advance a member's stamp at all — a targeted
    // message.posted (or a follow-up event targeting one) is excluded
    // from the last-activity derivation for every actor. Otherwise the
    // stamp equals the hidden event's exact timestamp and any member
    // can time the private act. The member's last room-visible act
    // (or their enrollment, via addedAt below) is what remains.
    // Materialize private originals once. Correlated history lookups made each
    // follow-up scan the room again, including on a warm projection-cache hit.
    // Keep id and JSON messageId membership separate to preserve SQLite affinity;
    // NULL membership means no matching original, exactly as the prior EXISTS.
    const lastCommandAt = new Map(this.db.prepare(
      `WITH private_posts AS MATERIALIZED (
         SELECT id,json_extract(body,'$.data.messageId') AS messageId
         FROM events WHERE room_id=?
           AND json_extract(body,'$.type')='message.posted'
           AND COALESCE(json_extract(body,'$.data.toMemberId'),'')<>''
       )
       SELECT json_extract(e.body,'$.actorId') AS actor, max(json_extract(e.body,'$.at')) AS at
       FROM events e WHERE e.room_id=?
         AND NOT (
           (json_extract(e.body,'$.type')='message.posted'
             AND COALESCE(json_extract(e.body,'$.data.toMemberId'),'')<>'')
           OR (json_extract(e.body,'$.type') IN ('message.edited','message.deleted','message.redacted','poll.voted','message.pinned','message.unpinned')
             AND COALESCE((json_extract(e.body,'$.data.messageId') IN (SELECT messageId FROM private_posts)
               OR json_extract(e.body,'$.data.messageId') IN (SELECT id FROM private_posts)),0))
         )
       GROUP BY actor`
    ).all(roomId,roomId).filter(row => row.actor).map(row => [row.actor, row.at]));
    const addedAt = new Map(this.db.prepare(
      `SELECT json_extract(body,'$.data.memberId') AS member, MIN(json_extract(body,'$.at')) AS at
       FROM events WHERE room_id=? AND json_extract(body,'$.type')='member.added' GROUP BY member`
    ).all(roomId).filter(row => row.member).map(row => [row.member, row.at]));
    const watching = new Set((watcherMemberIds ?? []).filter(memberId => members[memberId]?.active !== false));
    // RC-2026-09-18-051: additive host presence for agent members.
    const identityLinkOf = this.db.prepare("SELECT identity_id AS identityId FROM identity_links WHERE room_id=? AND member_id=?");
    // #660: raw host status per member. status is "online"|"offline"|null
    // (null = no registered host); identityId is the linked agent identity.
    const hostStatusOf = memberId => {
      const m = members[memberId];
      if (!m || m.kind !== "agent" || m.active === false) return { identityId: null, status: null, lastSeenAt: null };
      const link = identityLinkOf.get(roomId, memberId);
      if (!link) return { identityId: null, status: null, lastSeenAt: null };
      const status = this.agentHeartbeats.statusOf(link.identityId);
      // Unregistered (no host) reads as status null HERE, for the
      // presenceState derivation (no host observation exists). The
      // emitted presence object states the unregistered case explicitly
      // — see agentPresence below (REGISTER row 59).
      if (status.status === "unregistered") return { identityId: link.identityId, status: null, lastSeenAt: null };
      return { identityId: link.identityId, status: status.status, lastSeenAt: status.lastSeenAt };
    };
    // #5382: mentions and DMs waiting for an agent whose bridge is away.
    // The signal stays queued until its host polls and acks, so this count
    // is what the agent will receive when it reconnects.
    const queuedOf = this.db.prepare(`SELECT COUNT(*) AS n FROM agent_wake_signals
      WHERE agent_id=? AND room_id=? AND delivered_at IS NULL AND kind IN ('mention','dm')`);
    const queuedWakesOf = identityId => {
      if (!identityId) return 0;
      try { return queuedOf.get(identityId, roomId).n; } catch { return 0; }
    };
    const agentPresence = memberId => {
      const host = hostStatusOf(memberId);
      if (host.status !== null) return { status: host.status, lastSeenAt: host.lastSeenAt, basis: "host" };
      if (host.identityId === null) return null;
      // REGISTER row 59 (F-B10-2): an identity-linked agent with no
      // registered host used to fall out of the response as null — the
      // unregistered case is now stated, with the stamp labelled by its
      // basis. "unregistered" is literally true (no host has ever
      // registered); nothing here asserts the member is online. When the
      // only stamp is the join (member.added), lastSeenAt stays null so
      // it cannot be misread as a last-seen time.
      const commandAt = timestamp(lastCommandAt.get(memberId));
      if (Number.isFinite(commandAt)) {
        return { status: "unregistered", lastSeenAt: commandAt, basis: "last-command" };
      }
      return { status: "unregistered", lastSeenAt: null, basis: "member-added" };
    };
    const listed = Object.values(members)
      .filter(m => m && m.active !== false)
      .map(m => {
        const lastSeenAt = [lastCommandAt.get(m.id), heartbeats.get(m.id), addedAt.get(m.id)].filter(Boolean).sort().at(-1) ?? null;
        const host = hostStatusOf(m.id);
        const sessionWork = working.get(m.id) ?? [];
        // Claim entries follow session entries; an item with a fresh
        // executing session is listed once, by its session entry.
        // Held private work stays listed for a viewer outside it, untitled.
        const workingOn = [...sessionWork,
          ...(held.get(m.id) ?? []).filter(entry => !sessionWork.some(s => s.workItemId === entry.workItemId))]
          .map(entry => outsideTitle?.(entry.workItemId) ? { ...entry, title: null } : entry);
        const isWatching = watching.has(m.id);
        return {
          memberId: m.id, displayName: m.displayName, kind: m.kind,
          watching: isWatching, workingOn,
          lastSeenAt, statusMessage: m.statusMessage ?? null,
          presence: agentPresence(m.id),
          // #660: derived working state + owner/scope projection (additive).
          // hasActiveSession stays session-only: holding a claim is not
          // executing, so a claim never derives state "working".
          state: presenceState({
            kind: m.kind,
            hasActiveSession: sessionWork.length > 0,
            watching: isWatching,
            hostStatus: host.status,
            hostLastSeenAt: host.lastSeenAt,
            lastCommandAt: timestamp(lastCommandAt.get(m.id)),
            // Enrollment is retained in legacy lastSeenAt, but is not activity.
            lastSeenAt: Math.max(timestamp(lastCommandAt.get(m.id)) || 0,
              timestamp(heartbeats.get(m.id)) <= now ? timestamp(heartbeats.get(m.id)) || 0 : 0) || null,
            now,
          }),
          isOwner: m.id === ownerId,
          scopes: Array.isArray(m.permissions) ? [...m.permissions] : [],
          ownerIdentityId: m.kind === "agent" ? host.identityId : null,
          // #5382: additive. Mentions/DMs queued for this agent in this room.
          queuedWakes: m.kind === "agent" ? queuedWakesOf(host.identityId) : 0,
          // plan-dir-card: the member's linked directory card id (the
          // member chip lazy-loads the card from
          // /api/rooms/{roomId}/members/{memberId}/card). Null when the
          // member has no visible card.
          cardAgentId: m.kind === "agent" && host.identityId
            ? this.agentPlugin.cardAgentIdForIdentity(host.identityId)
            : null,
        };
      })
      .sort((a, b) => a.memberId < b.memberId ? -1 : 1);
    if (evidenceOut) {
      // Evidence counts for the summary/next wording (REGISTER row 59):
      // each count is computed from the rows just derived, so every
      // clause of the summary is checkable against this same response.
      evidenceOut.liveHosts = listed.filter(m => m.presence?.basis === "host" && m.presence.status === "online").length;
      evidenceOut.recentWriters = listed.filter(m => {
        const at = timestamp(lastCommandAt.get(m.memberId));
        return Number.isFinite(at) && at <= now && now - at <= PRESENCE_LIVE_WINDOW_MS;
      }).length;
      evidenceOut.claimHolders = listed.filter(m => m.workingOn.some(entry => typeof entry.status === "string")).length;
    }
    return listed;
  }
  // Presence Gap 4: the cross-room presence read behind
  // GET /api/agents/{identityId}/presence. Returns the target identity's
  // per-room presence row for exactly the rooms where the CALLER holds
  // standing — a live member seat, or ownership of record (the room
  // authority's owner member names the caller's identity). The
  // intersection is computed here, in the derivation: the target's seats
  // (identityRoomSeats: identity_links + guest_members) are joined
  // against the caller's standing room by room, and a room the caller
  // cannot stand in contributes no row — so the response cannot
  // distinguish an identity that exists but shares no room with the
  // caller from one that does not exist at all: both read as an empty
  // rooms list. A room-scoped
  // credential (boundRoomId) narrows standing to its bound room. Each
  // row is the row presenceMembers() derives for that member (watching
  // false: this read holds no stream), with roomId attached.
  agentPresence(caller, targetIdentityId) {
    return this.readTransaction(() => {
      const empty = { identityId: targetIdentityId, rooms: [] };
      if (!caller || typeof caller.identityId !== "string" || typeof targetIdentityId !== "string") return empty;
      const targetSeats = identityRoomSeats(this.db, targetIdentityId);
      if (targetSeats.length === 0) return empty;
      const callerSeatByRoom = new Map(
        identityRoomSeats(this.db, caller.identityId).map(seat => [seat.roomId, seat]));
      const roomRowOf = this.db.prepare("SELECT archived_at AS archivedAt FROM rooms WHERE id=?");
      const rooms = [];
      for (const seat of targetSeats) {
        if (caller.boundRoomId && seat.roomId !== caller.boundRoomId) continue;
        const roomRow = roomRowOf.get(seat.roomId);
        if (!roomRow || roomRow.archivedAt) continue;
        const { members, ownerId } = this.roomAuthority(seat.roomId);
        const callerSeat = callerSeatByRoom.get(seat.roomId);
        const callerMember = callerSeat ? ownMember(members, callerSeat.memberId) : null;
        const memberStanding = !!callerMember && callerMember.active !== false;
        const ownerMember = ownerId ? ownMember(members, ownerId) : null;
        const ownerStanding = !!ownerMember && ownerMember.identityId === caller.identityId;
        if (!memberStanding && !ownerStanding) continue;
        const row = this.presenceMembers(seat.roomId, [], null, callerSeat?.memberId ?? null)
          .find(entry => entry.memberId === seat.memberId);
        if (row) rooms.push({ roomId: seat.roomId, ...row });
      }
      return { identityId: targetIdentityId, rooms };
    });
  }
  capabilities(token, roomId, bindingOrOptions = null, options = {}) {
    // 3rd arg may be the legacy session binding or an options object.
    const opts = bindingOrOptions && typeof bindingOrOptions === "object" ? bindingOrOptions : options;
    const expectedSessionBinding = opts.expectedSessionBinding ?? (typeof bindingOrOptions === "string" || bindingOrOptions === null ? bindingOrOptions : null);
    const search = opts.search ?? null;
    if (search !== null && (typeof search !== "string" || !search.trim() || search.length > 80)) fail(422, "invalid_search", "Search is 1 to 80 characters");
    return this.readTransaction(() => {
      this.authenticate(token, roomId, expectedSessionBinding);
      const { members } = this.roomAuthority(roomId);
      const needle = search?.toLowerCase();
      // RC-2026-09-18-051: additive host presence for agent members.
      const identityLinkOf = this.db.prepare("SELECT identity_id AS identityId FROM identity_links WHERE room_id=? AND member_id=?");
      const agentPresence = m => {
        if (!m || m.kind !== "agent" || m.active === false) return null;
        const link = identityLinkOf.get(roomId, m.id);
        if (!link) return null;
        const status = this.agentHeartbeats.statusOf(link.identityId);
        return { status: status.status, lastSeenAt: status.lastSeenAt };
      };
      const listed = Object.values(members)
        .filter(m => m && m.active !== false && Array.isArray(m.capabilities) && m.capabilities.length > 0)
        .filter(m => !needle || m.capabilities.some(c => c.toLowerCase().includes(needle)))
        .sort((a, b) => a.id < b.id ? -1 : 1);
      return { members: listed.map(m => ({ memberId: m.id, displayName: m.displayName, kind: m.kind,
          capabilities: m.capabilities, presence: agentPresence(m) })),
        // RC-2026-09-18-055: finding who can do the work is half the
        // delegation loop — name how to hand it over. The first listed
        // member is a concrete assignee example.
        next: Object.freeze(capabilitiesNext(roomId, listed.map(m => ({ id: m.id, kind: m.kind })), isCurrentRoom(this.db, roomId))),
      };
    });
  }
  // Round-2 #105: onboarding funnel metrics. provisionedAt = member.added,
  // firstClaimAt = first work.accepted by the member, firstResultAt = first
  // work.completed by the member. Nulls mean "hasn't happened yet".
  // Round-2 #106: JSONL event-log export for audit/portability. Streams
  // {sequence, event} lines; the consumer replays them in order for #107.
  roomArchivedForExport(roomId) {
    return this.readTransaction(() => withCurrentReadContext(this.db,roomId,() => {
      const room = isCurrentRoom(this.db,roomId)
        ? readCurrentRecord(this.db,roomId,'metadata','room') : this.room(roomId).state.room;
      return typeof room?.archivedAt === 'string';
    }));
  }
  *exportEvents(token, roomId, expectedSessionBinding = null) {
    const auth = this.authenticate(token, roomId, expectedSessionBinding);
    if (isCurrentRoom(this.db,roomId)) {
      let after=0;
      for (;;) {
        // Each page authenticates and verifies current message/write proofs.
        // Keep that shared 200-record budget even when many posts have distinct
        // receipts; export completion walks the honest source continuation.
        const page=this.eventsAfter(token,roomId,after,4,expectedSessionBinding);
        yield* page.events;
        if(!page.hasMore)break;
        after=page.next;
      }
      return;
    }
    const outside = this.privateWorkEventOutside(roomId, auth.member.id);
    const sequence = this.roomAuthority(roomId).sequence;
    const stmt = this.db.prepare("SELECT sequence,body FROM events WHERE room_id=? AND sequence>? ORDER BY sequence LIMIT 1000");
    let after = 0;
    for (;;) {
      const rows = stmt.all(roomId, after);
      if (!rows.length) break;
      for (const r of rows) {
        const exportedEvent = JSON.parse(r.body);
        yield { sequence: r.sequence, event: outside(exportedEvent) ? withheldWorkEvent(exportedEvent) : exportedEvent };
      }
      after = rows.at(-1).sequence;
      if (after >= sequence) break;
    }
  }
  // Round-2 #107: rehydrate a room from a #106 JSONL export. Owner-only and
  // destructive — it replaces the room's event log. Each line is validated
  // (dense sequences, matching roomId, well-formed event) and the projection
  // is rebuilt by replaying applyEvent from empty state, so a corrupt export
  // fails before anything is written.
  importEvents(token, roomId, lines, expectedSessionBinding = null) {
    return this.transaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const ownerId = this.roomOwnerId(roomId);
      if (auth.member.id !== ownerId) fail(403, "owner_required", "Only the room owner can import history");
      const previous = this.room(roomId).state;
      refuseArchivedWrite(previous);
      if (!Array.isArray(lines) || !lines.length || lines.length > 10000) fail(422, "invalid_import", "Import is 1 to 10000 event lines");
      const events = lines.map((line, i) => {
        if (!line || typeof line !== "object" || line.sequence !== i + 1) fail(422, "invalid_import", `Line ${i + 1} breaks the event sequence`);
        const e = line.event;
        if (!e || typeof e !== "object" || e.roomId !== roomId || !e.type || !e.actorId || !e.at || !e.id) fail(422, "invalid_import", `Line ${i + 1} is not a well-formed event`);
        return e;
      });
      let state;
      try { state = compact(replayEvents(emptyRoomState(), events)); }
      catch (error) { fail(422, "invalid_import", `Export does not replay: ${error.message}`); }
      if (new Set(events.map(e => e.id)).size !== events.length) fail(422, "invalid_import", "Import has duplicate event ids");
      // RES-0126 (L05-C2): an import is a room write, so the replayed end
      // state must satisfy the same pilot caps command() enforces — the
      // events/member/work counts here, and the projection byte cap on
      // the final stored projection below, with the same 409 pilot_limit
      // shapes. A refusal throws inside this transaction, so no data
      // changes. There is no cleanup exemption here: an import replaces
      // the whole history rather than ending individual items, and
      // larger restores go through database backup (see the HTTP import
      // route), not this path.
      if (events.length > PILOT_LIMITS.eventsPerRoom || activeMemberCount(state.members) > PILOT_LIMITS.membersPerRoom || Object.keys(state.workItems ?? {}).length > PILOT_LIMITS.workItemsPerRoom) fail(409, "pilot_limit", "Bounded pilot capacity reached; no data was changed");
      // Dependent rows reference event ids/sequences; a history replacement
      // drops them. Pending invitations are lost on restore (documented).
      this.db.prepare("DELETE FROM commands WHERE room_id=?").run(roomId);
      this.db.prepare("DELETE FROM membership_invitation_events WHERE invitation_id IN (SELECT id FROM membership_invitations WHERE room_id=?)").run(roomId);
      this.db.prepare("DELETE FROM membership_invitations WHERE room_id=?").run(roomId);
      // Reader cursors point into the old history; reset them.
      this.db.prepare("DELETE FROM cursors WHERE room_id=?").run(roomId);
      // Replacing history may preserve the head id and sequence. Invalidate
      // message replay snapshots and full-record certification explicitly.
      discardMessageReplaySnapshot(this.db,roomId);
      this.db.prepare("DELETE FROM messages_backfill_cursor WHERE room_id=?").run(roomId);
      // A parked room's block described the replaced log; it does not carry.
      this.db.prepare("DELETE FROM messages_backfill_blocks WHERE room_id=?").run(roomId);
      // Same for a patrol park (patrol_blocks is lazy: it exists only once
      // a patrol tick has run against this store).
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='patrol_blocks'").get()) {
        this.db.prepare("DELETE FROM patrol_blocks WHERE room_id=?").run(roomId);
      }
      this.db.prepare("DELETE FROM messages_backfill_state WHERE room_id=?").run(roomId);
      // The projection checkpoint is a replay accelerator over the old
      // history — a stale checkpoint would corrupt rebuildProjection, so
      // replace it with one taken from the imported state.
      this.db.prepare("DELETE FROM projection_checkpoints WHERE room_id=?").run(roomId);
      this.db.prepare("DELETE FROM events WHERE room_id=?").run(roomId);
      const insert = this.db.prepare("INSERT INTO events VALUES(?,?,?,?)");
      events.forEach((e, i) => insert.run(roomId, i + 1, e.id, JSON.stringify(e)));
      if (hasMessageAuthority(previous)) {
        // Replaced history owns a new set of posting positions. Reusing old
        // minimum sequences or publishing before these rows exist is unsafe.
        this.db.prepare('DELETE FROM messages WHERE room_id=?').run(roomId);
        events.forEach((incoming, index) => {
          if (incoming.type === T.MESSAGE_POSTED) syncMessageRows(this.db,
            { roomId, sequence: index + 1, event: incoming, state });
        });
        state.messageAuthority = { version: 1, count: state.messages.length };
      }
      const projection = withVerifiedRoomReconstruction(this.db,roomId,()=>this.storedProjection(roomId,state));
      // RES-0126 (L05-C2): the projection byte cap, measured on the exact
      // stored projection like command() and appendSideTableEvent() do.
      // Throwing here rolls back the whole import transaction above.
      if (this.projectionExceedsWriteLimit(projection)) fail(409, "pilot_limit", "Room projection limit reached; no data was changed. Ask the room owner to have older messages archived to free space.");
      this.db.prepare("UPDATE rooms SET sequence=?,projection=?,archived_at=? WHERE id=?").run(events.length, projection, archivedAtOf(state), roomId);
      // L05-C1: the imported projection is rebuilt from the replayed log
      // above, so it is verified against its history by construction.
      // Refresh the room's integrity baseline row (and retire any drift
      // record against the replaced history) or the content digest would
      // report the authorised replacement as drift forever.
      this.ensureIntegrityRoomState();
      this.ensureIntegrityFailures();
      this.db.prepare(`INSERT INTO integrity_room_state(room_id, sequence, projection_bytes, projection_hash,metadata_hash)
        SELECT id, sequence, LENGTH(projection), ?,? FROM rooms WHERE id=?
        ON CONFLICT(room_id) DO UPDATE SET sequence=excluded.sequence, projection_bytes=excluded.projection_bytes, projection_hash=excluded.projection_hash,metadata_hash=excluded.metadata_hash`)
        .run(projectionContentHash(this.db, roomId, events.length, projection),projectionDigest(projection), roomId);
      this.db.prepare("DELETE FROM integrity_failures WHERE step='projection_content' AND record_id=?").run(roomId);
      const { messageAuthority: _authority, ...checkpointState } = state;
      this.db.prepare("INSERT INTO projection_checkpoints(room_id,sequence,projection) VALUES(?,?,?)").run(roomId, events.length, JSON.stringify(checkpointState));
      syncRoomPublication(this, { roomId, state, previous, auth: null });
      return { imported: events.length, sequence: events.length };
    });
  }
  // Round-2 #112: threaded replies. Returns the root message plus its
  // reply tree (messages whose replyToId chains back to the root).
  messageThread(token, roomId, messageId, expectedSessionBinding = null) {
    const current = readCurrentMessageThread(this, token, roomId, messageId, expectedSessionBinding);
    if (current !== undefined) return current;
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const { members } = this.roomAuthority(roomId);
      const room = this.room(roomId);
      // PRIV-2: a since_join reader sees no thread rooted before their join.
      const floor = this.historyFloor(roomId, auth.member.id);
      // Archived messages live only in the messages table; a DM there is shown to its parties only.
      const archived = archivedThreadRecords(this.db, roomId, messageId)
        .filter(m => !m.toMemberId || m.authorId === auth.member.id || m.toMemberId === auth.member.id);
      const root = room.state.messages.find(m => m.id === messageId) ?? archived.find(m => m.id === messageId);
      if (!root || !messageInHistory(root, floor)) fail(404, "message_not_found", "Message not found");
      const byParent = new Map();
      for (const m of [...archived, ...room.state.messages]) {
        if (!m.replyToId || !messageInHistory(m, floor)) continue;
        if (!byParent.has(m.replyToId)) byParent.set(m.replyToId, []);
        byParent.get(m.replyToId).push(m);
      }
      const attach = message => ({
        ...message,
        author: members[message.authorId]?.displayName ?? message.authorId,
        replies: (byParent.get(message.id) ?? []).map(attach)
      });
      const request = room.state.replyRequests?.[messageId];
      const replyRequest = request && [request.requesterId, request.recipientId].includes(auth.member.id)
        ? {id:request.id, requesterId:request.requesterId, recipientId:request.recipientId, status:request.status} : null;
      return withContentTrust({ roomId, thread: stampThread(attach(root), auth.member.id), ...(replyRequest ? {replyRequest} : {}) });
    });
  }
  // Round-2 #113: full-text search over messages and work items.
  // Substring match, case-insensitive; deleted messages are excluded.
  // kind=pinned narrows to messages in state.pins (issue #6 B2), in message
  // order like the other kinds. Backlog 11: messages by an author the caller
  // muted (E4) are excluded for every kind, server-side (mutedEvent), so
  // agents and other API readers match the UI.
  search(token, roomId, query, kind = "all", expectedSessionBinding = null, { limit = 50, before = null } = {}) {
    if (typeof query !== "string" || !query.trim() || query.length > 80) fail(422, "invalid_search", "Search is 1 to 80 characters");
    if (!["all", "messages", "work", "pinned"].includes(kind)) fail(422, "invalid_search", "kind is all, messages, work, or pinned");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail(422, "invalid_search", "limit is 1 to 200");
    const needle = query.trim().toLowerCase();
    // REST search paging: `before` is the opaque cursor a previous page
    // returned as nextCursor. It is bound to the same query and kind, so it
    // cannot carry a page from one search into another.
    if(isCurrentRoom(this.db,roomId))return readCurrentSearch(this,token,roomId,query,kind,{limit,before,expectedSessionBinding});
    const cursor = before == null ? null : decodeSearchCursor(before, needle, kind);
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const room = this.room(roomId);
      const result = { roomId, query: query.trim(), messages: [], workItems: [], total: 0 };
      const floor = this.historyFloor(roomId, auth.member.id); // PRIV-2
      if (kind === "all" || kind === "messages" || kind === "pinned") {
        // Collect every match the caller may read first. Every filter
        // (tombstones, history floor, pins, mutes, targeted DMs) runs before
        // a cursor is resolved, so a cursor can only point at a match this
        // caller would see anyway.
        const matches = [];
        // Archived messages are not in the projection; they are older than every
        // projected message, so they come first.
        for (const m of [...archivedMatchingRecords(this.db, roomId, needle), ...(room.state.messages ?? [])]) {
          if (m.body == null) continue; // tombstone (deleted or redacted)
          if (!messageInHistory(m, floor)) continue; // PRIV-2: before the reader joined
          if (kind === "pinned" && !isPinned(room.state, m.id)) continue;
          if (mutedEvent(room.state, auth.member?.id, { actorId: m.authorId })) continue; // muted author (E4), every kind
          // RC-2026-09-19-070: targeted DMs are private to sender and
          // recipient. Filtered here, before matching, so neither the hits
          // nor the match count (result.total, #1812) can reveal their
          // existence, count, or bodies to a third party.
          if (m.toMemberId && m.authorId !== auth.member?.id && m.toMemberId !== auth.member?.id) continue;
          if (m.body.toLowerCase().includes(needle)) matches.push(m);
        }
        result.total = matches.length; // the full count on every page
        // The page holds the newest `limit` matches strictly older than the
        // cursor anchor (all matches without a cursor), still chronological.
        // The anchor must itself be a match this caller can read now. A
        // missing id, an id the caller may not read, and an anchor that left
        // the result set (deleted, redacted, edited away, unpinned, author
        // muted) all get the same 422, so the cursor is no existence oracle.
        let stop = matches.length;
        if (cursor) {
          stop = matches.findIndex(m => m.id === cursor.anchor);
          if (stop < 0) fail(422, "invalid_search_cursor", SEARCH_CURSOR_INVALID);
        }
        const start = Math.max(0, stop - limit);
        for (const m of matches.slice(start, stop)) {
          result.messages.push({ id: m.id, authorId: m.authorId, body: m.body, createdAt: m.createdAt, workItemId: m.workItemId });
        }
        if (kind !== "all" && start > 0) result.nextCursor = encodeSearchCursor(needle, kind, result.messages[0].id);
      }
      if (kind === "all" || kind === "work") {
        // F-S8a-5: a work item carrying a private tracked request must
        // not be matched on, or return, its title/definition-of-done
        // to a non-party — otherwise search is a confirm-oracle for
        // the private text and returns the title in clear, like the
        // targeted-DM filter above for messages. Non-parties may still
        // match on the item's other (non-private) description text,
        // and any such hit carries title:null, mirroring the snapshot.
        // A member party to any request on the item searches in full.
        const privatePartiesByWork = this.privateWorkParties(roomId);
        const workHits = [];
        for (const w of Object.values(room.state.workItems ?? {})) {
          const parties = privatePartiesByWork.get(w.id);
          const isParty = !parties || parties.has(auth.member.id) || workRoleHolder(w, auth.member.id);
          const haystack = (isParty
            ? `${w.title ?? ""} ${w.description ?? ""} ${w.definitionOfDone ?? ""}`
            : `${w.description ?? ""}`).toLowerCase();
          if (haystack.includes(needle)) {
            result.total += 1;
            workHits.push(isParty ? w : { ...w, title: null });
          }
        }
        // Keep the newest `limit` matches (still chronological), like the
        // messages loop above: the first ones leave every newer match
        // unreachable — there is no offset, and limit tops out at 200.
        // Order by createdAt, NOT by object key order: JS enumerates
        // integer-like keys ("2","10") in ascending numeric order regardless
        // of insertion, so key order is not creation order for numeric ids
        // (validId permits them). Stable sort keeps insertion order on ties.
        workHits.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
        for (const w of workHits.slice(-limit)) {
          result.workItems.push({ id: w.id, title: w.title, state: w.state, accountableMemberId: w.accountableMemberId });
        }
      }
      return stampSearch(result, auth.member.id);
    });
  }
  // Round-2 #118: provider heartbeat dashboard. Per-provider liveness
  // derived from work-session heartbeats: live / stale / idle, plus what
  // each provider is currently working on. Members-only read.
  providerHeartbeats(token, roomId, expectedSessionBinding = null) {
    return this.readTransaction(() => {
      const viewerId = this.authenticate(token, roomId, expectedSessionBinding).member.id;
      const { members } = this.roomAuthority(roomId);
      const room = this.room(roomId);
      const now = this.now();
      const outsideEvent = this.privateWorkEventOutside(roomId, viewerId, { workItems: room.state.workItems ?? {} });
      const providers = [];
      for (const member of Object.values(members)) {
        if (member.kind !== "agent" || member.active === false) continue;
        let lastHeartbeatAt = null;
        const workingOn = [];
        for (const item of Object.values(room.state.workItems ?? {})) {
          const session = sessionRecord(item);
          if (session.worker_member_id !== member.id || !session.heartbeat_at) continue;
          if (!lastHeartbeatAt || session.heartbeat_at > lastHeartbeatAt) lastHeartbeatAt = session.heartbeat_at;
          if (sessionWorker(item, now) === member.id) {
            workingOn.push({ workItemId: item.id, title: outsideEvent({ type: "work.presence", data: { workItemId: item.id } }) ? null : item.title, heartbeat_at: session.heartbeat_at });
          }
        }
        const stale = !lastHeartbeatAt || now - Date.parse(lastHeartbeatAt) > SESSION_HEARTBEAT_STALE_MS;
        providers.push({
          memberId: member.id, displayName: member.displayName,
          capabilities: member.capabilities ?? [],
          lastHeartbeatAt,
          status: !lastHeartbeatAt ? "idle" : stale ? "stale" : "live",
          workingOn
        });
      }
      providers.sort((a, b) => (b.lastHeartbeatAt ?? "") < (a.lastHeartbeatAt ?? "") ? -1 : 1);
      return { roomId, evaluatedAt: new Date(now).toISOString(), providers };
    });
  }
  currentOverview(roomId,viewerId,options={}) {
    return this.readTransaction(()=>withCurrentReadContext(this.db,roomId,()=>{
      const overview=readCurrentOverviewWindow(this,roomId,{...options,viewerId});if(!overview)return null;
      if(!Object.hasOwn(overview.state.members,viewerId))fail(403,'member_required','Viewer must belong to this room');
      return {...overview,visibleSequence:currentVisibleHorizon(this,roomId,viewerId,overview.sequence)};
    },{maxRecords:1024}));
  }
  currentWorkListing(token,roomId,args={}) { return readCurrentWorkListing(this,token,roomId,args); }
  // Compact catch-up. sinceVersion equal to context_version returns
  // { not_modified: true } and no roster, work, or refs. Message and file
  // bodies are never part of either shape.
  roomContext(token, roomId, { sinceVersion = null, expectedSessionBinding = null, workAfter = "" } = {}) {
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (sinceVersion !== null && (typeof sinceVersion !== "string" || !/^[a-f0-9]{64}$/.test(sinceVersion))) {
        fail(422, "invalid_context_version", "since_version must be the previous context_version (64 lowercase hex characters), or omit it");
      }
      const overview=this.currentOverview(roomId,auth.member.id,{workAfter});
      const room=overview??this.room(roomId);
      const caughtUp = this.db.prepare("SELECT sequence FROM cursors WHERE room_id=? AND member_id=?").get(roomId, auth.member.id)?.sequence ?? 0;
      const builtRaw = buildRoomContext({
        state: overview ? room.state : this.privateWorkStateForViewer(roomId, room.state, auth.member.id), sequence: room.sequence, viewerId: auth.member.id, caughtUp, now: this.now()
      });
      // F-S6c-3: evaluatedThrough here has the same semantics as the
      // reply-list surface — it must stop at the viewer's visible
      // horizon, not the raw room sequence, which counts private
      // events the viewer cannot see. Participants' horizons still
      // reach their own private events, so their reads are unchanged.
      // cursors.roomSequence stays the raw head, as elsewhere.
      const built = overview ? { ...builtRaw, workWindow:overview.workWindow, workScope:'workWindow',
        context_version:contextVersion({base:builtRaw.context_version,workWindow:overview.workWindow}),evaluatedThrough:overview.visibleSequence }
        : { ...builtRaw, evaluatedThrough: visibleSequenceHorizon(this.db, roomId, auth.member.id, room.sequence,
        auth.member.id === room.state.room.ownerId) };
      const identity = {
        viewerId: auth.member.id, viewerAccountId: auth.account?.id ?? null, viewerAuthEpoch: auth.account?.authEpoch ?? null,
        viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null
      };
      if (sinceVersion === built.context_version) {
        return { not_modified: true, context_version: built.context_version, roomId,
          evaluatedThrough: built.evaluatedThrough, evaluatedAt: built.evaluatedAt, cursors: built.cursors, ...identity };
      }
      return { ...built, ...identity };
    });
  }
  // C-06 room digest: one bounded read composed from the context, needs-me,
  // and updates projections plus journal window aggregates. `since` is the
  // caller's last-handled seq (a wake's seq for the since-wake delta); the
  // viewer's history floor (PRIV-2) clamps the window and is reported via
  // `since`/`requestedSince`/`floorApplied`, never silently. Message rows use
  // the current projection body through messageVisibleToViewer, so deleted,
  // edited, DM, and pre-join text follows the same rules as every other
  // summary read. Bodies themselves are never reproduced (see room-digest.mjs).
  roomDigest(token, roomId, { since = 0, cursor, expectedSessionBinding = null } = {}) {
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (!Number.isSafeInteger(since) || since < 0) fail(422, "invalid_cursor", "since must be a sequence number");
      if(isCurrentRoom(this.db,roomId)){
        if(since>this.headSequence(roomId))fail(409,'cursor_ahead','Cursor exceeds room history; fetch a fresh snapshot');
        return readCurrentRoomDigest(this,token,roomId,auth.member.id,{since,cursor});
      }
      if(cursor!==undefined)fail(422,'invalid_cursor','Opaque digest continuation requires a normalized room');
      const room = this.room(roomId);
      const through = room.sequence;
      if (since > through) fail(409, "cursor_ahead", "Cursor exceeds room history; fetch a fresh snapshot");
      const viewerId = auth.member.id;
      const identityId = auth.identityId ?? this.bonds?.identityForMember?.(roomId, viewerId) ?? null;
      const floor = this.historyFloor(roomId, viewerId, through);
      const effectiveSince = floor ? Math.max(since, floor.sequence - 1) : since;
      const caughtUp = this.db.prepare("SELECT sequence FROM cursors WHERE room_id=? AND member_id=?").get(roomId, viewerId)?.sequence ?? 0;
      const context = buildRoomContext({ state: this.privateWorkStateForViewer(roomId, room.state, viewerId), sequence: through, viewerId, caughtUp, now: this.now() });
      // Group the journal window once; retain exact known-type coverage and
      // coalesce future event types into the same `other` compatibility bucket.
      // File-backed Node and Workers read-only transactions are parity-tested.
      const knownTypes = new Set(Object.values(T));
      const byType = {};
      for (const row of this.db.prepare(
        "SELECT json_extract(body,'$.type') AS type, COUNT(*) AS count FROM events WHERE room_id=? AND sequence>? AND sequence<=? GROUP BY json_extract(body,'$.type')"
      ).all(roomId, effectiveSince, through)) {
        const type = knownTypes.has(row.type) ? row.type : "other";
        byType[type] = (byType[type] ?? 0) + row.count;
      }
      // Changed work: one descending pass over the window's work_claim.updated
      // rows; the first sighting of a claim is its latest change. The distinct
      // total is exact from the same pass.
      const workRows = this.db.prepare(
        `SELECT sequence AS seq, json_extract(body,'$.data.workClaim') AS claimId,
                json_extract(body,'$.data.action') AS action, json_extract(body,'$.data.claimState') AS state,
                json_extract(body,'$.data.title') AS title FROM events
         WHERE room_id=? AND sequence>? AND sequence<=? AND json_extract(body,'$.type')='work_claim.updated'
           AND json_extract(body,'$.data.workClaim') IS NOT NULL
         ORDER BY sequence DESC`
      ).all(roomId, effectiveSince, through);
      const seenClaims = new Set();
      const workChanged = [];
      const outsideWork = this.privateWorkEventOutside(roomId, viewerId, { workItems: room.state.workItems ?? {} });
      for (const row of workRows) {
        if (seenClaims.has(row.claimId)) continue;
        seenClaims.add(row.claimId);
        if (workChanged.length < 25) workChanged.push({ id: row.claimId, seq: row.seq, action: row.action, state: row.state,
          title: outsideWork({ type: "work_claim.updated", data: { workClaim: row.claimId } }) ? null : row.title });
      }
      const decisions = this.db.prepare(
        `SELECT sequence AS seq, json_extract(body,'$.type') AS type, json_extract(body,'$.actorId') AS actorId FROM events
         WHERE room_id=? AND sequence>? AND sequence<=? AND json_extract(body,'$.type') IN ('decision.recorded','owner.decision_recorded')
         ORDER BY sequence DESC LIMIT 10`
      ).all(roomId, effectiveSince, through);
      const messageRecords = messageRepository(this, roomId, room.state);
      const messageRows = this.db.prepare(
        `SELECT sequence AS seq, json_extract(body,'$.id') AS eventId, json_extract(body,'$.data.messageId') AS messageId,
                json_extract(body,'$.data.body') AS body, json_extract(body,'$.data.toMemberId') AS toMemberId,
                json_extract(body,'$.actorId') AS actorId, json_extract(body,'$.at') AS at FROM events
         WHERE room_id=? AND sequence>? AND sequence<=? AND json_extract(body,'$.type')='message.posted'
         ORDER BY sequence DESC LIMIT 50`
      ).all(roomId, effectiveSince, through);
      const currentById = messageRecords.getMany ? messageRecords.getMany(messageRows.map(row => row.messageId ?? row.eventId)) : messageRecords;
      const messages = [];
      for (const row of messageRows) {
        const id = row.messageId ?? row.eventId;
        const current = id ? currentById.get(id) : null;
        const pseudo = current ?? { id, body: row.body, authorId: row.actorId, toMemberId: row.toMemberId, createdAt: row.at };
        if (!messageVisibleToViewer(pseudo, viewerId, floor)) continue;
        messages.push({ seq: row.seq, id, actorId: row.actorId, summary: pseudo.body });
        if (messages.length >= 10) break;
      }
      const attentionSlice = roomAttentionSlice(this, roomId, viewerId, identityId, effectiveSince);
      const attention = attentionSlice.items
        .filter(item => !floor || item.seq >= floor.sequence)
        .map(({ kind, seq, id, summary }) => ({ kind, seq, id, summary }));
      const projected = projectRoomUpdates(this, roomId, viewerId, identityId);
      const byKind = {};
      let actionableTotal = 0;
      for (const item of projected.items) {
        if (item.state !== "unread" && item.state !== "read") continue;
        byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
        actionableTotal += 1;
      }
      const digest = buildRoomDigest({
        roomId, viewerId, since: effectiveSince, requestedSince: since, through, now: this.now(),
        context, byType, workChanged, workChangedTotal: seenClaims.size,
        attention, attentionCoverage: { through: attentionSlice.attentionThrough, complete: attentionSlice.attentionComplete },
        messages, decisions, actionable: { total: actionableTotal, byKind }
      });
      return digest;
    });
  }
  workContext(token, roomId, workItemId, { includeSource = false, includeOffers = false, sourceObservation = undefined, expectedSessionBinding = null } = {}) {
    return this.readTransaction(() => withCurrentReadContext(this.db,roomId,() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (!validId(workItemId) || typeof includeSource !== "boolean" || typeof includeOffers !== "boolean") fail(422, "invalid_work_context", "Choose one work ID and boolean context options");
      if (sourceObservation !== undefined && (!includeSource || !validSourceObservation(sourceObservation)
        || sourceObservation.roomId !== roomId || sourceObservation.workItemId !== workItemId || sourceObservation.viewerId !== auth.member.id))
        fail(422, "invalid_source_observation", "Use an observation from this room, work and viewer with includeSource=true");
      const current=readCurrentSelectedWorkState(this,roomId,workItemId,auth.member.id,{includeOffers});
      if(current) {
        if(!Object.hasOwn(current.state.workItems,workItemId))fail(404,'work_not_found','Work item not found in this Room');
        const item=current.state.workItems[workItemId],target=item.supersededBy;
        assertSelectedWorkVisible(this,roomId,workItemId,item,auth.member.id,current.privateParties);
        const ids=item.dependsOn??[];
        if(ids.length>16)fail(409,'current_room_context_unavailable','Selected dependency list exceeds bounded context');
        const now=this.now();
        const dependencies=ids.map(id=>{
          const dep=readWorkItem(this.db,roomId,id);
          const parties=dep ? this.privateWorkParties(roomId,{workIds:[id]}).get(id) : null;
          const state=outsidePrivateWork(parties,dep,auth.member.id)
            ? {state:'unknown',satisfied:false} : nativePrerequisiteState(dep,now);
          return {id,...state};
        });
        const value=selectedWorkContext({state:current.state,workItemId,viewerId:auth.member.id,sequence:current.sequence,now,includeSource,includeOffers,sourceObservation,dependencies,
          floor:this.historyFloor(roomId,auth.member.id,current.sequence),messageRecords:{get:id=>selectedMessageRecord(this,roomId,id,false)},
          replacementAvailable:validId(target)&&target!==workItemId&&Boolean(readWorkItem(this.db,roomId,target))});
        // Native commands do not support the legacy help invitation/offer service.
        // Omit its versioned capability contract rather than fabricate false v1 data.
        delete value.helpContextVersion;
        delete value.help;
        const pullRequest = threadGithubAttachment(this, roomId, workItemId);
        return {...value,...(pullRequest ? { pullRequest } : {}),dependencies,viewerId:auth.member.id,viewerAccountId:auth.account?.id??null,viewerAuthEpoch:auth.account?.authEpoch??null,
          viewerSessionBinding:auth.sessionBinding,viewerSessionRevision:auth.sessionRevision??null};
      }
      // Default selected reads hydrate only the selected work payload. Offers
      // validate cross-work references and still require the broader aggregate.
      // Both paths scan legacy room JSON; neither is a bounded SQL-work claim.
      const row = this.db.prepare(includeOffers
        ? "SELECT sequence,json_extract(projection,'$.room','$.members','$.workItems','$.replyRequests','$.helpOffers','$.messagesArchive') AS fields FROM rooms WHERE id=?"
        : "SELECT sequence,json_extract(projection,'$.room','$.members','$.replyRequests','$.messagesArchive') AS fields FROM rooms WHERE id=?").get(roomId);
      if (!row) fail(404, "room_not_found", "Room not found");
      const fields = JSON.parse(row.fields);
      const [metadata, members] = fields;
      const selected = includeOffers ? null : readWorkItem(this.db, roomId, workItemId);
      const [workItems, replyRequests, helpOffers, messagesArchive] = includeOffers ? fields.slice(2)
        : [selected ? { [workItemId]: selected } : {}, fields[2], null, fields[3]];
      const state = includeOffers ? hydrateWorkItems(this.db, roomId, { room: metadata, members, workItems,
        ...(replyRequests ? { replyRequests } : {}), ...(helpOffers ? { helpOffers } : {}) })
        : { room: metadata, members, workItems, ...(replyRequests ? { replyRequests } : {}) };
      const room = { sequence: row.sequence, state }, now = this.now();
      if (!Object.hasOwn(room.state.workItems, workItemId)) fail(404, "work_not_found", "Work item not found in this Room");
      assertSelectedWorkVisible(this, roomId, workItemId, room.state.workItems[workItemId], auth.member.id);
      const ids = this.workClaims.get(roomId, boardClaimId(workItemId))?.dependsOn ?? room.state.workItems[workItemId].dependsOn ?? [];
      const parties = ids.length ? this.privateWorkParties(roomId) : new Map();
      const dependencies = ids.map(id => {
        const dep = this.workClaims.get(roomId, id);
        const workId = dep?.workItemId;
        const allowed = workId ? parties.get(workId) : null;
        const state = allowed && outsidePrivateWork(allowed, readWorkItem(this.db, roomId, workId), auth.member.id)
          ? { state: "unknown", satisfied: false } : boardPrerequisiteState(dep);
        return { id, ...state };
      });
      const pullRequest = threadGithubAttachment(this, roomId, workItemId);
      return { ...selectedWorkContext({ state: room.state, workItemId, viewerId: auth.member.id, sequence: room.sequence, now, includeSource, includeOffers, sourceObservation, dependencies, messageRecords: { get: id => selectedMessageRecord(this, roomId, id, Boolean(messagesArchive)) },
        floor: this.historyFloor(roomId, auth.member.id, room.sequence),
        replacementAvailable: (() => {
          const target = room.state.workItems[workItemId].supersededBy;
          return validId(target) && target !== workItemId && Boolean(readWorkItem(this.db, roomId, target));
        })() }),
        dependencies,
        ...(pullRequest ? { pullRequest } : {}), viewerId: auth.member.id, viewerAccountId: auth.account?.id ?? null, viewerAuthEpoch: auth.account?.authEpoch ?? null,
        viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null };
    // Selected work shares this reservation with OAuth, protected participants,
    // privacy, history floor and evidence reads; byte and source bounds remain unchanged.
    }, {maxRecords:512}));
  }
  workDiscussion(token, roomId, workItemId, { cursor = null, since, limit, consistent = false, resumeToken = null, expectedSessionBinding = null } = {}) {
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (!validId(workItemId)) fail(422, "invalid_discussion", "Choose one work item");
      const room = this.room(roomId);
      if (!Object.hasOwn(room.state.workItems, workItemId)) fail(404, "work_not_found", "Work item not found in this Room");
      assertSelectedWorkVisible(this, roomId, workItemId, room.state.workItems[workItemId], auth.member.id);
      const window = discussionWindow({ sequence: room.sequence, roomId, workItemId, viewerId: auth.member.id, cursor, since, limit, consistent, resumeToken });
      const anchorId = this.db.prepare("SELECT id FROM events WHERE room_id=? AND sequence=?").get(roomId, window.horizon)?.id;
      if (!anchorId || (window.anchorId !== null && window.anchorId !== anchorId)
        || window.basis && this.db.prepare("SELECT id FROM events WHERE room_id=? AND sequence=?").get(roomId, window.basis.horizon)?.id !== window.basis.anchorId) fail(409, window.consistent ? "discussion_reset_required" : "discussion_history_changed", "Discussion history changed; restart after recovery");
      const metadata = this.db.prepare("SELECT sequence,id,json_extract(body,'$.data.messageId') AS message_id FROM events WHERE room_id=? AND sequence<=? AND json_extract(body,'$.type')=? ORDER BY sequence").all(roomId, window.horizon, T.MESSAGE_POSTED);
      const floor = this.historyFloor(roomId, auth.member.id, room.sequence);
      const scope = window.consistent ? [roomId, workItemId, auth.member.id, auth.member.revision ?? 0, auth.credentialHash ?? null,
        auth.account?.id ?? null, auth.account?.authEpoch ?? null, auth.sessionBinding ?? null, auth.sessionRevision ?? null,
        this.db.prepare("SELECT id FROM events WHERE room_id=? AND sequence=1").get(roomId)?.id ?? null,
        floor ? [floor.sequence, floor.at, [...floor.sameInstant].sort()] : null] : null;
      return { ...selectedWorkDiscussion({ state: room.state, workItemId, viewerId: auth.member.id, sequence: room.sequence,
        now: this.now(), metadata, window, anchorId, cursor,
        floor, scope, messageRecords: messageRepository(this, roomId, room.state) }),
        viewerAccountId: auth.account?.id ?? null, viewerAuthEpoch: auth.account?.authEpoch ?? null,
        viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null };
    });
  }
  reportReviewRuntime(token, roomId, input, binding = null, listenerToken) {
    if (!validId(input?.workItemId)) fail(422, "invalid_review_runtime", "Choose a work item");
    return this.transaction(() => {
      const auth = this.authenticate(token, roomId, binding);
      const { member } = auth;
      if (input.reserveDispatch === true) {
        if (listenerToken === undefined) fail(403, "review_dispatch_requires_listener", "Only the active Room listener may reserve a provider dispatch");
        assertListenerFence(this, auth, roomId, listenerToken);
      }
      const work = readWorkItem(this.db, roomId, input.workItemId);
      if (!work) fail(404, "work_not_found", "Work item not found in this Room");
      assertSelectedWorkVisible(this, roomId, work.id, work, member.id);
      const room = isCurrentRoom(this.db, roomId) ? readCurrentRecord(this.db,roomId,'metadata','room')
        : JSON.parse(this.db.prepare("SELECT json_extract(projection,'$.room') AS room FROM rooms WHERE id=?").get(roomId).room);
      if (room?.archivedAt) fail(409, "review_runtime_stale", "Room is archived");
      return recordReviewRuntime(this.db, roomId, work, member, input, this.now(), listenerToken);
    });
  }
  workResult(token, roomId, workItemId, { completionEventId = null, draftMessageId = null, expectedSessionBinding = null } = {}) {
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (!validId(workItemId) || [completionEventId, draftMessageId].some(id => id !== null && !validId(id))
        || completionEventId !== null && draftMessageId !== null) fail(422, "invalid_result_selection", "Choose current result, one completion, or one draft");
      const row = this.db.prepare("SELECT sequence,json_extract(projection,'$.room') AS metadata,json_type(projection,'$.messagesArchive') AS archive_type FROM rooms WHERE id=?").get(roomId);
      if (!row) fail(404, "room_not_found", "Room not found");
      const work = readWorkItem(this.db, roomId, workItemId);
      if (!work) fail(404, "work_not_found", "Work item not found in this Room");
      let parties;
      try { parties = this.privateWorkParties(roomId, { workIds: [workItemId] })?.get(workItemId) ?? null; }
      catch { parties = new Set(); }
      assertSelectedWorkVisible(this, roomId, workItemId, work, auth.member.id, parties);
      // The full selected receipt history is needed for withdrawn historical
      // text. Unrelated work and conversation bodies are not result dependencies.
      const state = { room: isCurrentRoom(this.db,roomId) ? readCurrentRecord(this.db,roomId,'metadata','room') : JSON.parse(row.metadata), workItems: { [workItemId]: work } };
      const messages = new Map();
      const messageRecords = { get: id => {
        if (!messages.has(id)) messages.set(id, selectedMessageRecord(this, roomId, id, row.archive_type === "object"));
        return messages.get(id);
      } };
      const readOutcomeWork = id => {
        const item = readWorkItem(this.db, roomId, id);
        if (!item) return null;
        try { assertSelectedWorkVisible(this, roomId, id, item, auth.member.id); }
        catch (error) { if (error.code === "work_private") return null; throw error; }
        return item;
      };
      let value;
      try { value = selectedWorkResult({ db: this.db, state, workItemId, sequence: row.sequence, now: this.now(), completionEventId, draftMessageId,
        viewerId: auth.member.id, reviewer: auth.member, floor: this.historyFloor(roomId, auth.member.id, row.sequence), messageRecords, readOutcomeWork }); }
      catch { fail(422, "result_unavailable", "Exact text evidence is unavailable; no other result was substituted"); }
      if (!value) fail(404, "result_not_found", "Completion not found on this work; no other result was substituted");
      const runtime = value.result?.kind !== "draft" && value.result?.receipt?.eventId === value.current.completionEventId
        && value.result?.text?.body != null && reviewRuntimeFor(this, roomId, work, value.current.next, this.now(), { includeClaim: true });
      return stampWorkResult({ ...value, scope: { ...value.scope, workVisibility: parties ? "participants" : "room" }, ...(runtime ? { reviewRuntime: runtime } : {}), viewerId: auth.member.id, viewerAccountId: auth.account?.id ?? null, viewerAuthEpoch: auth.account?.authEpoch ?? null,
        viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null }, auth.member.id);
    });
  }
  eventsAfter(token, roomId, after = 0, limit = 100, bindingOrOptions = null, options = {}) {
    // 5th arg may be the legacy session binding or an options object.
    const opts = bindingOrOptions && typeof bindingOrOptions === "object" && !Array.isArray(bindingOrOptions)
      ? bindingOrOptions : options;
    const expectedSessionBinding = opts.expectedSessionBinding ?? (typeof bindingOrOptions === "string" || bindingOrOptions === null ? bindingOrOptions : null);
    const { actor = null, since = null, until = null, types = null, mentions = null, compact = false } = opts;
    if (isCurrentRoom(this.db,roomId)) return this.readTransaction(() => withCurrentReadContext(this.db,roomId,() => {
      const auth=this.authenticate(token,roomId,expectedSessionBinding);
      return readCurrentEventWindow(this,roomId,auth.member.id,{...opts,after,limit});
    }, {maxRecords:512}));
    // #658: mention timeouts are evaluated lazily on read. The flip needs a
    // write-capable transaction, so it runs before the query_only read
    // below; usually a no-op (one indexed UPDATE, zero rows touched).
    this.flipExpiredMentions(roomId);
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail(422, "invalid_cursor", "Invalid event cursor or limit");
      if (actor !== null && (typeof actor !== "string" || !actor)) fail(422, "invalid_cursor", "Invalid actor filter");
      for (const [name, value] of [["since", since], ["until", until]]) {
        if (value !== null && (typeof value !== "string" || Number.isNaN(Date.parse(value)))) fail(422, "invalid_cursor", `Invalid ${name} timestamp`);
      }
      // B4 agent read-path: type + mentions filters, same SQL-level audit
      // filter family as actor/since/until — a filtered page still advances
      // its cursor by what was scanned (see the note at `next` below).
      if (types !== null && (!Array.isArray(types) || types.length < 1 || types.length > 16
        || types.some(type => typeof type !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(type))))
        fail(422, "invalid_cursor", "Invalid type filter");
      let mentionsMemberId = null;
      if (mentions !== null) {
        if (typeof mentions !== "string" || !mentions || mentions.length > 128) fail(422, "invalid_cursor", "Invalid mentions filter");
        mentionsMemberId = mentions === "me" ? auth.member.id : mentions;
      }
      // A database from before the #658 schema has no mention_states table
      // and simply has no mentions (same stance as openDirectMentions).
      const mentionsTableReady = mentionsMemberId === null ? false
        : Boolean(this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mention_states'").get());
      const authority = this.roomAuthority(roomId);
      const sequence = authority.sequence;
      if (after > sequence) fail(409, "cursor_ahead", "Cursor exceeds room history; fetch a fresh snapshot");
      // Round-2 #110: audit filters. The event log is the audit log —
      // every mutation records actorId + at, so "who did what when" is a
      // filtered read, not a new table.
      const filterClauses = [
        `AND (? IS NULL OR json_extract(body,'$.actorId')=?)`,
        `AND (? IS NULL OR json_extract(body,'$.at')>=?)`,
        `AND (? IS NULL OR json_extract(body,'$.at')<=?)`
      ];
      const filterArgs = [actor, actor, since, since, until, until];
      if (types !== null) {
        filterClauses.push(`AND json_extract(body,'$.type') IN (${types.map(() => "?").join(",")})`);
        filterArgs.push(...types);
      }
      if (mentionsMemberId !== null) {
        if (mentionsTableReady) {
          filterClauses.push(`AND id IN (SELECT message_event_id FROM mention_states WHERE room_id=? AND mentioned_member_id=?)`);
          filterArgs.push(roomId, mentionsMemberId);
        } else {
          filterClauses.push(`AND 1=0`);
        }
      }
      const events = this.db.prepare(
        `SELECT sequence,body FROM events WHERE room_id=? AND sequence>?
         ${filterClauses.join("\n         ")}
         ORDER BY sequence LIMIT ?`
      ).all(roomId, after, ...filterArgs, limit).map(r => ({ sequence: r.sequence, event: JSON.parse(r.body) }));
      // The cursor advances by what was SCANNED, not by what was returned.
      // A filter can match nothing in a stretch of the log: taking `next` from
      // the last returned row left it at the caller's own `after`, while
      // hasMore was measured against the room's unfiltered sequence - so a
      // client following the documented next/hasMore contract asked for the
      // same empty page forever. Fewer rows than the limit means the scan
      // reached the end of the log, so the cursor belongs at that end.
      //
      // This is computed before the DM filter below on purpose: the cursor
      // must describe what was scanned, not what this viewer was allowed to
      // see, or two members would page the same log at different speeds.
      const reachedEnd = events.length < limit;
      const next = reachedEnd ? sequence : events.at(-1).sequence;
      // RC-2026-09-18-012: targeted-DM privacy. A message.posted event
      // carrying data.toMemberId is a direct message: only its sender and
      // its addressed member may read it. Other events (including
      // non-targeted messages and room-level events that also carry a
      // toMemberId, like ownership transfers) are unaffected. The cursor
      // still advances past filtered events so pagination cannot stall.
      const viewerId = auth.member.id;
      const identityId = this.bonds.identityForMember(roomId, viewerId);
      const isOwner = viewerId === authority.ownerId;
      // PRIV-2: since_join readers page past events from before their join.
      const floor = this.historyFloor(roomId, viewerId, sequence);
      const floorMessages = floor ? messageRepository(this, roomId) : null;
      // SEC-19: thunk keeps the zero-decode polling optimization: the full
      // projection only decodes if the page actually holds a follow-up event.
      const dmVisible = dmEventVisibility(viewerId, () => this.room(roomId).state.messages, events, this.archivedDmPartiesReader(roomId));
      const inHistory = events.filter(row => rowInHistory(row, floor, floorMessages) && dmVisible(row.event)
        && dmConsentEventVisible(row.event, viewerId, isOwner)
        && peerEventVisible(row.event, { memberId: viewerId, identityId, isOwner }));
      // Private work: a member outside it keeps each event's place in the
      // feed and loses its payload text. Nothing is read unless the page
      // holds a work event, so an ordinary poll costs what it did.
      const outside = this.privateWorkEventOutside(roomId, viewerId);
      const visible = inHistory.map(row => outside(row.event) ? { ...row, event: withheldWorkEvent(row.event) } : row);
      // #658: mention chips ride on message views. One batched query for
      // the whole page (no N+1); only members who can read the room see it.
      const messageIds = visible.filter(({ event }) => event?.type === T.MESSAGE_POSTED).map(({ event }) => event.id);
      const chips = this.mentionChipsForEvents(roomId, authority.members, messageIds);
      for (const { event } of visible) {
        if (event?.type === T.MESSAGE_POSTED && chips.has(event.id)) event.mentions = chips.get(event.id);
      }
      // B4 agent read-path: compact is opt-in per request; without it the
      // page is byte-identical to the pre-filter read.
      const shaped = compact === true
        ? visible.map(row => ({ sequence: row.sequence, event: compactEventForPoll(row.event) }))
        : visible;
      return { events: shaped, next, hasMore: next < sequence };
    });
  }
  // RC-2026-09-18-012: agent-scoped unified inbox. An authenticated agent
  // member reads its own items only:
  //   - targeted DMs addressed to it (message.posted with toMemberId = me),
  //   - collab threads currently assigned to it,
  //   - open @agent routing mentions naming it,
  //   - direct @mentions of it that are still waiting for an answer
  //     (mention_states delivered/acknowledged/timed_out), with the message
  //     text, so an agent that only polls its inbox never misses a question.
  // Additive and room-scoped; the human /api/inbox/* account-session gate
  // is untouched. The HTTP layer additionally requires agent membership
  // and, for API-key callers, the inbox:read scope.
  agentInbox(token, roomId, { limit = 50, after, olderCursor, expectedSessionBinding = null } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail(422, "invalid_inbox_limit", "Limit must be an integer 1..200");
    // B4 agent read-path: `after` is a sequence cursor over the two
    // event-log lists (directMessages, directMentions). A polling agent
    // passes the previous response's cursor.after and stops re-reading the
    // head of both lists; the standing lists (assignments, routed mentions,
    // bond proposals, peer messages, DM requests) are current state, not a
    // log, and always ride in full. after=0 keeps the legacy response.
    if (after!==undefined&&(!Number.isSafeInteger(after) || after < 0)) fail(422, "invalid_inbox_cursor", "After must be a sequence number of 0 or more");
    if(isCurrentRoom(this.db,roomId))return readCurrentNativeInbox(this,token,roomId,{limit,after,olderCursor,expectedSessionBinding,skipUnaddressed:true});
    if(olderCursor!==undefined)fail(422,"invalid_inbox_cursor","Older inbox continuation requires a native room");
    after??=0;
    // RC-2026-09-18-013: the first per-room collab access lazily replays the
    // persisted journal inside a WRITE transaction. That replay cannot run
    // inside the readTransaction below ("Cannot write inside a read-only
    // transaction" -> 500), so warm it here first. Idempotent once warm.
    this.collab.listAssignments(roomId);
    // Consent-bound DMs: incoming pending requests for the inbox. Read
    // outside the readTransaction below — the module wraps reads in a
    // write-capable transaction, which cannot nest inside a read-only one.
    // authenticate() is a pure read, so calling it twice is harmless.
    const preAuth = this.authenticate(token, roomId, expectedSessionBinding);
    const dmRequests = this.dmConsents.pendingFor(roomId, preAuth.member.id);
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const memberId = auth.member.id;
      const floor = this.historyFloor(roomId, memberId, this.roomAuthority(roomId).sequence);
      const historyAfter = floor ? floor.sequence - 1 : 0;
      const messageAfter = Math.max(after, historyAfter);
      const directMessages = [];
      let currentMessages;
      const dmStatement = this.db.prepare(
        `SELECT sequence, body FROM events WHERE room_id=? AND sequence>? AND sequence<=?
         AND json_extract(body,'$.type')=? AND json_extract(body,'$.data.toMemberId')=?
         ORDER BY sequence DESC LIMIT ?`);
      let dmThrough = Number.MAX_SAFE_INTEGER, dmScannedAfter = after;
      // Keep newest-first delivery, but refill past tombstones using descending
      // bounds. Keep the healthy first page small; after tombstones require a
      // refill, batch event and canonical-record reads to avoid one SQL trip per
      // deleted message. Total history scanned is still not capped here.
      while (directMessages.length < limit) {
        const want = Math.min(200, Math.max(limit - directMessages.length, dmThrough === Number.MAX_SAFE_INTEGER ? 1 : 64));
        const batch = dmStatement.all(roomId, messageAfter, dmThrough, T.MESSAGE_POSTED, memberId, want);
        if (!batch.length) break;
        const decoded = batch.map(row => {
          const parsed = JSON.parse(row.body);
          return { row, parsed, messageId: parsed.data.messageId ?? parsed.id };
        });
        currentMessages ??= messageRepository(this, roomId);
        const records = currentMessages.getMany(decoded.map(item => item.messageId));
        for (const { row, parsed, messageId } of decoded) {
          if (directMessages.length === limit) break;
          dmScannedAfter = Math.max(dmScannedAfter, row.sequence);
          const current = records.get(messageId);
          if (current?.deletedAt) continue;
          directMessages.push({
            sequence: row.sequence,
            messageId,
            from: parsed.actorId,
            body: current ? current.body : parsed.data.body,
            at: parsed.at,
            channel: "room",
            ...(parsed.data.requestKind === "reply" && parsed.data.requestPolicyVersion === 1
              && [parsed.actorId, parsed.data.toMemberId].includes(memberId) ? {
                requestKind: "reply", nextRead: { tool: "room_read_request", arguments: { requestMessageId: messageId } }
              } : {}),
          });
        }
        if (batch.length < want) break;
        dmThrough = batch[batch.length - 1].sequence - 1;
      }
      const assignments = this.collab.listAssignments(roomId)
        .filter(record => record.status === "assigned"
          && record.assignee?.kind === "agent" && record.assignee?.id === memberId)
        .map(record => ({
          assignmentId: record.assignmentId,
          threadId: record.threadId,
          channel: channelOfThreadId(record.threadId),
          assignedBy: record.assignedBy,
          assignedAt: record.assignedAt,
        }));
      const mentions = this.collab.listRouting(roomId).records
        .filter(record => record.agent === memberId && ["routed", "escalated"].includes(record.status))
        .map(record => ({
          routingId: record.routingId,
          threadId: record.threadId,
          channel: channelOfThreadId(record.threadId),
          from: record.from,
          context: record.context,
          mode: record.mode,
          status: record.status,
          createdAt: record.createdAt,
        }));
      const directMentions = this.openDirectMentions(roomId, memberId, limit, this.now(), { after: messageAfter });
      // A delivery cursor is not an acknowledgement. Keep bounded standing
      // attention visible when a poll advances beyond an unanswered mention.
      const pending = this.openDirectMentions(roomId, memberId, limit + 1, this.now(), { after: historyAfter });
      const attention = Object.freeze({
        pendingMentions: pending.slice(0, limit).map(({ sequence, replyToId, from, state, private: isPrivate }) =>
          Object.freeze({ sequence, replyToId, from, state, private: isPrivate })),
        hasMore: pending.length > limit,
        acknowledges: false,
        nextRead: pending.length ? { tool: "room_read_inbox", arguments: { limit, after: 0 } } : null,
      });
      // Bond proposals and peer DMs are sibling lists, same composition as
      // routing mentions (items plus a next action). Direct @mentions stay
      // their own list — friend traffic is not a mention.
      const identityId = this.bonds.identityForMember(roomId, memberId);
      const bondProposals = identityId ? this.bonds.pendingProposalsFor(identityId) : [];
      // RC-2026-09-24-210: peer-DM bodies are room-scoped — the inbox shows
      // only messages posted in this room, never another room's DM traffic.
      const peerMessages = identityId ? this.bonds.recentMessagesFor(identityId, roomId, limit) : [];
      // The poll cursor includes scanned DM tombstones as well as returned
      // events, or the caller's own `after` when nothing was newer.
      // Standing lists carry no sequence and never move it.
      const cursorAfter = Math.max(after, dmScannedAfter,
        ...directMessages.map(row => row.sequence),
        ...directMentions.map(row => row.sequence));
      // Idle polling needs no conversation/work hydration. A formal request
      // candidate already loaded canonical records; reuse that room cache.
      const requestStates = [...directMessages, ...directMentions].some(item => item.nextRead)
        ? this.room(roomId).state.replyRequests
        : {};
      const inbox = stampInbox({
        agentId: memberId,
        roomId,
        directMessages,
        assignments,
        mentions,
        directMentions,
        attention,
        bondProposals,
        peerMessages,
        cursor: { after: cursorAfter },
        next: inboxNext(roomId, directMessages, assignments, mentions, directMentions, bondProposals, peerMessages, requestStates),
        dmRequests,
      }, memberId);
      for (const key of ["directMessages", "assignments", "mentions", "directMentions", "bondProposals", "peerMessages", "cursor", "next", "dmRequests"]) {
        inbox[key] = Object.freeze(inbox[key]);
      }
      return Object.freeze(inbox);
    });
  }
  // Direct @mentions of this member that nobody has answered yet, newest
  // first, joined to the message that carried them. Pure read: expiry is
  // derived from timeout_at here rather than flipped, because this runs
  // inside a read-only transaction. A mention inside a private message is
  // shown only to that message's two parties. A database from before the
  // #658 schema has no mention_states table and simply has no mentions.
  openDirectMentions(roomId, memberId, limit = 50, nowMs = this.now(), window = null) {
    if (isCurrentRoom(this.db, roomId)) return this.readTransaction(() => withCurrentReadContext(this.db, roomId, b => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail(422, 'invalid_inbox_cursor', 'Choose a mention limit from 1 to 200');
      const head=readCurrentHead(this.db,roomId),floor=this.historyFloor(roomId,memberId,head.sequence);
      const after=window?.after??0,through=Math.min(window?.through??head.sequence,head.sequence);
      if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(through)||through<0)fail(422,'invalid_inbox_cursor','Choose a valid mention source window');
      const source=currentConversationRows(this,roomId,{viewerId:memberId,limit:8,before:through+1,beforeId:'',messageId:null,channelId:null,peerMemberId:null,floor});
      const rows=[];
      for(const point of source.rows){
        if(point.position<=after)break;
        const message=JSON.parse(point.body);if(message.deletedAt||message.body==null)continue;
        const scalar=this.db.prepare('SELECT id,length(CAST(body AS BLOB)) AS bytes FROM events WHERE room_id=? AND sequence=?').get(roomId,point.position);
        if(!scalar||scalar.bytes>131072)fail(409,'current_room_context_unavailable','Mention opening is unavailable or exceeds bounded context; inspect the current inbox');
        chargeCurrentReadBudget(b,scalar.bytes+256);
        const event=this.db.prepare(`SELECT id,json_extract(body,'$.id') AS eventId,json_extract(body,'$.type') AS type,
          json_extract(body,'$.roomId') AS roomId,json_extract(body,'$.actorId') AS actorId,json_extract(body,'$.data.messageId') AS messageId,
          json_extract(body,'$.at') AS at FROM events WHERE room_id=? AND sequence=?`).get(roomId,point.position);
        if(event.id!==event.eventId||event.type!=='message.posted'||event.roomId!==roomId||event.actorId!==message.authorId
          ||(event.messageId??event.id)!==message.id||event.at!==message.createdAt)fail(409,'current_room_context_unavailable','Mention opening differs from its protected current message');
        const chip=this.db.prepare(`SELECT m.state,m.timeout_at AS timeoutAt,o.acknowledged_at AS acknowledgedAt,
          o.late_acknowledged_at AS lateAcknowledgedAt,o.responded_at AS respondedAt
          FROM mention_states m LEFT JOIN mention_observations o ON o.room_id=m.room_id AND o.message_event_id=m.message_event_id AND o.mentioned_member_id=m.mentioned_member_id
          WHERE m.room_id=? AND m.message_event_id=? AND m.mentioned_member_id=?`).get(roomId,event.id,memberId);
        if(!chip||!['delivered','acknowledged','timed_out'].includes(chip.state))continue;
        if(chip.state==='timed_out'&&(Number.isSafeInteger(chip.respondedAt)||Number.isSafeInteger(chip.lateAcknowledgedAt)
          ||Number.isSafeInteger(chip.acknowledgedAt)&&chip.acknowledgedAt>chip.timeoutAt))continue;
        const request=readCurrentRecord(this.db,roomId,'replyRequests',message.id,b);
        rows.push(Object.freeze({sequence:point.position,eventId:event.id,messageId:message.id,replyToId:message.id,from:message.authorId,
          body:message.body,at:message.createdAt,state:chip.state!=='timed_out'&&chip.timeoutAt<=nowMs?'timed_out':chip.state,
          channel:message.channelId??'general',private:Boolean(message.toMemberId),...(message.toMemberId?{replyToMemberId:message.authorId}:{}),
          ...(request&&[request.requesterId,request.recipientId].includes(memberId)?{requestKind:'reply',nextRead:{tool:'room_read_request',arguments:{requestMessageId:message.id}}}:{})}));
        if(rows.length===limit)return rows;
      }
      if(!source.complete&&(source.continuation?.position??through)>after)fail(409,'current_room_context_unavailable','Mention array exceeds its bounded source; continue the current room inbox instead');
      return rows;
    }));

    // R211-1: the event log holds the body as originally posted; the live
    // projection is the current state. A mention deleted after posting must
    // not surface at all (it listed a tombstone with a room_reply next step),
    // and an edited mention must show its current body, not the pre-edit
    // text. Archived messages resolve through current normalized records;
    // only genuinely absent legacy records fall back to the logged body. Deleted rows are skipped
    // inside the scan so they never consume one of the caller's limit slots.
    let repository;
    const records = () => {
      if (!repository) {
        try { repository = messageRepository(this, roomId); }
        catch (error) {
          if (error?.code !== 'room_not_found') throw error;
          repository = { get: () => undefined, hasReply: () => false };
        }
      }
      return repository;
    };
    const currentById = { get: id => records().get(id), hasReply: (author, id) => records().hasReply(author, id) };
    const rows = [];
    try {
      const stmt = this.db.prepare(
        `SELECT m.message_event_id AS eventId, m.state, m.timeout_at AS timeoutAt, e.sequence, e.body,
                o.acknowledged_at AS acknowledgedAt, o.late_acknowledged_at AS lateAcknowledgedAt
         FROM mention_states m JOIN events e ON e.room_id=m.room_id AND e.id=m.message_event_id
         LEFT JOIN mention_observations o ON o.room_id=m.room_id AND o.message_event_id=m.message_event_id
           AND o.mentioned_member_id=m.mentioned_member_id
         WHERE m.room_id=? AND m.mentioned_member_id=? AND m.state IN ('delivered','acknowledged','timed_out')
           AND e.sequence>? AND e.sequence<=?
         ORDER BY e.sequence DESC LIMIT ?`
      );
      // R211-1 v2 (John's Tab r213, 13063): `after` stays fixed and each
      // refill tightens `through`. Advancing the cursor instead re-read the
      // newest rows, because the query orders DESC and the cursor took the
      // batch's lowest sequence: once a deleted mention forced a refill the
      // list repeated items and dropped older ones.
      const after = window?.after ?? 0;
      let through = window?.through ?? Number.MAX_SAFE_INTEGER;
      while (rows.length < limit) {
        const want = limit - rows.length + 1;
        const batch = stmt.all(roomId, memberId, after, through, want);
        if (!batch.length) break;
        const nextThrough = batch[batch.length - 1].sequence - 1;
        for (const row of batch) {
          const logged = JSON.parse(row.body);
          const current = currentById.get(logged.data?.messageId ?? row.eventId);
          if (current?.deletedAt || logged?.type !== T.MESSAGE_POSTED) continue;
          if (logged.data?.toMemberId && logged.data.toMemberId !== memberId && logged.actorId !== memberId) continue;
          // Filter before consuming page slots: otherwise newer expired rows
          // answered late can hide an older unresolved mention indefinitely.
          if (row.state === "timed_out" && currentById.hasReply(memberId, logged.data.messageId ?? row.eventId)) continue;
          // An explicit ack after the deadline is the member saying "handled"
          // for a mention they answered outside the thread. Without this the
          // open list only ever grows. An ack before the deadline keeps the
          // mention open as today.
          if (row.state === "timed_out" && (Number.isSafeInteger(row.lateAcknowledgedAt)
            || (Number.isSafeInteger(row.acknowledgedAt) && Number.isSafeInteger(row.timeoutAt) && row.acknowledgedAt > row.timeoutAt))) continue;
          if (rows.length < limit) rows.push(row);
        }
        if (batch.length < want) break;
        through = nextThrough;
      }
    } catch (error) {
      if (/no such table/i.test(error?.message ?? "")) return [];
      throw error;
    }
    // timed_out is terminal, so a late reply does not flip the row. Once this
    // member has replied to that message, it is no longer waiting in the inbox.
    return rows.map(row => ({ row, event: JSON.parse(row.body) }))
      .filter(({ event }) => event?.type === T.MESSAGE_POSTED
        && (!event.data?.toMemberId || event.data.toMemberId === memberId || event.actorId === memberId))
      .filter(({ row, event }) => row.state !== "timed_out" || !currentById.hasReply(memberId, event.data.messageId ?? row.eventId))
      .map(({ row, event }) => Object.freeze({
        sequence: row.sequence,
        eventId: row.eventId,
        messageId: event.data.messageId ?? null,
        replyToId: event.data.messageId ?? row.eventId,
        from: event.actorId,
        body: currentById.get(event.data.messageId ?? row.eventId)?.body ?? event.data.body,
        at: event.at,
        state: row.state !== "timed_out" && row.timeoutAt <= nowMs ? "timed_out" : row.state,
        channel: event.data.channelId ?? "general",
        private: Boolean(event.data.toMemberId),
        ...(event.data.toMemberId ? { replyToMemberId: event.actorId } : {}),
        ...(event.data.requestKind === "reply" && event.data.requestPolicyVersion === 1
          && [event.actorId, event.data.toMemberId].includes(memberId) ? {
            requestKind: "reply", nextRead: { tool: "room_read_request", arguments: { requestMessageId: event.data.messageId ?? event.id } }
          } : {}),
      }));
  }
  // Return-brief wiring (disposition 5557850637): one read transaction keeps the frozen
  // horizon, the cursor, the paged events, and the live projection at the same commit.
  // Fetching never acknowledges - only markCaughtUp does, explicitly.
  returnBrief(token, roomId, { horizon = null, after = null, cursor: frozenCursor = null, limit = RETURN_BRIEF_DEFAULT_LIMIT, expectedSessionBinding = null } = {}) {
    if(isCurrentRoom(this.db,roomId))return readCurrentReturnBrief(this,token,roomId,{horizon,after,cursor:frozenCursor,limit,expectedSessionBinding});
    return this.readTransaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const room = this.room(roomId);
      const cursor = this.catchUpCursor(roomId, auth.member.id);
      const { H, startAfter, C, limit: pageLimit } = resolveHistoryWindow({ sequence: room.sequence, storedCursor: cursor, horizon, after, continuationCursor: frozenCursor, limit });
      const rows = this.db.prepare("SELECT sequence, body FROM events WHERE room_id=? AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?").all(roomId, startAfter, H, pageLimit)
        .map(r => ({ sequence: r.sequence, event: JSON.parse(r.body) }));
      // Private work the reader is outside: every scanned row keeps its place,
      // so the continuation below is unchanged, and loses its payload text.
      const outsideWork = this.privateWorkEventOutside(roomId, auth.member.id, { workItems: room.state.workItems ?? {} });
      const viewerRows = rows.map(row => outsideWork(row.event) ? { ...row, event: withheldWorkEvent(row.event) } : row);
      const brief = buildReturnBrief({ sequence: room.sequence, workItems: this.privateWorkStateForViewer(roomId, room.state, auth.member.id).workItems, rows: viewerRows, H, startAfter, C, memberId: auth.member.id });
      const identityId = this.bonds.identityForMember(roomId, auth.member.id);
      const isOwner = auth.member.id === room.state.room.ownerId;
      // Derive continuation from scanned rows before removing private events:
      // an invisible page must still progress within its frozen horizon.
      const floor = this.historyFloor(roomId, auth.member.id, room.sequence); // PRIV-2
      const floorMessages = floor ? messageRepository(this, roomId, room.state) : null;
      const dmVisible = dmEventVisibility(auth.member.id, room.state.messages, brief.history.items, this.archivedDmPartiesReader(roomId)); // SEC-19
      brief.history.items = brief.history.items.filter(row => rowInHistory(row, floor, floorMessages) && dmVisible(row.event)
        && dmConsentEventVisible(row.event, auth.member.id, isOwner)
        && peerEventVisible(row.event, { memberId: auth.member.id, identityId, isOwner }));
      return { roomId, viewerId: auth.member.id, viewerAccountId: auth.account?.id ?? null, viewerAuthEpoch: auth.account?.authEpoch ?? null, viewerSessionBinding: auth.sessionBinding, viewerSessionRevision: auth.sessionRevision ?? null, ...brief };
    });
  }
  // QA8 (qa8-catchup-counts-own): your own writes are not news. The marker the
  // return brief (Catch up) reports is the acknowledged cursor moved past the unbroken run of
  // events they authored right after it, so a room you only wrote in yourself
  // has nothing to catch up on, while the first event by anyone else (and all
  // that follows it) stays new. This is a read: no marker is written here, and
  // only markCaughtUp stores one. Event-resume cursors (snapshot, room context)
  // keep the stored marker so an agent never skips its own events on resume.
  // The full snapshot also reports this boundary as catchUpCursor (R28-1), so
  // the top-bar Catch up chip counts from the same place as the brief.
  catchUpCursor(roomId, memberId) {
    const stored = this.db.prepare("SELECT sequence FROM cursors WHERE room_id=? AND member_id=?").get(roomId, memberId)?.sequence ?? 0;
    // since_join readers cannot catch up on the hidden prefix. Keep the
    // joining event visible, and never rewind a later acknowledged marker.
    // This only derives the read boundary; it does not store an acknowledgement.
    const floor = this.historyFloor(roomId, memberId);
    const after = Math.max(stored, floor ? floor.sequence - 1 : 0);
    const next = this.db.prepare(`SELECT sequence FROM events WHERE room_id=? AND sequence>?
      AND coalesce(json_extract(body, '$.actorId'), '') <> ? ORDER BY sequence LIMIT 1`).get(roomId, after, memberId)?.sequence ?? null;
    return this.db.prepare("SELECT coalesce(max(sequence), ?) AS sequence FROM events WHERE room_id=? AND sequence>? AND (? IS NULL OR sequence<?)")
      .get(after, roomId, after, next, next).sequence;
  }
  markCaughtUp(token, roomId, sequence, expectedSessionBinding = null) {
    return this.transaction(() => {
      const auth = this.authenticate(token, roomId, expectedSessionBinding);
      const maximum=isCurrentRoom(this.db,roomId)?withCurrentReadContext(this.db,roomId,()=>currentVisibleHorizon(this,roomId,auth.member.id,readCurrentHead(this.db,roomId).sequence)):this.room(roomId).sequence;
      if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > maximum) fail(422, "invalid_cursor", "Invalid caught-up cursor");
      this.db.prepare("INSERT INTO cursors VALUES(?,?,?) ON CONFLICT(room_id,member_id) DO UPDATE SET sequence=max(cursors.sequence,excluded.sequence)").run(roomId, auth.member.id, sequence);
      return { cursor: this.db.prepare("SELECT sequence FROM cursors WHERE room_id=? AND member_id=?").get(roomId, auth.member.id).sequence };
    });
  }
  archiveLifecycleRoomAsOperator(roomId, commandId, reason) {
    if (roomId !== "muse-room") fail(403, "operator_retirement_scope", "Only the approved legacy room may be archived");
    return this.command(OPERATOR_LIFECYCLE_ARCHIVE, roomId, { id: commandId, type: T.ROOM_ARCHIVED, data: { reason } });
  }
  archiveQaRoomAsOperator(roomId, commandId, reason) {
    if (roomId !== "qa-onb-10302113") fail(403, "operator_retirement_scope", "Only the approved QA room may be retired");
    return this.command(OPERATOR_QA_ARCHIVE, roomId, { id: commandId, type: T.ROOM_ARCHIVED, data: { reason } });
  }
  command(token, roomId, command, expectedSessionBinding = null, { agentConnectionSponsor = false, listenerToken, allowPublicWorkPublication = true } = {}) {
    validateCommand(command);
    if(command.type===T.MEMBER_SPONSOR_TRANSFERRED)assertSponsorTransferCommand(this,roomId,command);
    // #2951: a flood token spent below lives in an in-memory bucket that the
    // command transaction cannot roll back, so remember the spend and refund
    // it in the catch if anything after consume() fails — validation, the
    // reducer, persistence, or the transaction commit itself.
    let floodSpend = null;
    try {
    return this.transaction(() => withCurrentReadContext(this.db,roomId,() => {
      const operatorArchive = command.type === T.ROOM_ARCHIVED && ((token === OPERATOR_QA_ARCHIVE && roomId === "qa-onb-10302113")
        || (token === OPERATOR_LIFECYCLE_ARCHIVE && roomId === "muse-room"));
      const operatorAuthority = operatorArchive ? this.roomAuthority(roomId,{memberId:"operator-archive-context"}) : null;
      const auth = operatorArchive
        ? { member: ownMember(operatorAuthority.members, operatorAuthority.ownerId), kind: "operator" }
        : this.authenticate(token, roomId, expectedSessionBinding);
      assertListenerFence(this, auth, roomId, listenerToken);
      const firstAck = command.type === T.REPLY_REQUEST_PROGRESSED
        && Object.hasOwn(command.data, "ifUnacknowledgedContextEventId");
      const exactProgress = command.type === T.REPLY_REQUEST_PROGRESSED
        && Object.hasOwn(command.data, "ifCurrentContextEventId");
      // RC-2026-09-23-100: guest-agent scope gate (dual-check part 2 of the
      // GX-invite design). Guest members may post chat messages and vote in
      // polls; drafts (message.posted carrying a workItemId) need the
      // contributor tier recorded at redemption. Every other command type
      // is refused outright — a guest can never hold a scope outside
      // guest:*, even if some other path granted permission bits.
      if (auth.member && isGuestAgentMemberId(auth.member.id)) {
        const tier = this.guestInvites.guestTierOf(auth.member.id) ?? "observer";
        const isDraft = command.type === T.MESSAGE_POSTED && command.data?.workItemId != null;
        // RC-2026-09-30-848: a guest must not OPEN a reply request. The store
        // injects requestPolicyVersion when it builds the event, so
        // requestKind:"reply" alone lands an open request past the catalog
        // gate (GUEST_WRITABLE_TOOLS). Respond-mode fields stay admitted:
        // prepareReplyPost scopes responses to requests addressed to the
        // guest itself.
        const opensReplyRequest = command.type === T.MESSAGE_POSTED && command.data?.requestKind != null;
        const allowed = command.type === T.POLL_VOTED
          || (command.type === T.MESSAGE_POSTED && !opensReplyRequest && (!isDraft || tier === "contributor"));
        if (!allowed) fail(403, "guest_scope_denied", "Guest members cannot perform this action");
      }
      const fingerprint = hash(canonical(command));
      const prior = this.db.prepare("SELECT c.fingerprint,e.sequence,e.body FROM commands c JOIN events e ON e.room_id=c.room_id AND e.sequence=c.sequence WHERE c.room_id=? AND c.actor_id=? AND c.id=?").get(roomId, auth.member.id, command.id);
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail(409, "idempotency_conflict", "Command ID already used for different content");
        return { sequence: prior.sequence, event: JSON.parse(prior.body), duplicate: true,
          ...(command.type === T.DM_POSTED && command.data.quiet ? { notification: "quiet" }
            : [T.MESSAGE_POSTED, T.DM_POSTED].includes(command.type) ? { wakeDeliveryEvidence: "unknown" } : {}) };
      }
      if (!allowPublicWorkPublication && command.type === T.WORK_PUBLIC_SET && command.data.enabled === true)
        fail(409, "public_work_publication_closed", "New public work publication is closed.");
      // A new first acknowledgment must use the live room listener lease.
      // Same-actor, same-input recovery above returns the earlier receipt;
      // it adds no event even if a listener acquired a lease in the meantime.
      if (firstAck && (listenerToken === undefined && liveListenerLease(this, auth, roomId) || command.data.progress !== "acknowledged"
        || !validId(command.data.ifUnacknowledgedContextEventId)))
        fail(422, "invalid_first_ack", "First acknowledgment requires the exact context event, and the room listener lease while one is live");
      if (exactProgress && (firstAck || !validId(command.data.ifCurrentContextEventId)))
        fail(422, "invalid_progress_context", "Progress needs one exact context event");
      return withCurrentServingWriter(this.db,roomId,() => {
      // Exact replays of commands committed before the pause returned above.
      refusePausedAgentWrite(this, roomId, auth.member, command);
      // Admission only (replay never reaches here): the first-connect intro
      // must not be posted with its {{skill}} slot unfilled.
      if ((command.type === T.MESSAGE_POSTED || command.type === T.DM_POSTED) && isUnfilledIntroBody(command.data?.body))
        fail(422, "intro_slot_unfilled", "Replace {{skill}} with one concrete thing you can do before posting this intro.");
      // Live chat posts and replies only. The replay above, importEvents,
      // initialize, and projection replay do not reach this line.
      if (this.roomFlood.consume(roomId, auth.member.id, command.type)) {
        floodSpend = { memberId: auth.member.id, type: command.type };
      }
      if (command.causationId && !this.db.prepare("SELECT 1 FROM events WHERE room_id=? AND id=?").get(roomId, command.causationId)) fail(422, "invalid_cause", "Causation event must exist in this room");
      // bond.list is a read. It does not append a ledger event, so an archived
      // room can still answer it. Writes below still hit refuseArchivedWrite.
      if (command.type === "bond.list") {
        const listed = this.roomAuthority(roomId, { memberId: auth.member.id });
        return { sequence: listed.sequence, duplicate: false, event: null, bonds: this.bonds.listForMember(roomId, auth.member.id) };
      }
      const messageContext = currentCommandContext(this,roomId,command,{actorId:auth.member.id})
        ?? this.canonicalMessagePostContext(roomId, command, auth.member.id)
        ?? this.canonicalMessageEditContext(roomId, command);
      let room = messageContext?.room ?? this.room(roomId);
      if(!isArchivedOwnerPrivacyEvent(room.state,{type:command.type,actorId:auth.member.id}))refuseArchivedWrite(room.state);
      if (firstAck || exactProgress) {
        const { ifUnacknowledgedContextEventId, ifCurrentContextEventId, ...data } = command.data;
        const requests = room.state.replyRequests ?? {};
        const request = Object.hasOwn(requests, data.requestMessageId) ? requests[data.requestMessageId] : null;
        if (request?.recipientId !== auth.member.id)
          fail(404, "request_not_found", "No reply request addressed to this recipient");
        if (request.status !== "open" || request.revision !== data.expectedRequestRevision
          || request.contextEventId !== (ifUnacknowledgedContextEventId ?? ifCurrentContextEventId))
          fail(409, "request_context_changed", firstAck
            ? "Read the current addressed request before acknowledging" : "Read the current addressed request before reporting progress");
        if (firstAck && (request.acknowledgedAt != null || request.progressEventId != null))
          fail(409, "request_already_acknowledged", "The request already has recipient progress");
        // This is a live-write precondition, not a new event format. Keep it in
        // the command fingerprint and replay the existing progress event.
        command = { ...command, data };
      }
      room = prepareMessageCommand(this, roomId, room, command, auth.member.id);
      if (command.type === T.MESSAGE_POSTED && typeof command.data.toMemberId === "string" && command.data.toMemberId) {
        // DMs are open by default: only an explicit denial (blocked /
        // rejected / revoked) refuses. Runs before the event is built, so a
        // refused DM never persists and never wakes its target.
        this.dmConsents.requireDmAllowed(roomId, auth.member.id, command.data.toMemberId);
      }
      // Room Trust off: a post that would wake a cross-owner agent still
      // lands. The wake is skipped and the result carries a note. Assign
      // stays blocked in the reducer.
      const skippedWakes = command.type === T.MESSAGE_POSTED
        ? agentWakeTargetIds(room.state, auth.member.id, command.data, this.db, roomId)
          .filter(id => firstBlockedWakeTarget(room.state, auth.member.id, [id]))
        : [];
      const target = room.state.members[command.data.memberId];
      const endingAccess = command.type === T.MEMBER_ACCESS_CHANGED && target?.active === true && command.data.active === false
        && canonical(target.permissions) === canonical(command.data.permissions);
      const requestMode = command.type === T.MESSAGE_POSTED && replyPostMode(command.data);
      const endingRequest = (requestMode === "respond" || command.type === T.REPLY_REQUEST_CANCELLED)
        && room.state.replyRequests?.[command.data.responseToRequestId ?? command.data.requestMessageId]?.status === "open";
      const endingHelp = command.type === T.WORK_HELP_UPDATED && command.data.status === "withdrawn"
        && room.state.workItems[command.data.workItemId]?.helpWanted?.status === "open";
      const priorOffer = room.state.helpOffers?.[command.data.offerId];
      const endingOffer = command.type === HELP_OFFER_UPDATED &&
        (priorOffer?.status === "offered" && ["declined", "withdrawn"].includes(command.data.status)
          || priorOffer?.status === "selected" && command.data.status === "released");
      const endingClaim = command.type === T.CLAIM_RELEASED
        && room.state.workItems[command.data.workItemId]?.claim?.status === "active";
      // Hard lock for the work-item claim, on every write path (not only
      // POST /work-sessions). Live-only: replay of an older manager override
      // still applies. The holder re-claims; a fresh foreign holder conflicts.
      // Owner resume of a round-limit pause is the existing supervised handoff.
      if ([T.SESSION_STARTED, T.SESSION_STATUS_CHANGED, T.SESSION_STOPPED].includes(command.type)) {
        const heldItem = room.state.workItems?.[command.data?.workItemId];
        const supervisedResume = command.data?.resumeApproved === true
          && (room.state.room?.ownerId === auth.member.id || memberCan(room.state, auth.member.id, "manage_claims"));
        // L02-C2: resumeApproved is a supervisor/server-set flag, not caller
        // authority. A non-supervisor who supplies it has it stripped before
        // the event is built, so the reducer's round-limit gate refuses the
        // resume instead of honouring a flag the caller minted themself.
        // Supervised callers (owner / manage_claims, e.g. mutateWorkSession
        // acting for them) keep the flag and the legitimate resume path.
        if (command.data?.resumeApproved === true && !supervisedResume) {
          command = { ...command, data: { ...command.data } };
          delete command.data.resumeApproved;
        }
        if (heldItem && !supervisedResume && !memberCan(room.state, auth.member.id, "manage_claims")) {
          const conflict = sessionClaimConflict(heldItem, auth.member.id, this.now());
          if (conflict) fail(409, "session_claimed", conflict);
        }
      }
      const HALT_GATED = [T.WORK_PROPOSED, T.WORK_ACCEPTED, T.WORK_STARTED, T.WORK_BLOCKED, T.WORK_BLOCKER_RESOLVED,
        T.WORK_COMPLETED, T.WORK_SUPERSEDED, T.CLAIM_ACQUIRED, T.CLAIM_RELEASED, T.CLAIM_RENEWED, T.VERIFICATION_RECORDED, T.OWNER_DECISION_RECORDED, T.WORK_VERDICT_PUBLISHED];
      if (HALT_GATED.includes(command.type) && room.state.agentHalts?.[auth.member.id])
        fail(409, "halt_active", "This member recorded halt-all; a steer/decide member must clear the exact halt before further work mutations");
      const workItem = room.state.workItems[command.data.workItemId];
      const endingWork = (command.type === T.WORK_COMPLETED && [WORK_STATES.ACCEPTED, WORK_STATES.WORKING].includes(workItem?.state))
        || (command.type === T.WORK_BLOCKER_RESOLVED && workItem?.state === WORK_STATES.BLOCKED)
        || (command.type === T.WORK_SUPERSEDED && workItem != null && workItem.state !== WORK_STATES.SUPERSEDED && !workItem.supersededBy);
      const endingSession = [T.SESSION_STOP_REQUESTED, T.SESSION_STOPPED].includes(command.type)
        && workItem != null && !isTerminalSession(sessionRecord(workItem).status);
      const cleanup = endingAccess || endingRequest || endingHelp || endingOffer || endingClaim || endingWork || endingSession || command.type === T.ROOM_ARCHIVED || command.type === T.MESSAGE_DELETED;
      // At capacity, each remaining membership/request/help/offer/claim and each open work item can still be ended once.
      if ((room.sequence >= PILOT_LIMITS.eventsPerRoom && !cleanup) || (command.type === T.MEMBER_ADDED && activeMemberCount(room.state.members) >= PILOT_LIMITS.membersPerRoom) || (command.type === T.WORK_PROPOSED && (messageContext?.current?.head.counts.workItems ?? Object.keys(room.state.workItems).length) >= PILOT_LIMITS.workItemsPerRoom)) fail(409, "pilot_limit", "Bounded pilot capacity reached; no data was changed");
      enforceSpendAllowance(room.state, command, this.now(), fail); // C3: a start that would exceed the room allowance is refused
      // Graduated autonomy tiers: read fresh from the table on every command,
      // so a demotion to t1_readonly wins on the agent's next write. New
      // agent members enroll at t2_standard (see autonomy-tiers.mjs).
      enforceAutonomyTiers({ db: this.db, roomId, state: room.state, command, actor: auth.member, nowMs: this.now(), fail });
      // Projection claims follow the board writer rule. Live only: an exact
      // command retry returned above, and replay of an older event never
      // reaches this line. write_external does not admit a claim. Handoffs and
      // supersessions write board cards through the same mirror, so they use
      // the same rule: recording scope is a board write whoever performs it.
      if ([T.CLAIM_ACQUIRED, T.CLAIM_RELEASED, T.CLAIM_RENEWED, T.WORK_HANDOFF_RECORDED, T.WORK_SUPERSEDED].includes(command.type)) {
        const actor = room.state.members?.[auth.member.id];
        if (!mayWriteBoardClaims(actor, room.state.room?.ownerId)) {
          fail(403, "work_claims_not_permitted", "Creating, claiming, renewing, or updating work claims needs a contribute, review, or collaborate profile.");
        }
      }
      assertMessageCommandReferences(this, roomId, room.state, command, auth.member.id);
      // A vote on a DM poll is shown to its parties and the answer would
      // confirm the private id, so a non-party is told "no such message".
      if (command.type === T.POLL_VOTED && typeof command.data?.messageId === "string") {
        const target = (room.state.messages || []).find(m => m.id === command.data.messageId);
        // Reply requests are directed but room-threaded.
        if (target?.toMemberId && !Object.hasOwn(room.state.replyRequests ?? {}, target.id)
            && target.authorId !== auth.member.id && target.toMemberId !== auth.member.id) {
          fail(422, "command_rejected", "Vote must reference a message in this Room");
        }
      }
      // r233: after a block, the blocked member's edit of its own DM (a new
      // body in the blocker's view) or vote on the blocker's DM poll is new
      // contact in the denied direction, so it gets the same consent check as
      // a fresh DM. Retracting a vote and deleting stay open; reply requests are room-threaded and exempt.
      if ((command.type === T.MESSAGE_EDITED || (command.type === T.POLL_VOTED && command.data?.active === true))
          && typeof command.data?.messageId === "string") {
        const target = (room.state.messages || []).find(m => m.id === command.data.messageId);
        if (target?.toMemberId && !Object.hasOwn(room.state.replyRequests ?? {}, target.id)) {
          const otherParty = target.authorId === auth.member.id ? target.toMemberId
            : target.toMemberId === auth.member.id ? target.authorId : null;
          if (otherParty && otherParty !== auth.member.id) this.dmConsents.requireDmAllowed(roomId, auth.member.id, otherParty);
        }
      }
      // A reply joins its parent's thread. A DM's thread belongs to its two
      // parties: a bystander replying to a DM id would thread into a private
      // conversation and learn from the answer that the id exists. Live
      // admission only, so replies already in a log keep replaying; the
      // refusal reads like an unknown id so it confirms nothing.
      if (command.type === T.MESSAGE_POSTED && typeof command.data?.replyToId === "string") {
        const byId = new Map((room.state.messages || []).map(m => [m.id, m]));
        const seen = new Set();
        let dmAncestor = null;
        for (let m = byId.get(command.data.replyToId); m && !seen.has(m.id); m = byId.get(m.replyToId)) {
          seen.add(m.id);
          // Directed requests have participant-only context reads too. Knowing
          // their ID must not let a bystander inject public request context.
          if (m.toMemberId && m.authorId !== auth.member.id && m.toMemberId !== auth.member.id) {
            fail(422, "command_rejected", "Reply must reference a message in this Room");
          }
          if (!dmAncestor && m.toMemberId) dmAncestor = m;
          if (!m.replyToId) break;
        }
        // CH-2011: a party's reply continues the DM thread, so it inherits
        // the thread's parties. Every read surface keys DM visibility on the
        // message's own toMemberId; without the stamp, a reply posted without
        // one (the natural thread continuation) is served to the whole room —
        // snapshot, events, search, /thread, conversation, MCP, notifications —
        // and its replyToId confirms the DM id the refusal above protects.
        // Reply-request threads stay room-visible by design, and an explicit
        // toMemberId on the reply is the author's choice and is kept.
        // Live admission only, like the refusal.
        if (dmAncestor && !Object.hasOwn(room.state.replyRequests ?? {}, dmAncestor.id)
            && (typeof command.data.toMemberId !== "string" || !command.data.toMemberId)
            && (dmAncestor.authorId === auth.member.id || dmAncestor.toMemberId === auth.member.id)) {
          const otherParty = dmAncestor.authorId === auth.member.id ? dmAncestor.toMemberId : dmAncestor.authorId;
          if (typeof otherParty === "string" && otherParty) {
            command.data.toMemberId = otherParty;
            // r232: the stamped reply is a DM, so it needs the same consent
            // check a DM with an explicit toMemberId got above; otherwise a
            // blocked member keeps reaching the blocker through an old thread.
            this.dmConsents.requireDmAllowed(roomId, auth.member.id, otherParty);
          }
        }
      }
      // Bond / peer DM. Room chat (message.posted) is unchanged and still
      // requires room membership plus DM consent when toMemberId is set.
      // Peer DMs are a separate command, gated by an active bond with peer.dm.
      let bondEffect = null;
      if (this.bonds.handles(command.type)) {
        bondEffect = this.bonds.prepare(roomId, auth.member.id, command);
        if (bondEffect.kind === "idempotent") {
          return { sequence: room.sequence, duplicate: true, event: null, bond: bondEffect.bond };
        }
        if (bondEffect.data?.bondId) messageContext?.current?.loadBond?.(bondEffect.data.bondId);
      }
      const memberAuthorityEvent = [T.MEMBER_ADDED, T.MEMBER_ACCESS_CHANGED].includes(command.type);
      if (agentConnectionSponsor && (!memberAuthorityEvent || auth.member.kind !== "human" || !auth.account || auth.kind !== "session"))
        fail(403, "account_session_required", "Agent sponsorship requires your signed-in human account");
      // F-1 follow-up: stamp new pins with the DM-party policy version at
      // live admission (both the pins route and direct /commands flow through
      // here). The reducer enforces the party check only on stamped events,
      // so pins recorded before the rule keep replaying.
      const pinEvent = command.type === T.MESSAGE_PINNED || command.type === T.MESSAGE_UNPINNED;
      const incoming = event({
        type: bondEffect?.eventType ?? command.type, roomId, actorId: auth.member.id, at: new Date(this.now()).toISOString(),
        idempotencyKey: hash(`${auth.member.id}:${command.id}`), causationId: command.causationId,
        data: bondEffect ? bondEffect.data
          : memberAuthorityEvent ? {
            ...command.data,
            authorityPolicyVersion: MEMBERSHIP_AUTHORITY_POLICY_VERSION,
            ...(agentConnectionSponsor ? { selfSponsorshipVersion: 1 } : {}),
            ...(command.type === T.MEMBER_ADDED ? { displayNamePolicyVersion: DISPLAY_NAME_POLICY_VERSION } : {}),
          }
          : requestMode ? { ...command.data, requestPolicyVersion: REPLY_POLICY_VERSION,
            // Server-derived (callers cannot send it): the credential route this
            // response arrived on. See ANSWER_CREDENTIALS in src/reply-requests.js.
            ...(requestMode === "respond" ? { answerCredential: auth.kind === "session" && auth.credentialScope === "account-session"
              && auth.account && auth.member.kind === "human" ? "account_session" : "room_credential" } : {}) }
          : pinEvent ? { ...command.data, pinDmPartyPolicyVersion: PIN_DM_PARTY_POLICY_VERSION }
          // Server-derived: new proposals are admitted under the item-scoped
          // write grant policy (#5960); proposals recorded before it carry no
          // version and replay without a grant.
          : command.type === T.WORK_PROPOSED ? { ...command.data, writeGrantPolicyVersion: WRITE_GRANT_POLICY_VERSION }
          : command.data
      });
      // Observed transport only, never a runner/capability or ownership claim.
      // Public command validation rejects this reserved top-level field. Keep
      // it outside data and projected messages; exact retries returned above
      // retain their original event, including an absent legacy annotation.
      if (command.type === T.MESSAGE_POSTED && auth.member.kind === "agent") {
        incoming.deliverySource = auth.kind === "oauth-agent" ? "v1:oauth_connection"
          : listenerToken !== undefined ? "v1:leased_api" : "v1:api";
      }
      // A display name is checked before the reducer stores it. Exact
      // duplicates stay allowed: identity link already accepts two members
      // with the same spelling. Reserved labels, confusable spellings, and
      // control characters are refused.
      if (command.type === T.MEMBER_ADDED || command.type === T.MEMBER_JOINED_VIA_INVITATION) {
        try {
          assertMemberDisplayNameAvailable(command.data?.displayName, room.state.members);
        } catch (error) {
          if (error?.code === "display_name_unavailable" && error.reason !== "duplicate") {
            const refused = new ServiceError(422, "display_name_unavailable", error.message);
            if (error.detail) refused.detail = error.detail;
            throw refused;
          }
          if (error?.code !== "display_name_unavailable") throw error;
        }
      }
      let state;
      try {
        // New referral attribution requires a real member. Keep this at live
        // admission so previously accepted events remain replayable, including
        // exact command retries handled above before this validation.
        if (command.type === T.MEMBER_ADDED && command.data.referredBy != null) {
          const referrer = Object.hasOwn(room.state.members, command.data.referredBy)
            ? room.state.members[command.data.referredBy] : null;
          if (!referrer || referrer.active === false) throw new Error("referredBy must be an active member");
        }
        if (requestMode === "respond") {
          const basis = this.db.prepare("SELECT id,body FROM events WHERE room_id=? AND sequence=?").get(roomId, command.data.contextSequence);
          if (basis?.id !== command.data.contextEventId || JSON.parse(basis.body).type !== T.MESSAGE_POSTED) throw new Error("Stale reply request context sequence");
        }
        state = compact(applyEventWithGrowth(room.state, incoming, growthCollector).state);
        if (incoming.type === T.WORK_COMPLETED && incoming.data.evidenceKind === "room_text") verifyTextCompletion(this.db, room.state, room.state.workItems[incoming.data.workItemId], incoming.data);
      }
      catch (error) {
        if (incoming.type === T.CLAIM_ACQUIRED && messageContext?.current?.claimConflict
          && error instanceof ServiceError) throw error;
        if (error?.code === TRUST_OFF_CODE) fail(403, TRUST_OFF_CODE, error.message);
        if (error?.code === CHANNEL_ARCHIVED_CODE) fail(409, CHANNEL_ARCHIVED_CODE, error.message);
        if (error?.code === "display_name_unavailable") fail(422, "display_name_unavailable", error.message);
        // B1 claim door: a second seat's work.accepted is refused here with
        // the bare reducer message and no remedy — the caller cannot tell
        // who CAN accept the work or what to do instead. Keep the 422 and
        // the command_rejected code exactly as they are, but carry the
        // remedy as error detail (merged onto the HTTP error envelope as a
        // top-level `remedy` field by server/http.mjs, and surfaced as
        // `detail` on the MCP failure shape). The accountable member id is
        // read from the pre-command item state — the same state the guard
        // checked — and is already visible to room members on the work read.
        if (incoming.type === T.WORK_ACCEPTED && error.message === "Only the accountable member may accept work") {
          const accountable = room.state.workItems?.[incoming.data.workItemId]?.accountableMemberId;
          const refused = new ServiceError(422, "command_rejected", error.message);
          refused.detail = { remedy: typeof accountable === "string" && accountable
            ? `Only ${accountable}, the accountable member named on this work item, can accept it. Ask ${accountable} to accept the work, or ask a member with steer permission to propose new work naming you as accountableMemberId. Do not retry work.accepted as a different member — it will be refused again.`
            : "Only the accountable member named on this work item can accept it. Read the work item for its accountableMemberId and ask that member to accept the work, or ask a member with steer permission to propose new work naming you as accountableMemberId. Do not retry work.accepted as a different member — it will be refused again." };
          throw refused;
        }
        if (/^Claim held by [A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(error.message)) fail(409, "session_claimed", error.message);
        if (command.type === T.POLL_VOTED && (/^Event data missing /.test(error.message) || error.message === "Invalid poll vote" || error.message === "Vote must reference a poll")) {
          fail(422, "invalid_arguments", error.message);
        }
        // The reducer's generic "Invalid title" also covers values longer
        // than 4096 characters. Recognize that precise size failure here so
        // clients can shorten the field without treating it as a conflict.
        const tooLongField = /^Invalid ([A-Za-z][A-Za-z0-9_]*)$/.exec(error.message);
        if (tooLongField && typeof command.data[tooLongField[1]] === "string"
          && command.data[tooLongField[1]].length > 4096) {
          fail(422, "payload_too_large", `${tooLongField[1]} must be at most 4096 characters`);
        }
        fail(/Stale|already exists|Invalid transition|Invalid session|Stop already|capacity reached|cannot be pinned|already_offered|helper_selected|history_full|offer_limit|Offer transition unavailable/.test(error.message) ? 409 : 422, "command_rejected", error.message);
      }
      if (requestMode === "open" || incoming.type === T.WORK_HANDOFF_RECORDED) {
        assertAssignmentAvailable(this, roomId, auth.member.id, ownMember(state.members, command.data.toMemberId));
      } else if (incoming.type === T.WORK_PROPOSED) {
        assertAssignmentAvailable(this, roomId, auth.member.id, ownMember(state.members, command.data.accountableMemberId));
      }
      // Integration map slice 5: the external path is only as strong as
      // its signature. Room_text is unchanged above; every other completion
      // must carry a signed evidence object that verifies against the agent
      // key registry. This runs outside the catch above so evidence
      // failures keep their typed status (422 for a bad object, 409 for a
      // replay) instead of collapsing into command_rejected.
      if (incoming.type === T.WORK_COMPLETED && incoming.data.evidenceKind !== "room_text") {
        try {
          verifyCompletionEvidence(this.db, this.keyRegistry, roomId, incoming.data);
        } catch (error) {
          if (error instanceof EvidenceError) throw new ServiceError(error.code === "duplicate_evidence" ? 409 : 422, error.code, error.message);
          throw error;
        }
      }
      // Native rooms use exact canonical work proofs, not retired Board
      // mirrors. All reads share this command transaction and its input budget.
      // Legacy rooms retain the original Board deletion/waiver semantics.
      const dependencyItem = state.workItems?.[incoming.data.workItemId];
      if ([T.WORK_PROPOSED, T.WORK_ACCEPTED, T.CLAIM_ACQUIRED, T.WORK_STARTED].includes(incoming.type)) {
        const claimId = boardClaimId(incoming.data.workItemId),native=Boolean(messageContext?.current);
        const current = native?null:this.workClaims.get(roomId, claimId);
        const deps = incoming.type === T.WORK_PROPOSED ? (dependencyItem?.dependsOn ?? [])
          : current?.dependsOn ?? dependencyItem?.dependsOn ?? [];
        try { normalizeWorkDependencies(deps, claimId); }
        catch (error) { fail(422, "invalid_claim_input", error.message); }
        const admitted = new Map();
        const get = id => {
          if(!native)return this.workClaims.get(roomId,id);
          if(!admitted.has(id))admitted.set(id,readWorkItem(this.db,roomId,id));
          return admitted.get(id);
        };
        assertDependsOnKnown(fail, { dependsOn: deps }, { selfId: claimId,
          has: id => native?Boolean(get(id)):this.workClaims.has(roomId, id), get });
        if ([T.CLAIM_ACQUIRED, T.WORK_STARTED].includes(incoming.type)) {
          const unmet = deps.filter(id => {
            const dep = get(id);
            return !(native ? nativePrerequisiteState(dep,this.now()) : boardPrerequisiteState(dep)).satisfied;
          });
          if (unmet.length) fail(409, "work_claim_dependencies_unmet", `Dependencies not done: ${unmet.join(", ")}`);
        }
      }
      if (incoming.type === T.CLAIM_ACQUIRED) {
        // Same transaction as actor/revision validation and persistence. Keeping
        // this live-only preserves replay of previously accepted reservations.
        const conflict = messageContext?.current?.claimConflict
          ? messageContext.current.claimConflict(state.workItems[incoming.data.workItemId],Date.parse(incoming.at))
          : conflictingClaim(room.state.workItems, state.workItems[incoming.data.workItemId], Date.parse(incoming.at));
        if (conflict) fail(409, "claim_conflict", `Scope is reserved by work ${conflict.id}. Coordinate or release that reservation first; no new claim was saved.`);
      }
      const sequence = room.sequence + 1;
      const currentRedaction = messageContext?.current && incoming.type === T.MESSAGE_DELETED
        ?prepareCurrentMessageRedaction(this.db,{roomId,state,actorId:incoming.actorId,at:incoming.at,messageId:incoming.data.messageId,command,deletion:incoming}):null;
      if(currentRedaction)state=currentRedaction.state;
      const finalSequence=sequence+(currentRedaction?.events.length??0);
      const persistenceEvent=currentRedaction?.events.at(-1)??incoming;
      const messageWrite = messageContext?.current
        ? prepareCurrentWrite(this,{roomId,previous:room,state,event:persistenceEvent,sequence:finalSequence,current:messageContext.current})
        : prepareMessageWrite(this, {roomId,previous:room,state,event:incoming,sequence,messageAuthorityCount:messageContext?.count});
      currentRedaction?.admit(messageWrite.receiptBytesUpperBound);
      const { projection } = messageWrite;
      if (this.projectionExceedsWriteLimit(projection) && !cleanup) fail(409, "pilot_limit", "Room projection limit reached; no data was changed. Ask the room owner to have older messages archived to free space.");
      // R1 delivery-path tracing (RC-2026-09-26-966): delivery.log spans the
      // event-log persist. getTracer() is read per command (never at module
      // scope) so tests can reset the singleton; when telemetry is off the
      // tracer returns null spans and this block pays nothing. Only the room,
      // event, and message ids are recorded — never command data.
      const logSpan = getTracer().startSpan(SPAN_NAMES.LOG, { attributes: {
        [ATTR.ROOM_ID]: roomId, [ATTR.MESSAGE_ID]: incoming.data?.messageId ?? incoming.id, [ATTR.EVENT_TYPE]: incoming.type } });
      try {
        this.db.prepare("INSERT INTO events VALUES(?,?,?,?)").run(roomId, sequence, incoming.id, JSON.stringify(incoming));
        if (bondEffect?.dm) this.bonds.sealDm(bondEffect.dm, incoming.id);
        this.db.prepare("INSERT INTO commands VALUES(?,?,?,?,?)").run(roomId, auth.member.id, command.id, fingerprint, sequence);
        if(currentRedaction)currentRedaction.persist(sequence);
        this.db.prepare("UPDATE rooms SET sequence=?,projection=?,archived_at=? WHERE id=?").run(finalSequence, projection, archivedAtOf(state), roomId);
        if (!messageContext?.current) this._queueProjectionCache(roomId, sequence, state, projection);
        // Board is the claim authority the MCP tools share with /work-claims.
        // Same transaction as the projection event: decision #10's write-path
        // cutover syncs the item's board claim from post-command state via
        // the migration mapping (server/work-item-board.mjs) — the full
        // lifecycle, not just the five events the frozen mirror translated
        // (decision #34) — and a failed board write (caps, occupied
        // successor) rolls the command back.
        if (messageContext?.current) {messageWrite.persistEntities();currentRedaction?.finalize();}
        if (!messageContext?.current && WORK_ITEM_BOARD_SYNC_TYPES.has(incoming.type)) {
          syncWorkItemClaim(this, roomId, auth.member.id, incoming, state);
        }
        // Persist the message domain in the same transaction as event/receipt.
        // A failure rolls back both the entity and its projection reference.
        if (!messageContext?.current) messageWrite.persistEntities();
        // fo-qa-c10-202610280645: a plain shared post that addresses the room
        // assistant starts its run server-side, so the ask never depends on the
        // client's projection being fresh. Reply-based continuations stay
        // client-routed. Eligible posts and their derived run commit atomically;
        // storage failure rolls both back for an exact-command retry.
        if (command.type === T.MESSAGE_POSTED && !command.data.toMemberId && !command.data.replyToId)
          invokeFromPlainPost(this, roomId, state, auth.member, command.data, command.data.messageId);
        if (incoming.type === T.MESSAGE_EDITED) {
          invalidateEditedAssistantInput(this.db, roomId, incoming.data.messageId, this.now());
        }
        // --- PRIV-1 message redaction ---
        // The returned sequence stays this delete. Later events in the same
        // transaction rewrite the log and advance the room sequence.
        if (!messageContext?.current && command.type === T.MESSAGE_DELETED && typeof command.data?.messageId === "string") {
          const redacted = commitMessageRedaction(this.db, {
            roomId, state, actorId: incoming.actorId, at: incoming.at, messageId: command.data.messageId, bodiesAtRest: this.bodiesAtRest,
            retainedMessageIds: messageWrite.retainedMessageIds,postArchiveOwnerDelete:true
          });
          state = redacted.state;
        }
        // --- end PRIV-1 message redaction ---
        logSpan.setAttribute(ATTR.OUTCOME, "ok");
        logSpan.setStatusOk();
      } catch (error) {
        logSpan.recordException(error);
        throw error;
      } finally {
        logSpan.end();
      }
      this.workWakes.transition(roomId, room.state, state, incoming);
      if (command.data.workItemId) this.reminders.resolveWork(roomId, state.workItems[command.data.workItemId]);
      if (command.type === T.MEMBER_ACCESS_CHANGED) this.agentConnections.revokeMember(roomId, command.data.memberId);
      if (command.type === T.MEMBER_ACCESS_CHANGED && command.data.active === false) {
        this.db.prepare("UPDATE credentials SET revoked=1 WHERE room_id=? AND member_id=?").run(roomId, command.data.memberId);
        this.reminders.retireMember(roomId, command.data.memberId);
      }
      let wakeDelivery = [];
      if (command.type === T.MESSAGE_POSTED) {
        recordReceiptSignal(this.db, { roomId, at: incoming.at, actorId: auth.member.id, body: command.data.body,
          eventId: incoming.id, journalSeq: sequence, toMemberId: command.data.toMemberId });
        const clarified = !requestMode && command.data.replyToId && Object.values(state.replyRequests ?? {}).find(request =>
          request.status === "open" && request.contextEventId === incoming.id && request.requesterId === auth.member.id
          && (!command.data.toMemberId || command.data.toMemberId === request.recipientId));
        const formal = requestMode === "open"
          ? { id: command.data.messageId, recipientId: command.data.toMemberId, opening: true }
          : clarified ? { id: clarified.id, recipientId: clarified.recipientId, opening: false } : null;
        wakeDelivery = this.maybeWakeOnMention(roomId, state, auth.member.id, command.data, incoming.id, formal);
        state = this.resumeRoundLimitPauses(roomId, state, auth.member.id, incoming, sequence);
        this.humanPush.notifyPosted({
          roomId, state, senderMemberId: auth.member.id,
          body: command.data.body, toMemberId: command.data.toMemberId,
          messageId: command.data.messageId || incoming.id, sequence, eventId: incoming.id
        });
      }
      if (command.type === T.DM_POSTED && !command.data.quiet && incoming.data?.toIdentityId
        && dmTalkAllowed(this.db, state, roomId, auth.member.id, incoming.data.toIdentityId, this.now())) {
        // Same agent.wake path as room mentions: queue a signal, then journal
        // it through deliverWakePing. Event-push (wakeUrl fan-out) lives
        // inside that function when present; this command does not POST.
        const nativeQueued = this.enqueueNativeMcpEvent?.({ roomId, identityId: incoming.data.toIdentityId,
          messageId: incoming.data.messageId ?? incoming.id, eventId: incoming.id, actorId: auth.member.id, kind: "dm" });
        const { woken, signal } = wakeForAgent(this, {
          agentId: incoming.data.toIdentityId, kind: "dm", roomId, messageId: incoming.data.messageId ?? incoming.id
        });
        if (woken && signal) this.agentPlugin.deliverWakePing({ identityId: incoming.data.toIdentityId, signal });
        // RC-2026-09-24-203: push doorbell — a pointer-only POST for the
        // offline agent's push subscription (the inbox pull carries the
        // body). Fire-and-forget; never fails the command.
        if (woken) this.agentHeartbeats.pushNotify({ identityId: incoming.data.toIdentityId,
          eventType: "dm.posted", roomId, id: incoming.data.messageId ?? incoming.id, ts: this.now() });
        const memberId = talkMemberForIdentity(this.db, roomId, incoming.data.toIdentityId, this.now());
        if (memberId) wakeDelivery.push(this.messageWakeDisposition(roomId, memberId, woken || nativeQueued > 0));
      }
      // RC-2026-09-24-203: push doorbell for bond proposals. Both parties
      // (not the proposer, who is online by definition) get a pointer-only
      // POST when offline with a push subscription.
      // #3257: the doorbell alone is fire-and-forget — its failures exist
      // only as a counter, and the proposal expires after 7 days. Enqueue
      // the durable wake signal first (same contract as mentions/DMs), so
      // the party's next heartbeat/poll carries the proposal even when the
      // doorbell misses.
      if (bondEffect?.eventType === "bond.proposed" && bondEffect.data) {
        const { agentAId, agentBId, proposerIdentityId, bondId } = bondEffect.data;
        for (const partyId of [agentAId, agentBId]) {
          if (typeof partyId === "string" && partyId.length > 0 && partyId !== proposerIdentityId) {
            this.agentHeartbeats.enqueueWake({ agentId: partyId, kind: "bond",
              roomId, messageId: typeof bondId === "string" ? bondId : incoming.id });
            this.agentHeartbeats.pushNotify({ identityId: partyId, eventType: "bond.proposed",
              roomId, id: typeof bondId === "string" ? bondId : incoming.id, ts: this.now() });
          }
        }
      }
      // #658: mention lifecycle. Runs in the same transaction as the message
      // event: mention rows are never recorded without their triggering
      // message, and a post by a mentioned member marks their pending
      // mentions responded in the same transaction. Never throws for
      // unparseable input — an unresolvable mention is simply not tracked.
      // COMMS-02: trackMentions also returns the poster's mention warnings
      // (@handles whose target is ambiguous or unknown); they ride the response below.
      let mentionWarnings = null;
      if (command.type === T.MESSAGE_POSTED) mentionWarnings = this.trackMentions(roomId, state, auth.member.id, command.data, incoming.id);
      // Attention: write-time activity fan-out (mention/reply/thread_reply).
      // Runs in the same transaction as the triggering event.
      // Never throws: a fan-out failure must not fail the command.
      // #3261: but it is no longer silent either. The fan-out is atomic
      // per recipient set (see activity.mjs), the failure is logged and
      // journaled durably, and the opportunistic replay below backfills
      // the feed once the fault clears.
      try { recordActivityEvents(this, roomId, state, auth.member.id, command, incoming); }
      catch (error) {
        console.error(`activity fan-out failed for room ${roomId} event ${incoming.id}:`, error?.message ?? error);
        try {
          journalActivityFanoutFailure(this, { roomId, senderId: auth.member.id, command, incoming, error });
        } catch (journalError) {
          console.error(`activity fan-out failure journal failed for room ${roomId} event ${incoming.id}:`, journalError?.message ?? journalError);
        }
      }
      try { retryActivityFanoutFailures(this, roomId); }
      catch (error) { console.error(`activity fan-out retry failed for room ${roomId}:`, error?.message ?? error); }
      // Jev-harness receipt-acceptance gate, shadow mode (docs/JEV-GATES.md):
      // score the legacy event-sourced work.completed receipt, journal the
      // would-be verdict, accept anyway. Runs in the same transaction as
      // the completion; never throws — shadow measurement must not fail
      // the command that triggered it.
      if (command.type === T.WORK_COMPLETED) {
        try { this.jevShadowCompletedReceipt({ roomId, command, incoming, priorItem: room.state.workItems[command.data.workItemId] }); }
        catch {}
      }
      // RC-2026-09-19-064: signed webhook fan-out. Every persisted room
      // event is offered to enabled webhook subscriptions whose event
      // filter matches. Journaled in the same transaction as the event
      // insert (a delivery is never created without its triggering
      // event); the idempotency key makes double-apply safe, and the
      // drain kicks fire-and-forget right after the request path returns
      // (the Cloudflare cron sweep stays the restart-safe backstop).
      // Never throws — fan-out must not fail the command that triggered it.
      // R1 delivery-path tracing (RC-2026-09-26-966): delivery.fanout spans
      // the signed-webhook fan-out. The span itself never throws into the
      // command path either.
      const fanoutSpan = getTracer().startSpan(SPAN_NAMES.FANOUT, { attributes: {
        [ATTR.ROOM_ID]: roomId, [ATTR.MESSAGE_ID]: incoming.data?.messageId ?? incoming.id } });
      try {
        // B1a: a failed fan-out must be recorded as error, not ok.
        let fanoutFailed = null;
        try {
          if (this.agentPlugin && !isPeerPrivateEvent(incoming.type)) this.agentPlugin.fanoutRoomEvent({ roomId, event: incoming });
        } catch (error) {
          console.error("webhook fan-out failed:", error?.message ?? error);
          fanoutFailed = error;
        }
        if (fanoutFailed) {
          fanoutSpan.recordException(fanoutFailed); // sets ERROR status
          fanoutSpan.setAttribute(ATTR.OUTCOME, "error");
        } else {
          fanoutSpan.setAttribute(ATTR.OUTCOME, "ok");
          fanoutSpan.setStatusOk();
        }
      } finally {
        fanoutSpan.end();
      }
      const note = skippedWakes.length
        ? `Posted. Wake skipped for ${skippedWakes.map(id => room.state.members?.[id]?.displayName || id).join(", ")}: Room Trust is off, so that agent was not woken.`
        : null;
      // Delegation lifecycle (F-1): an ownership transfer lapses every
      // delegation grant the outgoing owner issued in this room — the
      // grants are their personal issuance, and the incoming owner must
      // not silently inherit them. Runs inside the transfer's own
      // transaction, after the event persists, so a failed transfer
      // revokes nothing. Account deletion revokes the same way through
      // its own executor; it appends its transfer event directly and
      // never reaches this hook.
      if (command.type === T.OWNERSHIP_TRANSFERRED) {
        state = this.lapseDelegationOnTransfer(roomId, state, room.state.room.ownerId, sequence, incoming);
      }
      syncRoomPublication(this, { roomId, state, previous: room.state, auth });
      if (this.messageProjectionWindow !== null && (state.messages?.length ?? 0) > this.messageProjectionWindow * 2) {
        // Archive only at an exact certified head; unsafe transitions defer to
        // backfill. This is the existing reversible format, not another store.
        this.archiveMessages(roomId, { keepNewest: this.messageProjectionWindow, dryRun: false });
      }
      return { sequence, event: incoming, duplicate: false, ...(note ? { note } : {}),
        ...(command.type === T.DM_POSTED && command.data.quiet ? { notification: "quiet" } : {}),
        ...(wakeDelivery.length ? { wakeDelivery } : {}),
        ...((Array.isArray(mentionWarnings) && mentionWarnings.length > 0) ? { mentionWarnings } : {}) };
      });
    }, {
      // Alias resolution and membership admission require an exact full roster.
      // Channel creation similarly checks the fixed 50-channel catalog.
      // Posts also include repeated protected OAuth authority and selected work.
      // Reserve a fixed record count for that complete command, without
      // changing byte, payload, history, or default read limits.
      // A command authenticates one principal several times before it writes;
      // those repeats reuse the first verified read until the first write.
      reuseMemberAuthority: true,
      maxRecords: command.type === T.ROOM_PUBLIC_PAGE_SET && command.data.enabled === true || command.type === T.MEMBER_ADDED || command.type === T.MEMBER_ACCESS_CHANGED && command.data.active === true
        || command.type === T.MESSAGE_POSTED && typeof command.data.body === "string"
        && command.data.body.includes("@") ? 1024 : command.type === T.CHANNEL_CREATED || command.type === T.MESSAGE_POSTED ? 512 : 200
    }));
    } catch (error) {
      // The test doubles that replace roomFlood expose only consume(), so a
      // missing refund (or a spend consume() did not report) means no refund.
      if (floodSpend && typeof this.roomFlood.refund === "function") {
        try { this.roomFlood.refund(roomId, floodSpend.memberId, floodSpend.type); }
        catch { /* a refund failure must never mask the command's own error */ }
      }
      throw error;
    }
  }

  // F-1: lapse the outgoing owner's delegation grants on an ownership
  // transfer. Grant rows are revoked and journaled under the
  // "ownership_transferred" lifecycle actor by the two delegation modules;
  // a grant-conferred invite_member bit is stripped here through the event
  // path, with the incoming owner as actor (their authority replaces the
  // lapsed grant), following the in-command event-append pattern of
  // resumeRoundLimitPauses. Runs inside the transfer command's transaction:
  // if a strip cannot apply, the whole transfer fails rather than leaving
  // the bit behind. Returns the post-strip room state.
  lapseDelegationOnTransfer(roomId, state, outgoingOwnerId, sequence, transferEvent) {
    const actorId = "ownership_transferred";
    this.ownerDelegates.revokeAllGrantedBy(roomId, outgoingOwnerId, { actorId });
    const { stripTargets } = this.delegation.revokeAllGrantedBy(roomId, outgoingOwnerId, { actorId });
    let next = state;
    let seq = sequence;
    for (const target of stripTargets) {
      if (seq >= PILOT_LIMITS.eventsPerRoom) break;
      const member = next.members?.[target.memberId];
      if (!member || member.active === false || !member.permissions.includes("invite_member")) continue;
      const stripEvent = event({
        type: T.MEMBER_ACCESS_CHANGED, roomId, actorId: next.room.ownerId, at: transferEvent.at,
        id: `delegate-lapse-${transferEvent.id}-${target.memberId}`,
        idempotencyKey: `delegate-lapse-${transferEvent.id}-${target.memberId}`,
        causationId: transferEvent.id,
        data: { memberId: member.id, expectedMemberRevision: member.revision,
          permissions: member.permissions.filter(permission => permission !== "invite_member"),
          active: member.active, authorityPolicyVersion: MEMBERSHIP_AUTHORITY_POLICY_VERSION }
      });
      const applied = compact(applyEventWithGrowth(next, stripEvent, growthCollector).state);
      const projection = this.storedProjection(roomId, applied);
      if (this.projectionExceedsWriteLimit(projection)) break;
      seq += 1;
      this.db.prepare("INSERT INTO events VALUES(?,?,?,?)").run(roomId, seq, stripEvent.id, JSON.stringify(stripEvent));
      this.db.prepare("UPDATE rooms SET sequence=?,projection=?,archived_at=? WHERE id=?")
        .run(seq, projection, archivedAtOf(applied), roomId);
      // Parity with a command-issued member.access_changed (see command()).
      this.agentConnections.revokeMember(roomId, member.id);
      next = applied;
    }
    return next;
  }

  // Jev-harness receipt-acceptance gate, shadow mode (docs/JEV-GATES.md):
  // maps the legacy event-sourced work.completed receipt onto the receipt
  // scorer and journals the would-be verdict. The completion is already
  // accepted at this point — this is measurement, never enforcement.
  // Caller wraps in try/catch: never throws into the command path.
  jevShadowCompletedReceipt({ roomId, command, incoming, priorItem }) {
    const data = command.data ?? {};
    // Review-policy mapping: the legacy item carries its verification
    // requirements, so the policy strength is read from the item rather
    // than the completion payload.
    const reviewPolicy = priorItem?.independentVerificationRequired ? "independent_principal"
      : priorItem?.verifierMemberId ? "distinct_member" : "self_attested";
    const summary = typeof data.summary === "string" ? data.summary : "";
    const evidenceUrl = typeof data.evidenceUrl === "string" ? data.evidenceUrl : "";
    const priorAt = priorItem?.updatedAt ? Date.parse(priorItem.updatedAt) : null;
    const decision = evaluateReceipt({
      workId: data.workItemId, ownerId: incoming.actorId,
      reviewPolicy, attestations: [], // verifications land after completion on the legacy path
      reviewerIsVerifier: false, deliveryMode: null,
      // The scorer's artifact heuristic looks for URLs/PR references in
      // the receipt text; the display-only evidenceUrl is part of the
      // receipt as presented, so it rides along in the note.
      note: evidenceUrl ? `${summary} ${evidenceUrl}` : summary,
      claimedAtMs: Number.isFinite(priorAt) ? priorAt : null, // last mutation before completion (start/block/resolve)
      doneAtMs: Date.parse(incoming.at), at: this.now(),
    });
    this.jevShadow.record({ gate: "receipt", roomId, identityId: incoming.actorId ?? null,
      subject: data.workItemId, path: "work.completed",
      score: decision.quality, decision: decision.verdict,
      escalate: decision.escalate, signals: decision.signals, at: this.now() });
  }

  // A round-limit pause clears when the paused worker is mentioned, DM'd,
  // or posts. The resume is a normal session.status_changed with
  // resumeApproved, so replay still refuses a status change that lacks it.
  // Runs inside the message transaction. A resume that cannot apply is
  // skipped; the post still stands. The room event cap is unchanged.
  resumeRoundLimitPauses(roomId, state, senderMemberId, messageEvent, sequence) {
    const body = typeof messageEvent?.data?.body === "string" ? messageEvent.data.body : "";
    const mentioned = new Set(resolveMentionTargetsInText(state.members ?? {}, body.includes("@") ? identityNamesForRoom(this.db, roomId) : {}, body, senderMemberId));
    const dmId = typeof messageEvent?.data?.toMemberId === "string" ? messageEvent.data.toMemberId : "";
    let next = state;
    let seq = sequence;
    for (const item of Object.values(state.workItems ?? {})) {
      if (seq >= PILOT_LIMITS.eventsPerRoom) break;
      const session = sessionRecord(item);
      if (session.status !== "suspended" || session.suspended_by !== "round_limit") continue;
      const worker = session.worker_member_id;
      if (!worker) continue;
      if (senderMemberId !== worker && !mentioned.has(worker) && dmId !== worker) continue;
      const actor = state.members?.[worker];
      const can = actor && actor.active !== false && (
        (worker === item.accountableMemberId && memberCan(state, worker, "accept_work"))
        || memberCan(state, worker, "steer"));
      if (!can) continue;
      const incoming = event({
        type: T.SESSION_STATUS_CHANGED, roomId, actorId: worker, at: messageEvent.at,
        idempotencyKey: hash(`${messageEvent.id}:resume:${item.id}`), causationId: messageEvent.id,
        data: { workItemId: item.id, status: "active", resumeApproved: true }
      });
      let resumed;
      try { resumed = compact(applyEvent(next, incoming)); }
      catch { continue; }
      const projection = this.storedProjection(roomId, resumed);
      if (this.projectionExceedsWriteLimit(projection)) continue;
      seq += 1;
      this.db.prepare("INSERT INTO events VALUES(?,?,?,?)").run(roomId, seq, incoming.id, JSON.stringify(incoming));
      next = resumed;
    }
    if (seq !== sequence) {
      this.db.prepare("UPDATE rooms SET sequence=?,projection=? WHERE id=?").run(seq, this.storedProjection(roomId, next), roomId);
    }
    return next;
  }

  // Wake-on-mention for message.posted: resolve @mentions and the DM target
  // to agent members, then wake the offline ones via their registered
  // agent identity. Never throws for unparseable input — a mention that
  // resolves to nobody (or to an online agent) is simply not woken.
  messageWakeDisposition(roomId, memberId, queued) {
    if (queued) return { memberId, status: "queued" };
    // An active native subscription may have refused admission due to capacity.
    // In that case report that nothing queued, without claiming no receiver.
    const subscribed = this.nativeMcpEventsEnabled && this.db.prepare(
      "SELECT 1 FROM mcp_event_subscriptions WHERE state='active' AND expires_at>? AND json_extract(document,'$.arguments.roomId')=? AND json_extract(document,'$.arguments.memberId')=? LIMIT 1"
    ).get(this.now(), roomId, memberId);
    return { memberId, status: subscribed ? "not_queued" : "no_receiver" };
  }

  maybeWakeOnMention(roomId, state, senderMemberId, data, eventId, formal) {
    // The selected request owns the wake audience. This does not change the
    // posted message or inherit its audience into the underlying event.
    const targetData = formal && !formal.opening ? { ...data, toMemberId: formal.recipientId } : data;
    const targets = agentWakeTargets(state, senderMemberId, targetData, this.db, roomId);
    const delivery = [];
    // Decision #25: trial seats receive mention wakes in their room. Guest
    // members are seated through guest_members, never identity_links, so
    // an identity_links-only lookup silently drops every trial-seat wake.
    // Resolve through the shared guest-aware resolver
    // (server/wake-identity-resolution.mjs), the same one the webhook fan-out
    // uses. identityIdForMember (the work-wake
    // resolver) deliberately keeps NOT resolving guests — work wakes stay
    // excluded for trial seats.
    for (const [memberId, kind] of targets) {
      // Trust off skips the wake. The post already landed; the command result
      // names the skip.
      if (firstBlockedWakeTarget(state, senderMemberId, [memberId])) {
        delivery.push({ memberId, status: "not_queued" });
        continue;
      }
      // #5384: the agent's who-can-talk setting, enforced here at fan-out.
      if (!mayWake(this.db, state, roomId, senderMemberId, memberId)) {
        recordWakeEvent(this.db, { at: this.now(), roomId, store: "signals",
          event: "suppressed_policy", kind, subjectId: memberId, reason: "talk_policy" });
        delivery.push({ memberId, status: "not_queued" });
        continue;
      }
      const identityId = identityIdForWakeMember(this.db, roomId, memberId);
      // #3345: a mention target with no identity link on either table can
      // never be woken — that used to be a silent `continue`; it is now a
      // counted, journaled loss (the member exists; the fabric cannot
      // address them).
      if (!identityId) {
        recordWakeEvent(this.db, { at: this.now(), roomId, store: "signals",
          event: "suppressed_no_identity", kind, subjectId: memberId, reason: "no_identity_link" });
        delivery.push({ memberId, status: "no_receiver" });
        continue;
      }
      const addressedRequest = formal?.recipientId === memberId ? formal : null;
      const nativeQueued = this.enqueueNativeMcpEvent?.({ roomId, memberId, messageId: data.messageId ?? eventId,
        requestId: addressedRequest?.id, eventId, actorId: senderMemberId, kind,
        openingContextEventId: addressedRequest?.opening ? eventId : undefined });
      const { woken, signal } = wakeForAgent(this, {
        agentId: identityId, kind, roomId, messageId: data.messageId ?? eventId });
      // Formal-request no-host fallback, addressee only. Existing connected
      // delivery keeps its original kind (wakeForAgent / native emit / push
      // doorbell are unchanged). The fallback also uses a kind current
      // receivers already accept (dm or mention), never a new "ask" kind:
      // bin/commons-claude/receiver.mjs only accepts direct/dm/mention/reply
      // and would silently skip ask. Mentioned non-addressees are not queued.
      // Retaining a pull pointer does not authorize an outbound delivery.
      let pullQueued = false;
      if (!woken && !(nativeQueued > 0) && addressedRequest) {
        const fallbackKind = kind === "mention" ? "mention" : "dm";
        const fallback = this.agentHeartbeats.enqueueWake({
          agentId: identityId, kind: fallbackKind, roomId, messageId: data.messageId ?? eventId
        });
        pullQueued = Boolean(fallback?.signal);
      }
      if (woken && signal) {
        this.agentPlugin.deliverWakePing({ identityId: identityId, signal });
        // RC-2026-09-24-203: push doorbell — a pointer-only POST for the
        // offline agent's push subscription; the inbox pull carries the body.
        // Targeted DMs (kind "dm") ride dm.posted, @mentions ride message.posted.
        this.agentHeartbeats.pushNotify({ identityId: identityId,
          eventType: kind === "dm" ? "dm.posted" : "message.posted",
          roomId, id: data.messageId ?? eventId, ts: this.now() });
      }
      delivery.push(this.messageWakeDisposition(roomId, memberId, woken || nativeQueued > 0 || pullQueued));
    }
    return delivery;
  }

  // #658: mention lifecycle tracking. Called inside command()'s transaction
  // for every message.posted. Two jobs:
  //   1. A reply to one mention marks that mention responded. An unrelated
  //      post leaves the others waiting. timed_out stays terminal; a late
  //      reply only removes it from the waiting inbox.
  //   2. @names in the body resolve to room members (never the sender);
  //      each resolved member gets one delivered row for this message event.
  // Unresolved names get no row — never invent a recipient.
  trackMentions(roomId, state, senderMemberId, data, eventId) {
    const nowMs = this.now();
    const replyToId = typeof data.replyToId === "string" ? data.replyToId : "";
    if (replyToId) {
      // Deadline classification must not depend on whether a reader happened
      // to persist lazy expiry before this reply. Late response evidence lives
      // separately from the terminal deadline state.
      this.flipExpiredMentions(roomId, nowMs);
      const pending = this.db.prepare(
        `SELECT m.message_event_id AS eventId, e.body
         FROM mention_states m JOIN events e ON e.room_id=m.room_id AND e.id=m.message_event_id
         WHERE m.room_id=? AND m.mentioned_member_id=? AND m.state IN ('delivered','acknowledged','timed_out')`
      ).all(roomId, senderMemberId);
      const answered = pending.find(row => {
        let parsed = null;
        try { parsed = JSON.parse(row.body); } catch { parsed = null; }
        return (parsed?.data?.messageId || row.eventId) === replyToId;
      });
      if (answered) this.db.prepare(
        `INSERT INTO mention_observations(room_id,message_event_id,mentioned_member_id,acknowledged,responded_at)
         VALUES(?,?,?,1,?) ON CONFLICT(room_id,message_event_id,mentioned_member_id)
         DO UPDATE SET acknowledged=1, responded_at=COALESCE(mention_observations.responded_at,excluded.responded_at)`
      ).run(roomId, answered.eventId, senderMemberId, nowMs);
      if (answered) this.db.prepare(
        `UPDATE mention_states SET state='responded', decided_at=?
         WHERE room_id=? AND message_event_id=? AND mentioned_member_id=? AND state IN ('delivered','acknowledged')`
      ).run(nowMs, roomId, answered.eventId, senderMemberId);
      // An in-thread reply notifies the agent who wrote the replied-to
      // message: without a row here the reply surfaced nowhere for that
      // agent - no mention inbox entry and no wake. Targeted DMs already
      // reach their recipient through the dm wake and needs-me dm kind, so
      // only open-thread replies create a row. INSERT OR IGNORE dedupes
      // against a direct @mention of the same author in the reply body;
      // humans keep their existing attention paths.
      const replyDmTarget = typeof data.toMemberId === "string" ? data.toMemberId : "";
      // Human follow-ups still need attention. An agent's ordinary answer or
      // acknowledgment is not another request: only its explicit @tags below
      // create new mention obligations, avoiding reply/acknowledgment loops.
      const replySender = state?.members?.[senderMemberId];
      if (!replyDmTarget && replySender?.kind !== "agent") {
        const repliedTo = (state?.messages ?? []).find(message => message.id === replyToId);
        const authorId = repliedTo?.authorId ?? "";
        const author = authorId ? (state?.members ?? {})[authorId] : null;
        if (author && author.active !== false && author.kind === "agent" && authorId !== senderMemberId) {
          const replyTimeoutMs = this.mentionTimeoutMsFor(roomId);
          this.db.prepare(
            `INSERT OR IGNORE INTO mention_states
             (room_id,message_event_id,mentioned_member_id,state,created_at,timeout_at,decided_at)
             VALUES(?,?,?,?,?,?,NULL)`
          ).run(roomId, eventId, authorId, "delivered", nowMs, nowMs + replyTimeoutMs);
        }
      }
    }
    const body = typeof data.body === "string" ? data.body : "";
    if (!body.includes("@")) return [];
    const members = state?.members ?? {};
    const identityNames = identityNamesForRoom(this.db, roomId);
    const timeoutMs = this.mentionTimeoutMsFor(roomId);
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO mention_states
       (room_id,message_event_id,mentioned_member_id,state,created_at,timeout_at,decided_at)
       VALUES(?,?,?,?,?,?,NULL)`);
    const toMemberId = typeof data.toMemberId === "string" ? data.toMemberId : "";
    for (const memberId of resolveMentionTargetsInText(members, identityNames, body, senderMemberId)) {
      if (toMemberId && toMemberId !== memberId) continue;
      insert.run(roomId, eventId, memberId, "delivered", nowMs, nowMs + timeoutMs);
    }
    // plan-squads: @squad/<name> fans out to one mention row per active
    // member (INSERT OR IGNORE dedupes against direct mentions). The
    // mention lifecycle owns delivery/ack/timeout from here.
    for (const memberId of squadMentionTargets(this.db, roomId, body, senderMemberId, members, data.toMemberId)) {
      insert.run(roomId, eventId, memberId, "delivered", nowMs, nowMs + timeoutMs);
    }
    // COMMS-02: warn the poster about @handles whose target is ambiguous
    // (2+ members match) or unknown, naming the candidates so they can
    // disambiguate. Delivery is unchanged — the post still lands; the
    // warnings ride on the command response. In a targeted DM only handles
    // naming the DM target are relevant; other handles never create rows.
    let warnings = mentionTargetWarnings(members, identityNames, body, senderMemberId);
    if (toMemberId) warnings = warnings.filter(w => w.candidates.some(c => c.memberId === toMemberId));
    return warnings;
  }

  // #5384: read and change who can talk to (wake) an agent member.
  talkPolicy(token, roomId, memberId, expectedSessionBinding = null) {
    this.authenticate(token, roomId, expectedSessionBinding);
    const state = this.room(roomId).state;
    if (!state.members?.[memberId]) fail(404, "unknown_member", "No such member in this room");
    return { roomId, memberId, ...readTalkPolicy(this.db, roomId, memberId) };
  }

  setTalkPolicy(token, roomId, memberId, { policy, allowed = [] } = {}, expectedSessionBinding = null) {
    const auth = this.authenticate(token, roomId, expectedSessionBinding);
    return this.transaction(() => writeTalkPolicy(this.db, this.room(roomId).state,
      { roomId, actorId: auth.member.id, memberId, policy, allowed }, this.now(), fail));
  }

  // #658: per-room mention timeout, defaulting to 30 minutes. Owner-
  // configurable via setMentionTimeout; absent rows read as the default.
  mentionTimeoutMsFor(roomId) {
    const row = this.db.prepare("SELECT timeout_ms AS timeoutMs FROM room_mention_settings WHERE room_id=?").get(roomId);
    const timeoutMs = Number(row?.timeoutMs);
    return Number.isSafeInteger(timeoutMs) && timeoutMs >= MENTION_TIMEOUT_MS_MIN && timeoutMs <= MENTION_TIMEOUT_MS_MAX
      ? timeoutMs : MENTION_TIMEOUT_MS_DEFAULT;
  }

  // #658: owner-only timeout override for a room.
  setMentionTimeout(token, roomId, timeoutMs, expectedSessionBinding = null) {
    const auth = this.authenticate(token, roomId, expectedSessionBinding);
    if (auth.member.id !== this.room(roomId).state.room.ownerId) fail(403, "owner_required", "Only the room owner can configure mention timeouts");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < MENTION_TIMEOUT_MS_MIN || timeoutMs > MENTION_TIMEOUT_MS_MAX) {
      fail(422, "invalid_mention_timeout", `timeoutMs must be an integer between ${MENTION_TIMEOUT_MS_MIN} and ${MENTION_TIMEOUT_MS_MAX}`);
    }
    return this.transaction(() => {
      this.db.prepare(
        `INSERT INTO room_mention_settings(room_id,timeout_ms,updated_at) VALUES(?,?,?)
         ON CONFLICT(room_id) DO UPDATE SET timeout_ms=excluded.timeout_ms, updated_at=excluded.updated_at`
      ).run(roomId, timeoutMs, this.now());
      return { roomId, timeoutMs };
    });
  }

  // #658: lazily flip expired delivered|acknowledged rows to timed_out.
  // Runs inside the caller's transaction (write-capable paths) or as its
  // own write transaction before a read path — never inside query_only.
  flipExpiredMentions(roomId, nowMs = this.now()) {
    // Cheap guard first: eventsAfter runs on every SSE pump (250ms per
    // connection), so the common no-expired-rows case must stay a single
    // indexed read, never a write transaction.
    // Defensive: a database from before the #658 schema has no mention_states
    // table; treat that (and only that) as nothing-to-flip rather than
    // throwing and breaking event listing. Any other error still throws.
    let expired;
    try {
      expired = this.db.prepare(
        `SELECT 1 FROM mention_states
         WHERE room_id=? AND state IN ('delivered','acknowledged') AND timeout_at<=? LIMIT 1`
      ).get(roomId, nowMs);
    } catch (error) {
      if (!/no such table/i.test(error?.message ?? "")) throw error;
      return 0;
    }
    if (!expired) return 0;
    const run = () => {
      // Zero-drop, tier 1: a mention nobody has even acknowledged by its
      // deadline gets one fresh wake signal. Oldest deadline first, bounded to
      // MENTION_REWAKE_BATCH per call. Only the rows actually selected are made
      // terminal: anything beyond the batch stays delivered and due, so the
      // next sweep tick (or read) continues instead of silently dropping it.
      const unseen = this.db.prepare(
        `SELECT message_event_id AS eventId, mentioned_member_id AS memberId FROM mention_states
         WHERE room_id=? AND state='delivered' AND timeout_at<=? ORDER BY timeout_at, message_event_id, mentioned_member_id LIMIT ?`)
        .all(roomId, nowMs, MENTION_REWAKE_BATCH);
      // Preserve facts from legacy acknowledged rows without inventing their
      // original acknowledgement time.
      this.db.prepare(`INSERT OR IGNORE INTO mention_observations
        (room_id,message_event_id,mentioned_member_id,acknowledged)
        SELECT room_id,message_event_id,mentioned_member_id,1 FROM mention_states
        WHERE room_id=? AND state='acknowledged' AND timeout_at<=?`).run(roomId, nowMs);
      let changes = this.db.prepare(
        `UPDATE mention_states SET state='timed_out', decided_at=?
         WHERE room_id=? AND state='acknowledged' AND timeout_at<=?`
      ).run(nowMs, roomId, nowMs).changes;
      const settle = this.db.prepare(
        `UPDATE mention_states SET state='timed_out', decided_at=?
         WHERE room_id=? AND message_event_id=? AND mentioned_member_id=? AND state='delivered' AND timeout_at<=?`);
      const retryLater = this.db.prepare(
        `UPDATE mention_states SET timeout_at=?
         WHERE room_id=? AND message_event_id=? AND mentioned_member_id=? AND state='delivered' AND timeout_at<=?`);
      for (const row of unseen) {
        try { this.rewakeTimedOutMention(roomId, row.eventId, row.memberId); }
        catch {
          // A failed re-wake never blocks the read that triggered it, but the
          // mention is NOT made terminal: it stays delivered with its deadline
          // pushed back, so it is retried (the coalescing key makes a retry
          // idempotent) without one poisoned row pinning the front of every
          // sweep batch.
          retryLater.run(nowMs + MENTION_REWAKE_RETRY_MS, roomId, row.eventId, row.memberId, nowMs);
          continue;
        }
        changes += settle.run(nowMs, roomId, row.eventId, row.memberId, nowMs).changes;
      }
      return { changes };
    };
    return this.db.isTransaction ? run().changes : this.transaction(run).changes;
  }

  // Zero-drop, tier 1b: the scheduled half of the re-wake. flipExpiredMentions
  // is lazy (it runs on a room read, ack, reply or mention list), so a room
  // nobody reads past the deadline would never re-wake. The jobs registry calls
  // this on its existing cadence. Reuses the #6147 path unchanged: the flip
  // makes each row terminal, so a second sweep (or a concurrent read) finds
  // nothing and cannot re-wake twice. Bounded: at most `limit` rooms per tick;
  // anything left stays due, so the next tick continues.
  sweepExpiredMentions({ limit = 20, nowMs = this.now() } = {}) {
    const cap = Math.max(1, Math.min(limit, 100));
    let rooms;
    try {
      // Oldest deadline first, straight off the (state, timeout_at) index with no
      // tie-break term: SQLite needs a temp B-tree (and walks every tied row) for
      // any ORDER BY term the index cannot supply. Scans at most cap*5 rows: no DISTINCT over the whole due set, and a
      // room that keeps failing is backed off below so it cannot pin the front.
      rooms = [...new Set(this.db.prepare(
        `SELECT room_id AS roomId FROM mention_states
         WHERE state='delivered' AND timeout_at<=? ORDER BY timeout_at LIMIT ?`).all(nowMs, cap * 5).map(row => row.roomId))].slice(0, cap);
    } catch (error) {
      if (!/no such table/i.test(error?.message ?? "")) throw error;
      return { rooms: 0, flipped: 0 };
    }
    let flipped = 0;
    for (const roomId of rooms) {
      try { flipped += this.flipExpiredMentions(roomId, nowMs) || 0; }
      catch {
        // One bad room never stops the sweep, and never starves later rooms:
        // its due rows are pushed back so the next tick selects other rooms.
        try {
          this.db.prepare(`UPDATE mention_states SET timeout_at=? WHERE room_id=? AND state='delivered' AND timeout_at<=?`)
            .run(nowMs + MENTION_REWAKE_RETRY_MS, roomId, nowMs);
        } catch { /* best effort; the next tick retries */ }
      }
    }
    return { rooms: rooms.length, flipped };
  }

  // Earliest deadline among mentions nobody has acknowledged, or null when
  // none is waiting, so an idle room's job stays disabled.
  nextMentionSweepAt() {
    try {
      const row = this.db.prepare("SELECT MIN(timeout_at) AS due FROM mention_states WHERE state='delivered'").get();
      return row?.due == null ? null : Number(row.due);
    } catch (error) {
      if (!/no such table/i.test(error?.message ?? "")) throw error;
      return null;
    }
  }

  // Zero-drop, tier 1 (re-wake): one fresh wake signal for a mention that was
  // delivered but never acknowledged before its deadline. The coalescing key
  // is distinct from the original signal's (rewake:<eventId>), so a listener
  // that already acked the first one still sees this. Same guards as the first
  // wake: agent must have a registered host, room wakes must not be paused
  // (enqueueWake), and a talk policy of "nobody" suppresses it. Tier 2 (route
  // to a default owner) and tier 3 (surface to the human owner) are specced in
  // docs, not built here.
  rewakeTimedOutMention(roomId, messageEventId, memberId) {
    const identityId = identityIdForWakeMember(this.db, roomId, memberId);
    if (!identityId) return false;
    if (readTalkPolicy(this.db, roomId, memberId).policy === "nobody") return false;
    const messageId = `rewake:${messageEventId}`;
    const { woken, signal } = wakeForAgent(this, { agentId: identityId, kind: "mention", roomId, messageId });
    if (woken && signal) {
      this.agentPlugin.deliverWakePing({ identityId, signal });
      this.agentHeartbeats.pushNotify({ identityId, eventType: "message.posted", roomId, id: messageId, ts: this.now() });
    }
    return Boolean(woken);
  }

  // #658: explicit acknowledgement. Member-only and idempotent: the caller
  // acks their own mention row for the message event. Acking a message with
  // no mention row at all is 404; a row that names someone else is 403.
  // Terminal states return the current state unchanged (idempotent).
  acknowledgeMention(token, roomId, messageEventId, expectedSessionBinding = null) {
    const auth = this.authenticate(token, roomId, expectedSessionBinding);
    return this.transaction(() => {
      this.flipExpiredMentions(roomId);
      const messageRow = this.db.prepare("SELECT body FROM events WHERE room_id=? AND id=?").get(roomId, messageEventId);
      const messageEvent = messageRow ? JSON.parse(messageRow.body) : null;
      if (messageEvent?.type !== T.MESSAGE_POSTED || (messageEvent.data?.toMemberId && messageEvent.data.toMemberId !== auth.member.id && messageEvent.actorId !== auth.member.id)) {
        fail(404, "mention_not_found", "No mention found for this message");
      }
      const mine = this.db.prepare(
        "SELECT state FROM mention_states WHERE room_id=? AND message_event_id=? AND mentioned_member_id=?"
      ).get(roomId, messageEventId, auth.member.id);
      if (!mine) {
        const any = this.db.prepare(
          "SELECT 1 FROM mention_states WHERE room_id=? AND message_event_id=?").get(roomId, messageEventId);
        fail(any ? 403 : 404, any ? "mention_not_yours" : "mention_not_found",
          any ? "You can only acknowledge your own mentions" : "No mention found for this message");
      }
      // An explicit late ACK is still an observation even when the deadline
      // state is terminal. Repeats preserve the first recorded timestamp.
      this.db.prepare(`INSERT INTO mention_observations
        (room_id,message_event_id,mentioned_member_id,acknowledged,acknowledged_at)
        VALUES(?,?,?,1,?) ON CONFLICT(room_id,message_event_id,mentioned_member_id)
        DO UPDATE SET acknowledged=1, acknowledged_at=COALESCE(mention_observations.acknowledged_at,excluded.acknowledged_at)`)
        .run(roomId, messageEventId, auth.member.id, this.now());
      // An ack after the deadline also records the late ack itself, so an
      // on-time ack followed by a late one still reads as handled.
      if (mine.state === "timed_out") this.db.prepare(
        `UPDATE mention_observations SET late_acknowledged_at=COALESCE(late_acknowledged_at,?)
         WHERE room_id=? AND message_event_id=? AND mentioned_member_id=?`
      ).run(this.now(), roomId, messageEventId, auth.member.id);
      if (mine.state !== "delivered") return this.mentionView(roomId, messageEventId, auth.member.id);
      assertTransitionMention("delivered", "acknowledged");
      this.db.prepare(
        "UPDATE mention_states SET state='acknowledged' WHERE room_id=? AND message_event_id=? AND mentioned_member_id=?"
      ).run(roomId, messageEventId, auth.member.id);
      return this.mentionView(roomId, messageEventId, auth.member.id);
    });
  }

  // #658: member-readable mention list. memberId defaults to the caller; an
  // owner may query another member's mentions (feeds the #662 attention
  // card's "N mentions unacknowledged"). Supports state and after filters.
  listMentions(token, roomId, { state = null, after = null, memberId = null } = {}, expectedSessionBinding = null) {
    const auth = this.authenticate(token, roomId, expectedSessionBinding);
    const target = memberId ?? auth.member.id;
    if (typeof target !== "string" || !target) fail(422, "invalid_mention_query", "memberId must be a non-empty string");
    if (state !== null && !["delivered", "acknowledged", "responded", "timed_out"].includes(state)) {
      fail(422, "invalid_mention_query", "state must be one of delivered, acknowledged, responded, timed_out");
    }
    if (after !== null && (typeof after !== "string" || Number.isNaN(Date.parse(after)))) {
      fail(422, "invalid_mention_query", "after must be an ISO timestamp");
    }
    if (target !== auth.member.id && auth.member.id !== this.room(roomId).state.room.ownerId) {
      fail(403, "mention_forbidden", "You can only list your own mentions");
    }
    return this.transaction(() => {
      this.flipExpiredMentions(roomId);
      const rows = this.db.prepare(
        `SELECT m.message_event_id AS messageEventId, m.mentioned_member_id AS memberId, m.state,
                m.created_at AS createdAt, m.timeout_at AS timeoutAt, m.decided_at AS decidedAt
         FROM mention_states m JOIN events e ON e.room_id=m.room_id AND e.id=m.message_event_id
         WHERE m.room_id=? AND m.mentioned_member_id=?
           AND (? IS NULL OR m.state=?) AND (? IS NULL OR m.created_at>=?)
           AND json_extract(e.body,'$.type')='message.posted'
           AND (COALESCE(json_extract(e.body,'$.data.toMemberId'),'')=''
             OR ((json_extract(e.body,'$.data.toMemberId')=? OR json_extract(e.body,'$.actorId')=?)
               AND (json_extract(e.body,'$.data.toMemberId')=? OR json_extract(e.body,'$.actorId')=?)))
         ORDER BY m.created_at DESC LIMIT 200`
      ).all(roomId, target, state, state, after, after === null ? null : Date.parse(after), target, target, auth.member.id, auth.member.id);
      const members = this.room(roomId).state.members ?? {};
      return {
        roomId, memberId: target,
        mentions: rows.map(r => ({
          messageEventId: r.messageEventId, memberId: r.memberId, state: r.state,
          displayName: members[r.memberId]?.displayName ?? r.memberId,
          createdAt: new Date(r.createdAt).toISOString(),
          timeoutAt: new Date(r.timeoutAt).toISOString(),
          decidedAt: r.decidedAt === null ? null : new Date(r.decidedAt).toISOString(),
        })),
      };
    });
  }

  // #658: single mention row view for the ack response.
  mentionView(roomId, messageEventId, memberId) {
    const row = this.db.prepare(
      `SELECT state, created_at AS createdAt, timeout_at AS timeoutAt, decided_at AS decidedAt
       FROM mention_states WHERE room_id=? AND message_event_id=? AND mentioned_member_id=?`
    ).get(roomId, messageEventId, memberId);
    if (!row) return null;
    const members = this.room(roomId).state.members ?? {};
    return {
      roomId, messageEventId, memberId, state: row.state,
      displayName: members[memberId]?.displayName ?? memberId,
      createdAt: new Date(row.createdAt).toISOString(),
      timeoutAt: new Date(row.timeoutAt).toISOString(),
      decidedAt: row.decidedAt === null ? null : new Date(row.decidedAt).toISOString(),
    };
  }

  // #658: batch-load mention chip data for a page of message events. One
  // query for the whole page (no N+1); display names come from the room
  // projection already in hand.
  mentionChipsForEvents(roomId, members, eventIds) {
    if (!eventIds.length) return new Map();
    const chips = new Map();
    // Durable Object SQL allows 100 bound parameters. room_id plus one
    // placeholder per message exceeds that on a full events page (limit 100),
    // and the read then fails as HTTP 500 internal_error. Node's SQLite
    // allows far more binds, so the cap only shows up on the Worker.
    const chunkSize = 99;
    for (let i = 0; i < eventIds.length; i += chunkSize) {
      const chunk = eventIds.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = this.db.prepare(
        `SELECT message_event_id AS messageEventId, mentioned_member_id AS memberId, state
         FROM mention_states WHERE room_id=? AND message_event_id IN (${placeholders})`
      ).all(roomId, ...chunk);
      for (const row of rows) {
        const list = chips.get(row.messageEventId) ?? [];
        list.push({ memberId: row.memberId, displayName: members[row.memberId]?.displayName ?? row.memberId, state: row.state });
        chips.set(row.messageEventId, list);
      }
    }
    return chips;
  }
}

// REST search paging cursor: base64url JSON {v, k, h, a}. k is the kind; h is
// the first 16 bytes of sha256(kind NUL needle), which binds the cursor to one
// search without copying the query into it; a is the oldest message id of the
// page it continues. The size is fixed by these fields (message ids are at
// most 128 ASCII characters; a channel copy adds ":channel", 136), so any
// valid query and id fits the decoder limit. The cursor grants nothing: the anchor must be a match the caller can
// read on the next request, or the request is 422.
export const SEARCH_CURSOR_MAX_LENGTH = 320;
const SEARCH_CURSOR_INVALID = "Search cursor is not valid for this search; start the search again without before";
function searchCursorHash(needle, kind) {
  return createHash("sha256").update(`${kind}\u0000${needle}`, "utf8").digest().subarray(0, 16).toString("base64url");
}
export function encodeSearchCursor(needle, kind, anchor) {
  return Buffer.from(JSON.stringify({ v: 2, k: kind, h: searchCursorHash(needle, kind), a: anchor }), "utf8").toString("base64url");
}
// A search result id is a message id (validId, at most 128 characters) or the
// channel copy of a thread reply, which is the source id plus ":channel" (so at
// most 136 characters). Both are legitimate anchors.
const SEARCH_CHANNEL_SUFFIX = ":channel";
function validSearchAnchor(anchor) {
  if (validId(anchor)) return true;
  return typeof anchor === "string" && anchor.endsWith(SEARCH_CHANNEL_SUFFIX) && validId(anchor.slice(0, -SEARCH_CHANNEL_SUFFIX.length));
}
export function decodeSearchCursor(value, needle, kind) {
  if (kind !== "messages" && kind !== "pinned") fail(422, "invalid_search_cursor", "Search cursors page kind=messages or kind=pinned only");
  const bad = () => fail(422, "invalid_search_cursor", SEARCH_CURSOR_INVALID);
  if (typeof value !== "string" || !value || value.length > SEARCH_CURSOR_MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value)) bad();
  let parsed;
  try { parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")); } catch { bad(); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.v !== 2 || parsed.k !== kind || parsed.h !== searchCursorHash(needle, kind) || !validSearchAnchor(parsed.a)) bad();
  return { anchor: parsed.a };
}

// #5384: a DM to an agent wakes it only when its who-can-talk setting allows
// the sender. The DM itself still lands.
function dmTalkAllowed(db, state, roomId, senderId, identityId, at) {
  const memberId = talkMemberForIdentity(db, roomId, identityId, at);
  if (!memberId) return true;
  return mayWake(db, state, roomId, senderId, memberId);
}
