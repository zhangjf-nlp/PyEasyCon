"""Search launchable Ten Lines targets and rank them by the script's TV timing."""

from dataclasses import asdict
from itertools import islice
import json
import sys

from assets.game_text import CATEGORY_EN_TO_ZH, LOCATION_EN_TO_ZH, SPECIES_EN_TO_ZH, STATIC_POKEMON_MAP, WILD_CATEGORIES
from rng.config import GameSettings, RNGConfig, RNGSlot
from rng.tenlines import (
    HELD_BUTTON_OFFSETS, SearcherFilter, calibration_static, calibration_wild,
    get_contiguous_seed_list, load_frlg_seed_data,
)
from rng.tenlines_utils import (
    ENCOUNTER_TYPE_MAP, METHOD_NAMES, NATURES, enrich_slots_with_gender, get_encounter,
    get_personal, get_species_id, get_species_name, load_frlg_encounters,
    make_calibration_result, parse_method,
)
from run_rng_gui import compute_normal_ms_min


GAMES = {"fr_nx": "火红 · Switch", "lg_nx": "叶绿 · Switch"}
NATURE_ZH = dict(zip(NATURES, (
    "勤奋", "怕寂寞", "勇敢", "固执", "顽皮", "大胆", "坦率", "悠闲", "淘气", "乐天",
    "胆小", "急躁", "认真", "爽朗", "天真", "内敛", "慢吞吞", "冷静", "害羞", "马虎",
    "温和", "温顺", "自大", "慎重", "浮躁",
), strict=True))
RESULT_LIMIT = 50
SEED_BIAS = -4000
ADVANCE_BIAS = -10000
OVERHEAD_MS = 10150  # Seed hold, menu confirmation and TV open/close waits.


def catalog(game):
    if not isinstance(game, str) or game not in GAMES:
        raise ValueError("请选择支持的游戏版本")
    wild = {category: {} for category in WILD_CATEGORIES}
    for (location, category), encounter in sorted(load_frlg_encounters(game).items()):
        if category in wild:
            wild[category][location] = sorted({get_species_name(slot["species"]) for slot in encounter["slots"]})
    static = {key: list(pokemon) for key, pokemon in STATIC_POKEMON_MAP.items()}
    static["GameCorner"].remove("Pinsir" if game == "fr_nx" else "Scyther")
    return {"wild": {name: rows for name, rows in wild.items() if rows},
            "static": static, "natures": NATURES, "games": GAMES,
            "zh": {"category": CATEGORY_EN_TO_ZH, "location": LOCATION_EN_TO_ZH,
                   "pokemon": SPECIES_EN_TO_ZH, "nature": NATURE_ZH}}


def bounded_int(data, name, low, high):
    value = data.get(name)
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name} 必须是 {low} 到 {high} 之间的整数")
    return value


def launch_seeds(game, sound, mode, include_blackout):
    seed_data = load_frlg_seed_data(game)
    sounds = ("mono", "stereo") if sound == "any" else (sound,)
    extras = ["none"]
    if include_blackout:
        extras.extend(extra for bm, extra, _ in HELD_BUTTON_OFFSETS.get(game, ())
                      if bm == mode and extra in {"blackout_l", "blackout_r"})
    by_seed = {}
    for audio in sounds:
        for button in ("a", "start", "l") if mode == "a" else ("a", "start"):
            for extra in extras:
                settings = GameSettings(audio, mode, button, extra)
                for entry in get_contiguous_seed_list(seed_data, settings.setting_key, game, extra):
                    # For identical initial RNG states, retain the shortest startup.
                    # Carry the normal boot over a blackout in case of a tie.
                    seed = entry["initial_seed"]
                    time = entry["seed_time"]
                    order = (time, extra != "none")
                    if seed not in by_seed or order < by_seed[seed][0]:
                        by_seed[seed] = (order, entry, settings)
    return sorted(by_seed.values(), key=lambda candidate: candidate[0])


def estimate_ms(cfg):
    schedule = cfg.schedule
    return schedule.seed_ms + schedule.advances_ms_tv + schedule.advances_ms_normal + OVERHEAD_MS


