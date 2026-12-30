const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function setupRecaptcha()'), app.indexOf('function verifyOtp()'));
const verifyCode = app.slice(app.indexOf('function verifyOtp()'), app.indexOf('function goBackToPhone()'));
const backCode = app.slice(app.indexOf('function goBackToPhone()'), app.indexOf('function claimActiveSession('));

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

test('SMS result for an edited phone cannot open the OTP step', async () => {
    let finish;
    const notices = [];
    const verifiers = [];
    const fields = {
        'login-phone': { value: '0812345678' },
        'btn-request-otp': { disabled: false, innerHTML: '' },
        'login-step-phone': { classList: { remove() { throw Error('old SMS must not advance'); } } },
        'login-step-otp': { classList: { add() { throw Error('old SMS must not advance'); } } }
    };
    const context = vm.createContext({
        isFirebaseEnabled: true, checkPdpaConsentState: () => true,
        document: { getElementById: id => fields[id] },
        firebase: { auth: { RecaptchaVerifier: class { constructor() { verifiers.push(this); } clear() { this.cleared = true; } } } },
        auth: { signInWithPhoneNumber: () => new Promise(resolve => { finish = resolve; }) },
        showToast: message => notices.push(message), console: { warn() {} }, alert() {}, recaptchaVerifier: null
    });
    vm.runInContext(code, context);
    vm.runInContext('requestOtp()', context);
    fields['login-phone'].value = '0899999999';
    finish({ confirm() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(verifiers[0].cleared, true);
    assert.equal(fields['btn-request-otp'].disabled, false);
    assert.match(notices[0], /เบอร์โทรเปลี่ยน/);
});

test('expiry callback from an old reCAPTCHA cannot clear a newer verifier', () => {
    const verifiers = [];
    const context = vm.createContext({
        auth: {}, recaptchaVerifier: null, console: { log() {} },
        firebase: { auth: { RecaptchaVerifier: class { constructor(_, options) { this.options = options; verifiers.push(this); } clear() { this.cleared = true; } } } }
    });
    vm.runInContext(code, context);
    vm.runInContext('setupRecaptcha()', context);
    context.recaptchaVerifier = null;
    vm.runInContext('setupRecaptcha()', context);
    verifiers[0].options['expired-callback']();
    assert.equal(context.recaptchaVerifier, verifiers[1]);
    assert.equal(verifiers[1].cleared, undefined);
});

test('reCAPTCHA setup failure keeps the OTP button usable and reports retry', () => {
    const notices = [];
    const fields = { 'login-phone': { value: '0812345678' }, 'btn-request-otp': { disabled: false, innerHTML: 'รับรหัส OTP' } };
    const context = vm.createContext({
        isFirebaseEnabled: true, checkPdpaConsentState: () => true,
        document: { getElementById: id => fields[id] },
        firebase: { auth: { RecaptchaVerifier: class { constructor() { throw Error('blocked'); } } } },
        auth: { signInWithPhoneNumber() { throw Error('must not send SMS'); } },
        showToast: message => notices.push(message), console: { warn() {} }, alert() {}, recaptchaVerifier: null
    });
    vm.runInContext(code, context);
    assert.doesNotThrow(() => vm.runInContext('requestOtp()', context));
    assert.equal(fields['btn-request-otp'].disabled, false);
    assert.match(notices[0], /ลองขอ OTP ใหม่/);
});

test('repeated OTP request while SMS is pending sends only once', async () => {
    let reject;
    let sends = 0;
    const fields = { 'login-phone': { value: '0812345678' }, 'btn-request-otp': { disabled: false, innerHTML: '' } };
    const context = vm.createContext({
        isFirebaseEnabled: true, checkPdpaConsentState: () => true,
        document: { getElementById: id => fields[id] },
        firebase: { auth: { RecaptchaVerifier: class { clear() {} } } },
        auth: { signInWithPhoneNumber: () => { sends++; return new Promise((_, rejectRequest) => { reject = rejectRequest; }); } },
        showToast() {}, console: { warn() {} }, alert() {}, recaptchaVerifier: null
    });
    vm.runInContext(code, context);
    vm.runInContext('requestOtp(); requestOtp()', context);
    assert.equal(sends, 1);
    reject(new Error('offline'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fields['btn-request-otp'].disabled, false);
});

test('repeated OTP confirmation while pending calls Firebase once', async () => {
    let reject;
    let confirmations = 0;
    const fields = {
        'otp-single-input': { value: '123456', focus() {} },
        'login-phone': { value: '0812345678' },
        'btn-verify-otp': { disabled: false, innerHTML: '' }
    };
    const context = vm.createContext({
        isFirebaseEnabled: true, auth: {},
        confirmationResult: { confirm() { confirmations++; return new Promise((_, rejectConfirm) => { reject = rejectConfirm; }); } },
        document: { getElementById: id => fields[id] },
        alert() {}, console: { error() {} }
    });
    vm.runInContext(verifyCode, context);
    vm.runInContext('verifyOtp(); verifyOtp()', context);
    assert.equal(confirmations, 1);
    reject(new Error('wrong code'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fields['btn-verify-otp'].disabled, false);
});

test('changing phone waits for pending OTP confirmation', () => {
    const notices = [];
    let cleared = 0;
    const fields = { 'btn-verify-otp': { disabled: true }, 'otp-single-input': { value: '123456' } };
    const context = vm.createContext({
        isFirebaseEnabled: true,
        confirmationResult: { confirm() {} },
        recaptchaVerifier: { clear() { cleared++; } },
        document: { getElementById: id => fields[id] },
        showToast: message => notices.push(message)
    });
    vm.runInContext(backCode, context);
    vm.runInContext('goBackToPhone()', context);
    assert.equal(cleared, 0);
    assert.equal(fields['otp-single-input'].value, '123456');
    assert.match(notices[0], /รอผล/);
});

test('expired OTP returns to phone entry so a new code can be requested', async () => {
    const notices = [];
    const steps = { phone: false, otp: true };
    const fields = {
        'otp-single-input': { value: '123456', focus() {} },
        'login-phone': { value: '0812345678' },
        'btn-verify-otp': { disabled: false, innerHTML: '' },
        'login-step-phone': { classList: { add() { steps.phone = true; } } },
        'login-step-otp': { classList: { remove() { steps.otp = false; } } }
    };
    const context = vm.createContext({
        isFirebaseEnabled: true, auth: {},
        confirmationResult: { confirm: async () => { const error = new Error('expired'); error.code = 'auth/code-expired'; throw error; } },
        recaptchaVerifier: { clear() {} },
        document: { getElementById: id => fields[id] },
        showToast: message => notices.push(message), alert() { throw Error('should show retry path'); }, console: { error() {} }
    });
    vm.runInContext(verifyCode + backCode, context);
    vm.runInContext('verifyOtp()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(steps.phone, true);
    assert.equal(steps.otp, false);
    assert.equal(context.confirmationResult, null);
    assert.match(notices[0], /ขอรหัสใหม่/);
});

test('OTP request rejects a short or nonzero-leading phone before Firebase', () => {
    const warnings = [];
    const fields = { 'login-phone': { value: '812345678' } };
    const context = vm.createContext({
        isFirebaseEnabled: true, auth: { signInWithPhoneNumber() { throw Error('must not send'); } },
        checkPdpaConsentState: () => true,
        document: { getElementById: id => fields[id] },
        alert: message => warnings.push(message)
    });
    vm.runInContext(code, context);
    vm.runInContext('requestOtp()', context);
    fields['login-phone'].value = '1234567890';
    vm.runInContext('requestOtp()', context);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /10 หลัก/);
});
