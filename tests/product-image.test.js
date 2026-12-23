const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('let productImageRequest = 0;'), app.indexOf('function updateWordCount()'));

function setup(role = 'seller') {
    const state = { activeRoomId: 'room-a', loggedInUser: { id: role } };
    const elements = new Map();
    const el = id => { if (!elements.has(id)) elements.set(id, { value: '', textContent: '', src: '', style: { display: 'none' } }); return elements.get(id); };
    const callbacks = [];
    const errors = [];
    const context = vm.createContext({
        state, window: { propImageBase64: null }, document: { getElementById: el },
        validateImageFile: f => f.type === 'image/png',
        resizeBase64ImageFromFile: (file, done, failed) => { callbacks.push(done); errors.push(failed); },
        updateProposalUI() {}, showToast() {}
    });
    vm.runInContext(code, context);
    const select = (name, type = 'image/png') => vm.runInContext(`handleProductImageUpload({ target: { files: [{ name: ${JSON.stringify(name)}, type: ${JSON.stringify(type)} }] } })`, context);
    return { context, state, callbacks, errors, el, select };
}

test('cancelled image callback cannot restore a removed product photo', () => {
    const env = setup();
    env.select('old.png');
    vm.runInContext('removeProductImage()', env.context);
    env.callbacks[0]('old-image');
    assert.equal(env.context.window.propImageBase64, null);
});

test('image from another room cannot attach to current offer', () => {
    const env = setup();
    env.select('old.png');
    env.state.activeRoomId = 'room-b';
    env.callbacks[0]('old-image');
    assert.equal(env.context.window.propImageBase64, null);
    assert.equal(vm.runInContext('productImagePreparingKey', env.context), null);
    assert.equal(env.el('proposal-upload-status').textContent, '');
});

test('finished resize updates preview and clears waiting text', () => {
    const env = setup();
    env.select('good.png');
    assert.match(env.el('proposal-upload-status').textContent, /กำลังเตรียม/);
    env.callbacks[0]('new-image');
    assert.equal(env.context.window.propImageBase64, 'new-image');
    assert.equal(env.el('proposal-upload-status').textContent, '');
});

test('failed image read releases the waiting state', () => {
    const env = setup();
    env.select('broken.png');
    env.errors[0](new Error('decode'));
    assert.equal(vm.runInContext('productImagePreparingKey', env.context), null);
    assert.match(env.el('proposal-upload-status').textContent, /ไม่สำเร็จ/);
});

test('invalid replacement clears the seller offer photo and shows a retry message', () => {
    const env = setup();
    env.select('old.png');
    env.callbacks[0]('old-image');
    assert.equal(env.context.window.propImageBase64, 'old-image');

    env.select('wrong.pdf', 'application/pdf');
    assert.equal(env.context.window.propImageBase64, null);
    assert.equal(env.el('product-img-preview-wrap').style.display, 'none');
    assert.equal(env.el('upload-placeholder').style.display, 'flex');
    assert.match(env.el('proposal-upload-status').textContent, /ถูกล้างแล้ว/);
    assert.equal(env.callbacks.length, 1);
});

test('invalid replacement rejects an unfinished seller photo callback', () => {
    const env = setup();
    env.select('pending.png');
    env.select('wrong.pdf', 'application/pdf');
    env.callbacks[0]('late-image');
    assert.equal(env.context.window.propImageBase64, null);
    assert.equal(vm.runInContext('productImagePreparingKey', env.context), null);
});
