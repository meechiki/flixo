const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let pendingSearchedDeal = null;'), app.indexOf('function initRealtimeListeners()'))
    + app.slice(app.indexOf('let dealCreationPending = false;'), app.indexOf('// Unified Core Navigation'));

function setup({ role = 'buyer', existing = false, failure = false, deferred = false } = {}) {
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { value: '', style: {}, disabled: false });
        return elements.get(id);
    };
    const buttons = [{ disabled: false }, { disabled: false }];
    const calls = { adds: [], tabs: [], status: [], selected: [], sidebar: 0, mobileList: 0, chat: 0, timers: [] };
    let release;
    const gate = deferred ? new Promise(resolve => { release = resolve; }) : null;
    const rooms = {
        where() { return { async get() {
            if (gate) await gate;
            if (failure) throw new Error('offline');
            return { forEach(fn) {
                if (existing) fn({ id: 'old-room', data: () => ({ buyerId: role === 'buyer' ? 'me' : 'them', sellerId: role === 'seller' ? 'me' : 'them', status: 'open' }) });
            } };
        } }; },
        async add(doc) {
            calls.adds.push(doc);
            return { id: 'new-room', collection() { return { add: async () => {} }; } };
        }
    };
    const state = { loggedInUser: { id: 'me', name: 'Me', phone: '0811111111', kycStatus: 'verified' }, sessionAuthUid: 'auth-me', searchResult: { id: 'them', name: 'Them' }, activeRoomId: null, rooms: [], archivedRooms: [], showArchived: false };
    const context = vm.createContext({
        state, isFirebaseEnabled: true, db: { collection: () => rooms }, auth: { currentUser: { uid: 'auth-me', isAnonymous: false } },
        document: { getElementById: el, querySelectorAll: () => buttons, querySelector: () => null },
        setSearchUserStatus: (...args) => calls.status.push(args), changeAppTab: tab => calls.tabs.push(tab),
        selectRoom: id => calls.selected.push(id), renderDealsSidebar: () => { calls.sidebar++; },
        showMobileDealList: () => { calls.mobileList++; }, renderDealChatWindow: () => { calls.chat++; },
        setTimeout(fn, ms) { const timer = { fn, ms, cancelled: false }; calls.timers.push(timer); return timer; },
        clearTimeout(timer) { timer.cancelled = true; },
        getFormattedTime: () => 'now', firebase: { firestore: { FieldValue: { serverTimestamp: () => 'server-time' } } },
        console: { error() {} }, alert() {}, openKycModal() {}, hasAdminUiAccess: () => false
    });
    vm.runInContext(code, context);
    return { context, state, el, buttons, calls, release };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: searched-room navigation cannot use a stale account`, () => {
        const env = setup({ role });
        env.context.auth.currentUser.uid = 'different-account';
        vm.runInContext("openSearchedDeal('old-room')", env.context);
        assert.equal(env.state.activeRoomId, null);
        assert.deepEqual(env.calls.tabs, []);
        assert.match(env.calls.status.at(-1)[0], /เข้าสู่ระบบ/);
    });
    test(`${role}: stale partner card cannot open a room after Firebase Auth signs out`, async () => {
        const env = setup({ role });
        env.context.auth.currentUser = null;
        await vm.runInContext(`initiateDeal('${role}')`, env.context);
        assert.equal(env.calls.adds.length, 0);
        assert.equal(env.state.searchResult, null);
        assert.equal(env.el('search-result-card').style.display, 'none');
        assert.match(env.calls.status.at(-1)[0], /เข้าสู่ระบบ/);
    });

    test(`${role}: another signed-in UID cannot open a room from the previous profile`, async () => {
        const env = setup({ role });
        env.context.auth.currentUser.uid = 'auth-other';
        await vm.runInContext(`initiateDeal('${role}')`, env.context);
        assert.equal(env.calls.adds.length, 0);
        assert.equal(env.state.searchResult, null);
        assert.match(env.calls.status.at(-1)[0], /เข้าสู่ระบบ/);
    });

    test(`${role}: auth loss while checking existing rooms prevents a new room write`, async () => {
        const env = setup({ role, deferred: true });
        const opening = vm.runInContext(`initiateDeal('${role}')`, env.context);
        env.context.auth.currentUser = null;
        env.release();
        await opening;
        assert.equal(env.calls.adds.length, 0);
        assert.equal(env.state.searchResult, null);
        assert.match(env.calls.status.at(-1)[0], /เข้าสู่ระบบ/);
        assert.deepEqual(env.buttons.map(b => b.disabled), [false, false]);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: missing room snapshot ends loading with a retry message`, async () => {
        const env = setup({ role });
        await vm.runInContext(`initiateDeal('${role}')`, env.context);
        assert.equal(env.calls.timers.length, 1);
        assert.equal(env.calls.timers[0].ms, 10000);
        env.calls.timers[0].fn();
        assert.equal(env.state.activeRoomId, null);
        assert.equal(vm.runInContext('pendingSearchedDeal', env.context), null);
        assert.match(vm.runInContext('searchedDealOpenError', env.context), /ลองใหม่/);
        assert.equal(env.calls.mobileList, 1);
        assert.equal(env.calls.chat, 1);
    });
}

