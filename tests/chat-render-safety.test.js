const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const helpers = app.slice(app.indexOf('function escapeHtml('), app.indexOf('// Paste your Firebase Credentials'));
const render = app.slice(app.indexOf('function renderActiveChatMessagesUI()'), app.indexOf('let chatImageSelectionRequest = 0;'));

function setup(role, message, loadState = 'ready', firebaseEnabled = true, escrowAmount = 50) {
    const output = { innerHTML: '', scrollHeight: 0, scrollTop: 0 };
    const state = { loggedInUser: { id: role }, activeRoomId: 'room-1', rooms: [{ id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none', escrowAmount }], activeRoomMessages: Array.isArray(message) ? message : [message] };
    const context = vm.createContext({
        state, document: { getElementById: () => output }, MOCK_PHOTOS: { product: {} },
        isFirebaseEnabled: firebaseEnabled, proposalRejectingKey: null, chatMessagesLoadState: loadState, updateProposalUI() {}, applyChatComposerState() {}, Number, encodeURIComponent, JSON
    });
    vm.runInContext(helpers + render, context);
    vm.runInContext('renderActiveChatMessagesUI()', context);
    return output.innerHTML;
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: unsafe image and timestamp cannot inject chat markup`, () => {
        const html = setup(role, { sender: 'seller', image: `x" onerror="alert(1)`, timestamp: '<img src=x onerror=alert(2)>', text: 'hello' });
        assert.doesNotMatch(html, /<img src=x/);
        assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
        assert.doesNotMatch(html, /class="chat-msg-img"/);
    });
}

test('valid JPEG image remains visible and uses a fixed click handler', () => {
    const html = setup('buyer', { sender: 'seller', imageBase64: 'data:image/jpeg;base64,aGVsbG8=', timestamp: '12:00' });
    assert.match(html, /src="data:image\/jpeg;base64,aGVsbG8="/);
    assert.match(html, /openFullImageModal\(this.src\)/);
});

test('proposal apostrophe cannot escape its detail button handler', () => {
    const html = setup('buyer', { sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: `Bob's item`, desc: 'hello', price: 50, category: 'other', imageBase64: 'data:image/jpeg;base64,aGVsbG8=' } });
    assert.match(html, /Bob&#39;s item/);
    assert.match(html, /Bob%27s%20item/);
    assert.doesNotMatch(html, /Bob's item/);
});

test('buyer sees disabled reject actions for duplicate proposal timestamps', () => {
    const proposal = { sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: 'สินค้า', desc: 'รายละเอียด', category: 'other', price: 50, imageBase64: 'data:image/jpeg;base64,aGVsbG8=' } };
    const html = setup('buyer', [proposal, { ...proposal }]);
    assert.match(html, /ข้อเสนอซ้ำ โหลดแชทใหม่/);
    assert.match(html, /title="ข้อเสนอมีเวลาอ้างอิงซ้ำ กรุณาโหลดแชทใหม่" disabled/);
});

test('buyer sees a disabled payment action for a stale local proposal', () => {
    const proposal = { sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: 'สินค้า', desc: 'รายละเอียด', category: 'other', price: 50, imageBase64: 'data:image/jpeg;base64,aGVsbG8=' } };
    const html = setup('buyer', proposal, 'ready', false, 60);
    assert.match(html, /title="ยอดข้อเสนอนี้ไม่ตรงกับยอดปัจจุบันของดีล"/);
    assert.match(html, /ข้อเสนอเดิม ดูรายการล่าสุด/);
    assert.match(html, /onclick="openPaymentQR[^>]+disabled/);
});

test('buyer can open the current local demo proposal', () => {
    const proposal = { sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: 'สินค้า', desc: 'รายละเอียด', category: 'other', price: 50, imageBase64: 'data:image/jpeg;base64,aGVsbG8=' } };
    const html = setup('buyer', proposal, 'ready', false, 50);
    assert.match(html, /ดูการชำระเงินจำลอง/);
    assert.doesNotMatch(html, /ข้อเสนอเดิม ดูรายการล่าสุด/);
});

for (const role of ['buyer', 'seller']) test(`${role}: proposal without product photo cannot show actions`, () => {
    const html = setup(role, { sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: 'สินค้า', desc: 'รายละเอียด', category: 'other', price: 50 } });
    assert.match(html, /ใบเสนอราคานี้ข้อมูลไม่ครบ/);
    assert.doesNotMatch(html, /rejectProposal/);
});

test('seller sees a rejected proposal and the next step while the deal remains open', () => {
    const html = setup('seller', { sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: 'สินค้า', desc: 'รายละเอียด', price: 50, category: 'other', rejected: true } });
    assert.match(html, /ผู้ซื้อปฏิเสธข้อเสนอนี้แล้ว ส่งข้อเสนอใหม่ได้/);
    assert.doesNotMatch(html, /ใบเสนอราคาของคุณส่งออกไปแล้ว/);
});

