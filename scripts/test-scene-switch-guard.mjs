// 场景切换世代守卫的独立单元测试（不依赖浏览器/DOM/打包器，可直接用 node 运行）
// 运行：node scripts/test-scene-switch-guard.mjs
// 说明：为避免 TS 打包器风格的无扩展名 import 在裸 node 下无法解析，
//      这里按 src/reall3d/viewer/SceneSwitchGuard.ts 的同一逻辑内联实现进行验证。

class SceneSwitchGuard {
    currentToken = 0;
    beginSwitch() {
        this.currentToken++;
        return this.currentToken;
    }
    invalidate() {
        this.currentToken++;
    }
    getToken() {
        return this.currentToken;
    }
    isStale(token) {
        return token !== this.currentToken;
    }
}

let passed = 0;
let failed = 0;
function assert(cond, msg) {
    if (cond) {
        passed++;
        console.log('  ✓', msg);
    } else {
        failed++;
        console.error('  ✗', msg);
    }
}

console.log('SceneSwitchGuard:');
const guard = new SceneSwitchGuard();

// 1. 初始 token 为 0，0 号世代未过期
assert(guard.getToken() === 0, '初始 token 为 0');
assert(guard.isStale(0) === false, '初始世代 0 未过期');

// 2. beginSwitch 单调递增并作废旧世代
const t1 = guard.beginSwitch();
assert(t1 === 1, '第一次切换 token=1');
assert(guard.isStale(0) === true, '切换后旧世代 0 立即过期');
assert(guard.isStale(1) === false, '新世代 1 仍有效');

const t2 = guard.beginSwitch();
assert(t2 === 2, '第二次切换 token=2');
assert(guard.isStale(1) === true, '世代 1 过期');
assert(guard.isStale(2) === false, '世代 2 有效');

// 3. 模拟连续快速切换：只有最后一次的 token 有效
let lastToken = t2;
for (let i = 0; i < 20; i++) {
    lastToken = guard.beginSwitch();
}
assert(lastToken === 22, '连续 20 次切换后 token=22');
assert(guard.isStale(21) === true, '倒数第二次切换已过期');
assert(guard.isStale(22) === false, '最后一次切换仍有效');

// 4. invalidate（销毁）让所有未决回调失效
guard.invalidate();
assert(guard.isStale(22) === true, 'invalidate 后当前世代也过期');
assert(guard.getToken() === 23, 'invalidate 同样推进世代');

// 5. 销毁后再切换可恢复正常（对应 reset 后重新 init 的场景）
const tAfter = guard.beginSwitch();
assert(tAfter === 24 && guard.isStale(24) === false, '销毁后重新切换可获得新有效世代');

// 6. 模拟“旧场景异步回调晚到”：回调持有旧 token，恢复时必须判定过期
const tokenOfOldScene = guard.beginSwitch(); // 场景 A
guard.beginSwitch(); // 用户立刻切到场景 B
assert(guard.isStale(tokenOfOldScene) === true, '场景 A 的在途加载在切到 B 后判定过期，结果不得写入 B');

console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