def find_targets(data):
    game = data.get("game")
    options = catalog(game)
    category, location, pokemon = (data.get(key) for key in ("category", "location", "pokemon"))
    if not all(isinstance(value, str) for value in (category, location, pokemon)):
        raise ValueError("请选择遇敌类型、地点和宝可梦")
    wild = category in options["wild"]
    allowed = options["wild"][category].get(location, []) if wild else options["static"].get(category, [])
    if pokemon not in allowed or (not wild and location != category):
        raise ValueError("宝可梦与当前版本或地点不匹配")
    tid = bounded_int(data, "TID", 0, 65535)
    sid = bounded_int(data, "SID", 0, 65535)
    max_ms = bounded_int(data, "minutes", 2, 5) * 60000
    sound, mode = data.get("sound", "mono"), data.get("mode", "h")
    if sound not in ("mono", "stereo", "any") or mode not in ("a", "h", "r"):
        raise ValueError("请选择有效的声音和按键模式")
    nature = data.get("nature")
    if nature is not None and nature not in NATURES:
        raise ValueError("请选择有效的性格")
    minimum_ivs = data.get("minimum_ivs", [0] * 6)
    if not isinstance(minimum_ivs, list) or len(minimum_ivs) != 6 or any(
            type(iv) is not int or not 0 <= iv <= 31 for iv in minimum_ivs):
        raise ValueError("最低个体值需按 HP/攻击/防御/特攻/特防/速度填写六个 0–31 的整数")
    min_perfect = bounded_int({"min_perfect": data.get("min_perfect", 0)}, "min_perfect", 0, 6)

    method = "All Wild Methods" if wild else "Static 1"
    methods, _ = parse_method(method)
    normal_min = compute_normal_ms_min(category, pokemon, location)
    species = get_species_id(pokemon)
    encounter = get_encounter(location, category, game) if wild else None
    enrich_slots_with_gender(encounter)
    slots = encounter["slots"] if encounter else []
    filter_obj = SearcherFilter(
        natures={NATURES.index(nature)} if nature else None, shiny=3,
        iv_min=minimum_ivs, iv_max=[31] * 6,
        slots=[index for index, slot in enumerate(slots) if slot["species"] == species] if wild else None,
    )
    candidates = launch_seeds(game, sound, mode, data.get("blackout") is True)
    targets = {}

    def rank(pair):
        row, cfg = pair
        return estimate_ms(cfg), cfg.game_settings.extra_button != "none", row.seed, row.advances

    def scan(batch, max_advances, cutoff):
        if max_advances < 10000:
            return
        entries = [entry for _, entry, _ in batch]
        settings_by_seed = {entry["initial_seed"]: settings for _, entry, settings in batch}
        for gen_method in methods:
            if wild:
                hits = calibration_wild(entries, 10000, max_advances, 0, gen_method, tid ^ sid, slots,
                                        encounter_type=ENCOUNTER_TYPE_MAP[category], filter_obj=filter_obj)
            else:
                hits = calibration_static(entries, 10000, max_advances, 0, gen_method, tid ^ sid,
                                          gender_ratio=get_personal(species, game)["gender"], filter_obj=filter_obj)
            for hit in hits:
                if min_perfect and hit["ivs"].count(31) < min_perfect:
                    continue
                seed = hit["initial_seed"]
                row = make_calibration_result(hit, seed)
                cfg = RNGConfig(
                    game_version=game, trainer_id=tid, secret_id=sid, game_settings=settings_by_seed[seed],
                    pokemon_species=pokemon, rng_category=category, rng_location=location,
                    rng_method=method, target=RNGSlot(seed, row.seed_time, row.advances),
                    seed_bias=SEED_BIAS, advances_bias=ADVANCE_BIAS, normal_ms_min=normal_min,
                )
                if estimate_ms(cfg) > cutoff:
                    continue
                identity = (row.pid, hit["ivs"], row.level)
                choice = (row, cfg)
                if identity not in targets or rank(choice) < rank(targets[identity]):
                    targets[identity] = choice

    # A small initial search often fills the list and tightens the bound
    # before the first full scan. Sparse filters still use the full time budget.
    if candidates:
        scan(candidates[:12], 80000, max_ms)
        targets = dict(sorted(targets.items(), key=lambda item: rank(item[1]))[:RESULT_LIMIT])
    source = iter(candidates)
    while batch := list(islice(source, 12)):
        cutoff = max(estimate_ms(cfg) for _, cfg in targets.values()) if len(targets) == RESULT_LIMIT else max_ms
        first_seed_ms = int((batch[0][0][0] - SEED_BIAS) / RNGConfig.fps_seed * 1000)
        remaining = cutoff - first_seed_ms - OVERHEAD_MS
        # Derive the upper bound with the rest of the budget at TV speed.
        max_advances = int((remaining - normal_min) * RNGConfig.fps_tv / 1000
                           + 2 * normal_min * RNGConfig.fps_normal / 1000 + ADVANCE_BIAS) + 1
        if max_advances < 10000:
            break
        scan(batch, max_advances, cutoff)
        targets = dict(sorted(targets.items(), key=lambda item: rank(item[1]))[:RESULT_LIMIT])
    return sorted(targets.values(), key=rank)


def describe_target(row, cfg):
    return {"seed": row.seed, "seed_time": row.seed_time, "advances": row.advances,
            "nature": row.nature, "shiny": row.shiny, "ivs": asdict(row.ivs),
            "level": row.level, "method": METHOD_NAMES.get(row.method, str(row.method)),
            "wait": round(estimate_ms(cfg) / 1000, 1),
            "settings": str(cfg.game_settings), "blackout": cfg.game_settings.extra_button != "none"}


def main():
    # Machine-readable worker interface. pygame's import banner precedes the last line.
    try:
        results = find_targets(json.load(sys.stdin))
    except (ValueError, KeyError, NotImplementedError) as error:
        print(json.dumps({"error": str(error)}))
        return
    print(json.dumps({"targets": [
        {"result": describe_target(row, cfg), "config": {
            "game_version": cfg.game_version, "trainer_id": cfg.trainer_id,
            "secret_id": cfg.secret_id, "game_settings": str(cfg.game_settings),
            "pokemon_species": cfg.pokemon_species, "rng_category": cfg.rng_category,
            "rng_location": cfg.rng_location, "rng_method": cfg.rng_method,
            "seed_bias": cfg.seed_bias, "advances_bias": cfg.advances_bias,
            "normal_ms_min": cfg.normal_ms_min,
            "seed_hex": cfg.target.seed_hex, "seed_time": cfg.target.seed_time,
            "advances": cfg.target.advances,
        }} for row, cfg in results
    ]}))


if __name__ == "__main__":
    main()
