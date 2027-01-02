const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = [
    app.slice(app.indexOf('function toggleArchiveRoom('), app.indexOf('function toggleShowArchived(')),
    app.slice(app.indexOf('function selectRoom('), app.indexOf('function applyChatComposerState('))
].join('\n');

function setup({ role = 'buyer', archived = false, completed = false, storageFails = false, firebase = false } = {}) {
    const room = {
        id: 'room-1', buyerId: 'buyer', sellerId: 'seller',
        status: completed ? 'closed' : 'open', escrowStatus: completed ? 'released' : 'none'
    };
    const state = {
        loggedInUser: { id: role }, sessionAuthUid: 'uid-current', rooms: [room], activeRoomId: archived ? null : room.id,
        activeRoomMessages: [{ text: 'old message' }], archivedRooms: archived ? [room.id] : [],
        closedRooms: [], showArchived: archived
    };
    const calls = { unsub: 0, renders: 0, views: 0, scrolls: 0, saves: [] };
    const notices = [];
    const classes = new Set(archived ? [] : ['mobile-room-open']);
    const panel = {
        classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
        scrollIntoView() { calls.scrolls++; }
    };
    const context = vm.createContext({
        state, isFirebaseEnabled: firebase, auth: { currentUser: { uid: 'uid-current', isAnonymous: false } }, document: {
            querySelectorAll: () => [],
            getElementById: id => id === 'panel-deals' ? panel : null
        },
        window: { matchMedia: () => ({ matches: true }) },
        activeUnsubscribers: { messages: () => { calls.unsub++; } },
        chatMessageListenerRequest: 2,
        renderDealsSidebar() { calls.renders++; }, updateViews() { calls.views++; },
        localStorage: { setItem: (key, value) => {
            if (storageFails) throw new Error('storage blocked');
            calls.saves.push([key, value]);
        } },
        showToast: (...args) => notices.push(args),
        clearPendingSearchedDeal() {}, searchedDealOpenError: ''
    });
    vm.runInContext(code, context);
    return { context, state, calls, notices, classes };
}

for (const archived of [false, true]) {
    test(`expired Firebase session cannot ${archived ? 'restore' : 'archive'} mobile deal`, () => {
        const env = setup({ firebase: true, archived });
        env.context.auth.currentUser.uid = 'uid-other';
        vm.runInContext('toggleArchiveRoom("room-1")', env.context);
        assert.deepEqual(env.state.archivedRooms, archived ? ['room-1'] : []);
        assert.equal(env.calls.views, 0);
        assert.equal(env.calls.saves.length, 0);
        assert.match(env.notices[0][0], /เซสชันเปลี่ยนแล้ว/);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: archive storage failure keeps mobile usable and explains reload risk`, () => {
        const env = setup({ role, storageFails: true });
        assert.doesNotThrow(() => vm.runInContext('toggleArchiveRoom("room-1")', env.context));
        assert.equal(env.classes.has('mobile-room-open'), false);
        assert.equal(env.state.activeRoomId, null);
        assert.equal(env.notices.length, 1);
        assert.equal(env.notices[0][1], 'warning');
        assert.match(env.notices[0][0], /เปิดหน้าใหม่/);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: archiving active deal returns mobile to list and detaches chat listener`, () => {
        const env = setup({ role });
        vm.runInContext('toggleArchiveRoom("room-1")', env.context);
        assert.equal(env.classes.has('mobile-room-open'), false);
        assert.equal(env.state.activeRoomId, null);
        assert.equal(env.state.activeRoomMessages.length, 0);
        assert.equal(env.calls.unsub, 1);
        assert.equal(env.context.activeUnsubscribers.messages, null);
        assert.equal(env.context.chatMessageListenerRequest, 3);
        assert.equal(env.calls.views, 1);
        assert.match(env.calls.saves[0][1], /room-1/);
    });
}

test('restoring archived deal opens it on mobile and refreshes full view', () => {
    const env = setup({ archived: true });
    vm.runInContext('toggleArchiveRoom("room-1")', env.context);
    assert.equal(env.classes.has('mobile-room-open'), true);
    assert.equal(env.state.activeRoomId, 'room-1');
    assert.equal(env.state.showArchived, false);
    assert.equal(env.calls.views, 1);
    assert.equal(env.calls.scrolls, 1);
    assert.match(env.notices[0][0], /เปิดแชทต่อได้/);
});

test('restoring completed deal says its chat remains read-only', () => {
    const env = setup({ archived: true, completed: true });
    vm.runInContext('toggleArchiveRoom("room-1")', env.context);
    assert.match(env.notices[0][0], /ส่งข้อความเพิ่มไม่ได้/);
});

test('stale room menu cannot create an archived phantom entry', () => {
    const env = setup();
    env.state.rooms = [];
    vm.runInContext('toggleArchiveRoom("room-1")', env.context);
    assert.equal(env.state.archivedRooms.length, 0);
    assert.equal(env.calls.views, 0);
    assert.match(env.notices[0][0], /ไม่พบดีล/);
});

for (const archived of [false, true]) {
    test(`unrelated account cannot ${archived ? 'restore' : 'archive'} another deal`, () => {
        const env = setup({ role: 'stranger', archived });
        vm.runInContext('toggleArchiveRoom("room-1")', env.context);
        assert.deepEqual(env.state.archivedRooms, archived ? ['room-1'] : []);
        assert.equal(env.calls.views, 0);
        assert.equal(env.calls.saves.length, 0);
        assert.match(env.notices[0][0], /ไม่มีสิทธิ์เก็บหรือเปิดดีลนี้/);
    });
}
