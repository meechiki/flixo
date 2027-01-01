const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const helpers = app.slice(app.indexOf('function escapeHtml('), app.indexOf('// Paste your Firebase Credentials here:'));
const render = app.slice(app.indexOf('function renderAdminInvestigatorCard('), app.indexOf('function adminResolveDispute('));

test('admin card keeps usable evidence when historical chat entries are malformed', () => {
    const card = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    const ticket = { id: 'ticket-1', roomId: 'room-1', status: 'suspended' };
    const messages = [null, { sender: 'buyer', text: { broken: true } }, { sender: 'seller', text: 'seller evidence' }];
    const state = { disputes: [ticket], activeDisputeId: ticket.id,
        rooms: [{ id: 'room-1', buyerId: 'buyer', sellerId: 'seller', messages }], adminDisputeMessages: messages };
    const context = vm.createContext({ document: { getElementById: () => card }, state,
        isFirebaseEnabled: true, MOCK_PHOTOS: { evidence: {} }, getCategoryLabel: () => 'other' });
    vm.runInContext(helpers + render + 'renderAdminInvestigatorCard()', context);
    assert.match(card.innerHTML, /ข้อความรูปแบบไม่ถูกต้องหรือว่างเปล่า/);
    assert.match(card.innerHTML, /seller evidence/);
    assert.doesNotMatch(card.innerHTML, /ส่งข้อเสนอรายการสินค้า/);
    state.adminDisputeMessages = null;
    vm.runInContext('renderAdminInvestigatorCard()', context);
    assert.match(card.innerHTML, /ไม่มีประวัติแชทเจรจา/);
    vm.runInContext('isFirebaseEnabled = false; renderAdminInvestigatorCard()', context);
    assert.match(card.innerHTML, /seller evidence/);
});

test('admin evidence attributes only actual participants to buyer and seller', () => {
    const card = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    const ticket = { id: 'ticket-1', roomId: 'room-1', status: 'suspended' };
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', messages: [] };
    const state = { disputes: [ticket], activeDisputeId: ticket.id, rooms: [room], adminDisputeMessages: [
        { sender: 'buyer', text: 'buyer evidence' },
        { sender: 'seller', text: 'seller evidence' },
        { sender: 'stranger', text: 'unknown evidence' }
    ] };
    const context = vm.createContext({
        document: { getElementById: () => card }, state,
        isFirebaseEnabled: true, MOCK_PHOTOS: { evidence: {} }, getCategoryLabel: () => 'other'
    });
    vm.runInContext(helpers + render + 'renderAdminInvestigatorCard()', context);
    assert.match(card.innerHTML, /\[ผู้ซื้อ\]:<\/span>\s*<span>buyer evidence/);
    assert.match(card.innerHTML, /\[ผู้ขาย\]:<\/span>\s*<span>seller evidence/);
    assert.match(card.innerHTML, /\[ไม่ทราบผู้ส่ง\]:<\/span>\s*<span>unknown evidence/);
    state.rooms = [];
    vm.runInContext('renderAdminInvestigatorCard()', context);
    assert.doesNotMatch(card.innerHTML, /\[ผู้ขาย\]:|\[ผู้ซื้อ\]:/);
    assert.match(card.innerHTML, /\[ไม่ทราบผู้ส่ง\]:/);
});

for (const [status, expected] of [
    ['suspended', 'จำลองคืนยอดผู้ซื้อ'],
    ['resolved_refunded', 'คำตัดสินสิ้นสุด: บันทึกผลคืนเงิน'],
    ['resolved_released', 'คำตัดสินสิ้นสุด: บันทึกผลปล่อยยอด'],
    ['unknown', 'สถานะข้อพิพาทไม่ถูกต้อง']
]) {
    test(`admin card labels ${status} without implying a different payout`, () => {
        const card = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
        const ticket = { id: 'ticket-1', roomId: 'room-1', status };
        const context = vm.createContext({
            document: { getElementById: () => card },
            state: { disputes: [ticket], activeDisputeId: ticket.id, rooms: [], adminDisputeMessages: [] },
            isFirebaseEnabled: false, MOCK_PHOTOS: { evidence: {} }, getCategoryLabel: () => 'other'
        });
        vm.runInContext(helpers + render + 'renderAdminInvestigatorCard()', context);
        assert.match(card.innerHTML, new RegExp(expected));
        if (status === 'unknown') {
            assert.doesNotMatch(card.innerHTML, /คำตัดสินสิ้นสุด|data-admin-verdict/);
        }
    });
}

