const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const maskCode = app.slice(app.indexOf('function setupIdInputMask()'), app.indexOf('function getFormattedTime()'));
const searchCode = app.slice(app.indexOf('let searchUserRequest = 0;'), app.indexOf('let dealCreationPending = false;'));

function setup({ user = null, fail = false, firebase = true } = {}) {
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, {
            value: '', textContent: '', dataset: {}, style: {}, innerHTML: '', disabled: false,
            addEventListener(type, fn) { this[`on_${type}`] = fn; }
        });
        return elements.get(id);
    };
    const currentUser = { id: '111-111', phone: '0811111111', name: 'Me' };
    const db = {
        collection() { return {
            doc() { return { async get() { if (fail) throw new Error('offline'); return { exists: Boolean(user), data: () => user }; } }; },
            where() { return { async get() { if (fail) throw new Error('offline'); return { empty: !user, docs: user ? [{ data: () => user }] : [] }; } }; }
        }; }
    };
    const context = vm.createContext({
        document: { getElementById: el, querySelector: () => el('button') },
        state: { loggedInUser: currentUser, searchResult: null, sessionAuthUid: firebase ? 'auth-me' : null },
        isFirebaseEnabled: firebase, db, auth: { currentUser: { uid: 'auth-me', isAnonymous: false } }, MOCK_USERS: user ? [user] : [],
        formatPhoneNumber: n => n, console: { error() {} }
    });
    vm.runInContext(maskCode + searchCode + 'setupIdInputMask()', context);
    return { context, el };
}

test('mobile input accepts a full 10 digit phone and still formats a 6 digit ID', async () => {
    const partner = { id: '222-222', name: 'Partner', phone: '0822222222', avatar: '' };
    const env = setup({ user: partner });
    const input = env.el('search-user-id');
    for (const digit of partner.phone) {
        input.value += digit;
        input.on_input();
    }
    assert.equal(input.value, partner.phone);
    await vm.runInContext('searchUser()', env.context);
    assert.equal(env.context.state.searchResult, partner);
    input.value = '222222';
    input.on_input();
    assert.equal(input.value, '222-222');
    assert.equal(env.context.state.searchResult, null);
    assert.equal(env.el('search-result-card').style.display, 'none');
});

test('editing the query cancels an in-flight partner result and restores search', async () => {
    const env = setup();
    let finish;
    env.context.db = { collection: () => ({ doc: () => ({ get: () => new Promise(resolve => { finish = resolve; }) }) }) };
    env.el('search-user-id').value = '222222';
    const searching = vm.runInContext('searchUser()', env.context);
    assert.equal(env.el('button').disabled, true);
    env.el('search-user-id').value = '333333';
    env.el('search-user-id').on_input();
    assert.equal(env.el('button').disabled, false);
    finish({ exists: true, data: () => ({ id: '222-222', name: 'Old result' }) });
    await searching;
    assert.equal(env.context.state.searchResult, null);
    assert.equal(env.el('search-result-card').style.display, 'none');
});

test('repeated Enter during search does not start a duplicate partner query', async () => {
    const env = setup();
    let finish;
    let queries = 0;
    env.context.db = { collection: () => ({ doc: () => ({ get: () => { queries++; return new Promise(resolve => { finish = resolve; }); } }) }) };
    env.el('search-user-id').value = '222222';
    const first = vm.runInContext('searchUser()', env.context);
    await vm.runInContext('searchUser()', env.context);
    assert.equal(queries, 1);
    finish({ exists: true, data: () => ({ id: '222-222', name: 'Partner' }) });
    await first;
    assert.equal(env.el('button').disabled, false);
});

test('editing away and back permits a fresh query while an old query is pending', async () => {
    const env = setup();
    const pending = [];
    env.context.db = { collection: () => ({ doc: () => ({ get: () => new Promise(resolve => pending.push(resolve)) }) }) };
    env.el('search-user-id').value = '222222';
    const oldSearch = vm.runInContext('searchUser()', env.context);
    env.el('search-user-id').value = '333333';
    env.el('search-user-id').on_input();
    env.el('search-user-id').value = '222222';
    env.el('search-user-id').on_input();
    const newSearch = vm.runInContext('searchUser()', env.context);
    assert.equal(pending.length, 2);
    pending[1]({ exists: true, data: () => ({ id: '222-222', name: 'Current' }) });
    await newSearch;
    pending[0]({ exists: true, data: () => ({ id: '222-222', name: 'Stale' }) });
    await oldSearch;
    assert.equal(env.context.state.searchResult.name, 'Current');
});

