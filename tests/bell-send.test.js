const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let bellSendingKey = null;'), app.indexOf('function selectRoom('));

function setup({ role = 'buyer', fail = false, deferred = false, firebase = true } = {}) {
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', status: 'open', escrowStatus: 'none' };
    const state = {
        loggedInUser: { id: role, name: role }, activeRoomId: room.id,
        rooms: [room], closedRooms: [], notifTimestamps: {}, activeRoomMessages: [], sessionAuthUid: 'auth-1'
    };
    const auth = { currentUser: { uid: 'auth-1', isAnonymous: false } };
    const calls = { writes: 0, sounds: 0, views: 0, composer: 0 };
    const notices = [];
    const button = { disabled: false, title: '', classList: { add() {}, remove() {} } };
    let release;
    const gate = deferred ? new Promise(resolve => { release = resolve; }) : null;
    const context = vm.createContext({
        state, auth, isFirebaseEnabled: firebase, chatMessagesLoadState: 'ready',
        db: { collection() { return { doc() { return { collection() { return {
            async add() { calls.writes++; if (gate) await gate; if (fail) throw Error('offline'); }
        }; } }; } }; } },
        document: { getElementById: () => button },
        localStorage: { getItem: () => null },
        showToast: (...args) => notices.push(args),
        playBellSound() { calls.sounds++; }, updateViews() { calls.views++; },
        applyChatComposerState() {
            calls.composer++;
            button.disabled = false;
            button.title = 'ส่งข้อความกระดิ่งในแชท (3 ครั้ง/2 นาที)';
            button.innerHTML = '<i class="fa-solid fa-bell"></i>';
        },
        setTimeout() {}, console: { error() {} }, Date
    });
    vm.runInContext(code, context);
    return { context, state, auth, room, button, calls, notices, release };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: direct bell during chat history failure makes no write`, async () => {
        const env = setup({ role });
        env.context.chatMessagesLoadState = 'error';
        await vm.runInContext('sendNotifBell()', env.context);
        assert.equal(env.calls.writes, 0);
        assert.match(env.notices[0][0], /ประวัติแชท/);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: changed Firebase UID cannot send a chat bell`, async () => {
        const env = setup({ role });
        env.auth.currentUser.uid = 'auth-2';
        await vm.runInContext('sendNotifBell()', env.context);
        assert.equal(env.calls.writes, 0);
        assert.equal(env.button.disabled, false);
        assert.match(env.notices[0][0], /เข้าสู่ระบบ/);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: bell waits for Firestore success and blocks repeat taps`, async () => {
        const env = setup({ role, deferred: true });
        const pending = vm.runInContext('sendNotifBell()', env.context);
        await vm.runInContext('sendNotifBell()', env.context);
        assert.equal(env.button.disabled, true);
        assert.match(env.button.title, /กำลังส่ง/);
        assert.equal(env.calls.writes, 1);
        assert.equal(env.state.notifTimestamps[`${role}:room-1`].length, 0);
        assert.equal(env.notices.length, 0);
        env.release();
        await pending;
        assert.equal(env.button.disabled, false);
        assert.equal(env.state.notifTimestamps[`${role}:room-1`].length, 1);
        assert.equal(env.calls.sounds, 1);
        assert.match(env.notices[0][0], /เหลืออีก 2 ครั้ง/);
    });
}

test('failed cloud write does not consume quota and gives retry feedback', async () => {
    const env = setup({ fail: true });
    await vm.runInContext('sendNotifBell()', env.context);
    assert.equal(env.state.notifTimestamps['buyer:room-1'].length, 0);
    assert.equal(env.calls.sounds, 0);
    assert.equal(env.button.disabled, false);
    assert.match(env.notices[0][0], /ลองอีกครั้ง/);
});

for (const change of ['closed', 'banned', 'other user']) {
    test(`${change} room cannot send bell through direct handler`, async () => {
        const env = setup();
        if (change === 'closed') env.room.status = 'closed';
        if (change === 'banned') env.context.localStorage.getItem = () => String(Date.now() + 10000);
        if (change === 'other user') env.state.loggedInUser = { id: 'outsider' };
        await vm.runInContext('sendNotifBell()', env.context);
        assert.equal(env.calls.writes, 0);
        assert.equal(env.calls.sounds, 0);
    });
}

test('a late result from a previous room does not toast or change the current button', async () => {
    const env = setup({ deferred: true });
    const pending = vm.runInContext('sendNotifBell()', env.context);
    env.state.activeRoomId = 'room-2';
    env.button.title = 'new room';
    env.release();
    await pending;
    assert.equal(env.calls.writes, 1);
    assert.equal(env.button.title, 'new room');
    assert.equal(env.notices.length, 0);
});

test('local demo sends only a local message', async () => {
    const env = setup({ firebase: false });
    await vm.runInContext('sendNotifBell()', env.context);
    assert.equal(env.calls.writes, 0);
    assert.equal(env.state.activeRoomMessages.length, 1);
    assert.equal(env.calls.views, 1);
});

test('buyer and seller have independent bell quotas in the same room', async () => {
    const env = setup();
    for (let i = 0; i < 3; i++) await vm.runInContext('sendNotifBell()', env.context);
    await vm.runInContext('sendNotifBell()', env.context);
    assert.equal(env.calls.writes, 3);
    assert.equal(env.state.notifTimestamps['buyer:room-1'].length, 3);

    env.state.loggedInUser = { id: 'seller', name: 'seller' };
    await vm.runInContext('sendNotifBell()', env.context);
    assert.equal(env.calls.writes, 4);
    assert.equal(env.state.notifTimestamps['seller:room-1'].length, 1);
    assert.equal(env.state.notifTimestamps['buyer:room-1'].length, 3);
});
