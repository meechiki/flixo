const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let roomsListenerRequest = 0;'), app.indexOf('let adminDisputeListenerRequest = 0;'));

function setup(role = 'buyer') {
    const state = { loggedInUser: { id: role }, rooms: [], activeRoomId: null, activeRoomMessages: [{ text: 'old' }] };
    const listeners = [];
    const opened = [];
    const activeUnsubscribers = { rooms: null, users: null, messages: null };
    const context = vm.createContext({
        state, isFirebaseEnabled: true, activeUnsubscribers,
        db: { collection(name) { assert.equal(name, 'rooms'); return {
            where() { return this; },
            onSnapshot(success, error) {
                const listener = { success, error, closed: false };
                listeners.push(listener);
                return () => { listener.closed = true; };
            }
        }; } },
        hasAdminUiAccess: () => false, renderDealsSidebar() {}, renderDealChatWindow() {}, renderAdminPanel() {},
        listenToAdminDisputes() {}, listenToActiveChatMessages: id => opened.push(id),
        checkSimulatedDeliveryStatus() { throw Error('Browser must not infer parcel delivery'); },
        checkAutoReleaseEscrow() {},
        console: { error() {}, warn() {} }
    });
    vm.runInContext(code, context);
    const snapshot = (ids, data = {}) => ({ forEach(fn) { ids.forEach(id => fn({ id, data: () => ({ buyerId: role, sellerId: 'partner', ...data }) })); } });
    return { context, state, listeners, opened, snapshot };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: old shipment snapshot does not claim carrier delivery`, () => {
        const env = setup(role);
        vm.runInContext('initRealtimeListeners()', env.context);
        env.listeners[0].success(env.snapshot(['held-room'], {
            escrowStatus: 'held', trackingCarrier: 'thpost', trackingNumber: 'EXAMPLE',
            trackingSubmittedAt: 1
        }));
        assert.equal(env.state.rooms[0].deliveredAt, undefined);
        assert.equal(env.state.rooms[0].trackingNumber, 'EXAMPLE');
    });
}

test('public app has no carrier token or client delivery writer', () => {
    assert.doesNotMatch(app, /FLIXO_THAILANDPOST_TOKEN|MOCK_CARRIER_TRANSIT_MS|checkDeliveryStatusForRoom/);
    assert.doesNotMatch(app, /deliveredAt\s*:/);
});

for (const role of ['buyer', 'seller']) {
    test(`${role}: late room snapshot after account switch cannot restore old deals`, () => {
        const env = setup(role);
        vm.runInContext('initRealtimeListeners()', env.context);
        env.state.loggedInUser = { id: 'other' };
        env.listeners[0].success(env.snapshot(['private-room']));
        assert.equal(env.state.rooms.length, 0);
        assert.equal(env.state.activeRoomId, null);
    });
}

test('removed active deal selects a valid room and clears old messages', () => {
    const env = setup();
    env.state.activeRoomId = 'removed-room';
    vm.runInContext('initRealtimeListeners()', env.context);
    env.listeners[0].success(env.snapshot(['current-room']));
    assert.equal(env.state.activeRoomId, 'current-room');
    assert.equal(env.state.activeRoomMessages.length, 0);
    assert.deepEqual(env.opened, ['current-room']);
    assert.equal(vm.runInContext('roomsLoadState', env.context), 'ready');
});

test('a dashboard room outside the account is not auto-selected for chat', () => {
    const env = setup('buyer');
    vm.runInContext('initRealtimeListeners()', env.context);
    env.listeners[0].success(env.snapshot(['admin-only-room'], { buyerId: 'other', sellerId: 'another' }));
    assert.equal(env.state.rooms.length, 1);
    assert.equal(env.state.activeRoomId, null);
    assert.equal(env.opened.length, 0);
});

test('room listener error clears old rooms and exposes retry state', () => {
    const env = setup();
    env.state.rooms = [{ id: 'old-room' }];
    vm.runInContext('initRealtimeListeners()', env.context);
    env.listeners[0].error(new Error('offline'));
    assert.equal(env.state.rooms.length, 0);
    assert.equal(env.state.activeRoomId, null);
    assert.equal(vm.runInContext('roomsLoadState', env.context), 'error');
});

test('sidebar explains loading and failure with a retry action', () => {
    const sidebar = app.slice(app.indexOf('function renderDealsSidebar()'), app.indexOf('function openDealMenu('));
    const list = { innerHTML: '' };
    const badge = { textContent: '' };
    const context = vm.createContext({
        isFirebaseEnabled: true, roomsLoadState: 'loading',
        document: { getElementById: id => id === 'user-chat-list' ? list : badge }
    });
    vm.runInContext(sidebar, context);
    vm.runInContext('renderDealsSidebar()', context);
    assert.match(list.innerHTML, /กำลังโหลดรายการดีล/);
    context.roomsLoadState = 'error';
    vm.runInContext('renderDealsSidebar()', context);
    assert.match(list.innerHTML, /โหลดรายการดีลไม่สำเร็จ/);
    assert.match(list.innerHTML, /initRealtimeListeners/);
    assert.equal(badge.textContent, '0');
});
