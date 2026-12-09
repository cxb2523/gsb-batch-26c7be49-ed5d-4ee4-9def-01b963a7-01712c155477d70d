// 通过 CDP 驱动无头浏览器，验证快速连续切换场景后的残留与资源稳定性
// 运行：node scripts/cdp-switch-test.mjs
const base = 'http://localhost:9333';

async function getWsUrl() {
    const tabs = await (await fetch(`${base}/json`)).json();
    const tab = tabs.find(t => t.type === 'page');
    return tab.webSocketDebuggerUrl;
}

// 极简 WS 客户端（Node 24 内置 WebSocket）
function createCdp(wsUrl) {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = ev => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
        } else if (msg.method) {
            events.push(msg);
        }
    };
    return new Promise(resolve => {
        ws.onopen = () => {
            resolve({
                send: (method, params = {}) =>
                    new Promise((res, rej) => {
                        const mid = ++id;
                        pending.set(mid, { resolve: res, reject: rej });
                        ws.send(JSON.stringify({ id: mid, method, params }));
                    }),
                events,
                close: () => ws.close(),
            });
        };
    });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

const run = async () => {
    const cdp = await createCdp(await getWsUrl());
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    const issues = [];
    const check = (cond, msg) => {
        console.log(cond ? '  ✓ ' + msg : '  ✗ ' + msg);
        !cond && issues.push(msg);
    };

    // 收集页面 console 与异常
    cdp.events.length = 0;
    cdp.send('Runtime.consoleAPICalled', {}).catch(() => {});
    cdp.send('Runtime.exceptionThrown', {}).catch(() => {});

    await cdp.send('Page.navigate', { url: 'http://localhost:5234/demo/switch-stress.html' });
    await sleep(6000); // 等 viewer 初始化

    const evalJs = async expr => (await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;

    check((await evalJs('document.querySelectorAll("canvas").length')) === 1, '初始只有 1 个 canvas');
    check((await evalJs('document.querySelectorAll(".mark-warp").length')) === 1, '初始只有 1 个 mark-warp');

    // 触发 20 次快速连切（每次间隔 30ms，内部不 await）
    await evalJs('document.getElementById("btn-rapid20").click()');
    await sleep(3000);

    const statusAfterRapid = await evalJs('document.getElementById("switch-status").innerText');
    console.log('    连切后状态:\n    ' + statusAfterRapid.replace(/\n/g, '\n    '));
    check((await evalJs('document.querySelectorAll("canvas").length')) === 1, '连切 20 次后仍只有 1 个 canvas（无渲染器泄漏）');
    check((await evalJs('document.querySelectorAll(".mark-warp").length')) === 1, '连切 20 次后仍只有 1 个 mark-warp（无 DOM 泄漏）');
    check((await evalJs('document.querySelectorAll("#reall3dviewer-joystick-container").length')) <= 1, '摇杆容器未累积');

    // 再单独打开每个目标，确认最后选择生效
    for (const id of ['btn-model-a', 'btn-model-b', 'btn-scene']) {
        await evalJs(`document.getElementById("${id}").click()`);
        await sleep(1500);
    }
    const lastRequested = await evalJs('window.__switchTest.getLastRequested().name');
    check(lastRequested === 'L-hgd', '最后一次选择为大场景 L-hgd');
    check((await evalJs('document.querySelectorAll("canvas").length')) === 1, '最终仍只有 1 个 canvas');

    // 场景内对象数：SplatMesh 必须恰好 1 个
    const sceneStats = await evalJs('window.__switchTest.getSceneStats()');
    check(sceneStats.splatCount === 1, `场景中 SplatMesh 恰好 1 个（实际 ${sceneStats.splatCount}）`);

    // 内存稳定性：再连切 10 次，对比 JS 堆（允许 GC 波动，只要求不出现线性失控）
    const heap1 = await evalJs('performance.memory.usedJSHeapSize');
    await evalJs('document.getElementById("btn-rapid5").click()');
    await sleep(2500);
    await evalJs('document.getElementById("btn-rapid5").click()');
    await sleep(2500);
    const heap2 = await evalJs('performance.memory.usedJSHeapSize');
    console.log(`    JS 堆: ${(heap1 / 1048576).toFixed(1)}M -> ${(heap2 / 1048576).toFixed(1)}M`);
    check(heap2 < heap1 * 3, '10 次额外切换后堆内存未失控增长（<3x）');

    check((await evalJs('document.querySelectorAll("canvas").length')) === 1, '压力结束后仍只有 1 个 canvas');

    // 检查是否有未捕获异常
    const exceptions = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
    check(exceptions.length === 0, `无未捕获异常（实际 ${exceptions.length}）`);
    exceptions.slice(0, 5).forEach(e => console.log('    exception:', JSON.stringify(e.params.exceptionDetails?.text || e.params.exceptionDetails?.exception?.description)));

    cdp.close();
    console.log(`\nCDP 测试结果: ${issues.length === 0 ? '全部通过' : issues.length + ' 项失败'}`);
    process.exit(issues.length ? 1 : 0);
};

run().catch(e => {
    console.error(e);
    process.exit(1);
});
