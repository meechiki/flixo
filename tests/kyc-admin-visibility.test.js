const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const kyc = fs.readFileSync('kyc.js', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');
const code = kyc.slice(kyc.indexOf('async function refreshKycStatus()'), kyc.indexOf('function applyRealKycStatus()'));
const reviewCode = kyc.slice(kyc.indexOf('async function openKycReview('), kyc.indexOf('async function adminResolveKyc('));
const clearReviewCode = kyc.slice(kyc.indexOf('function clearKycEvidence()'), kyc.indexOf('async function adminResolveKyc('));
const modalCode = app.slice(app.lastIndexOf('function closeModal('), app.indexOf('/* ================= PDPA & TERMS WIZARD LOGIC'));
const queueCode = kyc.slice(kyc.indexOf('async function refreshKycQueue('), kyc.indexOf('function renderKycQueue('));
const queueRenderCode = kyc.slice(kyc.indexOf('function renderKycQueue('), kyc.indexOf('function clearKycEvidence('));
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
        document: { getElementById: id => id === 'tab-admin' ? adminTab : modal, querySelectorAll: () => [] },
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
    finish({ fullName: 'Private', idNumber: '1234567890123', images: ['data:image/jpeg;base64,dGVzdA==', 'data:image/jpeg;base64,dGVzdA=='] });
    await opening;
    assert.equal(opened, 0);
    assert.equal(kycState.requestId, null);
    assert.equal(el('kyc-evidence-name').textContent, '');
});

for (const images of [null, ['data:image/jpeg;base64,dGVzdA=='], ['data:image/jpeg;base64,dGVzdA==', 'https://example.invalid/card']]) test('incomplete or unsafe KYC evidence cannot leave a review request ready for approval', async () => {
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, requestId: null };
    const fields = new Map();
    const el = id => {
        if (!fields.has(id)) fields.set(id, { textContent: '', value: '', checked: false, replaceChildren() { this.textContent = ''; } });
        return fields.get(id);
    };
    let opened = 0;
    let errors = 0;
    const context = vm.createContext({
        kycState, document: { getElementById: el, querySelectorAll: () => [] },
        kycCall: async () => ({ fullName: 'Private', idNumber: '123', images }),
        openModal() { opened++; }, showToast() { errors++; }, kycError: () => 'หลักฐานไม่ครบ'
    });
    vm.runInContext(clearReviewCode, context);
    await vm.runInContext("openKycReview('incomplete')", context);
    assert.equal(kycState.requestId, null);
    assert.equal(opened, 0);
    assert.equal(errors, 1);
    assert.equal(el('kyc-evidence-name').textContent, '');
});

test('missing stored evidence opens a reject-only admin review', async () => {
    const fields = new Map();
    const el = id => {
        if (!fields.has(id)) fields.set(id, { textContent: '', value: '', checked: false, disabled: false, replaceChildren() {}, removeAttribute() {} });
        return fields.get(id);
    };
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, requestId: null };
    let opened = 0;
    const context = vm.createContext({
        kycState, document: { getElementById: el, querySelectorAll: () => [] },
        kycCall: async () => { const error = new Error('missing file'); error.code = 'functions/failed-precondition'; throw error; },
        openModal() { opened++; }, showToast() {}, kycError: () => 'หลักฐานไม่ครบ'
    });
    vm.runInContext(clearReviewCode, context);
    await vm.runInContext("openKycReview('request-1')", context);
    assert.equal(opened, 1);
    assert.equal(kycState.requestId, 'request-1');
    assert.equal(kycState.evidenceIncomplete, true);
    assert.equal(el('kyc-approve-button').disabled, true);
    assert.match(el('kyc-review-error').textContent, /อนุมัติไม่ได้/);
});

