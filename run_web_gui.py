"""Run the local PyEasyCon browser console."""

import argparse
from collections import deque
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
from uuid import uuid4
from urllib.parse import parse_qs, urlsplit
import webbrowser

# 与其他入口（launch_gui.py / run_rng_gui.py 等）保持一致：把本目录放到 sys.path
# 最前面。Python312\python312._pth 里写死了开发机路径，而 ._pth 模式下脚本所在
# 目录不会自动进 sys.path，不插入这一行就会 import 到另一份代码。
sys.path.insert(0, str(Path(__file__).resolve().parent))

import cv2

from easycon import EasyConController, GamePadKey, ScriptContext
from easycon.config import get, set as set_config
from gui.script_engine import ScriptEngine
from modules.key_mapping import PYGAME_KEY_MAP, load_mapping_from_yaml, save_custom_to_yaml
from vision.user_picker import UserPickerError, check_user_picker


ASSETS = Path(__file__).with_name("web_gui")
HOST = "127.0.0.1"
CALIBRATION_POINT = re.compile(r"\[calibration-point\] #(\d+) ds=([+-]\d+) dt=([+-]\d+) dn=([+-]\d+)( candidate)?")


class Console:
    def __init__(self, device, script):
        self.device = (device, 0)
        self.video_flip = (bool(get("capture.flip_horizontal", False)),
                           bool(get("capture.flip_vertical", False)))
        self.script = script
        self.controller = EasyConController()
        self.logs = deque(maxlen=150)
        self.calibration_points = []
        self.log_lock = threading.Lock()
        self.actions = threading.Lock()
        self.rng_search = threading.Lock()
        self.rng_targets = {}
        self.rng_name = None
        self.shutdown = threading.Event()
        self.frame = None
        self.preview = None
        self.engine = ScriptEngine(self.log)
        self.context = ScriptContext(
            controller=self.controller, get_frame=self.get_frame, log_func=self.log,
            is_running_func=self.engine.is_running, ocr_func=self.ocr,
            identify_pokemon_func=self.identify, ocr_name_func=self.ocr_name,
            labels_dir=str(Path(__file__).with_name("assets") / "labels"),
        )
        self.context.button_map.update(LCLICK=GamePadKey.LCLICK, RCLICK=GamePadKey.RCLICK)
        self.key_mapping = {
            button: key for button, key in load_mapping_from_yaml().items()
            if button in self.context.button_map and key in PYGAME_KEY_MAP
        }
        self.capture_thread = threading.Thread(target=self.capture, daemon=True)
        self.capture_thread.start()
        self.log("本地控制台已启动")
        self.connecting = True
        threading.Thread(target=self.auto_connect, daemon=True).start()

    def auto_connect(self):
        try:
            self.action("connect", {})
        except (ValueError, OSError) as error:
            if not self.shutdown.is_set():
                self.log(f"手柄自动连接失败，可在网页上重试 · {error}")
        finally:
            self.connecting = False

    def log(self, message):
        with self.log_lock:
            if message.startswith("新建日志目录:"):
                self.calibration_points.clear()
            match = CALIBRATION_POINT.fullmatch(message)
            if match:
                self.calibration_points.append([*map(int, match.groups()[:4]), bool(match[5])])
            self.logs.append(f"{time.strftime('%H:%M:%S')}  {message}")

    def get_frame(self):
        frame = self.frame
        return None if frame is None else cv2.resize(frame, (1920, 1080))

    def ocr(self, screen_type, save_path=None, **kwargs):
        from vision import ocr_skills

        frame = self.get_frame()
        task = ocr_skills.get(screen_type)
        if frame is None or task is None:
            return None
        if save_path:
            task.save_annotated(frame, save_path)
        result = task.run(frame, **kwargs)
        return result

    def ocr_name(self, candidates=None):
        result = self.ocr("POKEMON_NAME", candidates=candidates or [], debug=False)
        name = (result or {}).get("name")
        return name if name and name.upper() != "NONE" else None

    def identify(self, candidates=None, threshold=0.0):
        from vision import identify_pokemon

        frame = self.get_frame()
        if frame is None:
            return None, 0.0, False
        return identify_pokemon(frame, candidates=candidates, threshold=threshold)[:3]

    def capture(self):
        attempted = None
        while not self.shutdown.is_set():
            device = self.device
            if device == attempted:
                self.shutdown.wait(0.15)
                continue

            attempted = device
            source = cv2.VideoCapture()
            try:
                if not source.open(device[0], cv2.CAP_DSHOW):
                    source.open(device[0])
                while self.device == device and not self.shutdown.is_set():
                    ok, frame = source.read()
                    if not ok:
                        self.log(f"无法读取视频设备 {device[0]}")
                        break
                    horizontal, vertical = self.video_flip
                    if horizontal or vertical:
                        frame = cv2.flip(frame, -1 if horizontal and vertical else int(horizontal))
                    self.frame = frame
                    height, width = frame.shape[:2]
                    if width > 960:
                        frame = cv2.resize(frame, (960, max(1, round(960 * height / width))))
                    ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
                    if ok:
                        self.preview = encoded.tobytes()
            except cv2.error as error:
                self.log(f"采集错误：{error}")
            finally:
                source.release()
                self.frame = None
                self.preview = None

    def status(self):
        with self.log_lock:
            logs = list(self.logs)
            points = list(self.calibration_points)
        return {
            "connected": self.controller.is_connected,
            "connecting": self.connecting,
            "port": self.controller.port_name,
            "video": self.preview is not None,
            "device": self.device[0],
            "flip_horizontal": self.video_flip[0],
            "flip_vertical": self.video_flip[1],
            "running": self.script_active(),
            "script": self.rng_name if self.script_active() and self.rng_name else self.script.name if self.script else None,
            "has_script_file": self.script is not None,
            "key_mapping": self.key_mapping,
            "logs": logs,
            "calibration_points": points,
        }

    def script_active(self):
        thread = self.engine.script_thread
        return self.engine.is_running() or (thread is not None and thread.is_alive())

    def action(self, command, data):
        with self.actions:
            if self.shutdown.is_set():
                raise ValueError("控制台正在关闭")
            if command == "video":
                device = data.get("device")
                if type(device) is not int or not 0 <= device <= 99:
                    raise ValueError("请输入 0–99 范围内的视频设备编号")
                set_config("capture.device_id", device)
                self.device = (device, self.device[1] + 1)
                self.log(f"正在打开视频设备 {device}")
            elif command == "video-flip":
                axis = data.get("axis")
                if axis not in ("horizontal", "vertical"):
                    raise ValueError("请选择有效的翻转方向")
                horizontal, vertical = self.video_flip
                enabled = not (horizontal if axis == "horizontal" else vertical)
                set_config(f"capture.flip_{axis}", enabled)
                self.video_flip = (enabled, vertical) if axis == "horizontal" else (horizontal, enabled)
            elif command == "connect":
                if not self.controller.is_connected and not self.controller.connect(timeout=2.0):
                    self.log("未找到 EasyCon 控制器")
                    raise ValueError("未找到 EasyCon 控制器")
                self.log(f"控制器已连接 · {self.controller.port_name}")
            elif command == "tap":
                button = data.get("button")
                if not isinstance(button, str) or button not in self.context.button_map:
                    raise ValueError("未知按键")
                if self.script_active() or not self.controller.is_connected:
                    raise ValueError("请连接控制器，并先停止正在运行的脚本")
                self.context.press(button)
            elif command == "mapping":
                button, key = data.get("button"), data.get("key")
                if not isinstance(button, str) or button not in self.context.button_map:
                    raise ValueError("未知手柄按键")
                if not isinstance(key, str) or key not in PYGAME_KEY_MAP:
                    raise ValueError("该电脑按键不支持映射")
                mapping = dict(self.key_mapping)
                conflict = next((other for other, value in mapping.items()
                                 if other != button and value == key), None)
                if conflict:
                    raise ValueError(f"{key.upper()} 已分配给 {conflict}，请先为它设置其他键")
                mapping[button] = key
                save_custom_to_yaml(mapping)
                self.key_mapping = mapping
            elif command == "run":
                if self.script is None or self.script_active():
                    raise ValueError("没有可运行的脚本")
                code = compile(self.script.read_text(encoding="utf-8-sig"), str(self.script), "exec")
                self.rng_name = None
                self.engine.set_script_func(None)
                self.engine.set_code_getter(lambda: code)
                self.engine.run(self.context, {"__file__": str(self.script), "__name__": "__main__"})
            elif command == "rng-start":
                self.start_rng(data.get("target"))
            elif command == "stop":
                if self.script_active():
                    self.engine.stop()
                    if self.controller.is_connected:
                        self.controller.release_all()
            else:
                raise ValueError("未知操作")

    def search_rng(self, data):
        from rng.config import GameSettings, RNGConfig, RNGSlot

        if not self.rng_search.acquire(blocking=False):
            raise ValueError("已有查询正在运行")
        try:
            try:
                worker = subprocess.run(
                    [sys.executable, str(ASSETS.with_name("web_rng.py"))],
                    input=json.dumps(data), capture_output=True, text=True, encoding="utf-8",
                    errors="replace", timeout=90,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except subprocess.TimeoutExpired as error:
                raise ValueError("查询超时，请缩短预计耗时上限或收窄筛选条件") from error
            try:
                if worker.returncode != 0:
                    raise ValueError
                payload = json.loads(worker.stdout.strip().rsplit("\n", 1)[-1])
            except ValueError:
                detail = worker.stderr.strip()
                self.log(f"Ten Lines 计算进程失败（退出码 {worker.returncode}）\n{detail[-2500:]}")
                raise ValueError("Ten Lines 本地计算进程失败，请查看网页运行日志") from None
            if "error" in payload:
                raise ValueError(payload["error"])
            rows = []
            for entry in payload["targets"]:
                config = entry["config"]
                target = RNGSlot(config.pop("seed_hex"), config.pop("seed_time"), config.pop("advances"))
                settings = GameSettings.from_string(config.pop("game_settings"))
                rows.append((uuid4().hex, entry["result"], RNGConfig(
                    **config, target=target, game_settings=settings,
                )))
            with self.actions:
                self.rng_targets = {key: cfg for key, _, cfg in rows}
            return {"targets": [{"id": key, **row} for key, row, _ in rows]}
        finally:
            self.rng_search.release()

    def start_rng(self, key):
        from examples.rng import run

        if self.script_active():
            raise ValueError("当前有脚本在运行，请等待完成或停止后再启动")
        target = self.rng_targets.get(key) if isinstance(key, str) else None
        if target is None:
            raise ValueError("目标已过期，请重新查询")
        if not self.controller.is_connected:
            raise ValueError("请先连接手柄")
        self.log("[RNG] 正在检查 Switch 用户选择画面（Qwen 8B）")
        check_user_picker(self.preview)
        self.log("[RNG] 启动前画面检查通过")
        cfg = deepcopy(target)
        self.rng_name = f"{cfg.pokemon_species} · {cfg.target.seed_hex:04X} / {cfg.target.advances}"
        self.engine.set_script_func(lambda ctx: run(ctx, cfg))
        self.engine.run(self.context)

    def close(self):
        self.shutdown.set()
        with self.actions:
            if self.script_active():
                self.engine.stop()
            if self.controller.is_connected:
                self.controller.release_all()
                self.controller.disconnect()
        self.capture_thread.join(timeout=2)


class Handler(BaseHTTPRequestHandler):
    files = {
        "/": ("index.html", "text/html; charset=utf-8"),
        "/style.css": ("style.css", "text/css; charset=utf-8"),
        "/console.js": ("console.js", "text/javascript; charset=utf-8"),
        "/rng.js": ("rng.js", "text/javascript; charset=utf-8"),
    }

    def setup(self):
        super().setup()
        self.connection.settimeout(4)

    def send(self, status, content_type, body, download=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{download}"')
        self.end_headers()
        try:
            self.wfile.write(body)
        except (ConnectionError, TimeoutError):
            pass

    def send_json(self, status, data):
        self.send(status, "application/json", json.dumps(data).encode())

    def do_GET(self):
        if self.headers.get("Host") != self.server.authority:
            self.send_json(403, {"error": "请使用启动时显示的本地地址"})
        elif self.path == "/api/status":
            self.send_json(200, self.server.console.status())
        elif urlsplit(self.path).path == "/api/rng-catalog":
            from web_rng import catalog

            try:
                game = parse_qs(urlsplit(self.path).query).get("game", ["fr_nx"])[0]
                self.send_json(200, catalog(game))
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
        elif self.path in ("/api/frame", "/api/screenshot"):
            frame = self.server.console.preview
            if self.path == "/api/screenshot":
                source = self.server.console.frame
                if source is not None:
                    ok, encoded = cv2.imencode(".png", source)
                    if ok:
                        self.send(200, "image/png", encoded.tobytes(), "pyeasycon.png")
                        return
                self.send_json(404, {"error": "采集画面尚未就绪"})
            elif frame is not None:
                self.send(200, "image/jpeg", frame)
            else:
                self.send_json(404, {"error": "采集画面尚未就绪"})
        elif self.path in self.files:
            name, content_type = self.files[self.path]
            self.send(200, content_type, (ASSETS / name).read_bytes())
        else:
            self.send_json(404, {"error": "页面不存在"})

    def do_POST(self):
        if (self.headers.get("Host") != self.server.authority
                or self.headers.get("Origin") != f"http://{self.server.authority}"
                or self.headers.get("Content-Type") != "application/json"):
            self.send_json(403, {"error": "仅接受本地控制台的操作"})
            return
        command = self.path.removeprefix("/api/")
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not self.path.startswith("/api/") or not 0 < size <= 1024:
                raise ValueError("无效请求")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("无效请求")
            if command == "rng-search":
                result = self.server.console.search_rng(data)
            else:
                self.server.console.action(command, data)
                result = {"ok": True}
        except UserPickerError as error:
            self.send_json(400, {"code": "rng_preflight", "error": str(error)})
        except (ValueError, OSError, SyntaxError) as error:
            self.send_json(400, {"error": str(error)})
        else:
            self.send_json(200, result)

    def log_message(self, *_args):
        pass


class ConsoleServer(ThreadingHTTPServer):
    allow_reuse_address = sys.platform != "win32"

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--device", type=int, default=get("capture.device_id", 0))
    parser.add_argument("--script", type=Path, help="Trusted local Python file using ctx")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if args.script and not args.script.is_file():
        parser.error("指定的脚本文件不存在")

    with ConsoleServer((HOST, args.port), Handler) as server:
        server.authority = f"{HOST}:{server.server_port}"
        server.console = Console(args.device, args.script.resolve() if args.script else None)
        url = f"http://{server.authority}"
        print(f"PyEasyCon · {url}", flush=True)
        try:
            if not args.no_browser:
                webbrowser.open(url)
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.console.close()


if __name__ == "__main__":
    main()
