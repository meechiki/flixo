const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function getPartnerNickname('), app.indexOf('/* ================= GLOBAL MODAL HELPERS'));

function setup(role, storageFails = false, firebase = false) {
    const state = { loggedInUser: { id: role }, sessionAuthUid: 'uid-current', rooms: [{ id: 'deal-1', buyerId: 'buyer', sellerId: 'seller' }] };
    const fields = { 'rename-partner-room-id': { value: 'deal-1', dataset: {} }, 'rename-partner-input': { value: 'ชื่อใหม่' } };
    const calls = { closes: 0, opens: 0, views: 0, toasts: [], saves: [] };
    const context = vm.createContext({
        state, isFirebaseEnabled: firebase, auth: { currentUser: { uid: 'uid-current', isAnonymous: false } },
        document: { getElementById: id => fields[id] || null, querySelectorAll: () => [] },
        localStorage: {
            getItem: () => '{}',
            setItem(key, value) {
                if (storageFails) throw new Error('storage blocked');
                calls.saves.push([key, value]);
            }
        },
        closeModal: () => { calls.closes++; }, openModal: () => { calls.opens++; },
        setTimeout() {}, updateViews: () => { calls.views++; },
        showToast: (...args) => calls.toasts.push(args), console: { error() {} }
    });
    vm.runInContext(code, context);
    return { context, calls, fields };
}

for (const action of ['openRenamePartnerModal', 'submitPartnerNickname', 'clearPartnerNickname']) {
    test(`${action} refuses stale Firebase session`, () => {
        const env = setup('buyer', false, true);
        env.context.auth.currentUser.uid = 'uid-other';
        env.context[action]('deal-1');
        assert.equal(env.calls.opens, 0);
        assert.equal(env.calls.saves.length, 0);
        assert.equal(env.calls.closes, action === 'openRenamePartnerModal' ? 0 : 1);
        assert.match(env.calls.toasts[0][0], /เซสชันเปลี่ยนแล้ว/);
    });
}

for (const role of ['stranger', 'buyer']) {
    test(`${role}: partner nickname modal opens only for deal participant`, () => {
        const env = setup(role);
        env.context.openRenamePartnerModal('deal-1');
        assert.equal(env.calls.opens, role === 'buyer' ? 1 : 0);
        if (role === 'stranger') assert.match(env.calls.toasts[0][0], /ไม่มีสิทธิ์ตั้งชื่อคู่ค้า/);
    });
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: failed nickname save keeps modal and draft open`, () => {
        const env = setup(role, true);
        env.context.submitPartnerNickname();
        assert.equal(env.calls.closes, 0);
        assert.equal(env.calls.views, 0);
        assert.equal(env.fields['rename-partner-input'].value, 'ชื่อใหม่');
        assert.equal(env.calls.toasts[0][1], 'error');
    });

    test(`${role}: successful nickname save closes modal`, () => {
        const env = setup(role);
        env.context.submitPartnerNickname();
        assert.equal(env.calls.saves.length, 1);
        assert.equal(env.calls.closes, 1);
        assert.equal(env.calls.views, 1);
        assert.equal(env.calls.toasts[0][1], 'success');
    });

    test(`${role}: failed reset keeps the nickname modal open`, () => {
        const env = setup(role, true);
        env.context.clearPartnerNickname();
        assert.equal(env.calls.closes, 0);
        assert.equal(env.calls.toasts[0][1], 'error');
    });
}

for (const action of ['submitPartnerNickname', 'clearPartnerNickname']) {
    for (const change of ['account', 'room']) {
        test(`${action} closes stale modal after ${change} change`, () => {
            const env = setup('buyer');
            if (change === 'account') env.context.state.loggedInUser = { id: 'stranger' };
            else env.context.state.rooms = [];
            env.context[action]();
            assert.equal(env.calls.saves.length, 0);
            assert.equal(env.calls.closes, 1);
            assert.match(env.calls.toasts[0][0], /ดีลหรือสิทธิ์บัญชีเปลี่ยนแล้ว/);
        });
    }
}

for (const action of ['submitPartnerNickname', 'clearPartnerNickname']) {
    test(`${action} cannot reuse buyer modal after switching to seller on the same deal`, () => {
        const env = setup('buyer');
        env.context.openRenamePartnerModal('deal-1');
        env.context.state.loggedInUser = { id: 'seller' };
        env.context[action]();
        assert.equal(env.calls.saves.length, 0);
        assert.equal(env.calls.closes, 1);
        assert.match(env.calls.toasts.at(-1)[0], /สิทธิ์บัญชีเปลี่ยนแล้ว/);
    });
}
