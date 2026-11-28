# 双人协作约定

本项目由两个 agy 同时开发，各自在自己的 git worktree 和分支上工作，通过 `main` 集成。

| | 战场组（core） | 英雄组（heroes） |
|---|---|---|
| 目录 | `D:\oss-labs\beaconlanes` | `D:\oss-labs\beaconlanes-heroes`（git worktree） |
| 分支 | `dev-core` | `dev-heroes` |
| 开发服务器端口 | 16775 | 16776 |
| 负责的代码 | `src/sim/core/`（RNG、时间步、实体、事件、重放）、`src/sim/lanes/`（地图、寻路、兵线、波次、塔、首领、巨兽）、`src/render/`、`src/audio/`、`src/scenes/`、`tools/sim/`（无头模拟器） | `src/sim/heroes/`（英雄、技能、升级、随从 AI）、`src/sim/items/`（装备、合成、营市、经济）、`src/data/`、`src/ui/`（HUD、技能栏、营市界面、选人界面） |
| 截图目录 | `docs/screens/` | `docs/screens-heroes/` |

## 规则

1. **只改自己负责的目录**。需要对方配合的地方，写到共享留言板 `D:\oss-labs\beaconlanes-board\SYNC.md`（在仓库外，双方用绝对路径读写）。
2. **共享接口** `src/sim/contracts.ts` 双方都可以改，但改之前先在留言板说明改了什么、为什么。
3. **提交**：只 `git add` 自己的具体路径，不用 `git add -A` 或 `git commit -a`；不对对方的文件做 stash、checkout、reset。小步提交，每个提交测试全绿。
4. **集成**：战场组大约每 30~45 分钟把 `dev-heroes` 合进 `dev-core`，测试全绿后把 `main` 快进到这个点并推送。英雄组每开始一个新任务前，先把 `main` 合进 `dev-heroes`。
5. **留言板**只追加，每条写上时间和署名（战场组 / 英雄组）。每次心跳都看一眼对方有没有留言。
6. **资源**：本机内存紧张，重活（全量测试、构建、模拟器大批量跑）同一时间只跑一个，测试并发 ≤2；开发服务器和浏览器用完就关。
7. **GitHub**：仓库 `hezhaoqian1/beaconlanes`（公开，remote 名 `github`）。战场组推 `dev-core` 和 `main`，英雄组只推 `dev-heroes`。不 force push，不 `--no-verify`。
