import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const version = JSON.parse(fs.readFileSync(path.join(repo,'manifest.json'),'utf8')).version;
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'T:/Github/SillyTavern/Plugins/ui-kit/node_modules/playwright-core');
const chromePath = process.env.CHROMIUM_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function startHost(script, port, extraEnv = {}) {
    const child = spawn(process.execPath, [path.join(here, script)], {
        cwd: path.join(repo, 'st-remote-poc'),
        env: { ...process.env, ST_POC_TEST_PORT: String(port), ST_REMOTE_PERF_PORT: String(port), ST_REMOTE_EXT_ROOT: path.join(here, '../extension'), ...extraEnv },
        stdio: ['ignore', 'pipe', 'inherit'],
    });
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(`${base}/test/count`);
            if (response.ok) return { child, base };
            const control = await fetch(`${base}/__control/count`);
            if (control.ok) return { child, base };
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    child.kill();
    throw new Error(`${script} start timeout`);
}

async function openPanel(page, base, mode) {
    await page.goto(`${base}/?mode=${mode}`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'st-remote · 跨设备遥控', exact: true }).click();
    const pcMode = page.locator('.nvui-remote-modes button').filter({hasText:/^电脑接单$/});
    const phoneMode = page.locator('.nvui-remote-modes button').filter({hasText:/^手机遥控$/});
    assert.equal(await pcMode.getAttribute('aria-pressed'), 'false');
    assert.equal(await phoneMode.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.getByText('本页模式：未启用').isVisible(), true);
    assert.equal(await page.locator('.nvui-remote-exit').isHidden(), true);
    assert.equal(await pcMode.evaluate(el => getComputedStyle(el).backgroundColor),
        await phoneMode.evaluate(el => getComputedStyle(el).backgroundColor));
    const [chosen, other] = mode === 'pc' ? [pcMode, phoneMode] : [phoneMode, pcMode];
    await chosen.click();
    assert.equal(await chosen.getAttribute('aria-pressed'), 'true');
    assert.equal(await other.getAttribute('aria-pressed'), 'false');
    assert.notEqual(await chosen.evaluate(el => getComputedStyle(el).boxShadow),
        await other.evaluate(el => getComputedStyle(el).boxShadow));
}

function watchErrors(page, errors) {
    page.on('pageerror', (error) => errors.push(String(error)));
}

