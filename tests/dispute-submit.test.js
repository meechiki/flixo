const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let disputeSubmitting = false;'), app.indexOf('function getCategoryLabel('));

function setup({ role = 'buyer', fail = false, deferred = false, analysisDeferred = false } = {}) {
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'held', escrowAmount: 500, messages: [] };
    const state = { loggedInUser: { id: role, kycStatus: 'verified' }, sessionAuthUid: 'auth-1', activeRoomId: room.id, rooms: [room], activeRoomMessages: [] };
    const auth = { currentUser: { uid: 'auth-1', isAnonymous: false } };
    const values = { 'dispute-category': 'scam', 'dispute-reason': 'ไม่ได้รับสินค้า', 'dispute-contact-detail': '0812345678' };
    const fields = new Map();
    const el = id => { if (!fields.has(id)) fields.set(id, { value: values[id] || '', style: { display: 'block' } }); return fields.get(id); };
    const button = { innerHTML: 'ส่งเรื่อง', disabled: false };
    const calls = { set: 0, update: 0, commit: 0, close: 0 };
    const alerts = [];
    const notices = [];
    let release;
    const gate = deferred ? new Promise(resolve => { release = resolve; }) : null;
    let releaseAnalysis;
    const analysisGate = analysisDeferred ? new Promise(resolve => { releaseAnalysis = resolve; }) : null;
    const context = vm.createContext({
        state, auth, isFirebaseEnabled: true, chatMessagesLoadState: 'ready', disputeEvidenceBase64: 'photo', disputeEvidenceKey: `${role}:room-1`, disputeFormRoomId: 'room-1',
        document: { getElementById: el, querySelector: () => button },
        db: {
            collection() { return { doc() { return { id: 'ticket-1', collection() { return { doc() { return {}; } }; } }; } }; },
            batch() { return {
                set() { calls.set++; }, update() { calls.update++; },
                async commit() { calls.commit++; if (gate) await gate; if (fail) throw Error('offline'); }
            }; }
        },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'now' } } },
        runAiDisputeClassification: async (...args) => { calls.analysisArgs = args; if (analysisGate) await analysisGate; return { priority: 'normal', summary: 'test', verdict: 'review', confidence: 0, classifications: [] }; },
        getCategoryLabel: () => 'ข้อพิพาท', getFormattedTime: () => 'now',
        showToast: (...args) => notices.push(args), hasAdminUiAccess: () => false, openKycModal() { calls.kycOpen = (calls.kycOpen || 0) + 1; }, closeModal() { calls.close++; }, clearDisputeEvidence() { context.disputeEvidenceBase64 = null; }, alert: message => alerts.push(message),
        console: { error() {} }, Date
    });
    vm.runInContext(code, context);
    return { context, state, auth, room, button, calls, alerts, notices, el, release, releaseAnalysis };
}

for (const role of ['buyer', 'seller']) {
    for (const loadState of ['loading', 'error']) {
        test(`${role}: ${loadState} chat history blocks dispute submission without losing evidence`, async () => {
            const env = setup({ role });
            env.context.chatMessagesLoadState = loadState;
            await vm.runInContext('submitDispute()', env.context);
            assert.equal(env.calls.commit, 0);
            assert.equal(env.context.disputeEvidenceBase64, 'photo');
            assert.equal(env.button.disabled, false);
            assert.match(env.notices.at(-1)[0], /รอโหลดประวัติแชท/);
        });
    }
    test(`${role}: chat history failure during dispute preparation cancels the write`, async () => {
        const env = setup({ role, analysisDeferred: true });
        const sending = vm.runInContext('submitDispute()', env.context);
        env.context.chatMessagesLoadState = 'error';
        env.releaseAnalysis();
        await sending;
        assert.equal(env.calls.commit, 0);
        assert.equal(env.context.disputeEvidenceBase64, 'photo');
        assert.match(env.notices.at(-1)[0], /ประวัติแชทเปลี่ยน/);
    });
    test(`${role}: unverified account cannot submit a dispute directly`, async () => {
        const env = setup({ role });
        env.state.loggedInUser.kycStatus = 'unverified';
        await vm.runInContext('submitDispute()', env.context);
        assert.equal(env.calls.commit, 0);
        assert.equal(env.calls.kycOpen, 1);
        assert.equal(env.context.disputeEvidenceBase64, 'photo');
        assert.equal(env.button.disabled, false);
        assert.match(env.notices.at(-1)[0], /ยืนยันตัวตน/);
    });
    test(`${role}: replaced Firebase session cannot submit dispute evidence`, async () => {
        const env = setup({ role });
        env.auth.currentUser.uid = 'auth-2';
        await vm.runInContext('submitDispute()', env.context);
        assert.equal(env.calls.commit, 0);
        assert.equal(env.context.disputeEvidenceBase64, 'photo');
        assert.equal(env.button.disabled, false);
        assert.match(env.notices[0][0], /เข้าสู่ระบบ/);
    });
    test(`${role}: Auth change during dispute preparation cancels the write`, async () => {
        const env = setup({ role, analysisDeferred: true });
        const sending = vm.runInContext('submitDispute()', env.context);
        env.auth.currentUser.uid = 'auth-2';
        env.releaseAnalysis();
        await sending;
        assert.equal(env.calls.commit, 0);
        assert.equal(env.context.disputeEvidenceBase64, 'photo');
        assert.equal(env.button.disabled, false);
    });
    test(`${role}: KYC loss during dispute preparation cancels the write`, async () => {
        const env = setup({ role, analysisDeferred: true });
        const sending = vm.runInContext('submitDispute()', env.context);
        env.state.loggedInUser.kycStatus = 'unverified';
        env.releaseAnalysis();
        await sending;
        assert.equal(env.calls.commit, 0);
        assert.equal(env.context.disputeEvidenceBase64, 'photo');
        assert.equal(env.button.disabled, false);
        assert.match(env.notices.at(-1)[0], /สถานะยืนยันตัวตนเปลี่ยน/);
    });
}

