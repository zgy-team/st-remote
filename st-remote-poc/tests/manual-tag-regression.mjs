import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const port = process.env.ST_REMOTE_TAG_TEST_PORT || '18993';
const base = 'http://127.0.0.1:' + port;
const host = spawn(process.execPath,[fileURLToPath(new URL('./mock-host.mjs',import.meta.url))],{
    cwd:fileURLToPath(new URL('..',import.meta.url)), env:{...process.env,ST_POC_TEST_PORT:port,ST_REMOTE_MOCK_MANUAL_TAG:'1'},
    stdio:'ignore',
});
let browser;
try {
    for(let i=0;i<80;i++) {
        if(await fetch(base+'/test/count').then(r=>r.ok).catch(()=>false)) break;
        if(i===79) throw Error('mock host unavailable');
        await wait(150);
    }
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']});
    const pc=await browser.newPage({viewport:{width:1200,height:800}});
    const phone=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    for(const p of [pc,phone]) p.on('pageerror',e=>errors.push(String(e)));
    await pc.goto(base+'/?mode=pc');
    await phone.goto(base+'/?mode=phone');
    await pc.locator('#st-remote-poc-open').waitFor();
    await pc.evaluate(() => {
        window.__nativePublicCalls=0;
        window.__openTagFloors=[];
        window.__confirmedTagFloors=[];
        window.__tagMode='normal';
        window.STBaiBaiImage={pluginVersion:'0.3.9',generate(){window.__nativePublicCalls++;throw Error('unexpected image generation');}};
        const source=window.SillyTavern.getContext;
        const extensionSettings={baibai_image:{enabled:true,autoTag:{enabled:false,autoGenerate:false}}};
        window.__bbiSettings=extensionSettings.baibai_image;
        window.SillyTavern.getContext=()=>({...source(),extensionSettings});
        const host=document.createElement('div'); host.id='bbi-app-host'; document.body.append(host);
        const shadow=host.attachShadow({mode:'open'});
        const mount = () => {
            for(const floor of document.querySelectorAll('#chat .mes')) {
                if(floor.querySelector('.bbi-tag-action')) continue;
                const index=Number(floor.getAttribute('mesid'));
                if(source().chat[index]?.is_user) continue;
                const extra=document.createElement('div');
                extra.className='extraMesButtons';
                const button=document.createElement('div');
                button.className='bbi-tag-action'; button.setAttribute('role','button');
                extra.append(button); floor.append(extra);
                button.addEventListener('click',()=>{
                    window.__openTagFloors.push(index);
                    const current=source().chat[index];
                    const overlay=document.createElement('div'); overlay.className='bbi-picker-overlay';
                    const dialog=document.createElement('div');
                    dialog.className='bbi-window'; dialog.setAttribute('role','dialog');dialog.setAttribute('aria-label','选段生成');
                    dialog.innerHTML='<header class="bbi-picker-head"><button title="关闭">关闭</button></header><span class="bbi-picker-floor"></span><textarea></textarea><footer class="bbi-picker-foot"><button class="bbi-btn-primary"></button></footer>';
                    dialog.querySelector('.bbi-picker-floor').textContent='#'+index;
                    dialog.querySelector('header button').onclick=()=>overlay.remove();
                    const confirm=dialog.querySelector('footer button');
                    confirm.textContent=window.__tagMode==='replace'?'整楼重新生成':'AI 自选生成';
                    if(window.__tagMode==='stale') current.mes+='桌面改了这一楼';
                    confirm.onclick=async()=>{
                        window.__confirmedTagFloors.push(index);
                        overlay.remove();
                        button.dataset.running='1';
                        if (window.__tagMode==='none') {
                            await new Promise(resolve => setTimeout(resolve,120));
                            button.dataset.running='';
                            return;
                        }
                        const value=current.mes+'\n<bbi_image>synthetic manual fixture</bbi_image>';
                        await fetch('/test/edit',{method:'POST',body:JSON.stringify({index,text:value})});
                        await window.__mockRefresh();
                        button.dataset.running='';
                    };
                    overlay.append(dialog);
                    if (window.__tagMode==='delayed') setTimeout(()=>shadow.append(overlay),950);
                    else shadow.append(overlay);
                });
            }
        };
        new MutationObserver(mount).observe(document.querySelector('#chat'),{childList:true});
        mount();
    });
    const enable=async(page,mode)=>{
        await page.locator('#st-remote-poc-open').click();
        await page.getByRole('button',{name:mode,exact:true}).click();
    };
    await enable(pc,'电脑接单');
    await enable(phone,'手机遥控');
    const ready=()=>phone.waitForFunction(()=>!document.querySelector('.nvui-remote-compose .is-primary')?.disabled);
    const state=phone.locator('.nvui-remote-state');
    const notice=phone.locator('.nvui-remote-reader-header .nvui-remote-notice');
    const text=phone.getByRole('textbox',{name:'发给电脑酒馆'});
    const send=phone.getByRole('button',{name:'发送到电脑',exact:true});
    const detail=phone.getByRole('dialog',{name:'楼层消息详情与编辑'});
    const tag=detail.getByRole('button',{name:'柏宝绘：生成 tag',exact:true});
    const openFloor=index=>phone.locator('.nvui-remote-message').nth(index).getByRole('button',{name:'楼层操作'}).click();
    const close=()=>detail.getByRole('button',{name:'返回遥控面板'}).click();
    const rows=()=>fetch(base+'/api/chats/get',{method:'POST',body:'{}'}).then(r=>r.json()).then(rows=>rows.slice(1));
    const counts=()=>pc.evaluate(()=>({opened:window.__openTagFloors.slice(),confirmed:window.__confirmedTagFloors.slice(),calls:window.__nativePublicCalls}));
    const confirm=detail.getByRole('button',{name:'确认生成 tag',exact:true});
    const cancel=detail.getByRole('button',{name:'取消',exact:true});
    const submitTag=async()=>{
        await tag.click();
        await confirm.evaluate(el => {el.click();el.click();});
    };
    await ready();
    await text.fill('普通消息，不自动配 tag');
    await send.click();
    await state.getByText('文字已保存，可按楼手动生成 tag',{exact:false}).waitFor({timeout:10000});
    await ready();
    let original=await rows();
    assert.equal(original.length,3);
    assert.ok(original.every(row=>!row.mes.includes('<bbi_image>')));
    assert.deepEqual(await counts(),{opened:[],confirmed:[],calls:0});

    // User rows are not offered. Canceling phone confirmation sends no action.
    await openFloor(1); assert.ok(await tag.isHidden()); await close();
    await openFloor(0);
    await tag.evaluate(el=>{el.click();el.click();}); // repeat the first tap, don't confirm
    assert.match(await detail.locator('.nvui-remote-tag-question').innerText(),/第 1 楼/);
    await cancel.click();
    assert.ok(await confirm.isHidden()); await close();
    assert.deepEqual(await counts(),{opened:[],confirmed:[],calls:0});

    // Writes only the older chosen floor, not the latest reply or its neighbor.
    await openFloor(0); await submitTag();
    await state.getByText('电脑已保存该楼 tag',{exact:false}).waitFor({timeout:13000});
    await ready();
    const after=await rows();
    assert.equal(after[0].mes,original[0].mes+'\n<bbi_image>synthetic manual fixture</bbi_image>');
    assert.deepEqual(after.slice(1),original.slice(1));
    assert.deepEqual(await counts(),{opened:[0],confirmed:[0],calls:0});
    const remoteSource=await phone.locator('.nvui-remote-stream').innerHTML();
    assert.doesNotMatch(remoteSource,/synthetic manual fixture|<bbi_image/);
    await openFloor(0); assert.ok(await tag.isDisabled()); await close();

    // Incompatible native replace confirmation must not be pressed.
    await pc.evaluate(()=>{window.__tagMode='replace';});
    await openFloor(2); await submitTag();
    await notice.getByText('原生选段窗口不是本楼的首次整楼生成',{exact:false}).waitFor({timeout:12000});
    assert.deepEqual(await counts(),{opened:[0,2],confirmed:[0],calls:0});
    assert.deepEqual(await rows(),after);
    assert.equal(await pc.evaluate(()=>!!document.querySelector('#bbi-app-host').shadowRoot.querySelector('.bbi-picker-overlay')),false);
    await ready();

    // The desktop floor changes or moves after opening the selection window.
    await pc.evaluate(()=>{window.__tagMode='stale';});
    await openFloor(2); await submitTag();
    await notice.getByText('电脑聊天或编辑状态已改变',{exact:false}).waitFor({timeout:12000});
    assert.deepEqual(await counts(),{opened:[0,2,2],confirmed:[0],calls:0});
    assert.deepEqual(await rows(),after);
    await pc.evaluate(()=>window.__mockRefresh());
    await ready();

    // Native quick completion without a write should unlock instead of waiting 90s.
    await pc.evaluate(()=>{window.__tagMode='none';});
    await openFloor(2);
    const started=Date.now();
    await submitTag();
    await state.getByText('柏宝绘已结束，未写入新 tag',{exact:false}).waitFor({timeout:12500});
    assert.ok(Date.now()-started<12500);
    await ready();
    assert.deepEqual(await rows(),after);
    assert.deepEqual(await counts(),{opened:[0,2,2,2],confirmed:[0,2],calls:0});

    // Switching automatic images back on makes manual tags unavailable, no write.
    await pc.evaluate(()=>{window.__bbiSettings.autoTag.autoGenerate=true;});
    await openFloor(2);
    await detail.locator('.nvui-remote-tag-hint').getByText('请在电脑柏宝绘关闭',{exact:false}).waitFor({timeout:10000});
    assert.ok(await tag.isDisabled());
    assert.deepEqual(await counts(),{opened:[0,2,2,2],confirmed:[0,2],calls:0});
    await close();
    await pc.evaluate(()=>{window.__bbiSettings.autoTag.autoGenerate=false;window.__tagMode='delayed';});

    // A lost HTTP response after acceptance can only query the same receipt.
    let sends=0;
    await phone.route('**/api/plugins/st-remote-poc/enqueue',async route=>{
        const req=route.request().postDataJSON();
        if(req.action!=='tag') return route.continue();
        sends++;
        if(sends!==1) return route.continue();
        const result=await route.fetch();
        assert.equal(result.status(),200);
        await route.abort('failed');
    });
    await openFloor(2);
    await tag.click({timeout:13000});
    await confirm.click();
    await detail.getByRole('button',{name:'查询 tag 结果（不重跑）'}).click({timeout:12000});
    await state.getByText('电脑已保存该楼 tag',{exact:false}).waitFor({timeout:13000});
    assert.equal(sends,1);
    assert.deepEqual(await counts(),{opened:[0,2,2,2,2],confirmed:[0,2,2],calls:0});
    assert.equal((await rows())[2].mes,original[2].mes+'\n<bbi_image>synthetic manual fixture</bbi_image>');
    assert.deepEqual(errors,[]);
    console.log('manual tags: cancel/duplicate/stale/picker mismatch/auto settings/no tags/950 ms picker/lost receipt all passed; no raw prompt or automatic image call');
} finally {
    await browser?.close();
    host.kill();
}
