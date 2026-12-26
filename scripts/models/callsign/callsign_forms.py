import re


CALLSIGN_PATTERN = re.compile(r"(?=.*[A-Z])[A-Z0-9]{1,3}[0-9][A-Z0-9]{1,4}")
COMMON_SUFFIXES = ("QRP", "MM")
OTHER_SUFFIXES = ("P", "M", "AM", "A", "R", "QRPP", *"0123456789")
SUFFIXES = COMMON_SUFFIXES + OTHER_SUFFIXES
PREFIXES = (
    "F", "DL", "G", "GM", "GW", "EI", "EA", "EA6", "EA8", "CT", "CT3",
    "I", "IS0", "HB9", "OE", "PA", "ON", "OZ", "LA", "SM", "OH", "SP",
    "OK", "SV", "9A", "K", "W", "VE", "KH6", "KL7", "JA", "BY", "VR2",
    "HL", "BV", "9M2", "9V1", "VK", "ZL", "ZS", "PY", "LU", "XE",
    *(f"{prefix}{area}" for prefix in ("B", "JA", "VE", "VK", "W") for area in range(10)),
)


def base_callsign(value: str) -> str | None:
    """Parse an uppercase [prefix/]call[/suffix] without stripping arbitrary tokens."""
    parts = value.split("/")
    if len(parts) > 1 and parts[0] in PREFIXES:
        parts.pop(0)
    if len(parts) == 2 and parts[-1] in SUFFIXES:
        parts.pop()
    if len(parts) != 1 or not CALLSIGN_PATTERN.fullmatch(parts[0]):
        return None
    return parts[0]
