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
        validateImageFile: () => true,
        resizeBase64ImageFromFile: (file, done, failed) => callbacks.push({ done, failed }),
        hasAdminUiAccess: () => false, showToast: (...args) => notices.push(args), alert() {}, openKycModal() {}
    });
    vm.runInContext(code, context);
    const open = () => vm.runInContext('triggerOpenDisputeModal("room-1")', context);
    const select = () => vm.runInContext('handleDisputeFileChange({ target: { files: [{ type: "image/png" }] } })', context);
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
