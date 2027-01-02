const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = [
    app.slice(app.indexOf('function openDealMenu('), app.indexOf('function closeDeal(')),
    app.slice(app.indexOf('function deleteRoom('), app.indexOf('function updateProposalUI('))
].join('\n');

function setup({ firebase = true, role = 'buyer', escrowStatus = 'none' } = {}) {
    const room = { id: 'room-1', buyerId: 'buyer', sellerId: 'seller', escrowStatus };
    const state = {
        loggedInUser: { id: role }, rooms: [room], disputes: [{ id: 'dispute-1', roomId: room.id }],
        activeRoomId: room.id, archivedRooms: [], pinnedRooms: [], closedRooms: [], deletedRooms: []
    };
    const calls = { confirms: 0, writes: 0, views: 0, menus: [] };
    const notices = [];
    const document = {
        querySelectorAll: () => [],
        createElement: () => ({ style: {}, className: '', innerHTML: '' }),
        body: { appendChild(menu) { calls.menus.push(menu); } },
        addEventListener() {}
    };
    const context = vm.createContext({
        state, document, isFirebaseEnabled: firebase,
        db: { collection() { calls.writes++; throw Error('cloud write attempted'); } },
        localStorage: { getItem: () => null, setItem() {} },
        inlineJsArgument: JSON.stringify, showToast: (...args) => notices.push(args),
        confirm: () => { calls.confirms++; return true; },
        renderDealsSidebar() {}, updateViews() { calls.views++; },
        setTimeout() {}, window: { innerWidth: 390 }
    });
    vm.runInContext(code, context);
    return { context, state, calls, notices };
}

for (const role of ['buyer', 'seller']) {
    test(`${role} sees disabled cloud delete and direct handler preserves deal evidence`, () => {
        const env = setup({ role });
        vm.runInContext('openDealMenu({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => ({ bottom: 20, right: 350 }) } }, "room-1")', env.context);
        assert.match(env.calls.menus[0].innerHTML, /aria-disabled="true"/);
        assert.doesNotMatch(env.calls.menus[0].innerHTML, /onclick="deleteRoom/);
        vm.runInContext('deleteRoom("room-1")', env.context);
        assert.equal(env.calls.confirms, 0);
        assert.equal(env.calls.writes, 0);
        assert.equal(env.state.rooms.length, 1);
        assert.equal(env.state.disputes.length, 1);
        assert.match(env.notices[0][0], /หลักฐานข้อพิพาท/);
    });
}

test('local demo delete still removes room and matching dispute after confirmation', () => {
    const env = setup({ firebase: false });
    vm.runInContext('openDealMenu({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => ({ bottom: 20, right: 350 }) } }, "room-1")', env.context);
    assert.match(env.calls.menus[0].innerHTML, /onclick="deleteRoom/);
    vm.runInContext('deleteRoom("room-1")', env.context);
    assert.equal(env.calls.confirms, 1);
    assert.equal(env.state.rooms.length, 0);
    assert.equal(env.state.disputes.length, 0);
    assert.equal(env.calls.views, 1);
});

test('local demo held deal cannot be deleted', () => {
    const env = setup({ firebase: false, escrowStatus: 'held' });
    vm.runInContext('deleteRoom("room-1")', env.context);
    assert.equal(env.calls.confirms, 0);
    assert.equal(env.state.rooms.length, 1);
});

for (const role of ['stranger', null]) {
    test(`unrelated ${String(role)} account cannot open menu or delete local deal`, () => {
        const env = setup({ firebase: false, role });
        if (role === null) env.state.loggedInUser = null;
        vm.runInContext('openDealMenu({ stopPropagation() {} }, "room-1")', env.context);
        vm.runInContext('deleteRoom("room-1")', env.context);
        assert.equal(env.calls.menus.length, 0);
        assert.equal(env.calls.confirms, 0);
        assert.equal(env.state.rooms.length, 1);
        assert.equal(env.state.disputes.length, 1);
        assert.match(env.notices.at(-1)[0], /ไม่มีสิทธิ์ลบดีลนี้/);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role} can delete local demo deal despite corrupt saved preference`, () => {
        const env = setup({ firebase: false, role });
        env.context.localStorage.getItem = () => '{bad json';
        vm.runInContext('deleteRoom("room-1")', env.context);
        assert.equal(env.state.rooms.length, 0);
        assert.equal(env.state.disputes.length, 0);
        assert.equal(env.calls.views, 1);
        assert.match(env.notices.at(-1)[0], /ล้างรายการส่วนตัว.*ไม่ครบ/);
    });
}
