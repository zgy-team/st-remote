import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Run against an isolated SillyTavern 1.19.0 instance:
// ST_REAL_URL=http://127.0.0.1:18978 ST_REAL_DATA=<temp data root>
// ST_CARD_PNG=<SillyTavern/default/content/default_Seraphina.png>
const url = process.env.ST_REAL_URL || 'http://127.0.0.1:18978';
const dataRoot = process.env.ST_REAL_DATA || path.join(process.env.TEMP || '', 'st-remote-real-st');
const cardPng = process.env.ST_CARD_PNG || 'T:/Github/SillyTavern/APP/SillyTavern/default/content/default_Seraphina.png';
if (!fs.existsSync(path.join(dataRoot, 'default-user'))) throw new Error('ST_REAL_DATA must point to the initialized isolated data root');
const here = path.dirname(fileURLToPath(import.meta.url));
const extensionRoot = path.resolve(process.env.ST_REMOTE_EXT_ROOT || path.join(here, '../extension'));
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'T:/Github/SillyTavern/Plugins/ui-kit/node_modules/playwright-core');
const chromePath = process.env.CHROMIUM_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const user = path.join(dataRoot, 'default-user');
const characterName = '角色.png';
const chatName = '测试';
fs.mkdirSync(path.join(user, 'characters'), { recursive: true });
fs.mkdirSync(path.join(user, 'chats', '角色'), { recursive: true });
fs.mkdirSync(path.join(user, 'user', 'images'), { recursive: true });
fs.copyFileSync(cardPng, path.join(user, 'characters', characterName));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZoAAAAASUVORK5CYII=', 'base64');
fs.writeFileSync(path.join(user, 'user', 'images', 'native_current.png'), png);
fs.writeFileSync(path.join(user, 'user', 'images', 'native_old.png'), png);

const currentTag = '<bbi_image>native current prompt</bbi_image>';
const oldTag = '<bbi_image>native old prompt</bbi_image>';
const depthToken = 'DEPTH_GATE_TOKEN';
const narratorToken = 'NARRATOR_TYPE_TOKEN';
const longReview = '这是一行测试审稿。'.repeat(250);
const wholePage = '```html\n<!doctype html><html><head><title>页面元数据</title></head><body>' +
    '<section><p>静态卡片正文仍可阅读</p><script>window.FIXTURE_RAW_SCRIPT = true;</script></section>' +
    '</body></html>\n```';
