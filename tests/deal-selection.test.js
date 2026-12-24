const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function selectRoom('), app.indexOf('function applyChatComposerState('));

for (const role of ['buyer', 'seller']) {
test(`${role}: direct selection of a nonparticipant room keeps the current mobile view`, () => {
    const state = {
        loggedInUser: { id: role }, activeRoomId: 'mine',
        rooms: [
            { id: 'mine', buyerId: 'buyer', sellerId: 'seller' },
            { id: 'other', buyerId: 'someone', sellerId: 'another' }
        ]
    };
    const notices = [];
    let views = 0;
    let mobileOpen = false;
    const panel = { classList: { add() { mobileOpen = true; }, remove() { mobileOpen = false; } }, scrollIntoView() {} };
    const context = vm.createContext({
        state, document: { getElementById: () => panel },
        window: { matchMedia: () => ({ matches: true }) },
        updateViews() { views++; }, showToast: (...args) => notices.push(args),
        clearPendingSearchedDeal() {}, searchedDealOpenError: ''
    });
    vm.runInContext(code, context);
    vm.runInContext('selectRoom("other")', context);
    assert.equal(state.activeRoomId, 'mine');
    assert.equal(mobileOpen, false);
    assert.equal(views, 0);
    assert.match(notices[0][0], /ไม่มีสิทธิ์/);
    vm.runInContext('selectRoom("mine")', context);
    assert.equal(mobileOpen, true);
    assert.equal(views, 1);
});
}
