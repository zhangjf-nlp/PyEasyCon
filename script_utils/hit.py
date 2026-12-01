import time

from easycon.context import ScriptContext
from easycon.controller import sleep
from rng.config import RNGConfig
from script_utils.navigation import at_user_selection, navigate_safari_zone


def hit_init_seed(ctx: ScriptContext, cfg: RNGConfig) -> bool:
    sb, eb = cfg.game_settings.seed_button, cfg.game_settings.extra_button
    EB = eb[-1].upper() if eb in ["blackout_r", "blackout_l"] else None
    SB = {"start": "PLUS", "a": "A", "l": "L"}[sb]
    time_start = time.time()
    ctx.press("A")
    time_end = time_start + cfg.schedule.seed_ms / 1000
    retry_at = time_start + 2.0
    while not ctx.search_label("FRLGCopyright", 90):
        now = time.time()
        if now > time_end:
            ctx.log("[RNG] 未在种子按键时限前看到版权画面")
            return False
        if retry_at is not None and now >= retry_at:
            retry_at = None
            if at_user_selection(ctx):
                ctx.log("[RNG] 用户选择界面仍在，重新确认启动并重新计时")
                time_start = time.time()
                ctx.press("A")
                time_end = time_start + cfg.schedule.seed_ms / 1000
        time.sleep(0.1)
    while ctx.search_label("FRLGCopyright", 90):
        if time.time() > time_end:
            ctx.log("[RNG] 版权画面未在种子按键时限前消失")
            return False
        time.sleep(0.1)
    ctx.log("[RNG] 版权画面已通过，等待种子按键")
    if cfg.seed_bias == cfg.advances_bias == 0:
        sleep(2.0)
        ctx.press("A")
        sleep(1.0)
        ctx.press("A")
    else:
        if EB:
            ctx.press(EB, 23000)
    sleep(0.0, end=time_end)
    ctx.press(SB, 4000)
    sleep(1.0)
    ctx.press("A")
    sleep(1.0)
    ctx.press("B")
    sleep(3.0)
    return True


def hit_tv_frame(ctx: ScriptContext, cfg: RNGConfig) -> None:
    ctx.press("Y")
    sleep(cfg.schedule.advances_ms_tv / 1000.0)
    ctx.press("B")
    sleep(1.0)


def hit_sweet_scent(ctx: ScriptContext, cfg: RNGConfig, end: float) -> None:
    ctx.press("X")
    sleep(1.0)
    for _ in range(2 if cfg.rng_location.startswith("Safari Zone") else 1):
        ctx.press("DOWN")
        sleep(0.5)
    ctx.press("A")
    sleep(2.0)
    ctx.press("A")
    sleep(1.5)
    ctx.press("DOWN")
    sleep(0.0, end)
    ctx.press("A")


def hit_rod(ctx: ScriptContext, cfg: RNGConfig, end: float) -> None:
    ctx.press("X")
    sleep(1.0)
    for _ in range(3 if cfg.rng_location.startswith("Safari Zone") else 2):
        ctx.press("DOWN")
        sleep(0.5)
    ctx.press("A")
    sleep(1.0)
    ctx.press("RIGHT")
    sleep(1.0)
    reversed = False
    for _ in range(30):
        if ctx.search_label(f"FRLG关键词选中CANCEL", 90):
            reversed = True
        if ctx.search_label(f"FRLG关键词{cfg.rng_category}选中", 80):
            break
        else:
            ctx.press("DOWN" if not reversed else "UP", duration_ms=100)
            sleep(0.3)
    else:
        ctx.log(f'未找到{cfg.rng_category}')
        return
    ctx.press("A")
    sleep(0.5)
    ctx.press("A")
    sleep(0.0, end)
    ctx.press("A")


def hit_game_corner(ctx: ScriptContext, cfg: RNGConfig, end: float) -> None:
    ctx.press("A")
    sleep(1.5)
    ctx.press("A")
    sleep(1.5)
    if cfg.game_version in ["fr_nx", "fr_nx2"]:
        pokemon_list = ["Abra", "Clefairy", "Dratini", "Scyther", "Porygon"]
    elif cfg.game_version in ["lg_nx", "lg_nx2"]:
        pokemon_list = ["Abra", "Clefairy", "Pinsir", "Dratini", "Porygon"]
    else:
        raise NotImplementedError(f"暂未支持的游戏版本：{cfg.game_version}")
    for pokemon in pokemon_list:
        if pokemon == cfg.pokemon_species:
            break
        ctx.press('DOWN')
        sleep(0.8)
    else:
        raise ValueError(f"该版本游戏厅无预期宝可梦：{cfg.game_version}-{cfg.pokemon_species}")
    ctx.press('A')
    sleep(0.0, end)
    ctx.press('A')
    sleep(3.0)
    ctx.press("B")


# Extra A presses needed before the timed interaction in hit_A.
# Used externally to compute normal_ms_min = 10000 + 3000 * extra_as.
EXTRA_A_PRESSES = {
    "Margicap": 3, "Lapras": 3, "Eevee": 0,                     # Gift
    "Hitmonchan": 1, "Hitmonlee": 1,
    "Snorlax": 1, "Electrode": 0, "Hypno": 6,                   # Stationary
    "Zapdos": 0, "Articuno": 0, "Moltres": 0, "Mewtwo": 1,      # Legend
    "Omanyte": 2, "Kabuto": 2, "Aerodactyl": 2,                 # Fossil
    "Deoxys": 0, "Lugia": 0, "Ho-Oh": 0,                        # Event
}


def hit_A(ctx: ScriptContext, cfg: RNGConfig, end: float) -> None:
    if cfg.rng_category == "RockSmash":
        extra_as = 1
    else:
        extra_as = EXTRA_A_PRESSES.get(cfg.pokemon_species, -1)
    if extra_as == -1:
        raise ValueError(f"{cfg.pokemon_species}暂未支持")
    for _ in range(extra_as):
        ctx.press("A")
        sleep(3.0)
    sleep(0.0, end)
    ctx.press("A")
    sleep(3.0)
    if cfg.pokemon_species == "Ho-Oh":
        ctx.press("UP", 3000)
    else:
        ctx.press("B")


def hit_normal_frame(ctx: ScriptContext, cfg: RNGConfig) -> bool:
    start = time.time()
    end = start + cfg.schedule.advances_ms_normal / 1000.0

    if cfg.rng_location.startswith("Safari Zone"):
        zone = cfg.rng_location.split()[-1].lower()
        category = "Rod" if cfg.rng_category.endswith("Rod") else cfg.rng_category
        navigate_safari_zone(ctx, f"{zone}_{category}")

    if cfg.rng_category in ["Grass", "Surfing"]:
        hit_sweet_scent(ctx, cfg, end)
    elif cfg.rng_category in ["OldRod", "GoodRod", "SuperRod"]:
        hit_rod(ctx, cfg, end)
    elif cfg.rng_category == "GameCorner":
        hit_game_corner(ctx, cfg, end)
    elif cfg.rng_category in ["Gift", "Stationary", "Legend", "Fossil", "Event", "RockSmash"]:
        hit_A(ctx, cfg, end)
    else:
        raise NotImplementedError(cfg.rng_category)
    return True


def hit(ctx: ScriptContext, cfg: RNGConfig) -> bool:
    ctx.log("--- RNG 流程启动 ---")
    if not hit_init_seed(ctx, cfg):
        return False
    if cfg.schedule.advances_ms_tv > 0:
        hit_tv_frame(ctx, cfg)
    if not hit_normal_frame(ctx, cfg):
        return False
    ctx.log("--- RNG 流程结束 ---")
    return True
