// 长时间反复切换稳定性验证（CDP）：多轮连切后 canvas/DOM 数量恒定、渲染循环存活、内存不持续线性增长
const base = 'http://localhost:9333';
const tabs = await (await fetch(`${base}/json`)).json();
const tab = tabs.find(t => t.type === 'page');
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id) pending.get(m.id)?.resolve(m.result);
};
await new Promise(r => (ws.onopen = r));
const send = (method, params = {}) =>
    new Promise(resolve => {
        const mid = ++id;
        pending.set(mid, { resolve });
        ws.send(JSON.stringify({ id: mid, method, params }));
    });
await send('Runtime.enable');
await send('Page.enable');
const evalJs = async expr => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
const sleep = ms => new Promise(r => setTimeout(r, ms));

await send('Page.navigate', { url: 'http://localhost:5234/demo/switch-stress.html' });
await sleep(6000);

const rounds = 6;
const samples = [];
for (let r = 0; r < rounds; r++) {
    await evalJs('document.getElementById("btn-rapid5").click()');
    await sleep(3500);
    const sample = await evalJs(`({
        canvas: document.querySelectorAll("canvas").length,
        markWarp: document.querySelectorAll(".mark-warp").length,
        heap: performance.memory.usedJSHeapSize,
        splat: window.__switchTest.getSceneStats().splatCount,
        rafAlive: typeof viewer !== "undefined",
    })`);
    samples.push(sample);
    console.log(`轮次 ${r + 1}:`, JSON.stringify({ ...sample, heapM: (sample.heap / 1048576).toFixed(1) + 'M' }));
}

const failures = [];
samples.forEach((s, i) => {
    if (s.canvas !== 1) failures.push(`轮次${i + 1} canvas=${s.canvas}`);
    if (s.markWarp !== 1) failures.push(`轮次${i + 1} markWarp=${s.markWarp}`);
    if (s.splat > 1) failures.push(`轮次${i + 1} splat=${s.splat}`);
});

// 内存：后半程均值不应显著高于前半程（允许 GC 抖动，阈值 1.5 倍）
const firstHalf = samples.slice(0, 3).reduce((a, s) => a + s.heap, 0) / 3;
const lastHalf = samples.slice(-3).reduce((a, s) => a + s.heap, 0) / 3;
console.log(`前半程平均堆: ${(firstHalf / 1048576).toFixed(1)}M, 后半程平均堆: ${(lastHalf / 1048576).toFixed(1)}M`);
if (lastHalf > firstHalf * 1.5) failures.push('后半程内存均值超过前半程 1.5 倍，疑似持续增长');

// 渲染循环仍然存活：needUpdate 机制可触发且 viewer 未销毁
const renderAlive = await evalJs('window.__switchTest.isRenderLoopAlive()');
if (!renderAlive) failures.push('渲染循环状态异常');

console.log(failures.length ? '\n失败项:\n' + failures.join('\n') : '\n长期稳定性: 全部通过');
ws.close();
process.exit(failures.length ? 1 : 0);
