const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let proposalRejectingKey = null;'), app.indexOf('// Compress any image file'));

function setup({ role = 'buyer', fail = false, deferred = false } = {}) {
    const proposal = { id: 'proposal-1', sender: 'seller', isProposal: true, clientTimestamp: 123, proposal: { name: 'สินค้า', rejected: false } };
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none', messages: [proposal] };
    const state = { loggedInUser: { id: role }, sessionAuthUid: 'auth-1', activeRoomId: room.id, rooms: [room], activeRoomMessages: [proposal], closedRooms: [] };
    const auth = { currentUser: { uid: 'auth-1', isAnonymous: false } };
    const calls = { update: 0, set: 0, commit: 0, renders: 0, close: 0 };
    const notices = [];
    let release;
    const gate = deferred ? new Promise(resolve => { release = resolve; }) : null;
    const context = vm.createContext({
        state, auth, isFirebaseEnabled: true, chatMessagesLoadState: 'ready',
        db: {
            collection() { return { doc() { return { collection() { return { doc() { return {}; } }; } }; } }; },
            batch() { return {
                update() { calls.update++; }, set() { calls.set++; },
                async commit() { calls.commit++; if (gate) await gate; if (fail) throw Error('offline'); }
            }; }
        },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'now' } } },
        renderActiveChatMessagesUI: () => { calls.renders++; },
        closeModal() { calls.close++; }, showToast: (...args) => notices.push(args), getFormattedTime: () => 'now', console: { error() {} }, Date
    });
    vm.runInContext(code, context);
    return { context, state, auth, room, proposal, calls, notices, release };
}

test('buyer rejection writes proposal state and notice in one batch', async () => {
    const env = setup({ deferred: true });
    const rejecting = vm.runInContext('rejectProposal("room-1", 123)', env.context);
    await vm.runInContext('rejectProposal("room-1", 123)', env.context);
    assert.equal(env.calls.commit, 1);
    assert.equal(env.proposal.proposal.rejected, false);
    env.release();
    await rejecting;
    assert.equal(env.calls.update, 1);
    assert.equal(env.calls.set, 1);
    assert.equal(env.proposal.proposal.rejected, true);
    assert.match(env.notices.at(-1)[0], /ปฏิเสธข้อเสนอแล้ว/);
});

test('write failure preserves proposal for buyer retry', async () => {
    const env = setup({ fail: true });
    await vm.runInContext('rejectProposal("room-1", 123)', env.context);
    assert.equal(env.proposal.proposal.rejected, false);
    assert.match(env.notices.at(-1)[0], /ลองอีกครั้ง/);
});

test('seller cannot reject a buyer offer', async () => {
    const env = setup({ role: 'seller' });
    await vm.runInContext('rejectProposal("room-1", 123)', env.context);
    assert.equal(env.calls.commit, 0);
});

test('buyer-authored fake proposal cannot be rejected as a seller offer', async () => {
    const env = setup();
    env.proposal.sender = 'buyer';
    await vm.runInContext('rejectProposal("room-1", 123)', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.proposal.proposal.rejected, false);
});

test('replaced Firebase session cannot reject an old buyer offer', async () => {
    const env = setup();
    env.auth.currentUser.uid = 'auth-2';
    await vm.runInContext('rejectProposal("room-1", 123)', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.proposal.proposal.rejected, false);
    assert.match(env.notices.at(-1)[0], /เซสชันเปลี่ยน/);
});

test('duplicate proposal timestamps cannot reject the wrong offer', async () => {
    const env = setup();
    env.state.activeRoomMessages.push({ ...env.proposal, id: 'proposal-2', proposal: { ...env.proposal.proposal } });
    await vm.runInContext('rejectProposal("room-1", 123)', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.proposal.proposal.rejected, false);
    assert.match(env.notices.at(-1)[0], /เวลาอ้างอิงซ้ำกัน/);
});

for (const loadState of ['loading', 'error']) {
    test(`buyer cannot reject a stale proposal while chat history is ${loadState}`, async () => {
        const env = setup();
        env.context.chatMessagesLoadState = loadState;
        await vm.runInContext('rejectProposal("room-1", 123)', env.context);
        assert.equal(env.calls.commit, 0);
        assert.equal(env.proposal.proposal.rejected, false);
        assert.match(env.notices.at(-1)[0], /รอโหลดประวัติข้อเสนอ/);
    });
}

test('closed deal cannot reject an offer', async () => {
    const env = setup();
    env.room.status = 'closed';
    await vm.runInContext('rejectProposal("room-1", 123)', env.context);
    assert.equal(env.calls.commit, 0);
});

for (const change of ['room', 'account']) {
    test(`${change} switch while rejection is pending does not update the new view`, async () => {
        const env = setup({ deferred: true });
        const rejecting = vm.runInContext('rejectProposal("room-1", 123)', env.context);
        if (change === 'room') env.state.activeRoomId = 'room-2';
        else env.state.loggedInUser = { id: 'other' };
        env.release();
        await rejecting;
        assert.equal(env.calls.commit, 1);
        assert.equal(env.proposal.proposal.rejected, false);
        assert.equal(env.calls.close, 0);
        assert.equal(env.notices.length, 0);
        assert.equal(vm.runInContext('proposalRejectingKey', env.context), null);
    });
}
