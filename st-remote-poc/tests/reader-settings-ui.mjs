import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {LEGACY_READER_TAGS_KEY, READER_TAGS_KEY} from '../extension/reader-preferences.js';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const port = 18994;
const base = 'http://127.0.0.1:' + port;
const host = spawn(process.execPath,[fileURLToPath(new URL('./perf-host.mjs',import.meta.url))],{
    env:{...process.env, ST_REMOTE_PERF_PORT:String(port)},stdio:'ignore',
});
let browser;
try {
    for (let i=0;i<250;i++) {
        try { if ((await fetch(base + '/__control/count')).ok) break; } catch {}
        if (i===249) throw Error('fixture host unavailable');
        await new Promise(r=>setTimeout(r,100));
    }
    browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
    const page = await browser.newPage({viewport:{width:320,height:640},isMobile:true,hasTouch:true});
    const errors = [];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.addInitScript(key=>localStorage.setItem(key,'story-body'),LEGACY_READER_TAGS_KEY);
    await page.goto(base);
    await page.getByRole('button',{name:'st-remote · 跨设备遥控',exact:true}).click();
    await page.getByRole('button',{name:'手机遥控',exact:true}).click();
    const stream = page.locator('.nvui-remote-stream');
    const pill = page.locator('.nvui-remote-reader-tag-trigger');
    const dialog = page.getByRole('dialog',{name:'正文显示设置'});
    const input = dialog.getByRole('textbox',{name:'只看这些正文标签'});
    const scope = dialog.getByRole('combobox',{name:'标签应用范围'});
    const save = dialog.getByRole('button',{name:'保存标签',exact:true});
    const exactPrefs = () => page.evaluate(prefix => {
        const key = Object.keys(localStorage).find(k=>k.startsWith(prefix+':'));
        return key ? JSON.parse(localStorage.getItem(key)) : null;
    },READER_TAGS_KEY);
    await page.waitForFunction(()=>document.querySelectorAll('.nvui-remote-message').length===30);
    assert.equal(await pill.innerText(),'正文 <content>', 'unowned old browser settings never apply automatically');
    await stream.evaluate(el=>{el.scrollTop=400;});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const prior = await stream.evaluate(el=>el.scrollTop);
    await pill.click();
    assert.equal(await dialog.isVisible(),true);
    const fit = await dialog.boundingBox();
    assert.ok(fit && fit.x >= 0 && fit.x + fit.width <= 320);
    await page.evaluate(() => {
        Object.defineProperty(visualViewport,'height',{value:320,configurable:true});
        Object.defineProperty(visualViewport,'offsetTop',{value:10,configurable:true});
        visualViewport.dispatchEvent(new Event('resize'));
    });
    const keyboardBox = await dialog.boundingBox();
    assert.ok(keyboardBox.y>=10 && keyboardBox.y+keyboardBox.height<=330,JSON.stringify(keyboardBox));
    await page.evaluate(() => {
        delete visualViewport.height; delete visualViewport.offsetTop;
        visualViewport.dispatchEvent(new Event('resize'));
    });
    await dialog.getByRole('button',{name:'导入旧标签',exact:true}).click();
    assert.equal(await scope.inputValue(),'default');
    assert.equal(await input.inputValue(),'<story-body>');
    await dialog.getByRole('button',{name:'返回阅读',exact:true}).click();
    assert.equal(await exactPrefs(),null,'cancel does not migrate or save');
    assert.equal(await pill.evaluate(el=>document.activeElement===el),true);
    assert.ok(Math.abs(await stream.evaluate(el=>el.scrollTop)-prior)<2);

    await pill.click();
    await input.fill('<content>, <story-body>');
    await save.click();
    assert.deepEqual(await exactPrefs(),{default:'content',cards:{'perf.png':'content, story-body'}});
    assert.equal(await pill.innerText(),'正文 <content> +1');
    assert.ok(Math.abs(await stream.evaluate(el=>el.scrollTop)-prior)<2);
    assert.equal(await stream.locator('.nvui-remote-image').count()>0,true);
    await pill.click();
    assert.equal(await dialog.getByRole('button',{name:'导入旧标签',exact:true}).isVisible(),true);
    await scope.selectOption('default');
    await input.fill('<story-body>');
    await save.click();
    assert.equal(await pill.innerText(),'正文 <content> +1', 'role override wins over account default');
    await pill.click();
    await dialog.getByRole('button',{name:'跟随默认',exact:true}).click();
    assert.equal(await pill.innerText(),'正文 <story-body>');
    assert.match(await stream.locator('.nvui-remote-message').filter({hasText:'这楼没有完整的 <story-body> 标签'}).first().innerText(),/这楼没有完整的/);
    assert.equal(await stream.locator('.nvui-remote-image').count()>0,true);
    assert.deepEqual(await exactPrefs(),{default:'story-body',cards:{}});
    assert.deepEqual(errors,[]);
    console.log('Reader settings: 320px, restore focus/anchor, explicit legacy import, per-card save and inheriting global default, images unaffected');
} finally {
    await browser?.close();
    host.kill();
}