const chatFilePath = path.join(user, 'chats', '角色', `${chatName}.jsonl`);
const persistChat = () => fs.writeFileSync(chatFilePath, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
const rows = [
    { chat_metadata: { fixture: 'st-remote-native-render-v1' }, user_name: '测试用户', character_name: '测试角色' },
    { name: '测试用户', is_user: true, mes: '普通用户文本', send_date: 'native-u1' },
    {
        name: '测试角色', is_user: false, swipe_id: 0, send_date: 'native-a1',
        mes: `<content>正常正文第一段。\n\n**Markdown 加粗有效**\n\nREMOTE_STYLE_GREEN\n\nGLOBAL_SECRET_SHOULD_HIDE\n\nCHARACTER_SECRET_SHOULD_HIDE\n\n${depthToken}\n\n${currentTag}</content>`,
        extra: { bbiImage: { 0: { current: [{ status: 'ready', path: '/user/images/native_current.png', prompt: currentTag, createdAt: 1, slotSeq: 0 }] } } },
    },
    {
        name: '测试角色', is_user: false, swipe_id: 1, send_date: 'native-a2',
        mes: `<prex>${longReview}<content>FAKE_THOUGHT_CONTENT</content></prex>OUTSIDE_MARKER<content>当前 swipe 的正文。\n\nREMOTE_STYLE_PURPLE\n\nREMOTE_FULL_PAGE\n\n<details class="test-review-fold">\n<summary>展开正文细节</summary>\n<div>正文细节。${'安全正文。'.repeat(140)}</div>\n</details>\n\n**折叠块外的正文**</content>${currentTag}`,
        extra: { bbiImage: {
            0: { old: [{ status: 'ready', path: '/user/images/native_old.png', prompt: oldTag, createdAt: 1, slotSeq: 0 }] },
            1: { current: [{ status: 'ready', path: '/user/images/native_current.png', prompt: currentTag, createdAt: 2, slotSeq: 0 }] },
        } },
    },
];
persistChat();

const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    let chatVersion = 'native-v1';
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.route('**/scripts/extensions/third-party/st-remote-poc/**', async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        const rel = decodeURIComponent(pathname.split('/st-remote-poc/')[1] || '');
        const file = path.resolve(extensionRoot, rel);
        if (!file.startsWith(extensionRoot + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
        const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
        return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
    });
    await page.route('**/api/plugins/st-remote-poc/observe', (route) => route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ epoch: 'a'.repeat(32), online: true, ready: true, jobs: [], readerScope:'b'.repeat(64), chatVersion }),
    }));

    // 阻止与渲染无关的公共服务请求，测试机不需要模型或账户。
    await page.route('**/api/horde/status', route => route.fulfill({json:{ok:false}}));
    await page.route('**/api/horde/text-models', route => route.fulfill({json:[]}));
    await page.goto(`${url}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => typeof window.SillyTavern?.getContext === 'function', null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    const welcomeInput = page.locator('.popup-input').first();
    if (await welcomeInput.isVisible().catch(() => false)) {
        await welcomeInput.fill('远程测试');
        await page.locator('.popup-button-ok').first().click();
    }
    // Wait for the test card via the real native character loader, independent
    // of the timing of first-run welcome flows on an isolated server.
    await page.evaluate(async () => {
        const c = window.SillyTavern.getContext();
        if (!c.characters.some(item => item.avatar === '角色.png')) await c.getCharacters();
    });
    await page.waitForFunction(() => window.SillyTavern.getContext().characters.some(item => item.avatar === '角色.png'), null, { timeout: 30000 });
    const selected = await page.evaluate(async ({ chat }) => {
        const c = window.SillyTavern.getContext();
        let index = c.characters.findIndex((item) => item.avatar === '角色.png');
        if (index < 0) index = 0;
        await c.selectCharacterById(index);
        if (c.getCurrentChatId?.() !== chat) await c.openCharacterChat(chat);
        for (let i = 0; i < 50 && (c.getCurrentChatId?.() !== chat || c.chat?.length !== 3); i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return { index, avatar: c.characters[index]?.avatar, chatId: c.getCurrentChatId?.(), length: c.chat?.length };
    }, { chat: chatName });
    assert.equal(selected.chatId, chatName, JSON.stringify(selected));
    assert.equal(selected.length, 3, JSON.stringify(selected));

    const configured = await page.evaluate(({ avatar, wholePage }) => {
        const c = window.SillyTavern.getContext();
        const settings = c.extensionSettings;
        settings.disabledExtensions = (settings.disabledExtensions || []).filter((name) => name !== 'regex');
        const base = { trimStrings: [], placement: [1, 2, 3], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null };
        c.powerUserSettings.encode_tags = false;
        settings.regex = [
            { ...base, id:'fixture-document', scriptName:'整页 HTML 美化', findRegex:'/REMOTE_FULL_PAGE/g', replaceString:wholePage },
            { ...base, id:'fixture-anchored', scriptName:'整楼正文提取', findRegex:'/^<prex>[\\s\\S]*?<\\/prex>\\s*<content>([\\s\\S]*?)<\\/content>[\\s\\S]*$/i',
                replaceString:'<div data-reader-anchor="true">锚定正文已美化</div>\n\n$1' },
            { ...base, id:'fixture-body', scriptName:'正文段', findRegex:'/<\\/?content>/gi', replaceString:'' },
            { ...base, id:'fixture-style-green', scriptName:'显示卡片绿色', findRegex:'/REMOTE_STYLE_GREEN/g',
                replaceString:'<style>.reader-fixture { color: rgb(26, 122, 64); padding: 7px; border-radius: 13px; }</style><div class="reader-fixture" data-reader-fixture="green">绿色卡片正文</div>' },
            { ...base, id:'fixture-style-purple', scriptName:'显示卡片紫色', findRegex:'/REMOTE_STYLE_PURPLE/g',
                replaceString:'<style>.reader-fixture { color: rgb(129, 30, 190); padding: 11px; border-radius: 17px; min-width: 1100px; white-space: nowrap; }</style><div class="reader-fixture" data-reader-fixture="purple"><p>紫色卡片正文</p></div>' },
            { ...base, id: 'fixture-global', scriptName: 'Fixture global display-only', findRegex: '/GLOBAL_SECRET_SHOULD_HIDE/g', replaceString: '[全局显示生效]' },
            // Exact shape of Baobaohui's managed display script.
            { ...base, id: 'bbi-image-tag-slot', scriptName: '柏宝绘 · 生图标签占位', findRegex: '/<bbi_image>[\\s\\S]+?<\\/bbi_image>/gi', replaceString: '<div data-bbi-slot=""></div>' },
            { ...base, id: 'fixture-depth', scriptName: 'Fixture depth 5 display-only', findRegex: '/DEPTH_GATE_TOKEN/g', replaceString: '[深度5显示生效]', minDepth: 5, maxDepth: 5 },
            { ...base, id: 'fixture-narrator', scriptName: 'Fixture narrator type display-only', findRegex: '/NARRATOR_TYPE_TOKEN/g', replaceString: '[旁白类型显示生效]', placement: [3] },
        ];
        settings.character_allowed_regex = [avatar];
        const character = c.characters[c.characterId];
        character.data ||= {};
        character.data.extensions ||= {};
        character.data.extensions.regex_scripts = [
            { ...base, id: 'fixture-character', scriptName: 'Fixture character display-only', findRegex: '/CHARACTER_SECRET_SHOULD_HIDE/g', replaceString: '[角色显示生效]' },
        ];
        return { scripts: settings.regex.length, allowed: settings.character_allowed_regex.slice() };
    }, { avatar: selected.avatar, wholePage });
    assert.equal(configured.scripts, 9);

    const beforeRaw = await page.evaluate(() => window.SillyTavern.getContext().chat.map((row) => row.mes));
    await page.addStyleTag({ url: `${url}/scripts/extensions/third-party/st-remote-poc/style.css` });
    await page.addScriptTag({ type: 'module', url: `${url}/scripts/extensions/third-party/st-remote-poc/index.js` });
    await page.waitForSelector('#st-remote-poc-open', { state: 'attached' });
    await page.evaluate(() => document.querySelector('#st-remote-poc-open').click());
    await page.getByRole('button', { name: '手机遥控', exact: true }).evaluate(button => button.click());
    await page.waitForFunction(() => document.querySelectorAll('.nvui-remote-message').length === 3, null, { timeout: 15000 });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.nvui-remote-message')).every((row) => {
        const image = row.querySelector('.nvui-remote-image');
        return !image || image.naturalWidth > 0;
    }), null, { timeout: 15000 });

    const initial = await page.evaluate(() => {
        const stream = document.querySelector('.nvui-remote-stream');
        const rows = Array.from(document.querySelectorAll('.nvui-remote-message'));
        const styleOf = name => {
            const item = stream.querySelector(`[data-reader-fixture="${name}"]`);
            if (!item) return null;
            const css = getComputedStyle(item);
            return {color:css.color, padding:css.paddingTop, radius:css.borderTopLeftRadius};
        };
        return {
            styleGreen:styleOf('green'),
            stylePurple:styleOf('purple'),
            text: stream.innerText,
            html: stream.innerHTML,
            titles: Array.from(stream.querySelectorAll('*')).map((el) => el.getAttribute('title') || '').join('\n'),
            strong: rows[1]?.querySelector('.nvui-remote-message-text strong')?.textContent || '',
            firstImages: Array.from(rows[1]?.querySelectorAll('img') || []).map((img) => img.getAttribute('src')),
            secondImages: Array.from(rows[2]?.querySelectorAll('img') || []).map((img) => img.getAttribute('src')),
            raw: window.SillyTavern.getContext().chat.map((row) => row.mes),
            logs: document.querySelector('.nvui-remote-logs')?.textContent || '',
        };
    });
    assert.deepEqual(initial.styleGreen,{color:'rgb(26, 122, 64)',padding:'7px',radius:'13px'});
    assert.deepEqual(initial.stylePurple,{color:'rgb(129, 30, 190)',padding:'11px',radius:'17px'});
    const wide = await page.evaluate(() => {
        const stream = document.querySelector('.nvui-remote-stream');
        const item = stream.querySelector('[data-reader-fixture="purple"]');
        const body = item.closest('.nvui-remote-message-text');
        const other = stream.querySelector('[data-reader-fixture="green"]');
        const anchorX = other.getBoundingClientRect().left;
        const top = stream.scrollTop;
        body.scrollLeft = 100;
        const localX=body.scrollLeft, movedOther=other.getBoundingClientRect().left-anchorX, movedY=stream.scrollTop-top;
        body.scrollLeft = 0;
        return {localX,movedOther,movedY,width:stream.scrollWidth-stream.clientWidth,wrap:getComputedStyle(item.querySelector('p')).whiteSpace,card:item.getBoundingClientRect().width,body:body.clientWidth,scrollWidth:body.scrollWidth,overflow:getComputedStyle(body).overflowX,innerWidth};
    });
    assert.ok(wide.localX > 0,JSON.stringify(wide));
    assert.equal(wide.width,0,JSON.stringify(wide));
    assert.equal(wide.movedOther,0);
    assert.equal(wide.movedY,0);
    assert.equal(wide.wrap,'nowrap');
    const greenFloor = page.locator('.nvui-remote-message').filter({hasText:'绿色卡片正文'});
    await greenFloor.getByRole('button',{name:'楼层操作',exact:true}).evaluate(button => button.click());
    const greenDetail = page.getByRole('dialog',{name:'楼层消息详情与编辑'});
    assert.equal(await greenDetail.locator('[data-reader-fixture="green"]').evaluate(el=>getComputedStyle(el).color),'rgb(26, 122, 64)');
    await greenDetail.getByRole('button',{name:'返回遥控面板',exact:true}).evaluate(button => button.click());
    assert.match(initial.text, /正常正文第一段/);
    assert.match(initial.text, /静态卡片正文仍可阅读/);
    assert.match(initial.text, /折叠块外的正文/);
    assert.ok(!initial.html.includes('FIXTURE_RAW_SCRIPT'));
    assert.ok(!initial.html.includes('&lt;/body'));
    assert.match(initial.text, /锚定正文已美化/);
    for (const marker of ['这是一行测试审稿。','FAKE_THOUGHT_CONTENT','OUTSIDE_MARKER']) assert.ok(!initial.html.includes(marker), marker);
    assert.equal(await page.evaluate(() => !!window.FIXTURE_RAW_SCRIPT), false);
    const review = page.locator('.nvui-remote-stream details.custom-test-review-fold');
    assert.equal(await review.evaluate(el=>el.open),false);
    await review.locator('summary').evaluate(el=>el.click());
    assert.equal(await review.evaluate(el=>el.open),true);
    assert.ok((await review.innerText()).includes('安全正文。'));
    const reviewBefore = await review.evaluate(el => {
        const stream = el.closest('.nvui-remote-stream');
        stream.scrollTop += el.getBoundingClientRect().top - stream.getBoundingClientRect().top - 24;
        stream.dispatchEvent(new Event('scroll'));
        window.__originalReview = el;
        return el.getBoundingClientRect().top - stream.getBoundingClientRect().top;
    });
    // Image-only update must not rebuild the expanded card or pull the reader away.
    rows[3].extra.bbiImage[1].current[0].path = '/user/images/native_old.png';
    persistChat();
    chatVersion = 'native-image-v2';
    const newPicture = page.getByRole('button',{name:'有新图片 ↓',exact:true});
    await newPicture.waitFor({timeout:15000});
    const reviewAfter = await review.evaluate(el => ({
        same: window.__originalReview === el, open:el.open,
        offset:el.getBoundingClientRect().top - el.closest('.nvui-remote-stream').getBoundingClientRect().top,
    }));
    assert.equal(reviewAfter.same,true);
    assert.equal(reviewAfter.open,true);
    assert.ok(Math.abs(reviewAfter.offset - reviewBefore) < 3, JSON.stringify({reviewBefore,reviewAfter}));
    // Only explicit navigation should load the image below the expanded long fold.
    await newPicture.evaluate(el => el.click());
    await page.waitForFunction(() => document.querySelectorAll('.nvui-remote-message')[2]
        ?.querySelector('img[src$="native_old.png"]')?.naturalWidth > 0, null, {timeout:15000});
    assert.equal(await review.evaluate(el=>el.open),true);
    assert.equal(initial.strong, 'Markdown 加粗有效');
    assert.match(initial.text, /\[全局显示生效\]/);
    assert.match(initial.text, /\[角色显示生效\]/);
    assert.match(initial.text, /DEPTH_GATE_TOKEN/);
    assert.ok(!initial.text.includes('[深度5显示生效]'));
    assert.ok(!initial.text.includes('GLOBAL_SECRET_SHOULD_HIDE'));
    assert.ok(!initial.text.includes('CHARACTER_SECRET_SHOULD_HIDE'));
    assert.ok(!initial.html.includes('native current prompt'));
    assert.ok(!initial.html.includes('native old prompt'));
    assert.ok(!initial.html.includes('<bbi_image'));
    assert.ok(!initial.titles.includes('native current prompt'));
    assert.deepEqual(initial.firstImages.map((src) => new URL(src).pathname), ['/user/images/native_current.png']);
    assert.deepEqual(initial.secondImages.map((src) => new URL(src).pathname), ['/user/images/native_current.png']);
    assert.deepEqual(initial.raw, beforeRaw, 'display conversion must not write raw chat rows');
    const parity = await page.evaluate(() => {
        const c = window.SillyTavern.getContext();
        const panelRows = Array.from(document.querySelectorAll('.nvui-remote-message'));
        return [1, 2].map((index) => {
            const row = c.chat[index];
            return {
                index,
                native: c.messageFormatting(row.mes, row.name, !!row.is_system, !!row.is_user, index, {}, false).trim(),
                remote: panelRows[index].querySelector('.nvui-remote-message-text').innerHTML.trim(),
            };
        });
    });
    const nativePrefix = html => html.replace(/\.nvui-remote-message-text:where\(\[data-st-remote-css="\d+"\]\) /g,'.mes_text ');
    assert.match(parity[1].native,/FIXTURE_RAW_SCRIPT/,'native Markdown fixture must reproduce leaked source');
    for (const item of parity.slice(0,1)) assert.equal(nativePrefix(item.remote), item.native.replace(/\s*<div data-bbi-slot=""><\/div>/g,'').trim(), `initial snapshot pipeline differs from native messageFormatting for row ${item.index}`);

    await page.evaluate(() => {
        const c = window.SillyTavern.getContext();
        c.extensionSettings.regex.find(rule=>rule.id==='fixture-global').replaceString = '[全局显示已更新]';
    });
    await page.waitForFunction(() => document.querySelector('.nvui-remote-stream')?.innerText.includes('[全局显示已更新]'), null, { timeout: 6000 });
    const updated = await page.evaluate(() => ({
        text: document.querySelector('.nvui-remote-stream').innerText,
        raw: window.SillyTavern.getContext().chat.map((row) => row.mes),
    }));
    assert.ok(!updated.text.includes('[全局显示生效]'));
    assert.deepEqual(updated.raw, beforeRaw);

    const phoneBefore = await page.evaluate(() => {
        window.__phoneDocumentMarker = crypto.randomUUID();
        const c = window.SillyTavern.getContext();
        return {
            marker: window.__phoneDocumentMarker,
            chatLength: c.chat.length,
            lastSendDate: c.chat.at(-1)?.send_date,
            raw: c.chat.map((row) => row.mes),
        };
    });
    // Simulates the computer saving two new turns while the phone page stays untouched.
    rows.push(
        { name: '测试用户', is_user: true, mes: '电脑新增用户楼层', send_date: 'native-u3' },
        { name: '测试角色', is_user: false, mes: '<content>电脑新增助手楼层</content>', send_date: 'native-a3' },
        { name: '测试角色', is_user: false, mes: `<content>新旁白 ${narratorToken}</content>`, send_date: 'native-a4', extra: { type: 'narrator' } },
        { name: '测试角色', is_user: false, mes: '<content>电脑最后助手楼层</content>', send_date: 'native-a5' },
    );
    persistChat();
    chatVersion = 'native-v2';
    await page.waitForFunction(() => {
        const text = document.querySelector('.nvui-remote-stream')?.innerText || '';
        return text.includes('电脑最后助手楼层') && text.includes('[深度5显示生效]') && text.includes('[旁白类型显示生效]');
    }, null, { timeout: 10000 });
    const afterAppend = await page.evaluate(({ depthToken, narratorToken }) => {
        const stream = document.querySelector('.nvui-remote-stream');
        const rows = Array.from(document.querySelectorAll('.nvui-remote-message'));
        const oldRow = rows.find((row) => row.textContent.includes('正常正文第一段'));
        const narratorRow = rows.find((row) => row.textContent.includes('新旁白'));
        const c = window.SillyTavern.getContext();
        return {
            marker: window.__phoneDocumentMarker,
            phoneChatLength: c.chat.length,
            phoneLastSendDate: c.chat.at(-1)?.send_date,
            phoneRaw: c.chat.map((row) => row.mes),
            panelRows: rows.length,
            oldRowText: oldRow?.innerText || '',
            narratorRowText: narratorRow?.innerText || '',
            streamText: stream.innerText,
            streamHtml: stream.innerHTML,
            depthTokenVisible: stream.innerText.includes(depthToken),
            narratorTokenVisible: stream.innerText.includes(narratorToken),
        };
    }, { depthToken, narratorToken });
    assert.equal(afterAppend.marker, phoneBefore.marker, 'phone document must not reload');
    assert.equal(afterAppend.phoneChatLength, 3, 'phone SillyTavern chat stays stale');
    assert.equal(afterAppend.phoneLastSendDate, 'native-a2');
    assert.deepEqual(afterAppend.phoneRaw, phoneBefore.raw);
    assert.equal(afterAppend.panelRows, 7);
    assert.match(afterAppend.oldRowText, /\[深度5显示生效\]/);
    assert.match(afterAppend.narratorRowText, /\[旁白类型显示生效\]/);
    assert.equal(afterAppend.depthTokenVisible, false);
    assert.equal(afterAppend.narratorTokenVisible, false);
    assert.ok(!afterAppend.streamHtml.includes('<bbi_image'));
    const fileText = fs.readFileSync(chatFilePath, 'utf8');
    assert.ok(fileText.includes(depthToken) && fileText.includes(narratorToken), 'remote raw chat stays unchanged');

    rows.push({ name:'测试角色',is_user:false,mes:'OUTSIDE_CUSTOM<story-body>**自定义正文生效**</story-body>',send_date:'native-a6' });
    persistChat();
    chatVersion = 'native-custom-v3';
    const customFloor = page.locator('.nvui-remote-message').nth(7);
    await customFloor.getByText('这楼没有完整的 <content> 标签。点顶部「正文」可更换标签。',{exact:true}).waitFor();
    await page.locator('.nvui-remote-reader-tag-trigger').evaluate(el => el.click());
    await page.getByRole('textbox',{name:'只看这些正文标签'}).evaluate(input => {
        input.value = '<content>, <story-body>';
        input.dispatchEvent(new Event('input', {bubbles:true}));
    });
    await page.getByRole('button',{name:'保存标签',exact:true}).evaluate(button => button.click());
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('st-remote.reader-tags.v2:' + 'b'.repeat(64)))),
        {default:'content',cards:{'角色.png':'content, story-body'}}, 'custom character tags persisted separately');
    assert.match(await page.locator('.nvui-remote-reader-tag-trigger').innerText(), /<content> \+1/);
    await customFloor.locator('.nvui-remote-message-text strong').filter({hasText:/^自定义正文生效$/}).waitFor();
    assert.ok(!(await customFloor.innerHTML()).includes('OUTSIDE_CUSTOM'));
    await page.locator('.nvui-remote-reader-tag-trigger').evaluate(el => el.click());
    await page.getByRole('button',{name:'跟随默认',exact:true}).evaluate(button => button.click());
    await customFloor.getByText('这楼没有完整的 <content> 标签。点顶部「正文」可更换标签。',{exact:true}).waitFor();
    assert.ok(await page.evaluate(() => !Object.keys(JSON.parse(localStorage.getItem('st-remote.reader-tags.v2:' + 'b'.repeat(64))).cards).length));


    await page.locator('.nvui-bottom-nav').getByText('诊断', { exact: true }).evaluate(button => button.click());
    const logText = await page.locator('.nvui-remote-logs').innerText();
    for (const forbidden of ['GLOBAL_SECRET_SHOULD_HIDE', 'CHARACTER_SECRET_SHOULD_HIDE', 'native current prompt', 'native old prompt', '正常正文第一段', depthToken, narratorToken]) {
        assert.ok(!logText.includes(forbidden), `log leaked ${forbidden}`);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, selected, markdownStrong: initial.strong, firstImages: initial.firstImages, secondImages: initial.secondImages, cacheInvalidated: true, phoneStayedStale: afterAppend.phoneChatLength, remoteRowsAfterAppend: afterAppend.panelRows, depthRecomputed: true, narratorTypeFromSnapshot: true, documentSourceHidden: true, disclosureSurvivesImage: true, errors }, null, 2));
} finally {
    await browser.close();
}
