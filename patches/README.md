# Next.js 16.4.4 开发态内存修复

`next+16.4.4.patch` 覆盖 4 套 App Page 开发运行时及 6 套 React Flight 开发客户端。补丁只处理调试引用的生命周期。

- 完成的异步资源及 React 渲染入口释放旧 `previous`/`awaited` 引用，活跃操作继续使用原调试记录。
- 10 套运行时的 `fakeFunctionCache` 使用 WeakRef/FinalizationRegistry 弱值缓存。活跃调试函数保持身份，旧回调核对引用身份后再删键。缺少这些原生能力的浏览器沿用原 Map。
- Next 16 的路由实现已迁入原生层，移除旧版 JavaScript 路由补丁及对应内部类测试。真实服务仍验证动态路由增删、静态覆盖和删除后的回退。
- `patch-package --error-on-fail` 在安装后自动应用。两个镜像安装依赖前均复制 patches，失败必须中止安装。
- `npm run test:preview` 验证真实 async_hooks 回调、全部 10 套缓存生命周期和预览边界。独立临时目录从干净的 Next 16.4.4 包重放补丁后，10 个文件的哈希均与候选运行时一致。
- `npm run test:preview:live` 验证真实路由变化和页面延迟。`check-hmr-memory.mjs` 对同一进程进行 16 次页面与样式编辑，保留增长样本。
- 升级 Next 时重新核验上游实现与补丁。上游解决后移除对应补丁、回归及不再使用的安装依赖。

依据为 [React #36836](https://github.com/react/react/issues/36836)、[异步引用修复提交](https://github.com/JNTMTMTM/react/commit/6412f5ed5be6ccbaf0fd1f05ca2daf2e9ff23d24) 和 [Next.js #98221](https://github.com/vercel/next.js/issues/98221)。这是下游受管理修复，上游问题仍须持续核验。开发运行时为框架提供的单行压缩文件，导致 diff 较大。
