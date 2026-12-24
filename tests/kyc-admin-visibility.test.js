const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const kyc = fs.readFileSync('kyc.js', 'utf8');
const code = kyc.slice(kyc.indexOf('async function refreshKycStatus()'), kyc.indexOf('function applyRealKycStatus()'));
const reviewCode = kyc.slice(kyc.indexOf('async function openKycReview('), kyc.indexOf('async function adminResolveKyc('));
const queueCode = kyc.slice(kyc.indexOf('async function refreshKycQueue('), kyc.indexOf('function renderKycQueue('));
const resolveCode = kyc.slice(kyc.indexOf('async function adminResolveKyc('));

function setup({ status = 'approved', claim = true, fail = false, activeTab = 'admin', initialAdmin = true, reviewOpen = false } = {}) {
    const adminTab = { style: { display: 'flex' } };
    const modal = { style: { display: reviewOpen ? 'flex' : 'none' } };
    const calls = { tabs: [], queue: 0, profile: 0, disputesClosed: 0, roomsReloaded: 0, evidenceCleared: 0 };
    const kycState = { generation: 0, status: 'approved', isAdmin: initialAdmin, serviceChecked: true };
    const state = { loggedInUser: { id: 'user-1' }, activeTab, kycQueue: [{ id: 'private' }] };
    const context = vm.createContext({
        kycState, state,
        kycCall: async () => { if (fail) throw Error('offline'); return { status, requestId: 'r1' }; },
        auth: { currentUser: { getIdTokenResult: async () => ({ claims: { kycAdmin: claim } }) } },
        kycError: () => 'บริการขัดข้อง',
        document: { getElementById: id => id === 'tab-admin' ? adminTab : modal },
        refreshKycQueue: () => calls.queue++, listenToAdminDisputes: () => calls.disputesClosed++, initRealtimeListeners: () => calls.roomsReloaded++, changeAppTab: tab => { calls.tabs.push(tab); state.activeTab = tab; },
        renderProfileKyc: () => calls.profile++, renderKycStep() {}, clearKycEvidence: () => calls.evidenceCleared++
    });
    vm.runInContext(code, context);
    return { context, kycState, state, adminTab, modal, calls };
}

test('lost admin claim closes private evidence and returns to dashboard', async () => {
    const env = setup({ claim: false, reviewOpen: true });
    await vm.runInContext('refreshKycStatus()', env.context);
    assert.equal(env.kycState.isAdmin, false);
    assert.equal(env.adminTab.style.display, 'none');
    assert.deepEqual(env.calls.tabs, ['dashboard']);
    assert.equal(env.calls.disputesClosed, 1);
    assert.equal(env.calls.roomsReloaded, 1);
    assert.equal(env.calls.evidenceCleared, 1);
    assert.equal(env.state.kycQueue.length, 0);
    assert.equal(env.modal.style.display, 'none');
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
    assert.equal(env.calls.evidenceCleared, 1);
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

test('an older admin token cannot restore access after a newer refresh removes it', async () => {
    const env = setup({ initialAdmin: true });
    const finishTokens = [];
    env.context.auth.currentUser.getIdTokenResult = () => new Promise(resolve => finishTokens.push(resolve));
    const oldRefresh = vm.runInContext('refreshKycStatus()', env.context);
    await new Promise(resolve => setImmediate(resolve));
    const newRefresh = vm.runInContext('refreshKycStatus()', env.context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finishTokens.length, 2);
    finishTokens[1]({ claims: { kycAdmin: false } });
    await newRefresh;
    finishTokens[0]({ claims: { kycAdmin: true } });
    await oldRefresh;
    assert.equal(env.kycState.isAdmin, false);
    assert.equal(env.adminTab.style.display, 'none');
    assert.equal(env.calls.queue, 0);
    assert.deepEqual(env.calls.tabs, ['dashboard']);
});

test('an older KYC status failure cannot replace a newer successful status', async () => {
    const env = setup({ initialAdmin: false, activeTab: 'dashboard' });
    const requests = [];
    env.context.kycCall = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
    const oldRefresh = vm.runInContext('refreshKycStatus()', env.context);
    const newRefresh = vm.runInContext('refreshKycStatus()', env.context);
    requests[1].resolve({ status: 'approved', requestId: 'new-request' });
    await newRefresh;
    requests[0].reject(new Error('old outage'));
    await oldRefresh;
    assert.equal(env.kycState.status, 'approved');
    assert.equal(env.kycState.submissionId, 'new-request');
    assert.equal(env.kycState.serviceError, '');
});

test('late evidence response cannot reopen a review after admin access is revoked', async () => {
    let finish;
    let opened = 0;
    const fields = new Map();
    const el = id => {
        if (!fields.has(id)) fields.set(id, { textContent: '', src: '', value: '', checked: false });
        return fields.get(id);
    };
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, requestId: null };
    const context = vm.createContext({
        kycState, clearKycEvidence() {},
        kycCall: () => new Promise(resolve => { finish = resolve; }),
        document: { getElementById: el }, openModal() { opened++; }, showToast() {}
    });
    vm.runInContext(reviewCode, context);
    const opening = vm.runInContext('openKycReview("request-1")', context);
    kycState.isAdmin = false;
    kycState.reviewGeneration++;
    finish({ fullName: 'Private', idNumber: '1234567890123', images: ['private-image'] });
    await opening;
    assert.equal(opened, 0);
    assert.equal(kycState.requestId, null);
    assert.equal(el('kyc-evidence-name').textContent, '');
});

test('late KYC queue response cannot restore private requests after admin access is revoked', async () => {
    let finish;
    let rendered = 0;
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, cursor: null };
    const state = { kycQueue: [] };
    const context = vm.createContext({
        kycState, state, kycCall: () => new Promise(resolve => { finish = resolve; }),
        renderAdminPanel() { rendered++; }, kycError: () => 'failed'
    });
    vm.runInContext(queueCode, context);
    const loading = vm.runInContext('refreshKycQueue()', context);
    kycState.isAdmin = false;
    kycState.reviewGeneration++;
    finish({ items: [{ id: 'private-request' }], cursor: 'private-cursor' });
    await loading;
    assert.equal(state.kycQueue.length, 0);
    assert.equal(kycState.cursor, null);
    assert.equal(rendered, 0);
});

test('late KYC decision does not claim success after admin access is revoked', async () => {
    let finish;
    let refreshed = 0;
    let closed = 0;
    const notices = [];
    const buttons = [{ disabled: false }];
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, requestId: 'request-1', reviewBusy: false };
    const context = vm.createContext({
        kycState, document: { querySelectorAll: () => buttons, getElementById: () => ({ value: '', checked: true }) },
        kycCall: () => new Promise(resolve => { finish = resolve; }),
        closeModal() { closed++; }, clearKycEvidence() {}, refreshKycQueue() { refreshed++; },
        showToast: (...args) => notices.push(args), kycError: () => 'failed'
    });
    vm.runInContext(resolveCode, context);
    const deciding = vm.runInContext('adminResolveKyc(true)', context);
    assert.equal(buttons[0].disabled, true);
    kycState.isAdmin = false;
    kycState.reviewGeneration++;
    kycState.requestId = null;
    finish({ status: 'approved' });
    await deciding;
    assert.equal(closed, 0);
    assert.equal(refreshed, 0);
    assert.equal(notices.length, 0);
    assert.equal(buttons[0].disabled, false);
});
