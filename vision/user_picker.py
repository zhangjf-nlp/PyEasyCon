"""Single-frame check before starting a web RNG hunt."""

import base64
import json
import re


MODEL = "Qwen/Qwen3-VL-8B-Instruct"
PROMPT = """Inspect this screenshot of Nintendo Switch or Nintendo Switch 2.
Set picker=true only if the foreground is the system user picker for launching
software (for example, “Who's using the software?” or equivalent in any language).
The HOME menu, in-game UI, user settings, GameChat, and virtual game card
user pickers do not qualify.

In the launch picker, count only existing profiles in the foreground choice row,
left to right, starting at 1. Exclude background avatars and Add User (+).
Profiles and focus outlines can be rectangular or circular. Themes and idle
dimming can change their colors and brightness.
Find the unique focus outline around a profile (a border around a tile or a
ring around an avatar). Count the complete profiles to its left and add one.
Do not assume that the first profile is focused. An avatar's own colored
background or edge does not establish focus. Use null if unclear.

Return only JSON with picker (boolean), user_count (integer or null),
selected_index (one-based integer or null). Do not include account names."""


class UserPickerError(ValueError):
    """The console should ask the user to restore the launch picker."""


def check_user_picker(jpeg: bytes | None) -> None:
    if not jpeg:
        raise UserPickerError("没有可用的采集画面")

    import httpx
    from openai import OpenAI, OpenAIError
    from vision.vlm import get_provider

    provider = get_provider("siliconflow")
    if not provider.api_key:
        raise UserPickerError("未配置 SiliconFlow API Key，无法检查画面")
    image = base64.b64encode(jpeg).decode("ascii")
    try:
        transport = httpx.HTTPTransport(local_address="0.0.0.0")
        with httpx.Client(transport=transport, timeout=12, trust_env=False) as http:
            client = OpenAI(api_key=provider.api_key, base_url=provider.base_url,
                            http_client=http, timeout=12, max_retries=0)
            response = client.chat.completions.create(
                model=MODEL, temperature=0, max_tokens=256,
                messages=[{"role": "user", "content": [
                    {"type": "text", "text": PROMPT},
                    {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image}"}},
                ]}],
            )
    except (httpx.HTTPError, OpenAIError, ValueError) as error:
        raise UserPickerError(f"Qwen 画面检查未返回（{type(error).__name__}）") from None

    raw = (response.choices[0].message.content or "").strip() if response.choices else ""
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", raw, flags=re.DOTALL | re.IGNORECASE)
    try:
        result = json.loads(fenced[1] if fenced else raw)
    except ValueError:
        raise UserPickerError("Qwen 未返回有效判定") from None
    if not isinstance(result, dict) or result.get("picker") is not True:
        raise UserPickerError("未确认是启动软件的用户选择界面")
    count = result.get("user_count")
    if type(count) is not int or count < 2:
        raise UserPickerError("未确认画面中有至少两个已有用户")
    index = result.get("selected_index")
    if type(index) is not int or index != 1:
        raise UserPickerError("未确认焦点在最左侧的用户")
