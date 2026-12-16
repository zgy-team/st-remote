import test from 'node:test';
import assert from 'node:assert/strict';
import { passiveDocumentBody, projectDocuments } from '../extension/document-display.js';

const page = '<!doctype html><html><head><style>.x{color:red}</style></head><body><p>状态正文</p><script>const hidden = "源码";</script></body></html>';
test('full HTML fence becomes a single reader block without swallowing adjacent story or ordinary code', () => {
    const parts = [];
    const text = '前置正文\n\n```html\n' + page + '\n```\n\n**后续正文**\n\n```js\nconst x = 1;\n```';
    const result = projectDocuments(text, source => { parts.push(passiveDocumentBody(source)); return 'CARD'; });
    assert.deepEqual(parts, ['<p>状态正文</p>']);
    assert.match(result, /前置正文[\s\S]*CARD[\s\S]*后续正文[\s\S]*const x = 1;/);
    assert.doesNotMatch(result, /<\/html>|隐藏源码|const hidden/);
});
test('raw and encoded full pages are detected, even when fenced page is not closed', () => {
    for (const text of [page, '```HTML\n' + page.replaceAll('<','&lt;').replaceAll('>','&gt;')]) {
        const result = projectDocuments(text, body => passiveDocumentBody(body));
        assert.equal(result.trim(), '<p>状态正文</p>');
    }
});
test('ordinary details and ordinary HTML examples are not mistaken for a whole interactive page', () => {
    const text = '<details><summary>展开</summary>内容</details>\n\n```html\n<div>正常举例</div>\n```';
    assert.equal(projectDocuments(text, () => assert.fail('Unexpected projection')), text);
});
test('incomplete document drops its source instead of printing the script tail', () => {
    const text = '开场\n~~~html\n<html><body>未结束<script>不要显示这一段';
    assert.equal(projectDocuments(text, body => passiveDocumentBody(body)).trim(), '开场');
});
