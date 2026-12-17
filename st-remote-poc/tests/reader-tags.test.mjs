import assert from 'node:assert/strict';
import test from 'node:test';
import {parseReaderTags,projectReaderText,unwrapReaderTags} from '../extension/reader-tags.js';
test('project only complete whitelisted blocks before regex, with empty thought scaffolding', () => {
    const source = 'EXTRA<prex>secret<content>decoy</content></prex>\n<content key=">">##正文<think>internal</think><p>safe</p></content>TAIL';
    const projected = projectReaderText(source);
    assert.equal(projected, '<prex></prex>\n<content>##正文<p>safe</p></content>');
    assert.equal(projected.replace(/^<prex>[\s\S]*?<\/prex>\s*<content>([\s\S]*)<\/content>$/, '<div>$1</div>'),'<div>##正文<p>safe</p></div>');
});
test('custom tags work; absent, incomplete, or examples do not leak', () => {
    const tags = parseReaderTags('<story-body>, SCENE:TEXT, story-body');
    assert.deepEqual(tags, ['story-body','scene:text']);
    assert.equal(parseReaderTags('thinking'),null);
    assert.equal(projectReaderText('raw\n<content>incomplete'),null);
    assert.equal(projectReaderText('~~~\n<content>example</content>\n~~~'),null);
    assert.equal(projectReaderText('<!-- <content>example</content> -->'),null);
    assert.equal(projectReaderText('<script>"<content>example</content>"</script>'),null);
    assert.equal(projectReaderText('<style>.x:before{content:"<content>example</content>"}</style>'),null);
    assert.equal(unwrapReaderTags(projectReaderText('<story-body><style>.x{color:red}</style>body</story-body>',tags),tags),'<style>.x{color:red}</style>body');
});

test('adjacent configured body tags stay separate after regex, not during matching', () => {
    const tags = ['story-body','aside'];
    const raw = '<story-body>第一段</story-body><aside>第二段</aside>';
    const projected = projectReaderText(raw,tags);
    assert.equal(projected,raw);
    assert.equal(unwrapReaderTags(projected,tags),'第一段\n\n第二段');
    assert.equal(unwrapReaderTags('<story-body>前<aside>中</aside>后</story-body>',tags),'前中后');
});
