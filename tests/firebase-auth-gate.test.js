const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const initCode = app.slice(app.indexOf('let sessionInitUid = null;'), app.indexOf('function fallbackLocalLogin('));
const otpCode = app.slice(app.indexOf('function requestOtp('), app.indexOf('function backToPhoneLogin('));
const adminCode = app.slice(app.indexOf('function hasAdminUiAccess('), app.indexOf('function initRealtimeListeners('));

function authSetup(currentUser) {
    const notices = [];
    let reads = 0;
    let localLogins = 0;
    const login = { style: {} };
    const context = vm.createContext({
        isFirebaseEnabled: true, auth: { currentUser }, db: { collection() { reads++; throw Error('offline'); } },
        document: { getElementById: () => login },
        showToast: (...args) => notices.push(args), fallbackLocalLogin: () => localLogins++,
        console: { warn() {} }, Promise
    });
    vm.runInContext(initCode, context);
    return { context, notices, reads: () => reads, localLogins: () => localLogins };
}

test('saved identifier without Firebase identity cannot open an account', () => {
    const env = authSetup(null);
    vm.runInContext("handleUserSessionInit('0830158022')", env.context);
    assert.equal(env.reads(), 0);
    assert.equal(env.localLogins(), 0);
    assert.match(env.notices[0][0], /Firebase Authentication/);
});

test('identifier must match the signed-in Firebase account', () => {
    const env = authSetup({ uid: 'uid-one', email: 'one@example.com', isAnonymous: false });
    vm.runInContext("handleUserSessionInit('other@example.com')", env.context);
    assert.equal(env.reads(), 0);
});

test('Firestore failure cannot fall back to a local profile', async () => {
    const env = authSetup({ uid: 'uid-phone', phoneNumber: '+66831158022', isAnonymous: false });
    vm.runInContext("handleUserSessionInit('0831158022')", env.context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(env.reads(), 1);
    assert.equal(env.localLogins(), 0);
    assert.match(env.notices.at(-1)[0], /Firestore/);
});

test('admin phone goes through Firebase OTP and SMS failure does not create demo code', async () => {
    const state = {};
    const notices = [];
    let smsCalls = 0;
    const els = new Map();
    const el = id => { if (!els.has(id)) els.set(id, { value: '0830158022', innerHTML: '', disabled: false }); return els.get(id); };
    const context = vm.createContext({
        state, isFirebaseEnabled: true, auth: { signInWithPhoneNumber: async () => { smsCalls++; throw Error('SMS offline'); } },
        document: { getElementById: el }, checkPdpaConsentState: () => true, setupRecaptcha() {},
        recaptchaVerifier: {}, confirmationResult: null, showToast: (...args) => notices.push(args),
        console: { warn() {} }, alert() {}, Promise
    });
    vm.runInContext(otpCode, context);
    vm.runInContext('requestOtp()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(smsCalls, 1);
    assert.equal(state.otpCode, undefined);
    assert.match(notices.at(-1)[0], /ส่ง OTP ไม่สำเร็จ/);
    assert.equal(el('btn-request-otp').disabled, false);
});

test('admin phone alone does not reveal Firebase admin UI', () => {
    const context = vm.createContext({
        state: { loggedInUser: { id: '000-001', phone: '0830158022' } },
        isFirebaseEnabled: true, kycState: { isAdmin: false }
    });
    vm.runInContext(adminCode, context);
    assert.equal(vm.runInContext('hasAdminUiAccess()', context), false);
    context.kycState.isAdmin = true;
    assert.equal(vm.runInContext('hasAdminUiAccess()', context), true);
    context.isFirebaseEnabled = false;
    context.kycState.isAdmin = false;
    assert.equal(vm.runInContext('hasAdminUiAccess()', context), true);
});

test('two Firebase login callbacks create only one profile and enter once', async () => {
    let reads = 0;
    let writes = 0;
    const entries = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const currentUser = { uid: 'same-uid', email: 'buyer@example.com', isAnonymous: false };
    const context = vm.createContext({
        isFirebaseEnabled: true, auth: { currentUser },
        db: { collection() { return {
            where() { return { async get() { reads++; await gate; return { empty: true }; } }; },
            doc() { return { async set() { writes++; } }; }
        }; } },
        document: { getElementById: () => ({ style: {} }) },
        enterMainApp: (...args) => entries.push(args), showToast() {}, console: { warn() {} }, Promise, Math
    });
    vm.runInContext(initCode, context);
    const first = vm.runInContext("handleUserSessionInit('buyer@example.com')", context);
    const second = vm.runInContext("handleUserSessionInit('buyer@example.com')", context);
    release();
    await Promise.all([first, second]);
    assert.equal(reads, 1);
    assert.equal(writes, 1);
    assert.equal(entries.length, 1);
    assert.equal(entries[0][1], 'same-uid');
});

test('profile write failure does not enter app and allows a retry', async () => {
    let writes = 0;
    let entries = 0;
    const notices = [];
    const context = vm.createContext({
        isFirebaseEnabled: true, auth: { currentUser: { uid: 'uid-2', email: 'seller@example.com', isAnonymous: false } },
        db: { collection() { return {
            where() { return { async get() { return { empty: true }; } }; },
            doc() { return { async set() { writes++; throw Error('permission denied'); } }; }
        }; } },
        document: { getElementById: () => ({ style: {} }) },
        enterMainApp: () => entries++, showToast: (...args) => notices.push(args), console: { warn() {} }, Promise, Math
    });
    vm.runInContext(initCode, context);
    await vm.runInContext("handleUserSessionInit('seller@example.com')", context);
    await vm.runInContext("handleUserSessionInit('seller@example.com')", context);
    assert.equal(writes, 2);
    assert.equal(entries, 0);
    assert.match(notices.at(-1)[0], /Firestore/);
});
