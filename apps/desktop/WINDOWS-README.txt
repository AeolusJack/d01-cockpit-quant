D-01 Cockpit — Windows 便携版
================================

适用：Windows 10 / 11 x64。绿色免安装：解压整个文件夹后直接运行，不要只在压缩包里双击。

一、启动
  1. 双击 "D-01 Cockpit.exe"（或双击同目录的 "D-01 Cockpit.cmd"）。
  2. 窗口打开后默认进入「量化」；顶部「元始」视图展示 YUANSHI 模型服务状态、预测与训练入口。
  3. 如果是从已经打开 DSH / 开发终端里启动，终端可能带有 ELECTRON_RUN_AS_NODE=1，
     这会让 Electron 变成 Node 进程、不弹窗口。请用 "D-01 Cockpit.cmd"（已清掉该变量），
     或先执行：set ELECTRON_RUN_AS_NODE=  再运行 exe。

二、YUANSHI 模型服务（自动启动）
  - 应用启动后会在后台探测 http://127.0.0.1:8787/health：
      * 已有健康服务：直接复用，退出应用时不会动它；
      * 没有：自动寻找带 torch + numpy 的 Python，后台启动
        python -m yuanxi_service serve --host 127.0.0.1 --port 8787
        --home <数据目录>\state\yuanxi\service --no-auto-train，然后等待就绪。
  - 服务代码随包放在 resources\app\runtime\yuanxi（含 yuanxi_service、perps、quant、core、
    artifacts\perps 模型），不随包携带 Python / PyTorch。
  - Python 查找顺序：YUANSHI_PYTHON 环境变量 → 应用/仓库附近的 .venv
    （如 C:\deepseek-harness\.venv\Scripts\python.exe）→ PATH 里的 py -3 / python。
    每个候选都会检查 import torch, numpy 是否成功。
    找不到时应用仍可正常使用，只是「元始」显示服务未连接；可安装 GPU 版 torch 后重启应用，
    或设置 YUANSHI_PYTHON 指向 python.exe。
  - 日志：<数据目录>\state\yuanxi\run\app-service.log（默认数据目录
    %USERPROFILE%\.dsh\d01-quant）。
  - 环境开关：YUANSHI_AUTOSTART=0 关闭自动启动；YUANXI_PORT=端口 改服务端口
    （改端口时请同步修改界面里的元始服务地址 baseUrl，默认 http://127.0.0.1:8787）。
  - 自动 YS 挑战者训练已关闭（--no-auto-train）；多周期 / 统一模型训练请在界面或脚本中手动触发。
  - GPU：不设置 YUANSHI_DEVICE 时服务自行选择 CUDA，不可用则回退 CPU；/health 的 device 字段可确认。

三、数据与只读锁
  - 默认数据根目录：%USERPROFILE%\.dsh\d01-quant；可用环境变量 D01_STATE_DIR 改到其他磁盘，
    应用会把该变量原样传给 YUANSHI 子进程。
  - 实际状态在 <根>\state，例如 config.json、paper.json、yuanxi\service、yuanxi\run。
  - 与 DSH 内的 D-01 共用同一把单写者锁：DSH 内量化正在运行/占用状态库时，桌面应用只读，
    标题栏显示“只读 · 另一实例运行中”；点“接管写入”前请先停止 DSH 内的量化。反向亦然。

四、故障排查
  - 元始一直“服务未连接”：先看 app-service.log；确认 8787 未被其它程序占用；
    确认日志里出现“healthy ... device=...”字样。首次启动加载 torch/模型可能需要数十秒。
  - 找不到 Python / torch：设置 YUANSHI_PYTHON，例如
      setx YUANSHI_PYTHON "C:\deepseek-harness\.venv\Scripts\python.exe"
    后重新打开应用；确认该解释器能执行 python -c "import torch, numpy"。
  - GPU：python -c "import torch; print(torch.__version__, torch.cuda.is_available())"；
    驱动/显存问题时可设 YUANSHI_DEVICE=cpu 强制 CPU。
  - 8787 被占用：若是另一个 YUANSHI 服务会自动复用；若是别的程序，请关闭它或设置 YUANXI_PORT
    并在界面修改元始服务地址。
  - 杀毒软件 / SmartScreen：本包未做代码签名，首次运行可能提示“Windows 已保护你的电脑”，
    选择“更多信息 → 仍要运行”；企业环境请按组织要求加白名单或自行签名。
  - --no-sandbox：仅当系统策略/受限环境导致 Electron 无法启动时才需要
    （"D-01 Cockpit.exe" --no-sandbox），正常使用不要加。

五、卸载 / 清理
  - 删除本文件夹即可；数据在 %USERPROFILE%\.dsh\d01-quant（或 D01_STATE_DIR），删除前请备份。
  - 关闭窗口后应用退出；只用应用自动启动的 YUANSHI 进程会被一并结束。

更多说明见仓库 docs/WINDOWS-APP.md。
