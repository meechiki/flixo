const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const helpers = app.slice(app.indexOf('function escapeHtml('), app.indexOf('function safeChatImageSource('));
const sidebar = app.slice(app.indexOf('function renderDealsSidebar('), app.indexOf('function openDealMenu('));

function setup(role) {
    const room = id => ({ id, buyerId: 'buyer', sellerId: 'seller', escrowStatus: 'none' });
    const state = {
        loggedInUser: { id: role }, rooms: [room('active-1'), room('active-2'), room('archived'), room('deleted')],
        pinnedRooms: [], archivedRooms: ['archived'], deletedRooms: ['deleted'], showArchived: false
    };
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, {
            innerHTML: '', textContent: '', classList: { add() {}, remove() {} }
        });
        return elements.get(id);
    };
    const context = vm.createContext({
        state, currentAppLang: 'th', isFirebaseEnabled: true, roomsLoadState: 'ready', pendingSearchedDeal: null, searchedDealOpenError: '',
        getPartnerNickname: () => null,
        document: { getElementById: el, querySelectorAll: () => [] }
    });
    vm.runInContext(helpers + sidebar, context);
    return { context, state, el };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: nav count follows current deals, not archived or deleted deals`, () => {
        const env = setup(role);
        vm.runInContext('renderDealsSidebar()', env.context);
        assert.equal(env.el('user-deal-badge').textContent, '2');
        assert.match(env.el('user-chat-list').innerHTML, /active-1/);
        assert.doesNotMatch(env.el('user-chat-list').innerHTML, /archived/);
        env.state.archivedRooms.push('active-1');
        vm.runInContext('renderDealsSidebar()', env.context);
        assert.equal(env.el('user-deal-badge').textContent, '1');
        env.state.showArchived = true;
        vm.runInContext('renderDealsSidebar()', env.context);
        assert.equal(env.el('user-deal-badge').textContent, '1');
        assert.match(env.el('user-chat-list').innerHTML, /archived/);
    });
}

test('empty current list resets stale nav count', () => {
    const env = setup('buyer');
    env.state.rooms = [];
    env.el('user-deal-badge').textContent = '9';
    vm.runInContext('renderDealsSidebar()', env.context);
    assert.equal(env.el('user-deal-badge').textContent, '0');
    assert.match(env.el('user-chat-list').innerHTML, /ไม่มีดีล/);
});

test('searched room waiting for a snapshot shows a loading message instead of an empty list', () => {
    const env = setup('buyer');
    env.state.rooms = [];
    env.context.pendingSearchedDeal = { id: 'new-room', user: env.state.loggedInUser };
    vm.runInContext('renderDealsSidebar()', env.context);
    assert.match(env.el('user-chat-list').innerHTML, /กำลังเปิดห้องสนทนา/);
    assert.equal(env.el('user-deal-badge').textContent, '0');
});

test('missing room snapshot shows a retry message instead of a permanent spinner', () => {
    const env = setup('seller');
    env.state.rooms = [];
    env.context.searchedDealOpenError = 'ยังไม่พบห้องสนทนา กรุณาลองใหม่';
    vm.runInContext('renderDealsSidebar()', env.context);
    assert.match(env.el('user-chat-list').innerHTML, /ลองใหม่/);
    assert.match(env.el('user-chat-list').innerHTML, /role="alert"/);
});

test('loading and error states do not show a stale deal count', () => {
    const env = setup('seller');
    env.el('user-deal-badge').textContent = '9';
    env.context.roomsLoadState = 'loading';
    vm.runInContext('renderDealsSidebar()', env.context);
    assert.equal(env.el('user-deal-badge').textContent, '0');
    env.context.roomsLoadState = 'error';
    vm.runInContext('renderDealsSidebar()', env.context);
    assert.equal(env.el('user-deal-badge').textContent, '0');
    assert.match(env.el('user-chat-list').innerHTML, /ลองใหม่/);
});

test('rooms outside the current account stay out of list and badge', () => {
    const env = setup('buyer');
    env.state.rooms.push({ id: 'other-private-room', buyerId: 'other', sellerId: 'another', escrowStatus: 'none' });
    vm.runInContext('renderDealsSidebar()', env.context);
    assert.equal(env.el('user-deal-badge').textContent, '2');
    assert.doesNotMatch(env.el('user-chat-list').innerHTML, /other-private-room/);
});
