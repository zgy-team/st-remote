import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const port = 18992;
const base = `http://127.0.0.1:${port}`;
const host = spawn(process.execPath, [fileURLToPath(new URL('./perf-host.mjs', import.meta.url))], {
    env: {...process.env, ST_REMOTE_PERF_PORT: String(port)}, stdio:'ignore',
});
let browser;
try {
    for (let i = 0; i < 250; i++) {
        try { if ((await fetch(base + '/__control/count')).ok) break; } catch {}
        if (i === 249) throw Error('fixture host unavailable');
        await new Promise(r => setTimeout(r, 100));
    }
    browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, args:['--no-sandbox']});
    for (const viewport of [{width:360,height:640}, {width:390,height:844}]) {
        const page = await browser.newPage({viewport, isMobile:true, hasTouch:true});
        await page.goto(base);
        await page.getByRole('button',{name:'st-remote · 跨设备遥控',exact:true}).click();
        await page.getByRole('button',{name:'手机遥控',exact:true}).click();
        const stream = page.locator('.nvui-remote-stream');
        const panel = page.locator('.st-remote-workspace .nvui-panel');
        await page.waitForFunction(() => document.querySelectorAll('.nvui-remote-message').length === 30);
        const draft = page.locator('.nvui-remote-compose textarea');
        await draft.fill('fixture draft');
        await draft.blur();
        await stream.evaluate(el => {el.scrollTop = 450;});
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const normal = await stream.boundingBox();
        const outer = await panel.boundingBox();
        assert.ok(outer.y < 3 && outer.height >= viewport.height - 3, JSON.stringify(outer));
        const before = await stream.evaluate(el=>el.scrollTop);
        await page.getByRole('button',{name:'专注阅读',exact:true}).click();
        const focused = await stream.boundingBox();
        assert.ok(focused.height >= viewport.height * .78, JSON.stringify({focused,viewport}));
        assert.ok(focused.height >= normal.height + 70);
        assert.ok(Math.abs(await stream.evaluate(el=>el.scrollTop) - before) < 2);
        assert.equal(await draft.isHidden(),true);
        assert.equal(await page.locator('.nvui-remote-history-nav').isVisible(),true);
        await page.getByRole('button',{name:'退出专注',exact:true}).click();
        assert.equal(await draft.isVisible(),true);
        assert.equal(await draft.inputValue(),'fixture draft');
        assert.ok(Math.abs(await stream.evaluate(el=>el.scrollTop) - before) < 2);
        assert.equal(await page.locator('.st-remote-workspace .nvui-bottom-nav').isVisible(),true);
        await page.evaluate(() => {
            Object.defineProperty(window.visualViewport,'height',{value:420,configurable:true});
            Object.defineProperty(window.visualViewport,'offsetTop',{value:12,configurable:true});
            window.visualViewport.dispatchEvent(new Event('resize'));
        });
        const keyboardPanel = await panel.boundingBox();
        const keyboardDraft = await draft.boundingBox();
        assert.ok(keyboardPanel.y >= 11 && keyboardPanel.y + keyboardPanel.height <= 433);
        assert.ok(keyboardDraft.y + keyboardDraft.height <= 433, JSON.stringify(keyboardDraft));
        console.log(JSON.stringify({viewport, normal:normal.height, focus:focused.height, keyboardPanel}));
        await page.close();
    }
} finally {
    await browser?.close();
    host.kill();
}
