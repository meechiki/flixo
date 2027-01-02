const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function togglePinRoom('), app.indexOf('function toggleArchiveRoom('));

function setup(role, storageFails = false, firebase = false) {
    const state = { loggedInUser: { id: role }, sessionAuthUid: 'uid-current', rooms: [{ id: 'deal-1', buyerId: 'buyer', sellerId: 'seller' }], pinnedRooms: [] };
    const calls = { saves: [], toasts: [], renders: 0 };
    const context = vm.createContext({
        state, isFirebaseEnabled: firebase, auth: { currentUser: { uid: 'uid-current', isAnonymous: false } }, document: { querySelectorAll: () => [] },
        localStorage: { setItem(key, value) {
            if (storageFails) throw new Error('storage blocked');
            calls.saves.push([key, value]);
        } },
        showToast: (...args) => calls.toasts.push(args),
        renderDealsSidebar: () => { calls.renders++; }
    });
    vm.runInContext(code, context);
    return { state, calls, context };
}

for (const pinned of [false, true]) {
    test(`stale Firebase session cannot ${pinned ? 'unpin' : 'pin'} deal`, () => {
        const env = setup('buyer', false, true);
        if (pinned) env.state.pinnedRooms = ['deal-1'];
        env.context.auth.currentUser.uid = 'uid-other';
        env.context.togglePinRoom('deal-1');
        assert.deepEqual(env.state.pinnedRooms, pinned ? ['deal-1'] : []);
        assert.equal(env.calls.saves.length, 0);
        assert.equal(env.calls.renders, 0);
        assert.match(env.calls.toasts[0][0], /เซสชันเปลี่ยนแล้ว/);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: failed pin save leaves the deal unpinned and reports an error`, () => {
        const env = setup(role, true);
        assert.doesNotThrow(() => env.context.togglePinRoom('deal-1'));
        assert.equal(env.state.pinnedRooms.length, 0);
        assert.equal(env.calls.renders, 0);
        assert.equal(env.calls.toasts[0][1], 'error');
    });

    test(`${role}: pin and unpin save before updating the sidebar`, () => {
        const env = setup(role);
        env.context.togglePinRoom('deal-1');
        assert.equal(env.state.pinnedRooms[0], 'deal-1');
        assert.match(env.calls.saves[0][1], /deal-1/);
        env.context.togglePinRoom('deal-1');
        assert.equal(env.state.pinnedRooms.length, 0);
        assert.equal(env.calls.saves[1][1], '[]');
        assert.equal(env.calls.renders, 2);
    });
}

test('stale menu cannot pin a removed deal', () => {
    const env = setup('buyer');
    env.state.rooms = [];
    env.context.togglePinRoom('deal-1');
    assert.equal(env.calls.saves.length, 0);
    assert.equal(env.state.pinnedRooms.length, 0);
    assert.equal(env.calls.toasts[0][1], 'warning');
});

for (const pinned of [false, true]) {
    test(`unrelated account cannot ${pinned ? 'unpin' : 'pin'} another deal`, () => {
        const env = setup('stranger');
        if (pinned) env.state.pinnedRooms = ['deal-1'];
        env.context.togglePinRoom('deal-1');
        assert.deepEqual(env.state.pinnedRooms, pinned ? ['deal-1'] : []);
        assert.equal(env.calls.saves.length, 0);
        assert.equal(env.calls.renders, 0);
        assert.match(env.calls.toasts[0][0], /ไม่มีสิทธิ์ปักหมุดดีลนี้/);
    });
}
