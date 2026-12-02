# PyEasyCon

Nintendo Switch 宝可梦 **火红/叶绿（Gen3）乱数（RNG）狩猎** 自动化工具。

## 快速开始

```bash
pip install -r requirements.txt
python script_rattata.py    # 1号道路 - 草丛 - 小拉达
```

## 网页控制台

在连接采集卡和 EasyCon 控制器的电脑上，从项目目录运行：

```powershell
python run_web_gui.py
```

便携版可用 `.\Python312\python.exe run_web_gui.py`。启动后会打开本机的 `http://127.0.0.1:8765`。可以在页面上切换视频设备、保存截图、连接控制器、使用屏幕按键或键盘操作，并查看运行日志。按 Ctrl+C 退出。

如需从页面运行脚本，启动时传入可信的本地 Python 文件：

```powershell
python run_web_gui.py --script path/to/script.py
```

脚本入口与原桌面编辑器一样执行文件顶层代码，脚本中可直接使用 `ctx`。桌面版的标签制作、录像和乱数／遍历／努力值参数窗口仍从原有入口打开。

网页的「查找乱数目标」使用本地 Ten Lines 引擎，根据版本、遇敌条件、TID、SID 和属性筛选查找火红／叶绿的闪光目标。结果按实际脚本的 TV 加速时序估算耗时，每个目标保留最快的种子和对应设置。声音默认 Mono，也可查 Stereo 或同时查询两种。Blackout 默认不参与查询，勾选后结果会标明尚待实机验证。启动前请核对种子设置、连接手柄并将 Switch 停在正确游戏的用户选择界面，再点击结果行上的「启动刷闪」。网页目标启动无需传入 `--script`。

分发 Windows 便携包时，请一起打包 `启动-Web控制台.bat`、安装好依赖的 64 位 `Python312/`、`web_rng.py`、`rng/resources/` 和 `rng/src/pybind/calibration_bind.cp312-win_amd64.pyd`，并保持项目目录结构。Ten Lines 搜索由网页控制台启动本地子进程，无需另外开启服务。

## 硬件要求

| 组件 | 用途 |
|------|------|
| EasyCon 单片机 | 模拟 Switch 手柄按键 |
| 采集卡 | HDMI 画面输入（1920×1080） |
| Nintendo Switch | 运行宝可梦火红/叶绿（Gen3 VC） |

## VL 模型配置

OCR 识别个体值需要 VL 视觉语言模型，支持两种模型自动回退：

| 优先级 | 模型 | 类型 | 说明 |
|--------|------|------|------|
| 1 | Qwen3-VL-2B | vLLM | 性能高，安装麻烦 |
| 2 | Qwen3-VL-2B | Ollama | 性能低，安装简单 |
| 3 | Qwen3-VL-8B | ModelScope | 需联网和API-Key |

### 方案 A：本地 vLLM + Qwen3-VL-2B（建议 NVIDIA GPU ≥ 6 GB，无需联网）

1. 在 WSL Ubuntu 中部署 vLLM，使用 `vllm/` 目录下的脚本：
   - [`setup_wsl.sh`](vllm/setup_wsl.sh) — 安装 CUDA、PyTorch、vLLM
   - [`download_model.py`](vllm/download_model.py) — 下载模型
   - [`start_vllm.sh`](vllm/start_vllm.sh) — 启动服务（复制到 `~/vllm-qwen3vl/`）
2. 双击 `start_vllm.bat` 或在终端运行 `start_vllm.ps1`

### 方案 B：Ollama Qwen3-VL-2B（Windows 一键部署，支持 NVIDIA GPU）

1. 下载 [OllamaSetup.exe](https://ollama.com/download/OllamaSetup.exe)，放在项目根目录
2. 双击 `start_ollama.bat`，自动完成安装、配置、模型下载
3. 模型将从 ModelScope 镜像下载，速度极快

### 方案 C：ModelScope Qwen3-VL-8B（无需 GPU，需联网）
 
 1. 注册 [ModelScope](https://modelscope.cn)，获取 API Key
 2. 编辑 `default.yaml`：
 
 ```yaml
 # default.yaml
 vl_model:
   type: modelscope
   modelscope:
     api_key: "你的APIKey"
 ```

## 运行脚本

在以下示例脚本基础上修改，设定乱数目标：

| 脚本 | 位置 | 方式 | 目标 |
|------|------|------|------|
| `script_rattata.py` | Route 22 | 草丛 | 小拉达 |
| `script_spearow.py` | Route 22 | 草丛 | 烈雀 |
| `script_mankey.py` | Route 22 | 草丛 | 猴怪 |
| `script_gyarados.py` | Route 22 | 超级钓竿 | 暴鲤龙 |
| `script_poliwag.py` | Route 22 | 超级钓竿 | 蚊香蝌蚪 |
| `script_porygon.py` | GameCorner | 定点 | 3D龙 |

每个脚本自动完成：**尝试命中乱数帧 → 捕获/兑换精灵 → OCR获取精灵信息 → 反查校准 → 循环至闪光**。

## 项目结构

```
PyEasyCon/
├── config/default.yaml     # 配置文件（VL 模型、采集卡、ROI 等）
├── gui/                    # Pygame 图形界面
├── easycon/                # EasyCon 协议 & 图像识别
├── vision/                 # VL 模型 OCR & 精灵匹配
├── rng/                    # tenlines RNG 引擎（C++ pybind）
├── scripts/                # 公共子流程（hit/capture/calibration）
├── modules/                # GUI 面板组件
├── assets/                 # 精灵图 & 标签资源
├── vllm/                   # vLLM 部署脚本
├── script_*.py             # 各宝可梦狩猎脚本
├── start_vllm.ps1/.bat     # vLLM 一键启动
└── requirements.txt
```

## License

MIT
