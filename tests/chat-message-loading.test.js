const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let chatMessageListenerRequest = 0;'), app.indexOf('// Dashboard Search & Initiate Deal Logic'));

function setup(role = 'buyer') {
    const state = { loggedInUser: { id: role }, activeRoomId: 'room-1', rooms: [
        { id: 'room-1', buyerId: 'buyer', sellerId: 'seller' },
        { id: 'room-2', buyerId: 'buyer', sellerId: 'seller' }
    ], activeRoomMessages: [{ text: 'old room message' }] };
    const listeners = [];
    let renders = 0;
    const context = vm.createContext({
        state, isFirebaseEnabled: true, activeUnsubscribers: { messages: null },
        db: { collection() { return { doc(roomId) { return { collection() { return { orderBy() { return { onSnapshot(success, error) { const listener = { roomId, success, error, unsubscribed: false }; listeners.push(listener); return () => { listener.unsubscribed = true; }; } }; } }; } }; } }; } },
        renderDealChatWindow() {}, renderActiveChatMessagesUI() { renders++; }, console: { error() {} }
    });
    vm.runInContext(code, context);
    return { context, state, listeners, renders: () => renders };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: switching rooms clears old chat and ignores stale snapshot`, () => {
        const env = setup(role);
        vm.runInContext('listenToActiveChatMessages("room-1")', env.context);
        assert.equal(env.state.activeRoomMessages.length, 0);
        assert.equal(vm.runInContext('chatMessagesLoadState', env.context), 'loading');
        env.state.activeRoomId = 'room-2';
        vm.runInContext('listenToActiveChatMessages("room-2")', env.context);
        assert.equal(env.listeners[0].unsubscribed, true);
        env.listeners[0].success({ forEach(fn) { fn({ id: 'old', data: () => ({ text: 'private old room' }) }); } });
        assert.equal(env.state.activeRoomMessages.length, 0);
        env.listeners[1].success({ forEach(fn) { fn({ id: 'new', data: () => ({ text: 'new room' }) }); } });
        assert.equal(env.state.activeRoomMessages[0].text, 'new room');
        assert.equal(vm.runInContext('chatMessagesLoadState', env.context), 'ready');
    });
}

test('listener error shows retry state and retry attaches a fresh listener', () => {
    const env = setup();
    vm.runInContext('listenToActiveChatMessages("room-1")', env.context);
    env.listeners[0].error(new Error('offline'));
    assert.equal(vm.runInContext('chatMessagesLoadState', env.context), 'error');
    assert.equal(env.state.activeRoomMessages.length, 0);
    vm.runInContext('retryActiveChatMessages()', env.context);
    assert.equal(env.listeners.length, 2);
    assert.equal(vm.runInContext('chatMessagesLoadState', env.context), 'loading');
});

test('nonparticipant does not subscribe to chat messages', () => {
    const env = setup('outsider');
    vm.runInContext('listenToActiveChatMessages("room-1")', env.context);
    assert.equal(env.listeners.length, 0);
    assert.equal(env.state.activeRoomMessages.length, 0);
});

test('revoked participant drops a late snapshot and detaches listener', () => {
    const env = setup('buyer');
    vm.runInContext('listenToActiveChatMessages("room-1")', env.context);
    env.state.rooms[0].buyerId = 'other';
    env.listeners[0].success({ forEach(fn) { fn({ id: 'private', data: () => ({ text: 'private' }) }); } });
    assert.equal(env.state.activeRoomMessages.length, 0);
    assert.equal(env.listeners[0].unsubscribed, true);
});
