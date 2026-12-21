const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const kyc = fs.readFileSync('kyc.js', 'utf8');
const code = kyc.slice(kyc.indexOf('async function refreshKycStatus()'), kyc.indexOf('function applyRealKycStatus()'));

function setup({ status = 'approved', claim = true, fail = false, activeTab = 'admin', initialAdmin = true } = {}) {
    const adminTab = { style: { display: 'flex' } };
    const modal = { style: { display: 'none' } };
    const calls = { tabs: [], queue: 0, profile: 0, disputesClosed: 0, roomsReloaded: 0 };
    const kycState = { generation: 0, status: 'approved', isAdmin: initialAdmin, serviceChecked: true };
    const state = { loggedInUser: { id: 'user-1' }, activeTab };
    const context = vm.createContext({
        kycState, state,
        kycCall: async () => { if (fail) throw Error('offline'); return { status, requestId: 'r1' }; },
        auth: { currentUser: { getIdTokenResult: async () => ({ claims: { kycAdmin: claim } }) } },
        kycError: () => 'บริการขัดข้อง',
        document: { getElementById: id => id === 'tab-admin' ? adminTab : modal },
        refreshKycQueue: () => calls.queue++, listenToAdminDisputes: () => calls.disputesClosed++, initRealtimeListeners: () => calls.roomsReloaded++, changeAppTab: tab => { calls.tabs.push(tab); state.activeTab = tab; },
        renderProfileKyc: () => calls.profile++, renderKycStep() {}
    });
    vm.runInContext(code, context);
    return { context, kycState, state, adminTab, calls };
}

test('lost admin claim hides admin tab and returns to dashboard', async () => {
    const env = setup({ claim: false });
    await vm.runInContext('refreshKycStatus()', env.context);
    assert.equal(env.kycState.isAdmin, false);
    assert.equal(env.adminTab.style.display, 'none');
    assert.deepEqual(env.calls.tabs, ['dashboard']);
    assert.equal(env.calls.disputesClosed, 1);
    assert.equal(env.calls.roomsReloaded, 1);
});

test('KYC service error fails closed for admin and verification state', async () => {
    const env = setup({ fail: true });
    await vm.runInContext('refreshKycStatus()', env.context);
    assert.equal(env.kycState.isAdmin, false);
    assert.equal(env.kycState.status, 'unverified');
    assert.equal(env.adminTab.style.display, 'none');
    assert.deepEqual(env.calls.tabs, ['dashboard']);
    assert.equal(env.calls.disputesClosed, 1);
    assert.equal(env.calls.roomsReloaded, 1);
    assert.equal(env.calls.profile, 1);
});

test('verified admin claim keeps access and refreshes queue', async () => {
    const env = setup({ claim: true });
    await vm.runInContext('refreshKycStatus()', env.context);
    assert.equal(env.kycState.isAdmin, true);
    assert.equal(env.adminTab.style.display, 'flex');
    assert.equal(env.calls.queue, 1);
    assert.equal(env.calls.tabs.length, 0);
    assert.equal(env.calls.roomsReloaded, 0);
});

test('newly granted admin claim reloads admin-scoped room and dispute listeners once', async () => {
    const env = setup({ initialAdmin: false, claim: true, activeTab: 'dashboard' });
    await vm.runInContext('refreshKycStatus()', env.context);
    assert.equal(env.kycState.isAdmin, true);
    assert.equal(env.calls.roomsReloaded, 1);
    assert.equal(env.calls.queue, 1);
    await vm.runInContext('refreshKycStatus()', env.context);
    assert.equal(env.calls.roomsReloaded, 1);
});
