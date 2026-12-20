const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('const chatDrafts = new Map();'), app.indexOf('function renderDealChatWindow()'));

function setup(userId) {
    const elements = new Map();
    let productClears = 0;
    const el = id => {
        if (!elements.has(id)) elements.set(id, { value: '', textContent: '', src: '', style: { display: 'none' } });
        return elements.get(id);
    };
    const context = vm.createContext({
        state: { loggedInUser: { id: userId } }, window: { pendingChatImageBase64: null },
        document: { getElementById: el }, Map,
        removeChatPendingImage() { context.window.pendingChatImageBase64 = null; el('chat-img-preview-bar').style.display = 'none'; el('chat-img-file-input').value = ''; },
        removeProductImage() { productClears++; }
    });
    vm.runInContext(code, context);
    const open = id => vm.runInContext(`restoreChatDraftForRoom({ id: '${id}' })`, context);
    return { context, el, open, productClears: () => productClears };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: same-room refresh keeps text and photo; switching restores only its own draft`, () => {
        const env = setup(role);
        env.open('room-a');
        env.el('active-chat-input').value = 'draft A';
        env.context.window.pendingChatImageBase64 = 'image A';
        env.el('chat-img-file-name').textContent = 'photo.jpg';
        env.open('room-a');
        assert.equal(env.el('active-chat-input').value, 'draft A');
        assert.equal(env.context.window.pendingChatImageBase64, 'image A');
        env.open('room-b');
        assert.equal(env.productClears(), 1);
        assert.equal(env.el('active-chat-input').value, '');
        assert.equal(env.context.window.pendingChatImageBase64, null);
        env.el('active-chat-input').value = 'draft B';
        env.open('room-a');
        assert.equal(env.el('active-chat-input').value, 'draft A');
        assert.equal(env.context.window.pendingChatImageBase64, 'image A');
        assert.equal(env.el('chat-img-preview-bar').style.display, 'flex');
        env.open('room-b');
        assert.equal(env.el('active-chat-input').value, 'draft B');
        assert.equal(env.context.window.pendingChatImageBase64, null);
    });
}
