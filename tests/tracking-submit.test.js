const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let shipEvidenceRequest = 0;'), app.indexOf('function toggleArchiveDispute('));

function setup({ role = 'seller', fail = false, deferred = false } = {}) {
    const room = { id: 'room-1', sellerId: 'seller', buyerId: 'buyer', escrowStatus: 'held', messages: [] };
    const state = { loggedInUser: { id: role }, activeRoomId: room.id, rooms: [room] };
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { value: ({ 'tracking-carrier': 'flash', 'tracking-number': 'TH123' })[id] || '', style: { display: 'block' }, innerHTML: 'แจ้งจัดส่ง', textContent: '' });
        return elements.get(id);
    };
    let release;
    const gate = deferred ? new Promise(resolve => { release = resolve; }) : null;
    const calls = { set: 0, update: 0, commit: 0, records: [] };
    const notices = [];
    const callbacks = [];
    const context = vm.createContext({
        state, sellerShipEvidenceBase64: null, isFirebaseEnabled: true,
        document: { getElementById: el },
        validateImageFile: () => true,
        resizeBase64ImageFromFile: (file, done) => callbacks.push(done),
        db: {
            collection() { return { doc() { return { collection() { return { doc() { return {}; } }; } }; } }; },
            batch() { return {
                set(ref, data) { calls.set++; calls.records.push(data); }, update() { calls.update++; },
                async commit() { calls.commit++; if (gate) await gate; if (fail) throw Error('offline'); }
            }; }
        },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'now' } } },
        getFormattedTime: () => 'now', showToast: (...args) => notices.push(args),
        renderActiveChatMessagesUI() {}, console: { error() {} }, Date
    });
    vm.runInContext(code, context);
    const select = () => vm.runInContext('handleShipEvidenceSelect({ target: { files: [{ type: "image/png" }] } })', context);
    return { context, state, room, el, calls, notices, callbacks, select, release };
}

test('seller tracking, notice and photo commit together before form closes', async () => {
    const env = setup({ deferred: true });
    env.select();
    env.callbacks[0]('photo');
    const sending = vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.el('btn-submit-tracking').disabled, true);
    assert.equal(env.room.trackingNumber, undefined);
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.calls.commit, 1);
    env.release();
    await sending;
    assert.equal(env.calls.set, 2);
    assert.equal(env.calls.update, 1);
    assert.equal(env.room.trackingNumber, 'TH123');
    assert.match(env.calls.records[0].text, /ยังไม่ได้ยืนยันสถานะนำจ่ายจากผู้ให้บริการ/);
    assert.equal(env.room.deliveredAt, undefined);
    assert.equal(env.el('seller-tracking-form').style.display, 'none');
});

test('failed tracking write keeps form and evidence for retry', async () => {
    const env = setup({ fail: true });
    env.select();
    env.callbacks[0]('photo');
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.room.trackingNumber, undefined);
    assert.equal(env.el('seller-tracking-form').style.display, 'block');
    assert.equal(env.context.sellerShipEvidenceBase64, 'photo');
    assert.match(env.notices.at(-1)[0], /ลองอีกครั้ง/);
});

test('buyer cannot submit tracking information', async () => {
    const env = setup({ role: 'buyer' });
    await vm.runInContext('submitTrackingNumber()', env.context);
    assert.equal(env.calls.commit, 0);
});

test('photo callback from previous room cannot attach to another deal', async () => {
    const env = setup();
    env.select();
    env.state.activeRoomId = 'room-2';
    env.callbacks[0]('photo');
    assert.equal(env.context.sellerShipEvidenceBase64, null);
});