test('closing KYC review clears private images and identity fields from the DOM', () => {
    const kycState = { requestId: 'request-1', evidenceRequest: 1 };
    const modal = { style: { display: 'flex' } };
    const images = [{ src: 'private-card', removeAttribute(name) { if (name === 'src') this.src = ''; } }];
    const identity = [{ textContent: 'Private Name', replaceChildren() { this.textContent = ''; } }, { textContent: '1234567890123', replaceChildren() { this.textContent = ''; } }];
    const fields = { 'kyc-evidence-name': identity[0], 'kyc-evidence-id': identity[1], 'kyc-reviewed': { checked: true }, 'kyc-reviewed-label': { textContent: '' }, 'kyc-approve-button': { disabled: true }, 'kyc-reject-reason': { value: 'private reason' }, 'kyc-review-error': { textContent: 'private error' }, 'kyc-review-status': { textContent: 'saving' }, 'modal-kyc-review': modal };
    const context = vm.createContext({
        kycState, document: {
            getElementById: id => fields[id],
            querySelectorAll: selector => selector === '#modal-kyc-review img' ? images : []
        }
    });
    vm.runInContext(kyc.slice(kyc.indexOf('function clearKycEvidence()'), kyc.indexOf('async function openKycReview(')) + modalCode, context);
    vm.runInContext("closeModal('modal-kyc-review')", context);
    assert.equal(modal.style.display, 'none');
    assert.equal(images[0].src, '');
    assert.equal(identity[0].textContent, '');
    assert.equal(identity[1].textContent, '');
    assert.equal(fields['kyc-reviewed'].checked, false);
    assert.equal(fields['kyc-reject-reason'].value, '');
    assert.equal(fields['kyc-review-error'].textContent, '');
    assert.equal(fields['kyc-review-status'].textContent, '');
    assert.equal(kycState.requestId, null);
    assert.equal(kycState.evidenceRequest, 2);
});

test('older KYC evidence cannot reopen or overwrite a newer review', async () => {
    const pending = [];
    const opened = [];
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, requestId: null };
    const fields = new Map();
    const el = id => {
        if (!fields.has(id)) fields.set(id, { textContent: '', value: '', checked: false, src: '', replaceChildren() { this.textContent = ''; }, removeAttribute() { this.src = ''; } });
        return fields.get(id);
    };
    const context = vm.createContext({
        kycState, document: { getElementById: el, querySelectorAll: () => [] },
        kycCall: (_, data) => new Promise(resolve => pending.push({ id: data.requestId, resolve })),
        openModal: () => opened.push(kycState.requestId), showToast() {}
    });
    vm.runInContext(clearReviewCode, context);
    const oldRequest = vm.runInContext("openKycReview('old')", context);
    const newRequest = vm.runInContext("openKycReview('new')", context);
    pending[1].resolve({ fullName: 'New User', idNumber: '222', images: ['data:image/jpeg;base64,bmV3', 'data:image/jpeg;base64,bmV3'] });
    await newRequest;
    pending[0].resolve({ fullName: 'Old User', idNumber: '111', images: ['data:image/jpeg;base64,b2xk', 'data:image/jpeg;base64,b2xk'] });
    await oldRequest;
    assert.deepEqual(opened, ['new']);
    assert.equal(kycState.requestId, 'new');
    assert.equal(el('kyc-evidence-name').textContent, 'New User');
    assert.equal(el('kyc-evidence-0').src, 'data:image/jpeg;base64,bmV3');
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
    assert.equal(rendered, 1); // Only the initial loading render may run.
});

