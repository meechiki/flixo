const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function hasCurrentPaymentProposal('), app.indexOf('// Spec 1.3.1.10:'));

function setup(firebaseEnabled) {
    const proposal = { sender: 'seller', isProposal: true, clientTimestamp: 123, proposal: { name: 'สินค้า', desc: 'รายละเอียด', category: 'other', price: 500, imageBase64: 'data:image/jpeg;base64,aGVsbG8=' } };
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none', escrowAmount: 500, messages: [proposal] };
    const notices = [];
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { innerText: '', style: {} });
        return elements.get(id);
    };
    let writes = 0;
    const context = vm.createContext({
        isFirebaseEnabled: firebaseEnabled,
        state: { loggedInUser: { id: 'buyer', phone: '0811111111', kycStatus: 'verified' }, rooms: [room], activeRoomId: room.id },
        db: { collection() { writes++; throw Error('Firestore write forbidden'); } },
        window: {}, document: { getElementById: el },
        showToast: (...args) => notices.push(args), hasAdminUiAccess: () => false, closeModal() {}, updateViews() {}, getFormattedTime: () => 'now',
        Math, Date
    });
    vm.runInContext(app.slice(app.indexOf('function isActionablePendingProposal('), app.indexOf('function updateProposalUI()')), context);
    vm.runInContext(code, context);
    return { context, room, proposal, notices, el, writes: () => writes };
}

test('Firebase mode blocks both UI entry and direct simulation call without writing hold', () => {
    const env = setup(true);
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    vm.runInContext('simulateKycPaymentSuccess()', env.context);
    assert.equal(env.room.escrowStatus, 'none');
    assert.equal(env.room.escrowAmount, 500);
    assert.equal(env.writes(), 0);
    assert.equal(env.room.messages.length, 1);
    assert.match(env.notices[0][0], /ยังไม่เปิดรับชำระเงินจริง/);
});

test('local prototype uses explicit simulated status and message', () => {
    const env = setup(false);
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    assert.equal(env.room.escrowAmount, 500, 'opening or cancelling the modal must not change the deal amount');
    vm.runInContext('simulateKycPaymentSuccess()', env.context);
    assert.equal(env.room.escrowStatus, 'held');
    assert.equal(env.room.escrowAmount, 500);
    assert.match(env.room.escrowMoneyState, /จำลอง/);
    assert.match(env.room.messages[1].text, /ไม่มีการชำระหรือกักเงินจริง/);
    assert.equal(env.writes(), 0);
});

test('buyer cannot open simulated payment with a different deal amount', () => {
    const env = setup(false);
    vm.runInContext("openPaymentQR('room-1', 1)", env.context);
    assert.equal(env.context.window.pendingPaymentRoomId, undefined);
    assert.equal(env.room.escrowStatus, 'none');
    assert.match(env.notices[0][0], /เปิดขั้นตอนชำระเงินจำลองไม่ได้/);
});

test('changed proposal amount prevents confirming an old simulated payment modal', () => {
    const env = setup(false);
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    env.room.escrowAmount = 600;
    vm.runInContext('simulateKycPaymentSuccess()', env.context);
    assert.equal(env.room.escrowStatus, 'none');
    assert.equal(env.room.messages.length, 1);
    assert.match(env.notices.at(-1)[0], /ข้อเสนอเปลี่ยนหรือถูกปฏิเสธแล้ว/);
});

test('rejected proposal cannot start simulated payment despite a stored room amount', () => {
    const env = setup(false);
    env.proposal.proposal.rejected = true;
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    assert.equal(env.context.window.pendingPaymentRoomId, undefined);
    assert.equal(env.room.escrowStatus, 'none');
    assert.match(env.notices.at(-1)[0], /เปิดขั้นตอนชำระเงินจำลองไม่ได้/);
});

test('proposal rejected while payment modal is open cannot enter simulated hold', () => {
    const env = setup(false);
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    env.proposal.proposal.rejected = true;
    vm.runInContext('simulateKycPaymentSuccess()', env.context);
    assert.equal(env.room.escrowStatus, 'none');
    assert.equal(env.room.messages.length, 1);
    assert.match(env.notices.at(-1)[0], /ข้อเสนอเปลี่ยนหรือถูกปฏิเสธแล้ว/);
});

test('buyer-authored proposal cannot authorize simulated payment', () => {
    const env = setup(false);
    env.proposal.sender = 'buyer';
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    assert.equal(env.context.window.pendingPaymentRoomId, undefined);
    assert.equal(env.room.escrowStatus, 'none');
});

test('seller cannot start or complete buyer payment simulation', () => {
    const env = setup(false);
    env.context.state.loggedInUser.id = 'seller';
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    assert.equal(env.room.escrowAmount, 500);
    env.context.window.pendingPaymentRoomId = 'room-1';
    env.context.window.pendingPaymentAmount = 500;
    vm.runInContext('simulateKycPaymentSuccess()', env.context);
    assert.equal(env.room.escrowStatus, 'none');
    assert.equal(env.room.messages.length, 1);
});

for (const change of [{ status: 'closed' }, { hasDispute: true }]) test('closed or disputed deal cannot enter simulated hold', () => {
    const env = setup(false);
    Object.assign(env.room, change);
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    assert.equal(env.context.window.pendingPaymentRoomId, undefined);
    env.context.window.pendingPaymentRoomId = 'room-1';
    env.context.window.pendingPaymentAmount = 500;
    vm.runInContext('simulateKycPaymentSuccess()', env.context);
    assert.equal(env.room.escrowStatus, 'none');
    assert.equal(env.room.messages.length, 1);
});

test('cancelling payment modal clears pending amount without changing deal', () => {
    const env = setup(false);
    const closeCode = app.slice(app.indexOf('function closeModal('), app.indexOf('/* ================= PDPA & TERMS WIZARD LOGIC'));
    vm.runInContext(closeCode, env.context);
    vm.runInContext("openPaymentQR('room-1', 500)", env.context);
    vm.runInContext("closeModal('modal-qr-pay')", env.context);
    assert.equal(env.room.escrowAmount, 500);
    assert.equal(env.room.escrowStatus, 'none');
    assert.equal(env.context.window.pendingPaymentAmount, null);
    assert.equal(env.context.window.pendingPaymentRoomId, null);
    vm.runInContext('simulateKycPaymentSuccess()', env.context);
    assert.equal(env.room.escrowStatus, 'none');
    assert.equal(env.room.messages.length, 1);
});

test('old held room cannot trigger client-side automatic release', () => {
    const releaseCode = app.slice(app.indexOf('function checkAutoReleaseEscrow('), app.indexOf('// Spec 1.3.5.3:'));
    const context = vm.createContext({ isFirebaseEnabled: true, db: { collection() { throw Error('Unexpected write'); } } });
    vm.runInContext(releaseCode, context);
    vm.runInContext("checkAutoReleaseEscrow([{ id: 'old', escrowStatus: 'held', deliveredAt: 1 }])", context);
});

test('old held room cannot claim buyer-triggered payout in Firebase mode', () => {
    const receiptCode = app.slice(app.indexOf('function confirmEscrowReceipt('), app.indexOf('// File base64 trigger for dispute'));
    const env = setup(true);
    env.room.escrowStatus = 'held';
    vm.runInContext(receiptCode, env.context);
    vm.runInContext("confirmEscrowReceipt('room-1')", env.context);
    assert.equal(env.room.escrowStatus, 'held');
    assert.equal(env.writes(), 0);
    assert.match(env.notices.at(-1)[0], /ยังไม่เปิดการปล่อยเงิน/);
});
