const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const helpers = app.slice(app.indexOf('function escapeHtml('), app.indexOf('function safeChatImageSource('));
const sidebar = app.slice(app.indexOf('function renderDealsSidebar('), app.indexOf('function openDealMenu('));
const startHeader = app.indexOf('const isBuyer = activeRoom.buyerId', app.indexOf('function renderDealChatWindow('));
const header = app.slice(startHeader, app.indexOf('let escrowBadgeHtml =', startHeader));

for (const role of ['buyer', 'seller']) {
    test(`${role}: deal title, alias and IDs cannot inject HTML into chat or sidebar`, () => {
        const hostile = '<img src=x onerror=alert(1)>';
        const roomId = `room-1" onclick="alert(1)`;
        const room = {
            id: roomId, buyerId: role === 'buyer' ? 'buyer' : hostile,
            sellerId: role === 'seller' ? 'seller' : hostile,
            buyerName: hostile, sellerName: hostile
        };
        const state = {
            loggedInUser: { id: role }, rooms: [room], activeRoomId: roomId,
            pinnedRooms: [], archivedRooms: [], deletedRooms: [], showArchived: false
        };
        const list = { innerHTML: '' };
        const title = { innerHTML: '' };
        const subtitle = { innerHTML: '' };
        const context = vm.createContext({
            state, activeRoom: room, chatTitle: title, chatSubtitle: subtitle,
            getPartnerNickname: () => hostile, currentAppLang: 'th',
            isFirebaseEnabled: false, roomsLoadState: 'ready',
            document: {
                getElementById: id => id === 'user-chat-list' ? list : null,
                querySelectorAll: () => []
            }
        });
        vm.runInContext(helpers + sidebar + header + 'renderDealsSidebar()', context);
        for (const html of [title.innerHTML, subtitle.innerHTML, list.innerHTML]) {
            assert.doesNotMatch(html, /<img src=x|onclick="alert\(1\)/);
        }
        assert.match(title.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
        assert.match(list.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
        assert.match(subtitle.innerHTML, /data-id="room-1&quot; onclick=&quot;alert\(1\)"/);
        const handler = list.innerHTML.match(/onclick="(selectRoom\([^\n]*?\))"/)[1]
            .replaceAll('&quot;', '"').replaceAll('&amp;', '&');
        let selected;
        vm.runInNewContext(handler, { selectRoom: id => { selected = id; }, alert() { throw Error('Injected handler ran'); } });
        assert.equal(selected, roomId);
    });
}
