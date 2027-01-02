const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function handleFirebaseAuthState('), app.indexOf('// Initial Setup'));

function setup(loggedIn) {
    const calls = { init: [], reset: 0, removed: [] };
    const login = { style: { display: 'none' } };
    const state = { loggedInUser: loggedIn ? { id: 'old-user' } : null, loginStep: loggedIn ? 'app' : 'phone' };
    const context = vm.createContext({
        state, sessionInitUid: 'pending-uid', localStorage: { removeItem: key => calls.removed.push(key) },
        document: { getElementById: () => login },
        handleUserSessionInit: (...args) => calls.init.push(args),
        resetSessionState: () => { calls.reset++; state.loggedInUser = null; state.loginStep = 'phone'; }
    });
    vm.runInContext(code, context);
    return { context, calls, login, state };
}

test('signed-out event clears an active deal session', () => {
    const env = setup(true);
    vm.runInContext('handleFirebaseAuthState(null)', env.context);
    assert.equal(env.calls.reset, 1);
    assert.equal(env.state.loggedInUser, null);
    assert.deepEqual(env.calls.removed, ['flixo_saved_session']);
});

test('initial signed-out event shows login without resetting an empty session', () => {
    const env = setup(false);
    vm.runInContext('handleFirebaseAuthState(null)', env.context);
    assert.equal(env.calls.reset, 0);
    assert.equal(env.login.style.display, 'flex');
    assert.equal(env.context.sessionInitUid, null);
});

test('verified phone identity uses local phone format for profile lookup', () => {
    const env = setup(false);
    vm.runInContext("handleFirebaseAuthState({ uid: 'u', phoneNumber: '+66812345678', isAnonymous: false })", env.context);
    assert.equal(env.calls.init[0][0], '0812345678');
    assert.equal(env.calls.reset, 0);
});

test('anonymous session cannot keep an old deal visible', () => {
    const env = setup(true);
    vm.runInContext("handleFirebaseAuthState({ uid: 'anon', isAnonymous: true })", env.context);
    assert.equal(env.calls.reset, 1);
    assert.equal(env.calls.init.length, 0);
});
