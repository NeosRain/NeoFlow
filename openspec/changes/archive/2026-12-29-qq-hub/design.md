# 共享接口
Rust aineo_core::messages::dispatch(home: &Home, request: serde_json::Value) -> Result<Value,String>。CLI neoflow message rpc 从 stdin 收一个 JSON、stdout 只输出一个 JSON，失败退出非零。Tauri message_center 参数 {request} 只允许 overview, bind, unbind, answer, direct, retry。单用户单机器人。全部字段 snake_case。
- {op:"bind",alias,provider:"codex"|"claude",session,turn} 唯一别名，session 为完整 ID，turn 为本次接入的非空轮次标识（可任取不同短名）。不允许静默覆盖，须先 unbind，旧问答不许投到新绑定。{op:"unbind",alias,session,turn}。
- {op:"overview"} → {online:boolean,bindings:[{alias,provider,session,turn}],messages:[{id:"Q1"|"N2"|"M3",alias,kind:"ask"|"notify"|"direct",text,answer:string|null,status:"pending"|"queued"|"received"|"stale",delivery:"pending"|"sending"|"sent"|"failed"|"unknown"|"none",created_at:unix秒}] } 最新在前。Q 待答 pending，答复后 queued，领取 received。M 主人直发 queued→received。N 仅通知。delivery 指向 QQ 出站，M 为 none。{op:"retry",id} 仅重试失败/结果不明。
- {op:"ask"|"notify",alias,session,turn,text,key}→ {id} 幂等，key 为调用方请求编号。{op:"poll",alias,session,turn} → {message:null|{id,kind,text,answer,...}} 按最老 queued 取一条不删除，宿主读完 {op:"ack",alias,session,turn,id} 确认 received。使用绑定不可复用原则。
- {op:"answer",id,text,event?} / {op:"direct",alias,text,event?} → {id}，event 为可选 QQ 入站事件去重键。{op:"resolve",ref} → {id} 引用索引精确查 Q，未知拒绝。
- 桥每隔几秒 {op:"claim"} 更新心跳并领取下一条未发 Q/N → {message:null|{id,alias,kind,text,...}}。{op:"settle",id,delivery:"sent"|"failed"|"unknown",ref?:string} 记录回执；进程异常遗留 sending 后续改为 unknown，避免误重发。online=最近 30 秒有 claim。平台索引、入站事件不少于两个用户时由桥拒绝服务，不能换主人串线。
- 所有操作成功返回 JSON 对象。一次变更在同一进程间排他锁内原子替换。仅在根目录下存放数据。
