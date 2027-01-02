const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const code = app.slice(app.indexOf('function resizeBase64ImageFromFile('), app.indexOf('function deleteRoom('));

for (const failure of ['reader constructor', 'file read', 'image constructor']) {
    test(`image helper reports immediate ${failure} failure`, () => {
        const errors = [];
        class Reader {
            constructor() { if (failure === 'reader constructor') throw Error('camera unavailable'); }
            readAsDataURL() {
                if (failure === 'file read') throw Error('file inaccessible');
                this.onload({ target: { result: 'data:image/png;base64,AAAA' } });
            }
        }
        const context = vm.createContext({
            FileReader: Reader,
            Image: class { constructor() { if (failure === 'image constructor') throw Error('decoder unavailable'); } }
        });
        vm.runInContext(code, context);
        assert.doesNotThrow(() => context.resizeBase64ImageFromFile({}, () => assert.fail('no image expected'), err => errors.push(err.message)));
        assert.equal(errors.length, 1);
    });
}

for (const [width, output, expectedSuccess] of [
    [0, 'data:image/jpeg;base64,AAAA', false],
    [100, 'data:,', false],
    [100, 'data:image/jpeg;base64,AAAA', true]
]) {
    test(`image helper ${expectedSuccess ? 'accepts' : 'rejects'} resized output ${width} ${output}`, () => {
        const errors = [];
        const images = [];
        class Reader { readAsDataURL() { this.onload({ target: { result: 'image bytes' } }); } }
        class ImageStub {
            constructor() { this.width = width; this.height = 100; }
            set src(value) { this.onload(); }
        }
        const context = vm.createContext({
            FileReader: Reader, Image: ImageStub,
            document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => output }) }
        });
        vm.runInContext(code, context);
        context.resizeBase64ImageFromFile({}, value => images.push(value), err => errors.push(err.message));
        assert.equal(images.length, expectedSuccess ? 1 : 0);
        assert.equal(errors.length, expectedSuccess ? 0 : 1);
    });
}
