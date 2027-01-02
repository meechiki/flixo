const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let adminDisputeListenerRequest = 0;'), app.indexOf('function unsubscribeAllListeners('));

function setup() {
    const state = { disputes: [{ id: 'old', evidenceImg: 'private' }], activeDisputeId: 'old', adminDisputeMessages: [{ text: 'private chat' }] };
    const activeUnsubscribers = { disputes: null };
    const listeners = [];
    let reads = 0;
    let renders = 0;
    const context = vm.createContext({
        state, activeUnsubscribers,
        db: { collection(name) {
            reads++;
            assert.equal(name, 'disputes');
            return { onSnapshot(success, error) {
                const listener = { success, error, closed: false };
                listeners.push(listener);
                return () => { listener.closed = true; };
            } };
        } },
        hasAdminUiAccess: () => true, renderAdminPanel() { renders++; }, console: { error() {} }
    });
    vm.runInContext(code, context);
    return { context, state, listeners, reads: () => reads, renders: () => renders };
}

test('ordinary member does not subscribe to any dispute evidence', () => {
    const env = setup();
    vm.runInContext('listenToAdminDisputes(false)', env.context);
    assert.equal(env.reads(), 0);
    assert.equal(env.state.disputes.length, 0);
    assert.equal(env.state.activeDisputeId, null);
    assert.equal(env.state.adminDisputeMessages.length, 0);
});

test('admin receives queue and losing admin access closes listener and clears evidence', () => {
    const env = setup();
    vm.runInContext('listenToAdminDisputes(true)', env.context);
    assert.equal(env.reads(), 1);
    env.listeners[0].success({ forEach(fn) { fn({ id: 'ticket', data: () => ({ evidenceImg: 'private' }) }); } });
    assert.equal(env.state.disputes[0].id, 'ticket');
    env.state.activeDisputeId = 'ticket';
    env.state.adminDisputeMessages = [{ text: 'private chat' }];
    vm.runInContext('listenToAdminDisputes(false)', env.context);
    assert.equal(env.listeners[0].closed, true);
    assert.equal(env.state.disputes.length, 0);
    assert.equal(env.state.activeDisputeId, null);
    assert.equal(env.state.adminDisputeMessages.length, 0);
    assert.equal(env.reads(), 1);
    env.listeners[0].success({ forEach(fn) { fn({ id: 'late', data: () => ({ evidenceImg: 'private' }) }); } });
    assert.equal(env.state.disputes.length, 0);
});

test('admin listener error clears previously loaded private data', () => {
    const env = setup();
    vm.runInContext('listenToAdminDisputes(true)', env.context);
    env.state.activeDisputeId = 'old';
    env.state.adminDisputeMessages = [{ text: 'private chat' }];
    env.listeners[0].error(new Error('permission denied'));
    assert.equal(env.state.disputes.length, 0);
    assert.equal(env.state.activeDisputeId, null);
    assert.equal(env.state.adminDisputeMessages.length, 0);
    assert.equal(env.renders(), 2);
    assert.equal(env.state.adminDisputesLoadState, 'error');
});

test('admin queue distinguishes loading, empty success, and failure', () => {
    const env = setup();
    vm.runInContext('listenToAdminDisputes(true)', env.context);
    assert.equal(env.state.adminDisputesLoadState, 'loading');
    env.listeners[0].success({ forEach() {} });
    assert.equal(env.state.adminDisputesLoadState, 'ready');
    env.listeners[0].error(new Error('offline'));
    assert.equal(env.state.adminDisputesLoadState, 'error');
    assert.match(app, /โหลดตั๋วข้อพิพาทไม่สำเร็จ/);
    assert.match(app, /กำลังโหลดตั๋วข้อพิพาท/);
});

test('removed selected ticket clears its cached chat and selection', () => {
    const env = setup();
    vm.runInContext('listenToAdminDisputes(true)', env.context);
    env.state.activeDisputeId = 'old';
    env.state.adminDisputeMessages = [{ text: 'private chat' }];
    const before = vm.runInContext('adminDisputeMessageRequest', env.context);
    env.listeners[0].success({ forEach() {} });
    assert.equal(env.state.activeDisputeId, null);
    assert.equal(env.state.adminDisputeMessages.length, 0);
    assert.equal(vm.runInContext('adminDisputeMessageRequest', env.context), before + 1);
});
