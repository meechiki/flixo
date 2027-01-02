const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function openBankAccountModal()'), app.indexOf('// Spec 1.3.1.9: seller must attach'));
const escape = app.slice(app.indexOf('function escapeHtml('), app.indexOf('function safeChatImageSource('));

function setup(firebaseEnabled) {
    const user = { id: 'buyer' };
    const fields = new Map();
    const values = { 'bank-name-select': 'กสิกรไทย', 'bank-account-number': '123-456-7890', 'bank-account-name': 'นายทดสอบ' };
    const el = id => { if (!fields.has(id)) fields.set(id, { value: values[id] || '', innerHTML: '', style: { display: 'block' } }); return fields.get(id); };
    const notices = [];
    let writes = 0;
    let opened = 0;
    const context = vm.createContext({
        isFirebaseEnabled: firebaseEnabled, state: { loggedInUser: user },
        document: { getElementById: el }, showToast: (...args) => notices.push(args),
        openModal() { opened++; }, closeModal() {},
        db: { collection() { writes++; throw Error('unexpected Firestore write'); } }
    });
    vm.runInContext(escape + code, context);
    return { context, user, el, notices, writes: () => writes, opened: () => opened };
}

test('Firebase mode neither opens bank form nor stores account details', () => {
    const env = setup(true);
    vm.runInContext('openBankAccountModal(); submitBankAccount(); updateBankInfoDisplay()', env.context);
    assert.equal(env.opened(), 0);
    assert.equal(env.writes(), 0);
    assert.equal(env.user.bankInfo, undefined);
    assert.equal(env.el('dashboard-bank-info').style.display, 'none');
    assert.match(env.notices[0][0], /ยังไม่รับ/);
});

test('local demo masks bank number and escapes stored profile text', () => {
    const env = setup(false);
    vm.runInContext('openBankAccountModal(); submitBankAccount()', env.context);
    assert.equal(env.opened(), 1);
    assert.equal(env.writes(), 0);
    assert.equal(env.user.bankInfo.accountNumber, '1234567890');
    env.user.bankInfo.accountName = '<img src=x onerror=alert(1)>';
    vm.runInContext('updateBankInfoDisplay()', env.context);
    const html = env.el('bank-info-display').innerHTML;
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /1234567890/);
    assert.match(html, /7890/);
});

test('invalid demo bank number stays on form', () => {
    const env = setup(false);
    env.el('bank-account-number').value = '123';
    vm.runInContext('submitBankAccount()', env.context);
    assert.equal(env.user.bankInfo, undefined);
    assert.match(env.notices.at(-1)[0], /10–12/);
});
