const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function adminResolveDispute('), app.indexOf('// Reset Simulator'));

function setup(firebaseEnabled, admin = true) {
    const ticket = { id: 'dispute-1', roomId: 'room-1', status: 'suspended', amount: 400 };
    const room = { id: 'room-1', status: 'open', escrowStatus: 'suspended', escrowAmount: 400, messages: [] };
    const notices = [];
    let writes = 0;
    const context = vm.createContext({
        isFirebaseEnabled: firebaseEnabled,
        state: { disputes: [ticket], rooms: [room] },
        hasAdminUiAccess: () => admin,
        db: { collection() { writes++; throw Error('Unexpected Firestore write'); } },
        showToast: (...args) => notices.push(args), confirm: () => true, getFormattedTime: () => 'now', updateViews() {}, Date
    });
    vm.runInContext(code, context);
    return { context, ticket, room, notices, writes: () => writes };
}

for (const verdict of ['refund', 'release']) {
    test(`local non-admin cannot record simulated ${verdict} decision`, () => {
        const env = setup(false, false);
        vm.runInContext(`adminResolveDispute('dispute-1', '${verdict}')`, env.context);
        assert.equal(env.ticket.status, 'suspended');
        assert.equal(env.room.escrowStatus, 'suspended');
        assert.equal(env.room.messages.length, 0);
        assert.match(env.notices[0][0], /เฉพาะผู้ดูแลระบบ/);
    });
    test(`Firebase admin ${verdict} cannot claim payout or resolve dispute`, () => {
        const env = setup(true);
        vm.runInContext(`adminResolveDispute('dispute-1', '${verdict}')`, env.context);
        assert.equal(env.ticket.status, 'suspended');
        assert.equal(env.room.escrowStatus, 'suspended');
        assert.equal(env.room.messages.length, 0);
        assert.equal(env.writes(), 0);
        assert.match(env.notices[0][0], /ยังตัดสินการโอนเงินจริงไม่ได้/);
    });
    test(`local ${verdict} outcome is explicitly simulated`, () => {
        const env = setup(false);
        vm.runInContext(`adminResolveDispute('dispute-1', '${verdict}')`, env.context);
        assert.match(env.ticket.status, /^resolved_/);
        assert.match(env.room.escrowMoneyState, /จำลอง/);
        assert.match(env.room.messages[0].text, /ไม่มีการโอนเงินจริง/);
        assert.equal(env.writes(), 0);
    });
}

for (const verdict of ['unknown', '', null]) {
    test(`local admin rejects invalid simulated verdict ${String(verdict)}`, () => {
        const env = setup(false);
        env.context.adminResolveDispute('dispute-1', verdict);
        assert.equal(env.ticket.status, 'suspended');
        assert.equal(env.room.status, 'open');
        assert.equal(env.room.escrowStatus, 'suspended');
        assert.equal(env.room.messages.length, 0);
        assert.equal(env.writes(), 0);
        assert.match(env.notices[0][0], /ผลตัดสินข้อพิพาทไม่ถูกต้อง/);
    });
}
