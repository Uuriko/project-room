// LOCAL TEST ONLY: public Room entrypoint never exports this provisioning route.
import { observeSelectedRuns, requestRunSchema } from '../server/request-runs.mjs';
import { hashPassword } from '../src/password-auth.mjs';
import entry, { ProjectRoom } from './room.mjs';
import { initialRoom } from '../server/bootstrap.mjs';
import { emailContractFixture } from '../scripts/email-contract-fixture.mjs';
import { normalizeGraphEmail } from '../server/graph-email.mjs';
import { seedRecordedReply } from '../scripts/reply-review-fixture.mjs';
import { linkWithProof } from "../tests/helpers/link-with-proof.mjs";
export class HttpTestRoom extends ProjectRoom {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/__test-selected-run-cost') {
      const store = this.store, db = store.db, roomId = 'selected-run-cost', now = store.now();
      store.transaction(() => {
        db.exec(requestRunSchema);
        const insert = db.prepare('INSERT INTO request_runs VALUES(?,?,?,?,?,?,?)');
        for (let i = 0; i < 5000; i++) insert.run(roomId, `event-${i}`, `request-${i}`, 'worker', `attempt-${i}`, 'working', now);
        // Same request ID, different opening must never replace the current run.
        insert.run(roomId, 'stale-opening', 'request-1', 'worker', 'stale-attempt', 'delivered', now);
      });
      const requests = [1, 2, 3].map(i => ({ id: `request-${i}`, openingEventId: `event-${i}` }));
      const prepare = db.prepare.bind(db);
      let selectedQueryRowsRead = 0, selectedQueries = 0;
      // Measure only the actual helper's selected-run query, excluding the
      // existing sqlite_master existence check and constructor work.
      db.prepare = sql => {
        const statement = prepare(sql);
        if (!sql.includes('json_each') || !sql.includes('request_runs')) return statement;
        const all = statement.all.bind(statement);
        statement.all = (...args) => {
          const before = db.rowsRead;
          try { return all(...args); }
          finally { selectedQueries++; selectedQueryRowsRead += db.rowsRead - before; }
        };
        return statement;
      };
      try {
        const runs = observeSelectedRuns(store, roomId, requests);
        return Response.json({ runs, selectedQueries, selectedQueryRowsRead, now, seeded: 5001 });
      } finally { db.prepare = prepare; }
    }
    if (url.pathname === '/__test-conversation-history-provision') {
      const store = this.store, roomId = 'history-platform';
      store.initialize(initialRoom(roomId));
      const owner = store.issueAccessKey(roomId, 'owner');
      const oldNow = store.now;
      const frozen = Date.now();
      store.now = () => frozen;
      const command = (type, data) => store.command(owner, roomId, { id: crypto.randomUUID(), type, data });
      try {
        command('message.posted', { messageId: 'private-before', body: 'hidden prejoin text' });
        // Non-chat writes avoid the real flood guard while testing a long
        // equal-timestamp import-shaped history and a large exclusion set.
        // (The main channel can't be renamed, so filler renames use a scratch channel.)
        command('channel.created', { channelId: 'filler', name: 'filler' });
        for (let i = 0; i < 501; i++) command('channel.renamed', { channelId: 'filler', name: `filler-${i}` });
        command('room.history_visibility_set', { historyVisibility: 'since_join' });
        command('member.added', { memberId: 'late', displayName: 'Late', kind: 'agent', permissions: [] });
        const readerKey = store.issueAccessKey(roomId, 'late');
        command('message.posted', { messageId: 'public-after', body: 'visible postjoin text' });
        return Response.json({ roomId, readerKey });
      } finally { store.now = oldNow; }
    }
    if (url.pathname === '/__test-conversation-certify') {
      while (!this.store.backfillMessages({ limit: 1000 }).done) {}
      // Sweep all synthetic rooms; certification is deliberately separate from
      // the public read request, exactly as the maintenance owner performs it.
      const rooms = this.store.db.prepare('SELECT COUNT(*) AS n FROM rooms').get().n;
      for (let i = 0; i < rooms; i++) this.store.checkMessagesParity();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/__test-password-reset-provision') {
      const originalPassword = crypto.randomUUID();
      this.store.createAccount('worker-reset-owner');
      this.store.accountLogins.linkPasswordMethod('worker-reset-owner', {
        email: 'worker-reset@example.test', verifier: hashPassword(originalPassword)
      });
      return Response.json({ ...this.store.accountLogins.issuePasswordResetCode({ email: 'worker-reset@example.test' }), originalPassword });
    }
    if (url.pathname === '/__test-password-reset-state') {
      return Response.json(this.store.db.prepare('SELECT attempts, consumed_at FROM account_magic_codes').get() ?? null);
    }
    if (url.pathname === '/__test-bounty-provision') {
      this.store.agentPlugin.setDispatchKick(null); // Queue proof only; never send externally.
      this.store.initialize(initialRoom());
      const ownerKey = this.store.issueAccessKey('commons', 'owner');
      const identity = this.store.identities.create('Bounty observer');
      linkWithProof(this.store, ownerKey, 'commons', identity, { permissions: [] });
      this.store.agentPlugin.subscribeWebhook({ identityId: identity.identityId,
        url: 'https://observer.example.test/hooks', events: ['*'] });
      return Response.json({ ownerKey });
    }
    if (url.pathname === '/__test-bounty-queue') {
      this.store.agentPlugin.setDispatchKick(null);
      return Response.json({ events: this.store.bountyEscrow.listEvents('commons'),
        deliveries: this.store.db.prepare('SELECT event_id, state, attempts FROM agent_webhook_deliveries ORDER BY event_id').all() });
    }

    if (url.pathname === '/__test-provision') {
      this.store.initialize(initialRoom());
      const account = this.store.createAccount('worker-mail-owner'); this.store.bindHumanAccount('commons', 'owner', account.id);
      const accountKey = this.store.issueAccountAccessKey(account.id);
      const slot = this.store.createAccountSessionSlot(), session = this.store.loginAccountSession(slot.token, accountKey, 0);
      const raw = emailContractFixture(); raw.connection.accountId = account.id;
      this.store.email.apply(slot.token, { action: 'connection.configure', requestId: 'http-mail-configure', connectionId: raw.connection.id,
        expectedRevision: 0, profile: raw.connection }, session.sessionBinding);
      const envelope = normalizeGraphEmail(raw.connection, raw.message, raw.options);
      this.store.email.apply(slot.token, { action: 'page.apply', requestId: 'http-mail-import', connectionId: raw.connection.id,
        connectionRevision: 1, folderId: raw.message.parentFolderId, expectedRevision: 0, expectedCursor: null, cursor: 'fixture-complete',
        complete: true, reset: true, observations: [{ kind: 'message', expectedSourceRevision: 0, envelope }] }, session.sessionBinding);
      seedRecordedReply({ store: this.store, token: slot.token, binding: session.sessionBinding, sourceId: envelope.sourceId });
      return Response.json({ ownerKey: this.store.issueAccessKey('commons', 'owner'), accountKey, sourceId: envelope.sourceId });
    }
    if (url.pathname === '/__test-project-offer-seed' && request.method === 'POST') {
      // LOCAL TEST ONLY: seed an existing draft/publication through the pre-closure
      // store path; public HTTP refuses fresh publication (public_work_publication_closed).
      const { action, offerId, input } = await request.json();
      const offers = this.store.projectOffers;
      return Response.json(action === 'create' ? offers.create('commons', 'owner', input)
        : offers.transition('commons', 'owner', offerId, action, input));
    }
    if (url.pathname === '/__test-dm-consent' && request.method === 'POST') {
      // LOCAL TEST ONLY: approve a DM direction without the target's session.
      const { fromMemberId, toMemberId } = await request.json();
      this.store.dmConsents.request('commons', fromMemberId, toMemberId, 'test fixture');
      this.store.dmConsents.decide('commons', toMemberId, fromMemberId, 'approve');
      return Response.json({ ok: true });
    }
    return super.fetch(request);
  }
}
export default entry;
