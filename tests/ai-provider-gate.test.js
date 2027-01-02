const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');

test('buyer and seller chat checks stay local and never send text to an AI provider', async () => {
    const start = app.indexOf('async function checkMessageFilter(');
    const code = app.slice(start, app.indexOf('// Spec 1.3.1.2.3:', start));
    const context = vm.createContext({ fetch() { throw Error('Private chat sent outside FLIXO'); } });
    vm.runInContext(code, context);
    assert.equal(await vm.runInContext("checkMessageFilter('โอนตรง')", context), false);
    assert.equal(await vm.runInContext("checkMessageFilter('ขอดูรูปสินค้า')", context), true);
});

test('dispute returns an honest manual review record without sending evidence away', async () => {
    const code = app.slice(app.indexOf('async function runAiDisputeClassification('), app.indexOf('// Modal helpers; real manual KYC'));
    const context = vm.createContext({ fetch() { throw Error('Dispute evidence sent outside FLIXO'); } });
    vm.runInContext(code, context);
    const result = await vm.runInContext("runAiDisputeClassification([{ text: 'private chat' }], 'private contact', 500, 'other')", context);
    assert.equal(result.verdict, 'MANUAL_REVIEW');
    assert.equal(result.priority, 'UNREVIEWED');
    assert.match(result.summary, /รอผู้ดูแล/);
    assert.doesNotMatch(result.confidence, /%/);
});

test('public site does not load a browser API key or claim external AI processing', () => {
    assert.doesNotMatch(app, /api\.opentyphoon\.ai|FLIXO_TYPHOON_API_KEY/);
    assert.doesNotMatch(html, /<script src="config\.js"/);
    assert.match(html, /ไม่ส่งบทสนทนาหรือคำร้องไปยังบริการ AI ภายนอก/);
});
