const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function renderDealChatWindow('), app.indexOf('let chatImageSelectionRequest = 0;'));

test('nonparticipant sees no chat history or seller controls from a stale room', () => {
    const state = {
        loggedInUser: { id: 'outsider' }, activeRoomId: 'room-1',
        rooms: [{ id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none' }],
        activeRoomMessages: [{ text: 'private message' }]
    };
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { innerHTML: '', style: {} });
        return elements.get(id);
    };
    let draftRoom;
    const context = vm.createContext({
        state, document: { getElementById: el },
        restoreChatDraftForRoom: room => { draftRoom = room; },
        chatMessagesLoadState: 'ready'
    });
    vm.runInContext(code, context);
    vm.runInContext('renderDealChatWindow()', context);
    assert.equal(draftRoom, null);
    assert.equal(el('active-input-area').style.display, 'none');
    assert.equal(el('active-details-panel').style.display, 'none');
    assert.equal(el('user-chat-header').style.display, 'none');
    assert.match(el('active-chat-messages').innerHTML, /ไม่มีสิทธิ์ดูดีล/);
    assert.doesNotMatch(el('active-chat-messages').innerHTML, /private message/);

    vm.runInContext('renderActiveChatMessagesUI()', context);
    assert.equal(state.activeRoomMessages.length, 0);
    assert.match(el('active-chat-messages').innerHTML, /ไม่มีสิทธิ์ดูดีล/);
});
