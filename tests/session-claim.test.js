const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function claimActiveSession('), app.indexOf('function enterMainApp('));
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup() {
    const user = { id: 'buyer' };
    const calls = { updates: [], listeners: [], logout: 0, reset: 0, forced: 0, toasts: [], removed: [] };
    const state = { loggedInUser: user, mySessionId: null };
    const context = vm.createContext({
        state, activeUnsubscribers: { session: null },
        generateSessionId: () => 'session-1',
        db: { collection: () => ({ doc: () => ({
            update: value => { calls.updates.push(value); return new Promise((resolve, reject) => { calls.resolve = resolve; calls.reject = reject; }); },
            onSnapshot: (success, error) => { calls.listeners.push({ success, error }); return () => {}; }
        }) }) },
        auth: { signOut: () => { calls.logout++; } },
        localStorage: { removeItem: key => calls.removed.push(key) },
        resetSessionState: () => { calls.reset++; state.loggedInUser = null; state.mySessionId = null; },
        forceLogoutOtherSession: () => { calls.forced++; },
        showToast: (...args) => calls.toasts.push(args)
    });
    vm.runInContext(code, context);
    return { context, calls, state, user };
}

test('session listener starts only after the claim is saved', async () => {
    const env = setup();
    env.context.claimActiveSession(env.user);
    assert.equal(env.calls.listeners.length, 0);
    assert.equal(env.calls.updates[0].activeSessionId, 'session-1');
    env.calls.resolve();
    await flush();
    assert.equal(env.calls.listeners.length, 1);
    env.calls.listeners[0].success({ data: () => ({ activeSessionId: 'other-device' }) });
    assert.equal(env.calls.forced, 1);
});

test('failed claim signs out instead of watching an unclaimed session', async () => {
    const env = setup();
    env.context.claimActiveSession(env.user);
    env.calls.reject(new Error('offline'));
    await flush();
    assert.equal(env.calls.listeners.length, 0);
    assert.equal(env.calls.logout, 1);
    assert.equal(env.calls.reset, 1);
    assert.equal(env.calls.toasts[0][1], 'error');
});

test('old claim and listener cannot affect a new account', async () => {
    const env = setup();
    env.context.claimActiveSession(env.user);
    env.state.loggedInUser = { id: 'seller' };
    env.calls.reject(new Error('late failure'));
    await flush();
    assert.equal(env.calls.reset, 0);
    assert.equal(env.calls.logout, 0);
    assert.equal(env.calls.listeners.length, 0);

    const next = setup();
    next.context.claimActiveSession(next.user);
    next.calls.resolve();
    await flush();
    next.state.loggedInUser = { id: 'seller' };
    next.calls.listeners[0].success({ data: () => ({ activeSessionId: 'other-device' }) });
    next.calls.listeners[0].error(new Error('late listener error'));
    assert.equal(next.calls.forced, 0);
    assert.equal(next.calls.reset, 0);
});

test('listener error signs out when the session is still current', async () => {
    const env = setup();
    env.context.claimActiveSession(env.user);
    env.calls.resolve();
    await flush();
    env.calls.listeners[0].error(new Error('permission denied'));
    assert.equal(env.calls.reset, 1);
    assert.equal(env.calls.logout, 1);
});

test('claim result only permits a success notice after Firebase has saved it', async () => {
    const env = setup();
    const claim = env.context.claimActiveSession(env.user);
    let successNotices = 0;
    claim.then(saved => { if (saved) successNotices++; });
    assert.equal(successNotices, 0);
    env.calls.resolve();
    await claim;
    assert.equal(successNotices, 1);
});

test('failed or stale claim cannot produce a success notice', async () => {
    const failed = setup();
    const rejected = failed.context.claimActiveSession(failed.user);
    failed.calls.reject(new Error('offline'));
    assert.equal(await rejected, false);

    const stale = setup();
    const delayed = stale.context.claimActiveSession(stale.user);
    stale.state.loggedInUser = { id: 'seller' };
    stale.calls.resolve();
    assert.equal(await delayed, false);
});
