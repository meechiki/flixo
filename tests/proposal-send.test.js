const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let proposalSending = false;'), app.indexOf('// QR payments'));

function setup({ role = 'seller', fail = false, deferred = false } = {}) {
    const room = { id: 'room-1', sellerId: 'seller', buyerId: 'buyer', escrowStatus: 'none', escrowAmount: 0 };
    const state = { loggedInUser: { id: role, kycStatus: 'verified' }, sessionAuthUid: 'auth-1', activeRoomId: room.id, rooms: [room], activeRoomMessages: [], closedRooms: [] };
    const auth = { currentUser: { uid: 'auth-1', isAnonymous: false } };
    const fields = new Map();
    const el = id => {
        if (!fields.has(id)) fields.set(id, { value: ({ 'prop-name': 'สินค้า', 'prop-price': '500', 'prop-type': 'physical', 'prop-category': 'other', 'prop-desc': 'รายละเอียด' })[id] || '', style: {} });
        return fields.get(id);
    };
    const button = { disabled: false, innerHTML: 'ส่งข้อเสนอ' };
    const notices = [];
    const calls = { update: 0, set: 0, commit: 0 };
    let release;
    const gate = deferred ? new Promise(resolve => { release = resolve; }) : null;
    const context = vm.createContext({
        state, auth, isFirebaseEnabled: true, chatMessagesLoadState: 'ready', productImagePreparingKey: null, db: {
            collection() { return { doc() { return { collection() { return { doc() { return {}; } }; } }; } }; },
            batch() { return {
                update() { calls.update++; }, set() { calls.set++; },
                async commit() { calls.commit++; if (gate) await gate; if (fail) throw Error('offline'); }
            }; }
        },
        document: { getElementById: el, querySelector: () => button }, window: { propImageBase64: 'data:image/jpeg;base64,aGVsbG8=' },
        hasAdminUiAccess: () => false, showToast: (...args) => notices.push(args),
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'now' } } },
        getFormattedTime: () => 'now', updateProposalUI() {}, alert() {}, openKycModal() {}, console: { error() {} }, Date, Math
    });
    vm.runInContext(code, context);
    vm.runInContext(app.slice(app.indexOf('function isActionablePendingProposal('), app.indexOf('async function checkMessageFilter')), context);
    return { context, state, auth, room, button, notices, calls, el, release };
}

test('seller cannot submit a proposal from a replaced Firebase session', async () => {
    const env = setup();
    env.auth.currentUser.uid = 'auth-2';
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.el('prop-name').value, 'สินค้า');
    assert.match(env.notices[0][0], /เข้าสู่ระบบ/);
});

test('seller proposal commits room amount and both messages atomically before clearing form', async () => {
    const env = setup({ deferred: true });
    const sending = vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.button.disabled, true);
    assert.equal(env.el('prop-name').value, 'สินค้า');
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 1);
    env.release();
    await sending;
    assert.equal(env.calls.update, 1);
    assert.equal(env.calls.set, 2);
    assert.equal(env.el('prop-name').value, '');
    assert.equal(env.room.escrowAmount, 500);
});

test('Firestore failure retains seller form and image for retry', async () => {
    const env = setup({ fail: true });
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.el('prop-name').value, 'สินค้า');
    assert.equal(env.el('prop-price').value, '500');
    assert.ok(env.context.window.propImageBase64);
    assert.equal(env.room.escrowAmount, 0);
    assert.equal(env.button.disabled, false);
    assert.match(env.notices.at(-1)[0], /ลองอีกครั้ง/);
});

test('buyer cannot send a seller proposal', async () => {
    const env = setup({ role: 'buyer' });
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.match(env.notices[0][0], /เฉพาะผู้ขาย/);
});

test('seller cannot send an offer missing product details', async () => {
    const env = setup();
    env.el('prop-desc').value = '   ';
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.match(env.notices.at(-1)[0], /รายละเอียด/);
    assert.equal(env.el('prop-desc').value, '   ');
});

for (const invalidPrice of ['500abc', '1,23', '1.234', '0', '999999999999999999']) {
    test(`seller cannot send a malformed price: ${invalidPrice}`, async () => {
        const env = setup();
        env.el('prop-price').value = invalidPrice;
        await vm.runInContext('sendProductProposal()', env.context);
        assert.equal(env.calls.commit, 0);
        assert.equal(env.el('prop-price').value, invalidPrice);
        assert.match(env.notices.at(-1)[0], /ราคาให้ถูกต้อง/);
    });
}

test('seller can submit a comma-grouped price with two decimal places', async () => {
    const env = setup();
    env.el('prop-price').value = '1,500.50';
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 1);
    assert.equal(env.room.escrowAmount, 1500.5);
});

test('buyer-authored fake proposal does not block the real seller form', async () => {
    const env = setup();
    env.state.activeRoomMessages = [{ sender: 'buyer', isProposal: true, proposal: { name: 'fake', price: 50 } }];
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 1);
});

test('incomplete old seller proposal lets seller send a corrected offer', async () => {
    const env = setup();
    env.state.activeRoomMessages = [{ sender: 'seller', isProposal: true, proposal: { name: 'สินค้า', desc: '', price: 50 } }];
    vm.runInContext('updateProposalUI()', env.context);
    assert.equal(env.button.disabled, false);
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 1);
});

test('seller proposal without a category does not lock the corrected offer', async () => {
    const env = setup();
    env.state.activeRoomMessages = [{ sender: 'seller', isProposal: true, proposal: { name: 'สินค้า', desc: 'รายละเอียด', price: 50 } }];
    vm.runInContext('updateProposalUI()', env.context);
    assert.equal(env.button.disabled, false);
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 1);
});

