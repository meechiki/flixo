const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let receiptEvidenceRequest = 0;'), app.indexOf('// File base64 trigger for dispute'));

function setup({ role = 'buyer', firebaseEnabled = false } = {}) {
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'held', escrowAmount: 500, messages: [] };
    const state = { loggedInUser: { id: role }, activeRoomId: room.id, rooms: [room] };
    const fields = new Map();
    const el = id => { if (!fields.has(id)) fields.set(id, { value: '', style: {}, textContent: '', clickCount: 0, click() { this.clickCount++; } }); return fields.get(id); };
    const callbacks = [];
    const notices = [];
    let confirmed = 0;
    let writes = 0;
    const context = vm.createContext({
        state, isFirebaseEnabled: firebaseEnabled, buyerReceiptEvidenceBase64: null,
        document: { getElementById: el }, validateImageFile: () => true,
        resizeBase64ImageFromFile: (file, done, fail) => callbacks.push({ done, fail }),
        showToast: (...args) => notices.push(args), confirm: () => { confirmed++; return true; },
        getFormattedTime: () => 'now', updateViews() {}, Date,
        db: { collection() { writes++; throw Error('unexpected Firestore write'); } }
    });
    vm.runInContext(code, context);
    const select = () => vm.runInContext('handleReceiptEvidenceSelect({ target: { files: [{ type: "image/png" }] } })', context);
    const trigger = () => vm.runInContext('triggerConfirmReceiptFlow("room-1")', context);
    return { context, state, room, callbacks, notices, el, select, trigger, confirmed: () => confirmed, writes: () => writes };
}

test('Firebase mode does not solicit evidence or release a held deal', () => {
    const env = setup({ firebaseEnabled: true });
    env.trigger();
    env.select();
    assert.equal(env.el('receipt-evidence-file-input').clickCount, 0);
    assert.equal(env.callbacks.length, 0);
    assert.equal(env.room.escrowStatus, 'held');
    assert.equal(env.writes(), 0);
    assert.match(env.notices[0][0], /ยังไม่เปิด/);
});

test('local buyer finishes a clearly simulated deal with same-room photo', () => {
    const env = setup();
    env.select();
    env.callbacks[0].done('photo');
    env.trigger();
    assert.equal(env.room.escrowStatus, 'released');
    assert.equal(env.room.receiptEvidenceImg, 'photo');
    assert.match(env.room.messages[1].text, /ไม่มีการโอนเงินจริง/);
    assert.equal(env.writes(), 0);
});

test('seller cannot confirm buyer receipt', () => {
    const env = setup({ role: 'seller' });
    env.trigger();
    assert.equal(env.confirmed(), 0);
    assert.equal(env.room.escrowStatus, 'held');
});

test('direct receipt call without a photo cannot finish the demo deal', () => {
    const env = setup();
    vm.runInContext('confirmEscrowReceipt("room-1")', env.context);
    assert.equal(env.confirmed(), 0);
    assert.equal(env.room.escrowStatus, 'held');
});

test('photo from previous room cannot finish current deal', () => {
    const env = setup();
    env.select();
    env.state.activeRoomId = 'room-2';
    env.callbacks[0].done('old-photo');
    env.state.activeRoomId = 'room-1';
    env.trigger();
    assert.equal(env.confirmed(), 0);
    assert.equal(env.el('receipt-evidence-file-input').clickCount, 1);
});

test('buyer invalid replacement clears old receipt photo and prevents completion', () => {
    const env = setup();
    env.select();
    env.callbacks[0].done('old-photo');
    env.context.validateImageFile = () => false;
    env.select();
    assert.equal(env.context.buyerReceiptEvidenceBase64, null);
    assert.equal(env.el('confirm-receipt-btn-label').textContent, 'แนบภาพสินค้าและจบดีลจำลอง');
    env.trigger();
    assert.equal(env.room.escrowStatus, 'held');
    assert.equal(env.confirmed(), 0);
});

test('buyer image read failure explains retry and cannot finish demo deal', () => {
    const env = setup();
    env.select();
    env.callbacks[0].fail();
    env.trigger();
    assert.equal(env.context.buyerReceiptEvidenceBase64, null);
    assert.equal(env.room.escrowStatus, 'held');
    assert.equal(env.confirmed(), 0);
    assert.match(env.notices[0][0], /อ่านภาพ.*ไม่สำเร็จ/);
});

test('buyer image error from previous deal does not appear on current deal', () => {
    const env = setup();
    env.select();
    env.state.activeRoomId = 'room-2';
    env.callbacks[0].fail();
    assert.equal(env.notices.length, 0);
});
