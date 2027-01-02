const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let chatImageSelectionRequest = 0;'), app.indexOf('function openFullImageModal('));

function setup(role) {
    const callbacks = [];
    const errorCallbacks = [];
    const notices = [];
    const state = { activeRoomId: 'room-a', loggedInUser: { id: role }, rooms: [{ id: 'room-a' }, { id: 'room-b' }] };
    const elements = new Map();
    const el = id => {
        if (!elements.has(id)) elements.set(id, { value: '', innerText: '', src: '', style: { display: 'none' } });
        return elements.get(id);
    };
    const context = vm.createContext({
        state, window: { pendingChatImageBase64: null }, document: { getElementById: el },
        validateImageFile: f => f.type === 'image/png' && f.size <= 5 * 1024 * 1024,
        resizeBase64ImageFromFile: (file, cb, onError) => { callbacks.push(cb); errorCallbacks.push(onError); }, showToast: (...args) => notices.push(args),
        applyChatComposerState() {}, chatMessageSending: false
    });
    vm.runInContext(code, context);
    const choose = name => vm.runInContext(`handleChatImageSelect({ target: { files: [{ name: '${name}', type: 'image/png', size: 100 }] } })`, context);
    return { state, context, callbacks, errorCallbacks, notices, el, choose };
}

for (const role of ['buyer', 'seller']) {
    test(`${role}: image from previous room cannot appear in the new room`, () => {
        const env = setup(role);
        env.choose('old.png');
        env.state.activeRoomId = 'room-b';
        env.callbacks[0]('old-image');
        assert.equal(env.context.window.pendingChatImageBase64, null);
        assert.equal(env.el('chat-img-preview-bar').style.display, 'none');
    });

    test(`${role}: invalid replacement clears the old attachment`, () => {
        const env = setup(role);
        env.choose('old.png');
        env.callbacks[0]('old-image');
        assert.equal(env.context.window.pendingChatImageBase64, 'old-image');
        vm.runInContext("handleChatImageSelect({ target: { files: [{ name: 'invalid.jpg', type: 'image/jpeg', size: 100 }] } })", env.context);
        assert.equal(env.context.window.pendingChatImageBase64, null);
        assert.equal(env.el('chat-img-preview-bar').style.display, 'none');
        assert.equal(env.callbacks.length, 1);
    });

    test(`${role}: invalid replacement cancels a pending old resize`, () => {
        const env = setup(role);
        env.choose('old.png');
        vm.runInContext("handleChatImageSelect({ target: { files: [{ name: 'invalid.jpg', type: 'image/jpeg', size: 100 }] } })", env.context);
        env.callbacks[0]('old-image');
        assert.equal(env.context.window.pendingChatImageBase64, null);
        assert.equal(vm.runInContext('chatImagePreparingKey', env.context), null);
    });
}

test('cancel and newer selection invalidate older resize callbacks', () => {
    const env = setup('buyer');
    env.choose('first.png');
    vm.runInContext('removeChatPendingImage()', env.context);
    env.callbacks[0]('first-image');
    assert.equal(env.context.window.pendingChatImageBase64, null);
    env.choose('second.png');
    env.choose('third.png');
    env.callbacks[1]('second-image');
    assert.equal(env.context.window.pendingChatImageBase64, null);
    env.callbacks[2]('third-image');
    assert.equal(env.context.window.pendingChatImageBase64, 'third-image');
    assert.equal(env.el('chat-img-file-name').innerText, 'third.png');
});

test('image decoding failure reports an error and releases pending state', () => {
    const env = setup('buyer');
    env.choose('broken.png');
    env.errorCallbacks[0](new Error('decode failed'));
    assert.equal(vm.runInContext('chatImagePreparingKey', env.context), null);
    assert.match(env.notices[0][0], /อ่านรูปภาพไม่สำเร็จ/);
});
