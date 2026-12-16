import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const baseline = process.env.ST_REMOTE_BASELINE;
const versionAt = project => JSON.parse(readFileSync(join(project,'manifest.json'),'utf8')).version;
const currentVersion = versionAt(repo);
const cases = [
    { width:320, height:568, mobile:true },
    { width:390, height:844, mobile:true },
    { width:720, height:430, mobile:false },
    { width:1200, height:900, mobile:false },
];
const talk = [
    ['你','她把信放在哪里了？',true],
    ['林遥','最上面那层抽屉。走的时候，她还特意把钥匙留在了桌角。',false],
    ['你','那我们把窗关上再走。',true],
    ['林遥','好。等明天雨停了，我们顺着河边那条路回去。',false],
];
const rows = [{chat_metadata:{}}, ...talk.map(([name, mes, is_user],i) => ({name, mes, is_user, send_date:'layout-'+i}))];
const hosts = [];
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
async function start(project,port) {
    const child = spawn(process.execPath, [join(project,'st-remote-poc/tests/mock-host.mjs')],{
        cwd:join(project,'st-remote-poc'), env:{...process.env,ST_POC_TEST_PORT:String(port)},stdio:'ignore',
    });
    hosts.push(child);
    const base = 'http://127.0.0.1:' + port;
    for (let i=0;i<60;i++) {
        if (await fetch(base+'/test/count').then(r=>r.ok).catch(()=>false)) return base;
        await delay(150);
    }
    throw Error('Mock host did not start: '+port);
}
async function measure(base, viewport, before = false) {
    const {width,height,mobile} = viewport;
    const page = await browser.newPage({viewport:{width,height},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce'});
    const errors=[];
    try {
        page.on('pageerror', e => errors.push(String(e)));
        await page.route('**/api/chats/get', route=>route.fulfill({json:rows}));
        await page.route('**/api/plugins/st-remote-poc/observe',route=>route.fulfill({
            json:{epoch:'a'.repeat(32),online:true,ready:true,jobs:[],chatVersion:'visual-v1',serverVersion:before?versionAt(resolve(baseline)):currentVersion},
        }));
        await page.goto(base+'/');
        await page.locator('#st-remote-poc-open').click();
        await page.getByRole('button',{name:'手机遥控',exact:true}).click();
        const send = page.getByRole('button',{name:'发送到电脑',exact:true});
        await page.getByText(talk.at(-1)[1],{exact:true}).last().waitFor();
        await page.waitForFunction(()=>!document.querySelector('.nvui-remote-compose .is-primary').disabled);
        // 比较稳定布局，不把旧版 6 秒的启动提示占用算入常态。
        if (before) await page.locator('.nvui-remote-chatpane .nvui-remote-notice').waitFor({state:'hidden'});
        const layout = await page.evaluate(()=>{
            const q = s=>document.querySelector(s);
            const box = s=>q(s).getBoundingClientRect();
            const input = box('.nvui-remote-compose textarea'), send = box('.nvui-remote-compose .is-primary');
            const stream = box('.nvui-remote-stream'), pane = q('.nvui-remote-chatpane');
            const open = q('.nvui-remote-reader-details').open;
            return {
                readHeight:Math.round(stream.height), composeHeight:Math.round(box('.nvui-remote-compose').height),
                sameRow:Math.abs(input.top-send.top)<2 && input.right<=send.left,
                hitHeight:send.height, inBounds:send.right<=innerWidth && send.bottom<=innerHeight && send.top>=stream.bottom,
                xOverflow:pane.scrollWidth-pane.clientWidth, open,
                tone:q('.nvui-remote-state').dataset.tone ?? null,
                blur:getComputedStyle(q('.nvui-panel')).backdropFilter,
            };
        });
        if (process.env.ST_REMOTE_SCREENSHOTS && width===390) {
            await page.locator('.nvui-panel').screenshot({path:join(process.env.ST_REMOTE_SCREENSHOTS,before?'before.png':'after.png')});
        }
        if (before) return layout;
        assert.equal(layout.sameRow,true);
        assert.equal(layout.inBounds,true);
        assert.equal(layout.xOverflow,0);
        assert.equal(layout.open,false);
        assert.equal(layout.tone,'ok');
        assert.ok(layout.hitHeight>=48);
        assert.ok(layout.readHeight>=120, JSON.stringify(layout));
        if (mobile) assert.equal(layout.blur,'none');

        const summary = page.locator('.nvui-remote-reader-summary');
        await summary.click();
        assert.equal(await page.locator('.nvui-remote-reader-details').evaluate(el=>el.open),true);
        await page.getByRole('button',{name:'退出当前模式'}).waitFor();
        const sendingBox = await send.boundingBox();
        assert.ok(sendingBox.y + sendingBox.height <= height);
        await summary.click();
        await page.getByRole('button',{name:'楼层操作'}).last().click();
        const detail=page.getByRole('dialog',{name:'楼层消息详情与编辑'});
        await detail.waitFor();
        const dialogBox=await detail.boundingBox();
        assert.ok(dialogBox.x>=0 && dialogBox.x+dialogBox.width<=width);
        await detail.getByRole('button',{name:'返回遥控面板'}).click();
        const diag = mobile ? page.getByRole('button',{name:'诊断',exact:true}) : page.getByRole('tab',{name:'诊断',exact:true});
        await diag.click();
        await page.getByRole('combobox',{name:'日志筛选'}).selectOption('error');
        assert.ok(await page.getByText(`前端 v${currentVersion}（预览版） · 服务端 v${currentVersion}`).isVisible());
        assert.equal(await send.isVisible(),false);
        assert.deepEqual(errors,[]);
        return layout;
    } finally {await page.close();}
}
try {
    const current = await start(repo,18951);
    const prior = baseline && await start(resolve(baseline),18952);
    for (const viewport of cases) {
        const after = await measure(current,viewport);
        const before = prior && viewport.mobile ? await measure(prior,viewport,true) : null;
        if (before) assert.ok(after.readHeight>before.readHeight,JSON.stringify({before,after}));
        console.log(JSON.stringify({viewport,before,after}));
    }
} finally {
    await browser.close();
    for (const child of hosts) child.kill();
}
