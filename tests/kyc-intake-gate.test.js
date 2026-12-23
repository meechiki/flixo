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

for (const serviceError of ['', 'บริการยังไม่พร้อม']) {
    test(`file and submit handlers refuse KYC intake without a fresh ready check (${serviceError || 'pending'})`, async () => {
        const kycState = { busy: false, status: 'unverified', serviceChecked: Boolean(serviceError), serviceError };
        const error = { textContent: '' };
        const fileInput = { value: 'selected', files: [{ name: 'private-id.jpg' }] };
        let calls = 0;
        const context = vm.createContext({
            kycState, document: { getElementById: () => error },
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
