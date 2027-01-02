const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function loadRoomPreferences('), app.indexOf('function enterMainApp('));

function setup(role, values = {}, blocked = false) {
    const state = {
        archivedRooms: ['previous-account'], pinnedRooms: ['previous-account'],
        closedRooms: ['previous-account'], deletedRooms: ['previous-account']
    };
    const requested = [];
    const context = vm.createContext({ state, localStorage: { getItem(key) {
        requested.push(key);
        if (blocked) throw new Error('storage blocked');
        return values[key] ?? null;
    } } });
    vm.runInContext(code, context);
    return { context, state, requested, role };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: malformed preference does not block other deal lists`, () => {
        const env = setup(role, {
            [`flixo_archived_rooms_${role}`]: '{bad-json',
            [`flixo_pinned_rooms_${role}`]: '["deal-1"]',
            [`flixo_closed_rooms_${role}`]: '{"id":"deal-2"}',
            [`flixo_deleted_rooms_${role}`]: '["deal-3"]'
        });
        assert.equal(env.context.loadRoomPreferences(role), true);
        assert.deepEqual(Array.from(env.state.archivedRooms), []);
        assert.deepEqual(Array.from(env.state.pinnedRooms), ['deal-1']);
        assert.deepEqual(Array.from(env.state.closedRooms), []);
        assert.deepEqual(Array.from(env.state.deletedRooms), ['deal-3']);
        assert.equal(env.requested.length, 4);
    });

    test(`${role}: blocked storage clears prior account preferences`, () => {
        const env = setup(role, {}, true);
        assert.equal(env.context.loadRoomPreferences(role), true);
        for (const field of ['archivedRooms', 'pinnedRooms', 'closedRooms', 'deletedRooms']) {
            assert.deepEqual(Array.from(env.state[field]), []);
        }
    });
}
