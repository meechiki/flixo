const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let chatMessageSending = false;'), app.indexOf('function handleAutoResponseSimulation('));
const autoReplyCode = app.slice(app.indexOf('function handleAutoResponseSimulation('), app.indexOf('function simulateChatbotResponse('));
const botReplyCode = app.slice(app.indexOf('function simulateChatbotResponse('), app.indexOf('// Seller builds product cart'));

test('simulated bot cannot write into Firebase chat', () => {
    const room = { id: 'room-1', messages: [] };
    const context = vm.createContext({ isFirebaseEnabled: true, room });
    vm.runInContext(botReplyCode, context);
    vm.runInContext('simulateChatbotResponse(room, "demo")', context);
    assert.equal(room.messages.length, 0);
});

test('local demo labels automatic replies and ignores a switched account', () => {
    const replies = [];
    const state = { loggedInUser: { id: 'buyer' }, activeRoomId: 'room-1', closedRooms: [], deletedRooms: [], rooms: [] };
    const context = vm.createContext({ state, simulateChatbotResponse: (_room, text) => replies.push(text) });
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller' };
    state.rooms.push(room);
    vm.runInContext(autoReplyCode, context);
    context.room = room;
    vm.runInContext('handleAutoResponseSimulation(room, "ราคาเท่าไหร่", "buyer")', context);
    assert.match(replies[0], /ตัวอย่างการเจรจา/);
    state.loggedInUser = { id: 'seller' };
    vm.runInContext('handleAutoResponseSimulation(room, "ราคาเท่าไหร่", "buyer")', context);
    assert.equal(replies.length, 1);
});

test('local demo does not add a delayed bot reply after the deal closes', () => {
    const replies = [];
    const state = { loggedInUser: { id: 'buyer' }, activeRoomId: 'room-1', closedRooms: ['room-1'], deletedRooms: [], rooms: [] };
    const context = vm.createContext({ state, simulateChatbotResponse: (_room, text) => replies.push(text) });
    context.room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none' };
    state.rooms.push(context.room);
    vm.runInContext(autoReplyCode, context);
    vm.runInContext('handleAutoResponseSimulation(room, "ราคาเท่าไหร่", "buyer")', context);
    assert.equal(replies.length, 0);
});

test('local demo does not reply after its room is deleted', () => {
    const replies = [];
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller' };
    const state = { loggedInUser: { id: 'buyer' }, activeRoomId: 'room-1', closedRooms: [], deletedRooms: ['room-1'], rooms: [room] };
    const context = vm.createContext({ state, room, simulateChatbotResponse: (_room, text) => replies.push(text) });
    vm.runInContext(autoReplyCode, context);
    vm.runInContext('handleAutoResponseSimulation(room, "ราคาเท่าไหร่", "buyer")', context);
    assert.equal(replies.length, 0);
});

function setup({ role, fail = false, deferred = false, filterDeferred = false }) {
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none', messages: [] };
    const input = { value: 'hello', disabled: false };
    const send = { innerHTML: 'send', disabled: false };
    const image = { disabled: false };
    const status = { textContent: '' };
    const notices = [];
    let writes = 0;
    let release;
    const gate = deferred ? new Promise(resolve => { release = resolve; }) : null;
    let releaseFilter;
    const filterGate = filterDeferred ? new Promise(resolve => { releaseFilter = resolve; }) : null;
    const state = { rooms: [room], activeRoomId: room.id, closedRooms: [], loggedInUser: { id: role }, sessionAuthUid: 'auth-1' };
    const auth = { currentUser: { uid: 'auth-1', isAnonymous: false } };
    const context = vm.createContext({
        state, auth, isFirebaseEnabled: true, chatMessagesLoadState: 'ready', chatImagePreparingKey: null, window: { pendingChatImageBase64: 'image-data' },
        document: { getElementById: id => ({ 'active-chat-input': input, 'chat-compose-status': status, 'btn-chat-img-upload': image })[id], querySelector: () => send },
        localStorage: { getItem: () => null },
        db: { collection() { return { doc() { return { collection() { return { async add() { writes++; if (gate) await gate; if (fail) throw Error('offline'); } }; } }; } }; } },
        firebase: { firestore: { FieldValue: { serverTimestamp: () => 'now' } } },
        chatDrafts: new Map(), checkMessageFilter: async () => { if (filterGate) await filterGate; return true; },
        applyChatComposerState: () => { input.disabled = false; send.disabled = false; image.disabled = false; status.textContent = ''; },
        removeChatPendingImage: () => { context.window.pendingChatImageBase64 = null; },
        getFormattedTime: () => 'now', showToast: (...args) => notices.push(args), console: { error() {} }, Date
    });
    vm.runInContext(code, context);
    return { context, state, auth, input, send, image, status, room, notices, writes: () => writes, release, releaseFilter };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: direct send during chat history failure keeps draft and makes no write`, async () => {
        const env = setup({ role });
        env.context.chatMessagesLoadState = 'error';
        await vm.runInContext('sendDealMessage()', env.context);
        assert.equal(env.writes(), 0);
        assert.equal(env.input.value, 'hello');
        assert.match(env.notices[0][0], /ประวัติแชท/);
    });
    test(`${role}: history failure during filtering cancels the pending message`, async () => {
        const env = setup({ role, filterDeferred: true });
        const sending = vm.runInContext('sendDealMessage()', env.context);
        env.context.chatMessagesLoadState = 'error';
        env.releaseFilter();
        await sending;
        assert.equal(env.writes(), 0);
        assert.equal(env.input.value, 'hello');
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: changed Firebase UID cannot send with the previous profile`, async () => {
        const env = setup({ role });
        env.auth.currentUser.uid = 'auth-2';
        await vm.runInContext('sendDealMessage()', env.context);
        assert.equal(env.writes(), 0);
        assert.equal(env.input.value, 'hello');
        assert.match(env.notices[0][0], /เข้าสู่ระบบ/);
    });

    test(`${role}: UID change during filtering cancels the message`, async () => {
        const env = setup({ role, filterDeferred: true });
        const sending = vm.runInContext('sendDealMessage()', env.context);
        env.auth.currentUser.uid = 'auth-2';
        env.releaseFilter();
        await sending;
        assert.equal(env.writes(), 0);
        assert.equal(env.input.value, 'hello');
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: failed Firestore write preserves text and image for retry`, async () => {
        const env = setup({ role, fail: true });
        await vm.runInContext('sendDealMessage()', env.context);
        assert.equal(env.input.value, 'hello');
        assert.equal(env.context.window.pendingChatImageBase64, 'image-data');
        assert.match(env.status.textContent, /ส่งไม่สำเร็จ/);
        assert.match(env.notices.at(-1)[0], /ข้อความและรูปยังอยู่/);
        assert.equal(env.send.disabled, false);
        assert.equal(env.writes(), 1);
    });
}

test('repeated tap while sending creates one message and clears draft only after success', async () => {
    const env = setup({ role: 'buyer', deferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(env.input.value, 'hello');
    assert.equal(env.send.disabled, true);
    await vm.runInContext('sendDealMessage()', env.context);
    assert.equal(env.writes(), 1);
    env.release();
    await sending;
    assert.equal(env.input.value, '');
    assert.equal(env.context.window.pendingChatImageBase64, null);
    assert.equal(env.send.disabled, false);
});

test('sending while an attachment is resizing keeps text and makes no write', async () => {
    const env = setup({ role: 'buyer' });
    env.context.chatImagePreparingKey = 'buyer:room-1';
    await vm.runInContext('sendDealMessage()', env.context);
    assert.equal(env.writes(), 0);
    assert.equal(env.input.value, 'hello');
});

for (const role of ['buyer', 'seller']) {
    test(`${role}: room switch during message check cancels old-room write`, async () => {
        const env = setup({ role, filterDeferred: true });
        const sending = vm.runInContext('sendDealMessage()', env.context);
        env.state.activeRoomId = 'room-2';
        env.releaseFilter();
        await sending;
        assert.equal(env.writes(), 0);
        assert.equal(env.input.value, 'hello');
    });
}

test('sign-out during message check cancels write without clearing draft', async () => {
    const env = setup({ role: 'buyer', filterDeferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    env.state.loggedInUser = null;
    env.releaseFilter();
    await sending;
    assert.equal(env.writes(), 0);
    assert.equal(env.input.value, 'hello');
});

test('deal closed during message check cancels write', async () => {
    const env = setup({ role: 'seller', filterDeferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    env.room.status = 'closed';
    env.releaseFilter();
    await sending;
    assert.equal(env.writes(), 0);
    assert.equal(env.input.value, 'hello');
});

test('room snapshot replaced with a closed deal during message check cancels write', async () => {
    const env = setup({ role: 'buyer', filterDeferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    env.state.rooms = [{ ...env.room, escrowStatus: 'released' }];
    env.releaseFilter();
    await sending;
    assert.equal(env.writes(), 0);
});

test('nonparticipant cannot send by calling the chat handler directly', async () => {
    const env = setup({ role: 'outsider' });
    await vm.runInContext('sendDealMessage()', env.context);
    assert.equal(env.writes(), 0);
    assert.equal(env.input.value, 'hello');
    assert.match(env.notices[0][0], /ไม่มีสิทธิ์/);
});

test('signed-out session cannot send by calling the chat handler directly', async () => {
    const env = setup({ role: 'buyer' });
    env.state.loggedInUser = null;
    await vm.runInContext('sendDealMessage()', env.context);
    assert.equal(env.writes(), 0);
});

test('room participation revoked during message check cancels the write', async () => {
    const env = setup({ role: 'seller', filterDeferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    env.state.rooms = [{ ...env.room, sellerId: 'other-seller' }];
    env.releaseFilter();
    await sending;
    assert.equal(env.writes(), 0);
    assert.match(env.notices[0][0], /ไม่มีสิทธิ์/);
});

for (const role of ['buyer', 'seller']) {
    test(`${role}: late write does not clear newer text or photo in the same room`, async () => {
        const env = setup({ role, deferred: true });
        const sending = vm.runInContext('sendDealMessage()', env.context);
        await new Promise(resolve => setImmediate(resolve));
        env.input.value = 'new draft';
        env.context.window.pendingChatImageBase64 = 'new-image';
        env.release();
        await sending;
        assert.equal(env.input.value, 'new draft');
        assert.equal(env.context.window.pendingChatImageBase64, 'new-image');
        assert.equal(env.writes(), 1);
    });
}

test('late write preserves a newer saved draft for the original room', async () => {
    const env = setup({ role: 'buyer', deferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    await new Promise(resolve => setImmediate(resolve));
    env.state.activeRoomId = 'room-2';
    env.context.chatDrafts.set('buyer:room-1', { text: 'newer text', image: 'newer-image' });
    env.release();
    await sending;
    assert.equal(env.context.chatDrafts.get('buyer:room-1').text, 'newer text');
});

test('late write removes only the saved draft that was actually sent', async () => {
    const env = setup({ role: 'seller', deferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    await new Promise(resolve => setImmediate(resolve));
    env.state.activeRoomId = 'room-2';
    env.context.chatDrafts.set('seller:room-1', { text: 'hello', image: 'image-data' });
    env.release();
    await sending;
    assert.equal(env.context.chatDrafts.has('seller:room-1'), false);
});

test('another room explains pending send and becomes available after completion', async () => {
    const env = setup({ role: 'buyer', deferred: true });
    const sending = vm.runInContext('sendDealMessage()', env.context);
    await new Promise(resolve => setImmediate(resolve));
    env.state.rooms.push({ id: 'room-2', buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none' });
    env.state.activeRoomId = 'room-2';
    env.input.value = 'message for second room';
    await vm.runInContext('sendDealMessage()', env.context);
    assert.equal(env.writes(), 1);
    assert.match(env.notices[0][0], /กำลังส่งข้อความก่อนหน้า/);
    env.release();
    await sending;
    assert.equal(env.input.value, 'message for second room');
    assert.equal(env.send.disabled, false);
});