const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const hosts = [];
try {
    // A. 三轮双端闭环、草稿、切聊天、断网补齐和不重发。
    {
        const { child, base } = await startHost('mock-host.mjs', 18886);
        hosts.push(child);
        const errors = [];
        const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
        const pcCtx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
        const phone = await phoneCtx.newPage();
        const pc = await pcCtx.newPage();
        watchErrors(phone, errors);
        watchErrors(pc, errors);
        await openPanel(pc, base, 'pc');
        await openPanel(phone, base, 'phone');
        for (const page of [pc,phone]) {
            const context = page.locator('dl[aria-label="当前页面"]');
            assert.equal(await context.locator('[data-field="card"]').textContent(),'<测试角色卡>');
            assert.equal(await context.locator('[data-field="card"]').locator('*').count(),0, 'name must be plain text');
            assert.equal(await context.locator('[data-field="chat"]').textContent(),'测试');
            assert.equal(await page.locator('.nvui-remote-bound').isHidden(),true);
        }
        const nativeDraft = pc.locator('#send_textarea');
        const phoneSend = phone.locator('.nvui-remote-compose button.is-primary');
        for (const [scenario, assertText] of [
            ['draft','电脑输入框有草稿'],
            ['model','电脑的模型未连接'],
            ['edit','电脑正在编辑楼层'],
        ]) {
            await pc.evaluate(kind => {
                window.__originalTestContext ??= window.SillyTavern.getContext;
                window.SillyTavern.getContext = () => ({...window.__originalTestContext(),
                    onlineStatus:kind === 'model' ? 'no_connection' : 'okay'});
                document.querySelector('#send_textarea').value = kind === 'draft' ? '不应传到手机的草稿' : '';
                document.querySelector('#chat .mes')?.classList.toggle('editing', kind === 'edit');
            }, scenario);
            await pc.locator('.nvui-remote-state').getByText(assertText,{exact:false}).waitFor();
            await phone.locator('.nvui-remote-state').getByText(assertText,{exact:false}).waitFor();
            assert.equal(await phoneSend.isDisabled(),true);
            assert.equal((await phone.locator('.nvui-remote-state').innerText()).includes('不应传到手机的草稿'),false);
        }
        await pc.evaluate(() => {
            window.SillyTavern.getContext = window.__originalTestContext;
            document.querySelector('#chat .mes')?.classList.remove('editing');
        });
        assert.equal(await nativeDraft.inputValue(),'');
        await phone.waitForFunction(() => !document.querySelector('.nvui-remote-compose button')?.disabled, null, { timeout: 15000 });
        if (process.env.ST_REMOTE_UI_SCREENSHOT) await pc.locator('dialog[open]').screenshot({path:process.env.ST_REMOTE_UI_SCREENSHOT});
        await phone.evaluate(() => { window.__sameDocument = crypto.randomUUID(); });
        const documentId = await phone.evaluate(() => window.__sameDocument);
        const input = phone.getByRole('textbox', { name: '发给电脑酒馆' });

        for (let round = 1; round <= 3; round++) {
            await input.fill(`连续测试 ${round}`);
            await phone.getByRole('button', { name: '发送到电脑', exact: true }).click();
            await phone.waitForFunction(() => document.querySelector('.nvui-remote-compose textarea')?.value === '', null, { timeout: 8000 });
            await input.fill(`草稿保留 ${round}`);
            const row = phone.locator('.nvui-remote-message').filter({ hasText: `模拟回复 ${round}` }).first();
            await row.waitFor({ state: 'visible', timeout: 15000 });
            await phone.waitForFunction((index) => {
                const rows = Array.from(document.querySelectorAll('.nvui-remote-message'));
                const target = rows.find((item) => item.textContent.includes(`模拟回复 ${index}`));
                return target?.querySelector('.nvui-remote-image')?.naturalWidth > 0;
            }, round, { timeout: 18000 });
            assert.equal(await input.inputValue(), `草稿保留 ${round}`);
            const streamHtml = await phone.locator('.nvui-remote-stream').evaluate((el) => el.innerHTML);
            const streamText = await phone.locator('.nvui-remote-stream').innerText();
            assert.ok(!streamHtml.includes('bbi_image'));
            assert.ok(!streamText.includes('<bbi_image'));
            assert.ok(!streamHtml.includes('title="') || !streamHtml.match(/title="[^"]*sample/i));
        }
        assert.equal(await phone.evaluate(() => window.__sameDocument), documentId);
        assert.equal((await (await phone.request.get(`${base}/test/count`)).json()).sends, 3);

        await input.fill('切聊天时保留');
        await phone.evaluate(() => {
            const original = window.SillyTavern.getContext;
            window.__originalContext = original;
            window.SillyTavern.getContext = () => ({ ...original(), chatId: '第二条聊天', getCurrentChatId: () => '第二条聊天' });
            // The native chat may change before the next scheduled draw; the submit handler must still refuse.
            document.querySelector('.nvui-remote-compose button').click();
            window.__mockChatChanged();
        });
        const currentChat = phone.locator('dl[aria-label="当前页面"] [data-field="chat"]');
        const currentCard = phone.locator('dl[aria-label="当前页面"] [data-field="card"]');
        const boundChat = phone.locator('dl[aria-label="原绑定聊天"] [data-field="chat"]');
        const boundCard = phone.locator('dl[aria-label="原绑定聊天"] [data-field="card"]');
        assert.equal(await currentChat.textContent(),'第二条聊天');
        assert.equal(await currentCard.textContent(),'<测试角色卡>');
        assert.equal(await boundChat.textContent(),'测试');
        assert.equal(await boundCard.textContent(),'<测试角色卡>');
        assert.equal(await phone.locator('.nvui-remote-stream').isHidden(),true);
        assert.equal(await phoneSend.isDisabled(),true);
        assert.equal((await (await fetch(base+'/test/count')).json()).sends,3);
        await phone.evaluate(() => {
            const original = window.__originalContext;
            window.SillyTavern.getContext = () => ({...original(), characters:[{avatar:'different.png',name:'另一张卡'}]});
            window.__mockChatChanged();
        });
        assert.equal(await currentChat.textContent(),'测试', 'same chat title is not the same character');
        assert.equal(await currentCard.textContent(),'另一张卡');
        assert.equal(await boundCard.textContent(),'<测试角色卡>');
        assert.equal(await phoneSend.isDisabled(),true);
        await phone.evaluate(() => {
            const original = window.__originalContext;
            window.SillyTavern.getContext = () => ({...original(), groupId:'g', groups:[{id:'g',name:'对照群聊'}]});
            window.__mockChatChanged();
        });
        assert.equal(await currentChat.textContent(),'对照群聊');
        assert.equal(await currentCard.textContent(),'群聊，不使用单人角色卡');
        assert.equal(await boundChat.textContent(),'测试');
        await phone.evaluate(() => { window.SillyTavern.getContext = window.__originalContext; window.__mockChatChanged(); });
        await phone.waitForFunction(() => !document.querySelector('.nvui-remote-stream')?.hidden &&
            !document.querySelector('.nvui-remote-compose button')?.disabled, null, { timeout: 6000 });
        assert.equal(await phone.locator('.nvui-remote-bound').isHidden(),true);
        assert.match(await phone.locator('.nvui-remote-reader-summary').innerText(), /手机遥控.*测试角色卡.*测试/);
        assert.equal(await phone.locator('.nvui-remote-reader-details').evaluate(el=>el.open),false);
        assert.equal(await input.inputValue(), '切聊天时保留');

        await phoneCtx.setOffline(true);
        await phone.waitForFunction(() => document.querySelector('.nvui-remote-state')?.textContent.includes('离线'), null, { timeout: 6000 });
        assert.equal(await phone.locator('.nvui-remote-compose button.is-primary').isDisabled(), true);
        const externalSend = await fetch(`${base}/test/send`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value: '离线期间消息', mode: 'pc' }),
        });
        assert.equal(externalSend.status, 200);
        await phone.waitForTimeout(1800);
        await pc.evaluate(() => window.__mockRefresh());
        assert.equal((await (await fetch(`${base}/test/count`)).json()).sends, 4);
        await phoneCtx.setOffline(false);
        const offlineReply = phone.locator('.nvui-remote-message').filter({ hasText: '模拟回复 4' }).first();
        await offlineReply.waitFor({ state: 'visible', timeout: 12000 });
        await phone.waitForFunction(() => Array.from(document.querySelectorAll('.nvui-remote-message')).some((row) => row.textContent.includes('模拟回复 4') && row.querySelector('img')?.naturalWidth > 0), null, { timeout: 12000 });
        assert.equal(await input.inputValue(), '切聊天时保留');
        assert.equal((await (await fetch(`${base}/test/count`)).json()).sends, 4, 'reconnect must not replay an enqueue');

        const floorMenu = text => phone.locator('.nvui-remote-message').filter({hasText:text}).first().getByRole('button',{name:'楼层操作',exact:true});
        await phone.locator('.nvui-remote-message').filter({hasText:'模拟回复 3'}).first().locator('.nvui-remote-message-text').click();
        assert.equal(await phone.locator('dialog.nvui-remote-detail').isHidden(), true);
        await floorMenu('模拟回复 3').click();
        const detailDialog = phone.locator('dialog.nvui-remote-detail');
        await detailDialog.waitFor({ state: 'visible', timeout: 5000 });
        await detailDialog.getByRole('button', { name: '编辑电脑此楼', exact: true }).click();
        await detailDialog.getByRole('textbox', { name: '编辑此楼原文', exact: true }).fill('<content>编辑后的回复 3</content>');
        await detailDialog.getByRole('button', { name: '保存到电脑', exact: true }).click();
        await detailDialog.waitFor({ state: 'hidden', timeout: 5000 });
        try {
        await phone.waitForFunction(() => document.querySelector('.nvui-remote-stream')?.innerText.includes('编辑后的回复 3'), null, { timeout: 12000 });
        await phone.waitForFunction(() => document.querySelector('.nvui-remote-notice')?.textContent.includes('电脑已保存楼层编辑'), null, { timeout: 6000 });
        } catch (error) {
            console.error('EDIT DEBUG', await phone.evaluate(() => ({
                state: document.querySelector('.nvui-remote-state')?.textContent,
                stream: document.querySelector('.nvui-remote-stream')?.innerText.slice(-600),
                logs: document.querySelector('.nvui-remote-logs')?.textContent,
            })), await (await fetch(`${base}/test/count`)).json());
            throw error;
        }
        let detailCounts = await (await fetch(`${base}/test/count`)).json();
        assert.deepEqual({ edits: detailCounts.edits, sends: detailCounts.sends }, { edits: 1, sends: 4 });

        await floorMenu('编辑后的回复 3').click();
        await detailDialog.waitFor({ state: 'visible', timeout: 5000 });
        await detailDialog.getByRole('button', { name: '删除电脑此楼', exact: true }).click();
        await detailDialog.getByRole('button', { name: '再点一次确认删除此楼', exact: true }).click();
        await detailDialog.waitFor({ state: 'hidden', timeout: 5000 });
        await phone.waitForFunction(() => !document.querySelector('.nvui-remote-stream')?.innerText.includes('编辑后的回复 3'), null, { timeout: 12000 });
        await phone.waitForFunction(() => document.querySelector('.nvui-remote-notice')?.textContent.includes('电脑已删除'), null, { timeout: 6000 });
        detailCounts = await (await fetch(`${base}/test/count`)).json();
        assert.deepEqual({ edits: detailCounts.edits, deletes: detailCounts.deletes }, { edits: 1, deletes: 1 });

        await floorMenu('模拟回复 4').click();
        const rollButton = detailDialog.getByRole('button', { name: /^让电脑(?:重新生成此楼|为此楼生成回复)$/ });
        await rollButton.click();
        await phone.waitForFunction(() => Array.from(document.querySelectorAll('.nvui-remote-message')).some((row) => row.textContent.includes('重 Roll 回复 1') && row.querySelector('img')?.naturalWidth > 0), null, { timeout: 20000 });
        await phone.waitForFunction(() => document.querySelector('.nvui-remote-notice')?.textContent.includes('电脑已完成重 Roll'), null, { timeout: 6000 });
        let counts = await (await fetch(`${base}/test/count`)).json();
        assert.deepEqual({ sends: counts.sends, rolls: counts.rolls, deletes: counts.deletes, edits: counts.edits }, { sends: 4, rolls: 1, deletes: 1, edits: 1 });
        await pc.evaluate(() => window.__mockRefresh());

        await floorMenu('重 Roll 回复 1').click();
        const picker=detailDialog.getByRole('combobox',{name:'预览已有回复'});
        await picker.selectOption('0');
        assert.match(await detailDialog.locator('.nvui-remote-detail-text').innerText(), /已有旧回复/);
        assert.equal(await rollButton.isDisabled(),true);
        assert.equal(await detailDialog.getByRole('button',{name:'编辑电脑此楼'}).isDisabled(),true);
        assert.equal(await detailDialog.getByRole('button',{name:'删除电脑此楼'}).isDisabled(),true);
        assert.equal((await (await fetch(base+'/test/count')).json()).rolls,1);
        await picker.selectOption('1');
        assert.match(await detailDialog.locator('.nvui-remote-detail-text').innerText(), /重 Roll 回复 1/);
        await detailDialog.getByRole('button',{name:'删除电脑此楼',exact:true}).click();
        assert.match(await detailDialog.locator('.nvui-remote-delete-excerpt').innerText(), /重 Roll 回复 1/);
        await detailDialog.getByRole('button',{name:'再点一次确认删除此楼',exact:true}).click();
        try {
            await phone.waitForFunction(() => !document.querySelector('.nvui-remote-stream')?.innerText.includes('重 Roll 回复 1'), null, { timeout: 12000 });
        } catch (error) {
            console.error('DELETE DEBUG', await phone.evaluate(() => ({
                state: document.querySelector('.nvui-remote-state')?.textContent,
                stream: document.querySelector('.nvui-remote-stream')?.innerText.slice(-300),
                logs: document.querySelector('.nvui-remote-logs')?.textContent,
            })), await (await fetch(`${base}/test/count`)).json());
            throw error;
        }
        await phone.waitForFunction(() => document.querySelector('.nvui-remote-notice')?.textContent.includes('电脑已删除'), null, { timeout: 6000 });
        counts = await (await fetch(`${base}/test/count`)).json();
        assert.deepEqual({ sends: counts.sends, rolls: counts.rolls, deletes: counts.deletes, edits: counts.edits }, { sends: 4, rolls: 1, deletes: 2, edits: 1 });

        // 删除前面一楼造成错位：确认与编辑仍绑定最初看到的楼，不能作用到新占位者。
        const post = (path, data) => fetch(base + path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
        const phoneRow = text => phone.locator('.nvui-remote-message').filter({hasText:text}).first();
        const removeEarlier = async (text) => {
            const rows = await (await fetch(base + '/api/chats/get')).json();
            const index = rows.slice(1).findIndex(row => row.mes === text);
            assert.ok(index >= 0);
            assert.ok((await post('/test/delete',{index})).ok);
            await pc.evaluate(() => window.__mockRefresh());
            await phoneRow(text).waitFor({state:'detached',timeout:3200});
        };
        await floorMenu('模拟回复 1').click();
        await detailDialog.getByRole('button',{name:'删除电脑此楼',exact:true}).click();
        await removeEarlier('连续测试 1');
        await detailDialog.getByRole('button',{name:'再点一次确认删除此楼',exact:true}).click();
        await detailDialog.getByRole('alert').getByText(/楼已移动或修改/).waitFor();
        assert.equal((await (await fetch(base+'/test/count')).json()).deletes,3);
        await detailDialog.getByRole('button',{name:'返回遥控面板'}).click();
        await floorMenu('模拟回复 2').click();
        await detailDialog.getByRole('button',{name:'编辑电脑此楼',exact:true}).click();
        const draft = detailDialog.getByRole('textbox',{name:'编辑此楼原文'});
        await draft.fill('错位后保留的草稿');
        await removeEarlier('连续测试 2');
        await detailDialog.getByRole('button',{name:'保存到电脑',exact:true}).click();
        await detailDialog.getByRole('alert').getByText(/楼已移动或修改/).waitFor();
        assert.equal(await draft.inputValue(),'错位后保留的草稿');
        assert.equal((await (await fetch(base+'/test/count')).json()).edits,1);
        await detailDialog.getByRole('button',{name:'返回遥控面板'}).click();

        // 请求没到服务器/已入队但丢了响应：两种都用原 ID，恰好执行一次。
        for (const received of [false,true]) {
            const ids = [], queries = [];
            const pattern = '**/api/plugins/st-remote-poc/enqueue';
            const statusPattern = '**/api/plugins/st-remote-poc/recovery-status';
            const intercept = async route => {
                const body=route.request().postDataJSON();
                if (body.action !== 'roll') return route.continue();
                ids.push(body.requestId);
                if (ids.length > 1) return route.continue();
                if (received) await route.fetch();
                await route.abort('timedout');
            };
            const inspect = route => { queries.push(route.request().postDataJSON().requestId); return route.continue(); };
            await phone.route(pattern,intercept);
            await phone.route(statusPattern,inspect);
            await phone.locator('.nvui-remote-message').last().getByRole('button',{name:'楼层操作'}).click();
            await rollButton.click();
            await detailDialog.getByRole('button',{name:'查询／重试原楼层操作',exact:true}).click();
            const name='重 Roll 回复 '+(received ? 3 : 2);
            await phoneRow(name).waitFor({state:'visible',timeout:12000});
            await phone.waitForFunction(name => [...document.querySelectorAll('.nvui-remote-message')].some(row => row.innerText.includes(name) && row.querySelector('img')?.naturalWidth),name,{timeout:12000});
            await pc.evaluate(() => window.__mockRefresh());
            assert.equal((await (await fetch(base+'/test/count')).json()).rolls,received ? 3 : 2);
            assert.deepEqual(queries,[ids[0]]);
            assert.deepEqual(ids,received ? [ids[0]] : [ids[0],ids[0]]);
            await phone.unroute(pattern,intercept);
            await phone.unroute(statusPattern,inspect);
            await phone.getByRole('button',{name:'发送到电脑',exact:true}).waitFor({state:'visible'});
            await phone.waitForFunction(()=>!document.querySelector('.nvui-remote-compose button').disabled);
        }

        await phone.locator('.nvui-bottom-nav').getByText('诊断', { exact: true }).click();
        assert.ok((await phone.locator('.nvui-remote-version').innerText()).includes(`前端 v${version}（预览版） · 服务端 v${version}`));
        const diagnostics = await phone.locator('.nvui-remote-logs').innerText();
        for (const forbidden of ['连续测试', '离线期间消息', '草稿保留', 'sample.png', '<测试角色卡>', '第二条聊天', '另一张卡', '对照群聊']) assert.ok(!diagnostics.includes(forbidden));
        assert.deepEqual(errors, []);
        await phoneCtx.close();
        await pcCtx.close();
    }

    // B. 长聊天/多图：旧图按需、晚到旧图只改对应楼层，向上阅读和贴底跟随。
    {
        const { child, base } = await startHost('perf-host.mjs', 18887);
        hosts.push(child);
        await fetch(`${base}/__control/remove-old-image`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
        const errors = [];
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
        const page = await context.newPage();
        watchErrors(page, errors);
        await openPanel(page, base, 'phone');
        await page.waitForFunction(() => document.querySelectorAll('.nvui-remote-message').length === 30, null, { timeout: 15000 });
        await page.waitForTimeout(500);
        const initial = await page.evaluate(() => ({
            loaded: Array.from(document.querySelectorAll('.nvui-remote-image')).filter((img) => img.naturalWidth > 0).length,
            totalImages: document.querySelectorAll('.nvui-remote-image').length,
            bodyLeaks: document.body.innerText.includes('隐藏的内部备注') || document.body.innerText.includes('不应显示'),
        }));
        assert.ok(initial.loaded <= 6, JSON.stringify(initial));
        assert.equal(initial.bodyLeaks, false);

        const historyRow = page.locator('.nvui-remote-message').filter({ hasText: '第 60 轮回复' }).first();
        await historyRow.evaluate((el) => { el.scrollIntoView({ block: 'end' }); el.__historyMark = 'kept'; });
        await page.waitForTimeout(150);
        const beforeLate = await page.evaluate(() => {
            const stream = document.querySelector('.nvui-remote-stream');
            const row = Array.from(document.querySelectorAll('.nvui-remote-message')).find((el) => el.textContent.includes('第 60 轮回复'));
            window.__scrollRow = row;
            window.__mutationProbe = { articlesAdded: 0 };
            new MutationObserver((records) => {
                for (const record of records) for (const node of record.addedNodes) {
                    if (node.nodeType === 1 && node.matches?.('.nvui-remote-message')) window.__mutationProbe.articlesAdded++;
                }
            }).observe(stream, { childList: true, subtree: true });
            return { top: row.getBoundingClientRect().top - stream.getBoundingClientRect().top, scrollTop: stream.scrollTop };
        });
        await fetch(`${base}/__control/add-old-image`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
        await page.waitForFunction(() => {
            const row = Array.from(document.querySelectorAll('.nvui-remote-message')).find((el) => el.textContent.includes('第 60 轮回复'));
            const images = Array.from(row?.querySelectorAll('.nvui-remote-image') || []);
            return images.length === 2 && images.some((img) => img.naturalWidth > 0);
        }, null, { timeout: 12000 });
        const afterLate = await page.evaluate(() => {
            const stream = document.querySelector('.nvui-remote-stream');
            const row = window.__scrollRow;
            return {
                top: row.getBoundingClientRect().top - stream.getBoundingClientRect().top,
                connected: row.isConnected && row.__historyMark === 'kept',
                articlesAdded: window.__mutationProbe.articlesAdded,
                loaded: Array.from(document.querySelectorAll('.nvui-remote-image')).filter((img) => img.naturalWidth > 0).length,
                totalImages: document.querySelectorAll('.nvui-remote-image').length,
            };
        });
        assert.ok(Math.abs(afterLate.top - beforeLate.top) <= 1.5, JSON.stringify({ beforeLate, afterLate }));
        assert.equal(afterLate.connected, true);
        assert.equal(afterLate.articlesAdded, 0, 'late old image must update only its floor');
        await page.getByRole('button',{name:'有新图片 ↓',exact:true}).waitFor();
        assert.ok(afterLate.loaded < afterLate.totalImages, JSON.stringify(afterLate));

        await fetch(`${base}/__control/append-reply`, { method: 'POST', body: JSON.stringify({ n: 2 }), headers: { 'Content-Type': 'application/json' } });
        await page.getByRole('button',{name:'有新回复 ↓',exact:true}).waitFor({timeout:12000});
        const afterAppendAway = await page.evaluate(() => {
            const stream = document.querySelector('.nvui-remote-stream');
            const row = window.__scrollRow;
            return {
                top: row.getBoundingClientRect().top - stream.getBoundingClientRect().top,
                connected: row.isConnected && row.__historyMark === 'kept',
                distanceBottom: stream.scrollHeight - stream.clientHeight - stream.scrollTop,
            };
        });
        assert.ok(Math.abs(afterAppendAway.top - beforeLate.top) <= 1.5, JSON.stringify({ beforeLate, afterAppendAway }));
        assert.equal(afterAppendAway.connected, true);
        assert.ok(afterAppendAway.distanceBottom > 80);
        await page.getByRole('button',{name:'有新回复 ↓',exact:true}).click();
        await page.getByText('性能追加回复 2',{exact:false}).first().waitFor({timeout:6000});

        await page.evaluate(() => { const stream = document.querySelector('.nvui-remote-stream'); stream.scrollTop = stream.scrollHeight; });
        await page.waitForTimeout(100);
        await fetch(`${base}/__control/append-reply`, { method: 'POST', body: JSON.stringify({ n: 3 }), headers: { 'Content-Type': 'application/json' } });
        await page.waitForFunction(() => document.body.innerText.includes('性能追加回复 3'), null, { timeout: 12000 });
        const afterAppendBottom = await page.evaluate(() => {
            const stream = document.querySelector('.nvui-remote-stream');
            return stream.scrollHeight - stream.clientHeight - stream.scrollTop;
        });
        assert.ok(afterAppendBottom < 80, `expected follow bottom, distance=${afterAppendBottom}`);

        for (let i = 0; i < 24; i++) {
            await page.evaluate((step) => {
                const stream = document.querySelector('.nvui-remote-stream');
                stream.scrollTop = step % 2 ? stream.scrollHeight : 0;
            }, i);
            await page.waitForTimeout(18);
        }
        assert.deepEqual(errors, []);
        await context.close();
    }
    // C. Back to the same phone page: refresh before allowing writes, and recover
    // the receipt of an already-accepted ordinary message without another enqueue.
    {
        const { child, base } = await startHost('mock-host.mjs', 18888);
        hosts.push(child);
        const phoneCtx = await browser.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true });
        const pcCtx = await browser.newContext();
        const phone = await phoneCtx.newPage();
        const pc = await pcCtx.newPage();
        const errors = [];
        watchErrors(phone, errors);
        watchErrors(pc, errors);
        await phone.addInitScript(() => {
            let hidden = false;
            Object.defineProperty(document, 'hidden', { get: () => hidden });
            window.setMockHidden = value => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
        });
        await openPanel(pc, base, 'pc');
        await openPanel(phone, base, 'phone');
        const submit = phone.locator('.nvui-remote-compose button.is-primary');
        const state = phone.locator('.nvui-remote-state');
        const input = phone.getByRole('textbox', {name:'发给电脑酒馆'});
        await phone.waitForFunction(() => !document.querySelector('.nvui-remote-compose button').disabled);
        const docId = await phone.evaluate(() => window.__samePage = crypto.randomUUID());
        const ids = [];
        let accepted;
        const acceptedAtServer = new Promise(resolve => { accepted = resolve; });
        await phone.route('**/api/plugins/st-remote-poc/enqueue', async route => {
            ids.push(route.request().postDataJSON().requestId);
            const response = await route.fetch();
            if (!response.ok()) throw Error('test enqueue should be accepted');
            accepted();
            await route.abort('timedout');
        });
        await input.fill('锁屏前发送');
        await submit.click();
        await acceptedAtServer;
        await phone.evaluate(() => window.setMockHidden(true));
        await phoneCtx.setOffline(true);
        await phone.waitForFunction(() => document.querySelector('.nvui-remote-state').textContent.includes('手机离线'));
        assert.equal(await submit.isDisabled(), true);
        await pc.waitForFunction(() => window.SillyTavern.getContext().chat.some(row => row.mes.includes('模拟回复 1')), null, {timeout:12000});
        assert.equal(await input.inputValue(), '锁屏前发送');
        const before = await (await fetch(base + '/test/count')).json();
        assert.equal(before.sends, 1);
        let release;
        const hold = new Promise(resolve => { release = resolve; });
        let observed;
        const nextObserve = new Promise(resolve => { observed = resolve; });
        let once = true;
        await phone.route('**/api/plugins/st-remote-poc/observe', async route => {
            if (once) { once = false; observed(); await hold; }
            await route.continue();
        });
        await phoneCtx.setOffline(false);
        await phone.evaluate(() => window.setMockHidden(false));
        try {
            await Promise.race([nextObserve, phone.waitForTimeout(1600).then(() => { throw Error('no immediate foreground observation'); })]);
            assert.match(await state.innerText(), /正在同步/);
            assert.equal(await submit.isDisabled(), true);
            assert.equal(await input.inputValue(), '锁屏前发送');
        } finally { release(); }
        await phone.waitForFunction(() => [...document.querySelectorAll('.nvui-remote-message')].some(row => row.innerText.includes('模拟回复 1') && row.querySelector('img')?.naturalWidth),null,{timeout:14000});
        await phone.waitForFunction(() => !document.querySelector('.nvui-remote-compose button').disabled);
        assert.equal(await submit.innerText(), '发送到电脑');
        assert.equal(await input.inputValue(), '');
        assert.equal(await phone.evaluate(() => window.__samePage), docId);
        assert.equal((await (await fetch(base + '/test/count')).json()).sends, 1);
        assert.equal(ids.length, 1);
        if (!(await phone.locator('.nvui-remote-reader-details').evaluate(el=>el.open))) {
            await phone.locator('.nvui-remote-reader-summary').click();
        }
        await phone.getByRole('button', {name:'退出当前模式'}).click();
        assert.equal(await phone.getByText('本页模式：未启用').isVisible(),true);
        assert.equal(await phone.getByRole('button',{name:'手机遥控',exact:true}).getAttribute('aria-pressed'),'false');
        assert.deepEqual(errors, []);
        await phoneCtx.close();
        await pcCtx.close();
    }
    console.log(JSON.stringify({ ok: true, covered: ['mode-selection-and-blocker-reasons', '3-round-send-once', 'foreground-freshness-and-lost-send-receipt', 'draft', 'chat-context-and-binding', 'chat-switch', 'offline-catchup-no-replay', 'floor-detail-edit-delete', 'stale-floor-delete-and-edit', 'recovery-before-and-after-accept', 'remote-roll-delete', 'lazy-history-images', 'late-old-image-floor-only', 'new-content-without-scroll-jump', 'scroll-anchor', 'follow-bottom'] }, null, 2));
} finally {
    await browser.close();
    for (const child of hosts) child.kill();
}
