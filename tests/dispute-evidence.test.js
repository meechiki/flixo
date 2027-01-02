const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let disputeEvidenceRequest = 0;'), app.indexOf('async function startAdminSupportChat('));

function setup(role = 'buyer') {
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'held' };
    const state = { loggedInUser: { id: role, kycStatus: 'verified' }, activeRoomId: room.id, rooms: [room] };
    const fields = new Map();
    const el = id => { if (!fields.has(id)) fields.set(id, { value: '', style: {}, textContent: '' }); return fields.get(id); };
    const callbacks = [];
    const notices = [];
    const context = vm.createContext({
        state, isFirebaseEnabled: false, disputeEvidenceBase64: null, document: { getElementById: el },
        validateImageFile: file => file.type === 'image/png',
        resizeBase64ImageFromFile: (file, done, failed) => callbacks.push({ done, failed }),
        hasAdminUiAccess: () => false, showToast: (...args) => notices.push(args), alert() {}, openKycModal() {}
    });
    vm.runInContext(code, context);
    const open = () => vm.runInContext('triggerOpenDisputeModal("room-1")', context);
    const select = (type = 'image/png') => vm.runInContext(`handleDisputeFileChange({ target: { files: [{ type: ${JSON.stringify(type)} }] } })`, context);
    return { context, state, room, el, callbacks, notices, open, select };
}

test('buyer evidence from another room is discarded after switching', () => {
    const env = setup();
    env.open();
    env.select();
    env.state.activeRoomId = 'room-2';
    env.callbacks[0].done('old-photo');
    assert.equal(env.context.disputeEvidenceBase64, null);
});

test('seller may open dispute and selected photo is scoped to that deal', () => {
    const env = setup('seller');
    env.open();
    assert.equal(env.el('dispute-category').value, 'buyer_scam');
    env.select();
    env.callbacks[0].done('photo');
    assert.equal(env.context.disputeEvidenceBase64, 'photo');
    assert.match(env.el('dispute-evidence-status').textContent, /พร้อมส่ง/);
});

test('closed deal cannot open dispute form', () => {
    const env = setup();
    env.room.escrowStatus = 'released';
    env.open();
    assert.notEqual(env.el('modal-dispute').style.display, 'flex');
});

for (const role of ['buyer', 'seller']) for (const loadState of ['loading', 'error']) {
    test(`${role}: ${loadState} chat history keeps dispute form closed`, () => {
        const env = setup(role);
        env.context.isFirebaseEnabled = true;
        env.context.chatMessagesLoadState = loadState;
        env.open();
        assert.notEqual(env.el('modal-dispute').style.display, 'flex');
        assert.match(env.notices.at(-1)[0], /รอโหลดประวัติแชท/);
    });
}

test('image read error leaves a retry message', () => {
    const env = setup();
    env.open();
    env.select();
    env.callbacks[0].failed();
    assert.equal(env.context.disputeEvidenceBase64, null);
    assert.match(env.el('dispute-evidence-status').textContent, /ไม่สำเร็จ/);
});

test('older image callback cannot replace a newer selected photo', () => {
    const env = setup();
    env.open();
    env.select();
    env.select();
    env.callbacks[0].done('old-photo');
    assert.equal(env.context.disputeEvidenceBase64, null);
    env.callbacks[1].done('new-photo');
    assert.equal(env.context.disputeEvidenceBase64, 'new-photo');
});

for (const role of ['buyer', 'seller']) {
    test(`${role} selecting an invalid replacement clears the old dispute evidence`, () => {
        const env = setup(role);
        env.open();
        env.select();
        env.callbacks[0].done('old-photo');
        assert.equal(env.context.disputeEvidenceBase64, 'old-photo');

        env.select('application/pdf');
        assert.equal(env.context.disputeEvidenceBase64, null);
        assert.equal(env.el('dispute-evidence-preview').style.display, 'none');
        assert.match(env.el('dispute-evidence-status').textContent, /ถูกล้างแล้ว/);
        assert.equal(env.callbacks.length, 1);
    });

    test(`${role} invalid replacement rejects an older image resize callback`, () => {
        const env = setup(role);
        env.open();
        env.select();
        env.select('application/pdf');
        env.callbacks[0].done('late-photo');
        assert.equal(env.context.disputeEvidenceBase64, null);
        assert.notEqual(env.el('dispute-evidence-preview').style.display, 'block');
    });
}
