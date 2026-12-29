# 项目管理接入
### 红
cargo test -p xtask --test workflow --offline 在旧实现退出 101，0 passed; 3 failed。缺 begin、active、finish、recall。
### 绿
cargo test -p xtask --offline 通过，runner 1、xtask 5、跨工作树 3。cargo clippy -p xtask --all-targets --offline -- -D warnings 退出 0。
### 交接
工作记录在主树 work/sessions。复核时补充了后台仍在运行时拒绝提前释放的场景。未派发真实模型任务。完整门禁在工作树复核并生成独立回执。
