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
