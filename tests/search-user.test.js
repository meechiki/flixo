const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const searchCode = app.slice(app.indexOf('let searchUserRequest = 0;'), app.indexOf('let dealCreationPending = false;'));

function setup({ user = null, fail = false, firebase = true } = {}) {
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { value: '', textContent: '', dataset: {}, style: {}, innerHTML: '', disabled: false });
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
        state: { loggedInUser: currentUser, searchResult: null },
        isFirebaseEnabled: firebase, db, MOCK_USERS: user ? [user] : [],
        formatPhoneNumber: n => n, console: { error() {} }
    });
    vm.runInContext(searchCode, context);
    return { context, el };
}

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