test('buyer dispute saves ticket, room status and notice atomically', async () => {
    const env = setup({ deferred: true });
    const sending = vm.runInContext('submitDispute()', env.context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(env.button.disabled, true);
    await vm.runInContext('submitDispute()', env.context);
    assert.equal(env.calls.commit, 1);
    env.release();
    await sending;
    assert.equal(env.calls.set, 2);
    assert.equal(env.calls.update, 1);
    assert.equal(env.calls.close, 1);
    assert.equal(env.context.disputeEvidenceBase64, null);
    assert.equal(env.calls.analysisArgs.length, 2);
    assert.equal(env.calls.analysisArgs[1], 500);
});

test('Firestore failure keeps dispute form and photo for retry', async () => {
    const env = setup({ fail: true });
    await vm.runInContext('submitDispute()', env.context);
    assert.equal(env.calls.close, 0);
    assert.equal(env.el('dispute-reason').value, 'ไม่ได้รับสินค้า');
    assert.equal(env.context.disputeEvidenceBase64, 'photo');
    assert.equal(env.button.disabled, false);
    assert.match(env.alerts.at(-1), /ลองใหม่/);
});

test('seller can submit a dispute for the same held deal', async () => {
    const env = setup({ role: 'seller' });
    await vm.runInContext('submitDispute()', env.context);
    assert.equal(env.calls.commit, 1);
    assert.equal(env.calls.close, 1);
});

for (const role of ['buyer', 'seller']) {
    test(`${role}: email alone cannot replace the required callback phone`, async () => {
        const env = setup({ role });
        env.el('dispute-contact-detail').value = 'reporter@example.invalid';
        await vm.runInContext('submitDispute()', env.context);
        assert.equal(env.calls.commit, 0);
        assert.equal(env.button.disabled, false);
        assert.match(env.alerts.at(-1), /เบอร์โทรศัพท์/);
    });
}

test('non-participant cannot open a dispute', async () => {
    const env = setup({ role: 'stranger' });
    await vm.runInContext('submitDispute()', env.context);
    assert.equal(env.calls.commit, 0);
});

test('deal without held state cannot open a dispute', async () => {
    const env = setup();
    env.room.escrowStatus = 'none';
    await vm.runInContext('submitDispute()', env.context);
    assert.equal(env.calls.commit, 0);
});

for (const change of ['room', 'account', 'evidence']) {
    test(`${change} change during dispute upload preserves the current form`, async () => {
        const env = setup({ deferred: true });
        const sending = vm.runInContext('submitDispute()', env.context);
        await new Promise(resolve => setImmediate(resolve));
        if (change === 'room') env.state.activeRoomId = 'room-2';
        else if (change === 'account') env.state.loggedInUser = { id: 'other' };
        else env.context.disputeEvidenceBase64 = 'new-photo';
        env.release();
        await sending;
        assert.equal(env.calls.commit, 1);
        assert.equal(env.calls.close, 0);
        assert.equal(env.el('dispute-reason').value, 'ไม่ได้รับสินค้า');
        assert.equal(env.context.disputeEvidenceBase64, change === 'evidence' ? 'new-photo' : 'photo');
        assert.equal(env.alerts.length, 0);
    });
}
