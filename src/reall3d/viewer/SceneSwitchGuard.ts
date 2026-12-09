// ==============================================
// Copyright (c) 2025 reall3d.com, MIT license
// ==============================================
import type { Events } from '../events/Events';
import { ViewerGetCurrentSwitchToken, ViewerIsSwitchTokenStale } from '../events/EventConstants';

/**
 * 场景切换（reset/addModel/addScene）世代守卫。
 *
 * 每次切换都生成一个单调递增的 token，旧场景尚未完成的异步加载
 * （fetch、流式读取、WASM 解析、纹理上传、setTimeout/requestAnimationFrame 回调等）
 * 在恢复执行时通过 token 比对自行作废，保证其结果不可能再写入新场景。
 */
export class SceneSwitchGuard {
    private currentToken: number = 0;

    /**
     * 挂接到事件总线，供 SplatMesh/数据管理器等内部组件查询 token 与过期状态
     */
    public bindEvents(events: Events): void {
        events.on(ViewerGetCurrentSwitchToken, () => this.currentToken);
        events.on(ViewerIsSwitchTokenStale, (token: number) => this.isStale(token));
    }

    /**
     * 开始一次新的切换，使此前所有 token 立即失效
     * @returns 新场景的 token
     */
    public beginSwitch(): number {
        this.currentToken++;
        return this.currentToken;
    }

    /** 销毁时让所有未决回调彻底失效 */
    public invalidate(): void {
        this.currentToken++;
    }

    public getToken(): number {
        return this.currentToken;
    }

    public isStale(token: number): boolean {
        return token !== this.currentToken;
    }
}