test('seller proposal without timestamp does not lock the corrected offer', async () => {
    const env = setup();
    env.state.activeRoomMessages = [{ sender: 'seller', isProposal: true, proposal: { name: 'สินค้า', desc: 'รายละเอียด', category: 'other', price: 50 } }];
    vm.runInContext('updateProposalUI()', env.context);
    assert.equal(env.button.disabled, false);
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 1);
});

test('old seller proposal without a product photo does not lock a corrected offer', async () => {
    const env = setup();
    env.state.activeRoomMessages = [{ sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: 'สินค้า', desc: 'รายละเอียด', category: 'other', price: 50 } }];
    vm.runInContext('updateProposalUI()', env.context);
    assert.equal(env.button.disabled, false);
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 1);
});

test('finishing an earlier room send does not clear the current room form', async () => {
    const env = setup({ deferred: true });
    const sending = vm.runInContext('sendProductProposal()', env.context);
    env.state.activeRoomId = 'room-2';
    env.el('prop-name').value = 'ร่างห้องใหม่';
    env.release();
    await sending;
    assert.equal(env.el('prop-name').value, 'ร่างห้องใหม่');
});

test('account switch during proposal send keeps the new session form', async () => {
    const env = setup({ deferred: true });
    const sending = vm.runInContext('sendProductProposal()', env.context);
    env.state.loggedInUser = { id: 'seller', kycStatus: 'verified' };
    env.el('prop-name').value = 'ร่างบัญชีใหม่';
    env.release();
    await sending;
    assert.equal(env.calls.commit, 1);
    assert.equal(env.el('prop-name').value, 'ร่างบัญชีใหม่');
    assert.equal(env.context.window.propImageBase64, 'data:image/jpeg;base64,aGVsbG8=');
    assert.equal(env.notices.length, 0);
});

test('new photo selected during proposal send is not cleared by the old result', async () => {
    const env = setup({ deferred: true });
    const sending = vm.runInContext('sendProductProposal()', env.context);
    env.context.window.propImageBase64 = 'data:image/jpeg;base64,bmV3';
    env.el('prop-name').value = 'ร่างรูปใหม่';
    env.release();
    await sending;
    assert.equal(env.calls.commit, 1);
    assert.equal(env.el('prop-name').value, 'ร่างรูปใหม่');
    assert.equal(env.context.window.propImageBase64, 'data:image/jpeg;base64,bmV3');
});

test('editing product details during upload preserves the newer draft', async () => {
    const env = setup({ deferred: true });
    const sending = vm.runInContext('sendProductProposal()', env.context);
    env.el('prop-name').value = 'รายละเอียดที่แก้ใหม่';
    env.release();
    await sending;
    assert.equal(env.el('prop-name').value, 'รายละเอียดที่แก้ใหม่');
    assert.equal(env.context.window.propImageBase64, 'data:image/jpeg;base64,aGVsbG8=');
});

test('offer without a product photo is kept on the form', async () => {
    const env = setup();
    env.context.window.propImageBase64 = null;
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.equal(env.el('prop-name').value, 'สินค้า');
    assert.match(env.notices.at(-1)[0], /แนบรูปสินค้า/);
});

test('offer cannot send while its product photo is being prepared', async () => {
    const env = setup();
    env.context.productImagePreparingKey = 'seller:room-1';
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 0);
    assert.match(env.notices.at(-1)[0], /กำลังเตรียมรูป/);
});

for (const historyState of ['loading', 'error']) {
    test(`seller cannot send an offer while message history is ${historyState}`, async () => {
        const env = setup();
        env.context.chatMessagesLoadState = historyState;
        vm.runInContext('updateProposalUI()', env.context);
        assert.equal(env.button.disabled, true);
        assert.match(env.button.innerHTML, historyState === 'loading' ? /กำลังโหลด/ : /ลองใหม่/);
        await vm.runInContext('sendProductProposal()', env.context);
        assert.equal(env.calls.commit, 0);
        assert.equal(env.el('prop-name').value, 'สินค้า');
        assert.match(env.notices.at(-1)[0], /รอโหลดประวัติข้อเสนอ/);
        env.context.chatMessagesLoadState = 'ready';
        vm.runInContext('updateProposalUI()', env.context);
        assert.equal(env.button.disabled, false);
    });
}

for (const [label, change] of [
    ['funds held', room => { room.escrowStatus = 'held'; }],
    ['dispute suspended', room => { room.escrowStatus = 'suspended'; }],
    ['deal released', room => { room.escrowStatus = 'released'; }],
    ['room closed', room => { room.status = 'closed'; }]
]) {
    test(`${label} blocks seller proposal in UI and send handler`, async () => {
        const env = setup();
        change(env.room);
        vm.runInContext('updateProposalUI()', env.context);
        assert.equal(env.button.disabled, true);
        assert.match(env.button.innerHTML, /ไม่เปิดรับ/);
        await vm.runInContext('sendProductProposal()', env.context);
        assert.equal(env.calls.commit, 0);
        assert.match(env.notices.at(-1)[0], /ไม่เปิดรับ/);
    });
}

test('locally closed deal blocks another seller proposal', async () => {
    const env = setup();
    env.state.closedRooms.push(env.room.id);
    await vm.runInContext('sendProductProposal()', env.context);
    assert.equal(env.calls.commit, 0);
});
