"""Minimum time for normal-speed encounter inputs."""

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


SAFARI_ZONE_EXTRA_MS = {
    ("Safari Zone Center", "Grass"):   16000,
    ("Safari Zone Center", "Surfing"): 23000,
    ("Safari Zone Center", "Rod"):     18000,
    ("Safari Zone East", "Grass"):     27000,
    ("Safari Zone East", "Surfing"):   39000,
    ("Safari Zone East", "Rod"):       33000,
    ("Safari Zone North", "Grass"):    31000,
    ("Safari Zone North", "Surfing"):  41000,
    ("Safari Zone North", "Rod"):      36000,
    ("Safari Zone West", "Grass"):     38000,
    ("Safari Zone West", "Surfing"):   45000,
    ("Safari Zone West", "Rod"):       40000,
}


def compute_normal_ms_min(category: str, pokemon: str, location: str = "") -> int:
    category = "Rod" if category.endswith("Rod") else category
    if location.startswith("Safari Zone"):
        safari_extra = SAFARI_ZONE_EXTRA_MS[(location, category)]
        return (15000 if category == "Rod" else 10000) + safari_extra
    elif category in ("Rod", "GameCorner"):
        return 15000
    elif category in ("Gift", "Stationary", "Legend", "Fossil", "Event"):
        extra = EXTRA_A_PRESSES.get(pokemon, 0)
        if pokemon == "Ho-Oh":
            extra += 2
        return 10000 + 3000 * max(extra, 0)
    elif category == "RockSmash":
        return 13000  # 碎岩：1 次额外 A 按键 (10000 + 3000 * 1)
    elif category in ("Grass", "Surfing"):
        return 10000
    else:
        raise NotImplementedError(category)
