const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let shipEvidenceRequest = 0;'), app.indexOf('function toggleArchiveDispute('));

function setup({ role = 'seller', firebaseEnabled = true } = {}) {
    const room = { id: 'room-1', sellerId: 'seller', buyerId: 'buyer', escrowStatus: 'held', messages: [] };
    const state = { loggedInUser: { id: role }, activeRoomId: room.id, rooms: [room] };
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { value: ({ 'tracking-carrier': 'flash', 'tracking-number': 'TH123' })[id] || '', style: { display: 'block' }, innerHTML: 'แจ้งจัดส่ง', textContent: '' });
        return elements.get(id);
    };
    const calls = { set: 0, update: 0, commit: 0, records: [] };
    const notices = [];
    const callbacks = [];
    const context = vm.createContext({
        state, sellerShipEvidenceBase64: null, isFirebaseEnabled: firebaseEnabled,
        document: { getElementById: el },
        validateImageFile: () => true,
        resizeBase64ImageFromFile: (file, done, fail) => callbacks.push({ done, fail }),
        db: {
            collection() { return { doc() { return { collection() { return { doc() { return {}; } }; } }; } }; },
            batch() { return {
                set(ref, data) { calls.set++; calls.records.push(data); }, update() { calls.update++; },
                async commit() { calls.commit++; }
            }; }
        },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'now' } } },
        getFormattedTime: () => 'now', showToast: (...args) => notices.push(args),
        renderActiveChatMessagesUI() {}, console: { error() {} }, Date
    });
    vm.runInContext(code, context);
    const select = () => vm.runInContext('handleShipEvidenceSelect({ target: { files: [{ type: "image/png" }] } })', context);
    return { context, state, room, el, calls, notices, callbacks, select };
}

test('seller cannot claim shipment from an unverified Firebase hold', async () => {
    const env = setup();
    env.select();
    assert.equal(env.callbacks.length, 0);
    assert.equal(env.context.sellerShipEvidenceBase64, null);
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.room.trackingNumber, undefined);
    assert.equal(env.room.deliveredAt, undefined);
    assert.match(env.notices.at(-1)[0], /ยืนยันรับชำระจากผู้ให้บริการ/);
});

test('local demo seller can submit a tracking number without Firestore writes', async () => {
    const env = setup({ firebaseEnabled: false });
    env.select();
    env.callbacks[0].done('photo');
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.room.trackingNumber, 'TH123');
    assert.match(env.room.messages[0].text, /โหมดจำลอง/);
    assert.equal(env.el('seller-tracking-form').style.display, 'none');
});

test('buyer cannot submit tracking information', async () => {
    const env = setup({ role: 'buyer', firebaseEnabled: false });
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.room.trackingNumber, undefined);
    assert.equal(env.room.messages.length, 0);
});

test('local seller needs a photo from the same deal before submitting', async () => {
    const env = setup({ firebaseEnabled: false });
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.room.trackingNumber, undefined);
    assert.match(env.notices.at(-1)[0], /แนบภาพ/);
});

test('photo callback from previous room cannot attach to another deal', async () => {
    const env = setup({ firebaseEnabled: false });
    env.select();
    env.state.activeRoomId = 'room-2';
    env.callbacks[0].done('photo');
    assert.equal(env.context.sellerShipEvidenceBase64, null);
});

test('seller invalid replacement clears old shipping photo and prevents submission', async () => {
    const env = setup({ firebaseEnabled: false });
    env.select();
    env.callbacks[0].done('old-photo');
    env.context.validateImageFile = () => false;
    env.select();
    assert.equal(env.context.sellerShipEvidenceBase64, null);
    assert.equal(env.el('ship-evidence-btn-label').textContent, 'แนบภาพสภาพสินค้า');
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.room.trackingNumber, undefined);
    assert.match(env.notices.at(-1)[0], /แนบภาพ/);
});

test('seller image read failure explains retry and cannot submit tracking', async () => {
    const env = setup({ firebaseEnabled: false });
    env.select();
    env.callbacks[0].fail();
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.context.sellerShipEvidenceBase64, null);
    assert.equal(env.room.trackingNumber, undefined);
    assert.match(env.notices[0][0], /อ่านภาพไม่สำเร็จ/);
});

test('seller image error from previous deal does not change current deal UI', () => {
    const env = setup({ firebaseEnabled: false });
    env.select();
    env.state.activeRoomId = 'room-2';
    env.el('ship-evidence-btn-label').textContent = 'current deal';
    env.callbacks[0].fail();
    assert.equal(env.el('ship-evidence-btn-label').textContent, 'current deal');
    assert.equal(env.notices.length, 0);
});