test('overlapping KYC queue requests keep the newest page and ignore an older failure', async () => {
    const requests = [];
    const loadingStates = [];
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, cursor: 'page-2', queueLoading: false };
    const state = { kycQueue: [{ id: 'old-page' }] };
    const context = vm.createContext({
        kycState, state,
        kycCall: (_, data) => new Promise((resolve, reject) => requests.push({ data, resolve, reject })),
        renderAdminPanel() { loadingStates.push(kycState.queueLoading); }, kycError: () => 'โหลดไม่สำเร็จ'
    });
    vm.runInContext(queueCode, context);
    const oldRequest = vm.runInContext('refreshKycQueue(true)', context);
    const newRequest = vm.runInContext('refreshKycQueue()', context);
    assert.equal(requests[0].data.cursor, 'page-2');
    assert.equal(requests[1].data.cursor, null);
    assert.deepEqual(loadingStates, [true, true]);
    requests[1].resolve({ items: [{ id: 'latest' }], cursor: 'page-3' });
    await newRequest;
    requests[0].reject(new Error('late outage'));
    await oldRequest;
    assert.equal(state.kycQueue[0].id, 'latest');
    assert.equal(kycState.cursor, 'page-3');
    assert.equal(kycState.queueError, '');
    assert.equal(kycState.queueLoading, false);
    assert.deepEqual(loadingStates, [true, true, false]);
});

test('KYC queue failure clears stale pagination and reports an error for retry', async () => {
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, cursor: 'old-cursor' };
    const state = { kycQueue: [{ id: 'old-request' }] };
    const context = vm.createContext({
        kycState, state, kycCall: async () => { throw new Error('offline'); },
        renderAdminPanel() {}, kycError: () => 'โหลดคำขอไม่สำเร็จ กรุณารีเฟรช'
    });
    vm.runInContext(queueCode, context);
    await vm.runInContext('refreshKycQueue(true)', context);
    assert.equal(state.kycQueue.length, 0);
    assert.equal(kycState.cursor, null);
    assert.equal(kycState.queueLoading, false);
    assert.match(kycState.queueError, /รีเฟรช/);
});

test('KYC queue hides stale requests as soon as a refresh starts', async () => {
    let finish;
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, cursor: 'old-cursor' };
    const state = { kycQueue: [{ id: 'old-request' }] };
    const context = vm.createContext({
        kycState, state, kycCall: () => new Promise(resolve => { finish = resolve; }),
        renderAdminPanel() {}, kycError: () => 'โหลดไม่สำเร็จ'
    });
    vm.runInContext(queueCode, context);
    const pending = vm.runInContext('refreshKycQueue()', context);
    assert.equal(state.kycQueue.length, 0);
    assert.equal(kycState.queueLoading, true);
    finish({ items: [], cursor: null });
    await pending;
});

test('KYC queue shows loading and disables review, refresh and paging until the request settles', () => {
    const rows = [];
    const body = { replaceChildren() { rows.length = 0; }, insertRow() {
        const cells = [];
        const row = { cells, insertCell() { const cell = { append(button) { this.button = button; } }; cells.push(cell); return cell; } };
        rows.push(row); return row;
    } };
    const elements = { 'admin-kyc-queue-tbody': body, 'kyc-queue-status': {}, 'kyc-queue-refresh': {}, 'kyc-queue-next': {} };
    const kycState = { queueLoading: true, cursor: 'next-page' };
    const context = vm.createContext({
        kycState, state: { kycQueue: [{ id: 'r1', fullName: 'Test', submittedAt: 0 }] },
        document: { getElementById: id => elements[id], createElement: () => ({}) }, openKycReview() {}
    });
    vm.runInContext(queueRenderCode, context);
    vm.runInContext('renderKycQueue()', context);
    assert.match(elements['kyc-queue-status'].textContent, /กำลังโหลด/);
    assert.equal(elements['kyc-queue-refresh'].disabled, true);
    assert.equal(elements['kyc-queue-next'].disabled, true);
    assert.equal(rows[0].cells[4].button.disabled, true);
    kycState.queueLoading = false;
    vm.runInContext('renderKycQueue()', context);
    assert.equal(elements['kyc-queue-refresh'].disabled, false);
    assert.equal(elements['kyc-queue-next'].disabled, false);
    assert.equal(rows[0].cells[4].button.disabled, false);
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
    assert.equal(buttons[0].disabled, true); // Revocation cleanup owns the old controls.
});

