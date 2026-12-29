const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const kyc = fs.readFileSync('kyc.js', 'utf8');

test('reopening KYC hides the form until a fresh service check completes', () => {
    const kycState = { busy: false, generation: 0, status: 'approved', serviceChecked: true, serviceError: '', images: {}, versions: {} };
    const observed = [];
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, {
            reset() {}, removeAttribute() {}, focus() {},
            classList: { remove() {} }, textContent: '', hidden: false
        });
        return elements.get(id);
    };
    const context = vm.createContext({
        kycState, document: { getElementById: el },
        openModal() {}, renderKycStep() { observed.push([kycState.serviceChecked, kycState.status]); },
        refreshKycStatus() { observed.push(['refresh']); }
    });
    vm.runInContext(kyc.slice(kyc.indexOf('function openKycModal()'), kyc.indexOf('function closeKycModal()')), context);
    vm.runInContext('openKycModal()', context);
    assert.equal(kycState.serviceChecked, false);
    assert.equal(kycState.status, 'unverified');
    assert.deepEqual(observed, [[false, 'unverified'], ['refresh']]);
});

test('KYC submit stays disabled while readiness is pending or the account is signed out', () => {
    const kycState = { step: 3, busy: false, status: 'unverified', serviceChecked: false, serviceError: '' };
    const auth = { currentUser: { isAnonymous: false } };
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { hidden: false, disabled: false, textContent: '' });
        return elements.get(id);
    };
    const context = vm.createContext({ kycState, auth, document: { getElementById: el, querySelectorAll: () => [] } });
    vm.runInContext(kyc.slice(kyc.indexOf('function renderKycStep()'), kyc.indexOf('function kycNext(')), context);
    vm.runInContext('renderKycStep()', context);
    assert.equal(el('kyc-form').hidden, true);
    assert.equal(el('kyc-submit').disabled, true);
    assert.match(el('kyc-status-message').textContent, /กำลังตรวจสอบ/);
    kycState.serviceChecked = true;
    vm.runInContext('renderKycStep()', context);
    assert.equal(el('kyc-form').hidden, false);
    assert.equal(el('kyc-submit').disabled, false);
    auth.currentUser = null;
    vm.runInContext('renderKycStep()', context);
    assert.equal(el('kyc-form').hidden, true);
    assert.equal(el('kyc-submit').disabled, true);
});

for (const serviceError of ['', 'บริการยังไม่พร้อม']) {
    test(`file and submit handlers refuse KYC intake without a fresh ready check (${serviceError || 'pending'})`, async () => {
        const kycState = { busy: false, status: 'unverified', serviceChecked: Boolean(serviceError), serviceError };
        const error = { textContent: '' };
        const fileInput = { value: 'selected', files: [{ name: 'private-id.jpg' }] };
        let calls = 0;
        const context = vm.createContext({
            kycState, auth: { currentUser: { isAnonymous: false } }, document: { getElementById: () => error },
            kycCall() { calls++; throw Error('should not upload'); }
        });
        vm.runInContext(kyc.slice(kyc.indexOf('async function handleKycFileSelect('), kyc.indexOf('async function refreshKycQueue(')), context);
        context.fileEvent = { target: fileInput };
        await vm.runInContext('handleKycFileSelect(fileEvent, "id-card")', context);
        await vm.runInContext('submitKyc()', context);
        assert.equal(fileInput.value, '');
        assert.equal(calls, 0);
        assert.match(error.textContent, /ยังไม่เปิดรับเอกสาร/);
    });
}

for (const currentUser of [null, { isAnonymous: true }]) {
    test(`file and submit handlers refuse KYC intake after auth changes (${currentUser ? 'anonymous' : 'signed out'})`, async () => {
        const kycState = { busy: false, status: 'unverified', serviceChecked: true, serviceError: '' };
        const error = { textContent: '' };
        const fileInput = { value: 'selected', files: [{ name: 'private-id.jpg' }] };
        const context = vm.createContext({
            kycState, auth: { currentUser }, document: { getElementById: () => error },
            validateImageFile() { throw Error('file should not be read'); },
            kycCall() { throw Error('submission should not start'); }
        });
        vm.runInContext(kyc.slice(kyc.indexOf('async function handleKycFileSelect('), kyc.indexOf('async function refreshKycQueue(')), context);
        context.fileEvent = { target: fileInput };
        await vm.runInContext('handleKycFileSelect(fileEvent, "id-card")', context);
        await vm.runInContext('submitKyc()', context);
        assert.equal(fileInput.value, '');
        assert.match(error.textContent, /ยังไม่เปิดรับเอกสาร/);
    });
}

test('stopping a KYC session releases its submit lock for the next account', () => {
    const kycState = { timer: null, generation: 2, busy: true, reviewBusy: true, images: {}, versions: {} };
    const form = { reset() {} };
    const modal = { style: {} };
    const context = vm.createContext({
        kycState, clearInterval() {}, clearKycEvidence() {},
        document: { querySelectorAll: () => [], getElementById: id => id === 'kyc-form' ? form : modal }
    });
    vm.runInContext(kyc.slice(kyc.indexOf('function stopKycSession()'), kyc.indexOf('function startKycSession()')), context);
    vm.runInContext('stopKycSession()', context);
    assert.equal(kycState.busy, false);
    assert.equal(kycState.reviewBusy, false);
    assert.equal(kycState.generation, 3);
});

test('late KYC submit failure cannot write an error or release the next account submit lock', async () => {
    let rejectOld;
    let renders = 0;
    const kycState = { generation: 1, busy: false, status: 'unverified', serviceChecked: true, serviceError: '', images: { idCard: 'image', selfie: 'image' } };
    const state = { loggedInUser: { id: 'old-account' } };
    const fields = new Map();
    const field = id => {
        if (!fields.has(id)) fields.set(id, { checked: true, value: id === 'kyc-full-name' ? 'Old Account' : '1234567890123', textContent: '' });
        return fields.get(id);
    };
    const context = vm.createContext({
        kycState, state, auth: { currentUser: { isAnonymous: false } },
        document: { getElementById: field }, renderKycStep() { renders++; },
        kycCall: () => new Promise((_, reject) => { rejectOld = reject; }), kycError: () => 'old account error'
    });
    vm.runInContext(kyc.slice(kyc.indexOf('async function submitKyc()'), kyc.indexOf('async function refreshKycQueue(')), context);
    const oldSubmit = vm.runInContext('submitKyc()', context);
    assert.equal(kycState.busy, true);
    kycState.generation++;
    kycState.busy = true; // A new account has already started its own submission.
    state.loggedInUser = { id: 'new-account' };
    rejectOld(new Error('offline'));
    await oldSubmit;
    assert.equal(field('kyc-error').textContent, '');
    assert.equal(kycState.busy, true);
    assert.equal(renders, 1);
});