test('signed-out Firebase account cannot query a partner from stale page state', async () => {
    const env = setup();
    env.context.auth.currentUser = null;
    env.context.db = { collection() { throw Error('search must not reach Firestore'); } };
    await search(env, '222222');
    assert.equal(env.context.state.searchResult, null);
    assert.match(env.el('search-user-status').textContent, /เข้าสู่ระบบ/);
    assert.equal(env.el('search-result-card').style.display, 'none');
});

test('auth loss during a Firebase search cannot display a late partner result', async () => {
    const env = setup();
    let finish;
    env.context.db = { collection: () => ({ doc: () => ({ get: () => new Promise(resolve => { finish = resolve; }) }) }) };
    env.el('search-user-id').value = '222222';
    const searching = vm.runInContext('searchUser()', env.context);
    env.context.auth.currentUser = null;
    finish({ exists: true, data: () => ({ id: '222-222', name: 'Private partner' }) });
    await searching;
    assert.equal(env.context.state.searchResult, null);
    assert.equal(env.el('search-result-card').style.display, 'none');
    assert.match(env.el('search-user-status').textContent, /เข้าสู่ระบบ/);
});

test('a different signed-in Firebase UID cannot use the previous profile to search', async () => {
    const env = setup();
    env.context.auth.currentUser.uid = 'auth-other';
    env.context.db = { collection() { throw Error('search must not reach Firestore'); } };
    await search(env, '222222');
    assert.equal(env.context.state.searchResult, null);
    assert.match(env.el('search-user-status').textContent, /เข้าสู่ระบบ/);
});

async function search(env, value) {
    env.el('search-user-id').value = value;
    await vm.runInContext('searchUser()', env.context);
}

test('unknown ID does not invent a verified partner or expose role buttons', async () => {
    const env = setup();
    await search(env, '222-222');
    assert.equal(env.context.state.searchResult, null);
    assert.equal(env.el('search-result-card').style.display, 'none');
    assert.match(env.el('search-user-status').textContent, /ไม่พบคู่ค้า/);
});

test('10 digit phone search reaches an existing partner', async () => {
    const partner = { id: '222-222', name: 'Partner', phone: '0822222222', kycStatus: 'unverified', avatar: '' };
    const env = setup({ user: partner });
    await search(env, '0822222222');
    assert.equal(env.context.state.searchResult, partner);
    assert.equal(env.el('search-result-card').style.display, 'block');
    assert.match(env.el('result-user-kyc').innerHTML, /ยังตรวจ KYC คู่ค้าจากเซิร์ฟเวอร์ไม่ได้/);
});

test('legacy verified field is not presented as real partner KYC', async () => {
    const env = setup({ user: { id: '222-222', name: 'Partner', phone: '0822222222', kycStatus: 'verified', avatar: '' } });
    await search(env, '222-222');
    assert.doesNotMatch(env.el('result-user-kyc').innerHTML, /ยืนยัน e-KYC แล้ว/);
    assert.match(env.el('result-user-kyc').innerHTML, /ยังตรวจ KYC คู่ค้าจากเซิร์ฟเวอร์ไม่ได้/);
});

test('backend failure clears stale result and reports retry', async () => {
    const env = setup({ fail: true });
    env.context.state.searchResult = { id: 'old' };
    await search(env, '222222');
    assert.equal(env.context.state.searchResult, null);
    assert.match(env.el('search-user-status').textContent, /ลองอีกครั้ง/);
    assert.equal(env.el('button').disabled, false);
});

test('local prototype also does not invent a partner', async () => {
    const env = setup({ firebase: false });
    await search(env, '222222');
    assert.equal(env.context.state.searchResult, null);
});
