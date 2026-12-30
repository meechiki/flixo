const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function setupRecaptcha()'), app.indexOf('function verifyOtp()'));

test('failed SMS request clears reCAPTCHA before a retry', async () => {
    const verifiers = [];
    const requests = [];
    const fields = { 'login-phone': { value: '0812345678' }, 'btn-request-otp': { disabled: false, innerHTML: '' } };
    const context = vm.createContext({
        isFirebaseEnabled: true, checkPdpaConsentState: () => true,
        document: { getElementById: id => fields[id] },
        firebase: { auth: { RecaptchaVerifier: class { constructor() { this.cleared = false; verifiers.push(this); } clear() { this.cleared = true; } } } },
        auth: { signInWithPhoneNumber: (_, verifier) => { requests.push(verifier); return Promise.reject(new Error('SMS failed')); } },
        showToast() {}, console: { warn() {} }, alert() {}, recaptchaVerifier: null
    });
    vm.runInContext(code, context);
    vm.runInContext('requestOtp()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(verifiers[0].cleared, true);
    assert.equal(context.recaptchaVerifier, null);
    assert.equal(fields['btn-request-otp'].disabled, false);
    vm.runInContext('requestOtp()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(verifiers.length, 2);
    assert.notEqual(requests[0], requests[1]);
});