test('buyer sees the rejected proposal without a payment action', () => {
    const html = setup('buyer', { sender: 'seller', isProposal: true, clientTimestamp: 12, proposal: { name: 'สินค้า', desc: 'รายละเอียด', price: 50, category: 'other', rejected: true } });
    assert.match(html, /ยกเลิกข้อเสนอนี้แล้ว/);
    assert.doesNotMatch(html, /onclick="openPaymentQR/);
});

for (const role of ['buyer', 'seller']) test(`${role}: malformed proposal keeps chat visible without payment action`, () => {
    const html = setup(role, { sender: 'seller', isProposal: true, proposal: { name: 'Broken', price: 'invalid' } });
    assert.match(html, /ใบเสนอราคานี้ข้อมูลไม่ครบ/);
    assert.doesNotMatch(html, /onclick="openPaymentQR/);
});

for (const role of ['buyer', 'seller']) test(`${role}: proposal without product details cannot show payment action`, () => {
    const html = setup(role, { sender: 'seller', isProposal: true, proposal: { name: 'สินค้า', price: 50, desc: '' } });
    assert.match(html, /ใบเสนอราคานี้ข้อมูลไม่ครบ/);
    assert.doesNotMatch(html, /onclick="openPaymentQR/);
});

for (const role of ['buyer', 'seller']) test(`${role}: proposal without category cannot show payment action`, () => {
    const html = setup(role, { sender: 'seller', isProposal: true, proposal: { name: 'สินค้า', price: 50, desc: 'รายละเอียด' } });
    assert.match(html, /ใบเสนอราคานี้ข้อมูลไม่ครบ/);
    assert.doesNotMatch(html, /onclick="openPaymentQR/);
});

for (const role of ['buyer', 'seller']) test(`${role}: proposal without a usable timestamp cannot show a broken reject action`, () => {
    const html = setup(role, { sender: 'seller', isProposal: true, proposal: { name: 'สินค้า', price: 50, desc: 'รายละเอียด', category: 'other' } });
    assert.match(html, /ใบเสนอราคานี้ข้อมูลไม่ครบ/);
    assert.doesNotMatch(html, /rejectProposal/);
});

for (const role of ['buyer', 'seller']) test(`${role}: buyer-authored proposal cannot show payment action`, () => {
    const html = setup(role, { sender: 'buyer', isProposal: true, proposal: { name: 'สินค้า', desc: 'รายละเอียด', price: 50 } });
    assert.match(html, /ไม่ใช่ข้อความจากผู้ขาย/);
    assert.doesNotMatch(html, /onclick="openPaymentQR/);
});

for (const role of ['buyer', 'seller']) test(`${role}: invalid message entry shows retry hint instead of breaking chat`, () => {
    const html = setup(role, null);
    assert.match(html, /ข้อความนี้แสดงผลไม่ได้/);
    assert.match(html, /ลองโหลดแชทใหม่/);
});

test('loading and failed chat states explain what happened and offer retry', () => {
    assert.match(setup('buyer', { text: 'old private message' }, 'loading'), /กำลังโหลดข้อความ/);
    const failed = setup('seller', { text: 'old private message' }, 'error');
    assert.match(failed, /โหลดข้อความไม่สำเร็จ/);
    assert.match(failed, /retryActiveChatMessages/);
    assert.doesNotMatch(failed, /old private message/);
});

for (const role of ['buyer', 'seller']) test(`${role}: empty deal chat explains the next step`, () => {
    const html = setup(role, []);
    assert.match(html, /ยังไม่มีข้อความในดีลนี้/);
    assert.match(html, /เริ่มพูดคุยหรือตรวจรายละเอียดดีล/);
});
