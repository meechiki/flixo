const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function resetSessionState('), app.indexOf('function logout('));

for (const role of ['buyer', 'seller']) {
    test(`${role}: sign-out clears archive and admin filters before another login`, () => {
        const state = {
            loggedInUser: { id: role }, sessionAuthUid: 'uid', loginStep: 'app',
            archivedRooms: ['old-deal'], showArchived: true,
            archivedDisputes: ['old-ticket'], showArchivedDisputes: true,
            notifTimestamps: { 'old-deal': [1] }
        };
        const elements = new Map();
        const context = vm.createContext({
            state, sessionInitUid: 'uid', adminOnlineCountInterval: null, searchedDealOpenError: 'old error',
            stopKycSession() {}, unsubscribeAllListeners() {}, stopPresenceHeartbeat() {},
            clearPendingSearchedDeal() {}, closeSmsNotification() {},
            document: { getElementById(id) {
                if (!elements.has(id)) elements.set(id, { value: '', style: {}, classList: { add() {}, remove() {} } });
                return elements.get(id);
            } }
        });
        vm.runInContext(code, context);
        context.resetSessionState();
        assert.equal(state.loggedInUser, null);
        assert.equal(state.showArchived, false);
        assert.equal(state.showArchivedDisputes, false);
        assert.deepEqual(Array.from(state.archivedRooms), []);
        assert.deepEqual(Array.from(state.archivedDisputes), []);
        assert.deepEqual(Object.keys(state.notifTimestamps), []);
        assert.equal(elements.get('login-container').style.display, 'flex');
    });
}