test('admin card escapes buyer and seller evidence and rejects unsafe image URLs', () => {
    const injected = '<img src=x onerror=alert(1)>';
    const card = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    const ticket = {
        id: 'ticket-1', roomId: 'room-1', status: 'suspended', reason: injected,
        classifications: { problem: injected, goods: injected, tier: injected },
        confidence: injected, evidenceImg: 'javascript:alert(1)'
    };
    const context = vm.createContext({
        document: { getElementById: () => card },
        state: { disputes: [ticket], activeDisputeId: ticket.id, rooms: [{ id: 'room-1', buyerId: 'buyer', sellerId: 'seller', topic: injected }],
            adminDisputeMessages: [{ sender: 'buyer', text: injected }, { sender: 'seller', text: injected }] },
        isFirebaseEnabled: true, MOCK_PHOTOS: { evidence: {} }, getCategoryLabel: () => 'other'
    });
    vm.runInContext(helpers + render + 'renderAdminInvestigatorCard()', context);
    assert.doesNotMatch(card.innerHTML, /<img src=x|javascript:alert/);
    assert.match(card.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(card.innerHTML, /ยังไม่มีคำแนะนำผลคดี/);
    assert.doesNotMatch(card.innerHTML, /admin-dispute-evidence/);
});

test('admin can open a valid evidence image with the existing viewer', () => {
    const source = 'data:image/png;base64,AAAA';
    const evidence = {};
    const card = { innerHTML: '', querySelector: () => evidence, querySelectorAll: () => [] };
    const opened = [];
    const context = vm.createContext({
        document: { getElementById: () => card },
        state: { disputes: [{ id: 'ticket-2', roomId: 'room-2', status: 'suspended', evidenceImg: source }],
            activeDisputeId: 'ticket-2', rooms: [], adminDisputeMessages: [] },
        isFirebaseEnabled: true, MOCK_PHOTOS: { evidence: {} },
        getCategoryLabel: () => 'other', openFullImageModal: value => opened.push(value)
    });
    vm.runInContext(helpers + render + 'renderAdminInvestigatorCard()', context);
    assert.match(card.innerHTML, /id="admin-dispute-evidence"/);
    evidence.onclick();
    assert.deepEqual(opened, [source]);
});

test('late chat query cannot replace a newly selected dispute', async () => {
    const select = app.slice(app.indexOf('function adminSelectDispute('), app.indexOf('function renderAdminInvestigatorCard('));
    const callbacks = [];
    let renders = 0;
    const state = { activeDisputeId: null, disputes: [{ id: 'first', roomId: 'room-1' }, { id: 'second', roomId: 'room-2' }] };
    const context = vm.createContext({
        state, isFirebaseEnabled: true, adminDisputeMessageRequest: 0, hasAdminUiAccess: () => true, updateViews: () => { renders++; },
        db: { collection: () => ({ doc: () => ({ collection: () => ({ orderBy: () => ({ get: () => new Promise(resolve => callbacks.push(resolve)) }) }) }) }) },
        console: { error() {} }
    });
    vm.runInContext(select + "adminSelectDispute('first'); adminSelectDispute('second');", context);
    callbacks[0]({ forEach: fn => fn({ data: () => ({ text: 'old private log' }) }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.activeDisputeId, 'second');
    assert.equal(state.adminDisputeMessages.length, 0);
    callbacks[1]({ forEach: fn => fn({ data: () => ({ text: 'current log' }) }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.adminDisputeMessages[0].text, 'current log');
    assert.equal(renders, 3);
    vm.runInContext("adminSelectDispute('first')", context);
    state.loggedInUser = { id: 'different-admin' };
    callbacks[2]({ forEach: fn => fn({ data: () => ({ text: 'previous admin log' }) }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.adminDisputeMessages.length, 0);
    assert.equal(renders, 4);
});

test('admin dispute chat shows retry state when Firestore query fails immediately', () => {
    const select = app.slice(app.indexOf('function adminSelectDispute('), app.indexOf('function renderAdminInvestigatorCard('));
    const card = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    const state = { loggedInUser: { id: 'admin' }, activeDisputeId: null,
        disputes: [{ id: 'ticket', roomId: 'room-1', status: 'suspended' }], rooms: [], adminDisputeMessages: [] };
    const context = vm.createContext({ state, isFirebaseEnabled: true, adminDisputeMessageRequest: 0,
        hasAdminUiAccess: () => true, updateViews() {}, console: { error() {} },
        db: { collection() { throw Error('offline'); } }, document: { getElementById: () => card },
        MOCK_PHOTOS: { evidence: {} }, getCategoryLabel: () => 'other' });
    vm.runInContext(helpers + select + render + "adminSelectDispute('ticket'); renderAdminInvestigatorCard()", context);
    assert.equal(state.adminDisputeLogsState, 'error');
    assert.equal(state.adminDisputeMessages.length, 0);
    assert.match(card.innerHTML, /โหลดบทสนทนาไม่สำเร็จ.*ลองอีกครั้ง/);
});

test('late chat query cannot restore messages after its ticket is removed', async () => {
    const select = app.slice(app.indexOf('function adminSelectDispute('), app.indexOf('function renderAdminInvestigatorCard('));
    let resolveQuery;
    const state = { loggedInUser: { id: 'admin' }, activeDisputeId: null, disputes: [{ id: 'ticket', roomId: 'room-1' }], adminDisputeMessages: [] };
    const context = vm.createContext({
        state, isFirebaseEnabled: true, adminDisputeMessageRequest: 0,
        hasAdminUiAccess: () => true, updateViews() {}, console: { error() {} },
        db: { collection: () => ({ doc: () => ({ collection: () => ({ orderBy: () => ({ get: () => new Promise(resolve => { resolveQuery = resolve; }) }) }) }) }) }
    });
    vm.runInContext(select, context);
    context.adminSelectDispute('ticket');
    state.disputes = [];
    resolveQuery({ forEach: fn => fn({ data: () => ({ text: 'private log' }) }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.adminDisputeMessages.length, 0);
    context.adminSelectDispute('missing');
    assert.equal(state.activeDisputeId, 'ticket');
});
