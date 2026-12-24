const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function applyChatComposerState('), app.indexOf('function renderDealChatWindow()'));

function setup({ role, bannedUntil = 0, closed = false, escrowStatus = 'none', preparing = false, bellPending = false, sendingRoom = null, historyState = 'ready' }) {
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { disabled: false, placeholder: '', value: 'draft', textContent: '' });
        return elements.get(id);
    };
    const send = { disabled: false };
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus };
    const key = `flixo_chat_banned_until_${role}_${room.id}`;
    const context = vm.createContext({
        document: { getElementById: el, querySelector: () => send },
        localStorage: { getItem: candidate => candidate === key ? String(bannedUntil) : null },
        Date: { now: () => 1000 }, state: { closedRooms: closed ? [room.id] : [] }, isFirebaseEnabled: true, chatMessagesLoadState: historyState, chatImagePreparingKey: preparing ? `${role}:${room.id}` : null,
        bellSendingKey: bellPending ? `${role}:${room.id}` : null,
        chatMessageSending: !!sendingRoom,
        chatMessageSendingKey: sendingRoom ? `${role}:${sendingRoom}` : null
    });
    vm.runInContext(code, context);
    vm.runInContext(`applyChatComposerState(${JSON.stringify(room)}, '${role}')`, context);
    return { el, send, context, room };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: banned room disables text, send, bell and image controls`, () => {
        const { el, send } = setup({ role, bannedUntil: 2000 });
        for (const id of ['active-chat-input', 'btn-bell-notify', 'btn-chat-img-upload', 'chat-img-file-input']) assert.equal(el(id).disabled, true);
        assert.equal(send.disabled, true);
        assert.equal(el('active-chat-input').value, '');
        assert.match(el('chat-compose-status').textContent, /ระงับชั่วคราว/);
    });
}

test('expired ban restores chat controls', () => {
    const { el, send } = setup({ role: 'buyer', bannedUntil: 999 });
    assert.equal(el('active-chat-input').disabled, false);
    assert.equal(el('btn-chat-img-upload').disabled, false);
    assert.equal(send.disabled, false);
    assert.equal(el('chat-compose-status').textContent, '');
});

test('completed deal stays disabled after ban expires', () => {
    const { el, send } = setup({ role: 'seller', closed: true });
    assert.equal(el('active-chat-input').disabled, true);
    assert.equal(send.disabled, true);
    assert.match(el('chat-compose-status').textContent, /เสร็จสมบูรณ์/);
});

test('image preparation disables send and explains waiting state', () => {
    const { el, send } = setup({ role: 'buyer', preparing: true });
    assert.equal(send.disabled, true);
    assert.equal(el('active-chat-input').disabled, false);
    assert.match(el('chat-compose-status').textContent, /กำลังเตรียมรูปภาพ/);
});

test('pending bell disables only bell, leaving chat text available', () => {
    const { el, send } = setup({ role: 'seller', bellPending: true });
    assert.equal(el('btn-bell-notify').disabled, true);
    assert.equal(el('active-chat-input').disabled, false);
    assert.equal(send.disabled, false);
});

test('another room does not inherit a pending bell button', () => {
    const { el, context, room } = setup({ role: 'buyer' });
    context.bellSendingKey = 'buyer:room-2';
    vm.runInContext(`applyChatComposerState(${JSON.stringify(room)}, 'buyer')`, context);
    assert.equal(el('btn-bell-notify').disabled, false);
    assert.match(el('btn-bell-notify').innerHTML, /fa-bell/);
});

test('sending in this room disables its composer and shows progress', () => {
    const { el, send } = setup({ role: 'buyer', sendingRoom: 'room-1' });
    assert.equal(el('active-chat-input').disabled, true);
    assert.equal(el('btn-chat-img-upload').disabled, true);
    assert.equal(send.disabled, true);
    assert.match(el('chat-compose-status').textContent, /กำลังส่งข้อความ/);
});

test('sending in another room leaves typing available but disables send', () => {
    const { el, send } = setup({ role: 'seller', sendingRoom: 'room-2' });
    assert.equal(el('active-chat-input').disabled, false);
    assert.equal(el('btn-chat-img-upload').disabled, false);
    assert.equal(send.disabled, true);
    assert.match(el('chat-compose-status').textContent, /อีกห้อง/);
});

test('nonparticipant sees a disabled chat composer and permission message', () => {
    const { el, send } = setup({ role: 'outsider' });
    for (const id of ['active-chat-input', 'btn-bell-notify', 'btn-chat-img-upload', 'chat-img-file-input']) {
        assert.equal(el(id).disabled, true);
    }
    assert.equal(send.disabled, true);
    assert.equal(el('active-chat-input').value, '');
    assert.match(el('chat-compose-status').textContent, /ไม่มีสิทธิ์/);
});

test('buyer and seller still have available chat controls in an open deal', () => {
    for (const role of ['buyer', 'seller']) {
        const { el, send } = setup({ role });
        assert.equal(el('active-chat-input').disabled, false);
        assert.equal(el('btn-chat-img-upload').disabled, false);
        assert.equal(send.disabled, false);
    }
});

for (const role of ['buyer', 'seller']) {
    for (const historyState of ['loading', 'error']) {
        test(`${role}: ${historyState} chat history disables sending without erasing draft`, () => {
            const { el, send, context, room } = setup({ role, historyState });
            for (const id of ['active-chat-input', 'btn-bell-notify', 'btn-chat-img-upload', 'chat-img-file-input']) assert.equal(el(id).disabled, true);
            assert.equal(send.disabled, true);
            assert.equal(el('active-chat-input').value, 'draft');
            assert.match(el('chat-compose-status').textContent, historyState === 'loading' ? /กำลังโหลด/ : /ลองใหม่/);
            context.chatMessagesLoadState = 'ready';
            vm.runInContext(`applyChatComposerState(${JSON.stringify(room)}, '${role}')`, context);
            assert.equal(send.disabled, false);
            assert.equal(el('active-chat-input').value, 'draft');
        });
    }
}
