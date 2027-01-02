const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function closeDeal('), app.indexOf('function getNickname('));

function setup(role, firebase) {
    const calls = { writes: 0, toasts: [], render: 0 };
    const state = {
        loggedInUser: { id: role }, rooms: [{ id: 'deal-1', escrowStatus: 'released' }],
        closedRooms: [], archivedRooms: [], activeRoomId: 'deal-1', activeRoomMessages: []
    };
    const context = vm.createContext({
        state, isFirebaseEnabled: firebase,
        db: { collection() { calls.writes++; throw Error('browser must not write cloud deal status'); } },
        document: { querySelectorAll: () => [] },
        localStorage: { setItem() { calls.writes++; } },
        renderDealsSidebar: () => { calls.render++; }, updateViews: () => { calls.render++; },
        showToast: (...args) => calls.toasts.push(args)
    });
    vm.runInContext(code, context);
    return { context, state, calls };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: direct closeDeal call cannot close a Firebase deal or archive it locally`, () => {
        const env = setup(role, true);
        env.context.closeDeal('deal-1');
        assert.equal(env.calls.writes, 0);
        assert.equal(env.calls.render, 0);
        assert.equal(env.state.activeRoomId, 'deal-1');
        assert.equal(env.state.closedRooms.length, 0);
        assert.equal(env.state.archivedRooms.length, 0);
        assert.match(env.calls.toasts[0][0], /เซิร์ฟเวอร์/);
        assert.equal(env.calls.toasts[0][1], 'error');
    });
}

test('local demo close remains labelled as simulated', () => {
    const env = setup('buyer', false);
    env.context.closeDeal('deal-1');
    assert.equal(env.state.closedRooms[0], 'deal-1');
    assert.equal(env.state.archivedRooms[0], 'deal-1');
    assert.equal(env.state.activeRoomId, null);
    assert.equal(env.state.activeRoomMessages.length, 1);
    assert.match(env.calls.toasts[0][0], /จำลอง/);
});