test('a cancelled room wait cannot show a late error', async () => {
    const env = setup();
    await vm.runInContext("initiateDeal('buyer')", env.context);
    vm.runInContext('clearPendingSearchedDeal()', env.context);
    assert.equal(env.calls.timers[0].cancelled, true);
    env.calls.timers[0].fn();
    assert.equal(vm.runInContext('searchedDealOpenError', env.context), '');
});

for (const role of ['buyer', 'seller']) {
    test(`${role} opens one room with the correct roles and a visible pending state`, async () => {
        const env = setup({ role, deferred: true });
        const first = vm.runInContext(`initiateDeal('${role}')`, env.context);
        assert.deepEqual(env.buttons.map(b => b.disabled), [true, true]);
        assert.match(env.calls.status.at(-1)[0], /กำลังเปิด/);
        await vm.runInContext(`initiateDeal('${role}')`, env.context);
        env.release();
        await first;
        assert.equal(env.calls.adds.length, 1);
        assert.equal(env.calls.adds[0].buyerId, role === 'buyer' ? 'me' : 'them');
        assert.equal(env.calls.adds[0].sellerId, role === 'seller' ? 'me' : 'them');
        assert.equal(env.state.activeRoomId, 'new-room');
        assert.equal(vm.runInContext('pendingSearchedDeal.id', env.context), 'new-room');
        assert.equal(env.calls.sidebar, 1);
        assert.deepEqual(env.calls.selected, []);
        assert.doesNotMatch(env.calls.status.at(-1)?.[0] || '', /ไม่สำเร็จ/);
        assert.deepEqual(env.buttons.map(b => b.disabled), [false, false]);
    });
}

test('backend failure leaves partner selected, enables retry, and reports error', async () => {
    const env = setup({ failure: true });
    await vm.runInContext("initiateDeal('buyer')", env.context);
    assert.equal(env.calls.adds.length, 0);
    assert.equal(env.state.searchResult.id, 'them');
    assert.match(env.calls.status.at(-1)[0], /ลองอีกครั้ง/);
    assert.deepEqual(env.buttons.map(b => b.disabled), [false, false]);
});

test('existing room is reused instead of creating another', async () => {
    const env = setup({ existing: true });
    env.state.rooms = [{ id: 'old-room', buyerId: 'me', sellerId: 'them' }];
    await vm.runInContext("initiateDeal('buyer')", env.context);
    assert.equal(env.state.activeRoomId, 'old-room');
    assert.equal(env.calls.adds.length, 0);
    assert.deepEqual(env.calls.selected, ['old-room']);
    assert.equal(vm.runInContext('pendingSearchedDeal', env.context), null);
});

for (const role of ['buyer', 'seller']) {
    test(`${role}: searching an archived partner opens the archived list with that room`, async () => {
        const env = setup({ role, existing: true });
        env.state.rooms = [{ id: 'old-room', buyerId: role === 'buyer' ? 'me' : 'them', sellerId: role === 'seller' ? 'me' : 'them' }];
        env.state.archivedRooms = ['old-room'];
        await vm.runInContext(`initiateDeal('${role}')`, env.context);
        assert.equal(env.state.showArchived, true);
        assert.deepEqual(env.calls.selected, ['old-room']);
    });
}

test('account switch while checking existing rooms cancels creation', async () => {
    const env = setup({ deferred: true });
    const opening = vm.runInContext("initiateDeal('buyer')", env.context);
    env.state.loggedInUser = { id: 'other', name: 'Other', kycStatus: 'verified' };
    env.release();
    await opening;
    assert.equal(env.calls.adds.length, 0);
    assert.equal(env.state.activeRoomId, null);
    assert.deepEqual(env.calls.tabs, []);
});

test('new partner selection while checking rooms cancels old deal', async () => {
    const env = setup({ deferred: true });
    const opening = vm.runInContext("initiateDeal('seller')", env.context);
    env.state.searchResult = { id: 'new-partner', name: 'New partner' };
    env.release();
    await opening;
    assert.equal(env.calls.adds.length, 0);
    assert.equal(env.state.activeRoomId, null);
});

test('signed-out user gets a login message instead of a broken deal button', async () => {
    const env = setup();
    env.state.loggedInUser = null;
    await vm.runInContext("initiateDeal('buyer')", env.context);
    assert.equal(env.calls.adds.length, 0);
    assert.match(env.calls.status.at(-1)[0], /เข้าสู่ระบบ/);
});