test('late KYC decision cannot release a new account decision lock', async () => {
    let finishOld;
    let calls = 0;
    const buttons = [{ disabled: false }];
    const fields = { 'kyc-reviewed': { checked: true }, 'kyc-reject-reason': { value: '' }, 'kyc-review-error': { textContent: '' }, 'kyc-review-status': { textContent: '' } };
    const kycState = { generation: 1, reviewGeneration: 0, isAdmin: true, requestId: 'old', reviewBusy: false };
    const context = vm.createContext({
        kycState, document: { getElementById: id => fields[id], querySelectorAll: () => buttons },
        kycCall: () => { calls++; return new Promise(resolve => { finishOld = resolve; }); },
        closeModal() {}, refreshKycQueue: async () => {}, showToast() {}
    });
    vm.runInContext(resolveCode, context);
    const oldDecision = vm.runInContext('adminResolveKyc(true)', context);
    kycState.generation++;
    kycState.requestId = 'new';
    kycState.reviewBusy = true;
    fields['kyc-review-status'].textContent = 'new request saving';
    finishOld({ status: 'approved' });
    await oldDecision;
    assert.equal(calls, 1);
    assert.equal(kycState.reviewBusy, true);
    assert.equal(buttons[0].disabled, true);
    assert.equal(fields['kyc-review-status'].textContent, 'new request saving');
});

test('KYC decision validates review confirmation and rejection reason before calling the server', async () => {
    let calls = 0;
    const fields = { 'kyc-reviewed': { checked: false }, 'kyc-reject-reason': { value: '' }, 'kyc-review-error': { textContent: '' }, 'kyc-review-status': { textContent: '' } };
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, requestId: 'request-1', reviewBusy: false };
    const context = vm.createContext({
        kycState, document: { getElementById: id => fields[id], querySelectorAll: () => [] },
        kycCall: async () => { calls++; }, closeModal() {}, refreshKycQueue: async () => {}, showToast() {}
    });
    vm.runInContext(resolveCode, context);
    await vm.runInContext('adminResolveKyc(true)', context);
    assert.match(fields['kyc-review-error'].textContent, /ตรวจหลักฐาน/);
    fields['kyc-reviewed'].checked = true;
    fields['kyc-reject-reason'].value = 'สั้น';
    await vm.runInContext('adminResolveKyc(false)', context);
    assert.match(fields['kyc-review-error'].textContent, /5 ตัวอักษร/);
    assert.equal(calls, 0);
    assert.equal(kycState.reviewBusy, false);
});

test('KYC decision shows saving state and keeps a valid rejection reason', async () => {
    let finish;
    let payload;
    const buttons = [{ disabled: false }];
    const fields = { 'kyc-reviewed': { checked: true }, 'kyc-approve-button': { disabled: false }, 'kyc-reject-reason': { value: ' ภาพบัตรไม่ชัดเจน ' }, 'kyc-review-error': { textContent: 'old error' }, 'kyc-review-status': { textContent: '' } };
    const kycState = { generation: 0, reviewGeneration: 0, isAdmin: true, requestId: 'request-1', reviewBusy: false };
    const context = vm.createContext({
        kycState, document: { getElementById: id => fields[id], querySelectorAll: () => buttons },
        kycCall: (_, data) => { payload = data; return new Promise(resolve => { finish = resolve; }); },
        closeModal() {}, refreshKycQueue: async () => {}, showToast() {}
    });
    vm.runInContext(resolveCode, context);
    const saving = vm.runInContext('adminResolveKyc(false)', context);
    assert.equal(payload.reason, 'ภาพบัตรไม่ชัดเจน');
    assert.match(fields['kyc-review-status'].textContent, /กำลังบันทึก/);
    assert.equal(buttons[0].disabled, true);
    finish({ status: 'rejected' });
    await saving;
    assert.equal(fields['kyc-review-status'].textContent, '');
    assert.equal(buttons[0].disabled, false);
});
