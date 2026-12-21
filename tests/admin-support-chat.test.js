const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('async function startAdminSupportChat()'), app.indexOf('let disputeSubmitting = false;'));

function setup(firebaseEnabled) {
    const state = { loggedInUser: { id: 'buyer', name: 'ผู้ซื้อ' }, rooms: [], closedRooms: [], activeRoomId: null };
    const notices = [];
    let writes = 0;
    const context = vm.createContext({
        state, isFirebaseEnabled: firebaseEnabled,
        db: { collection() { writes++; throw Error('Unexpected server write'); } },
        showToast: (...args) => notices.push(args), closeModal() {}, changeAppTab() {}, updateViews() {},
        getFormattedTime: () => 'now', Date
    });
    vm.runInContext(code, context);
    return { context, state, notices, writes: () => writes };
}

test('Firebase mode does not fabricate an administrator chat room', async () => {
    const env = setup(true);
    await vm.runInContext('startAdminSupportChat()', env.context);
    assert.equal(env.writes(), 0);
    assert.equal(env.state.rooms.length, 0);
    assert.equal(env.state.activeRoomId, null);
    assert.match(env.notices.at(-1)[0], /ยังไม่เปิดแชทแอดมินจริง/);
});

test('local support room is clearly a simulation', async () => {
    const env = setup(false);
    await vm.runInContext('startAdminSupportChat()', env.context);
    assert.equal(env.state.rooms.length, 1);
    assert.match(env.state.rooms[0].sellerName, /โหมดจำลอง/);
    assert.equal(env.writes(), 0);
});
