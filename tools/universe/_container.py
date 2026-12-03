"""The framing UPC1 and SBF1 share: magic, header length, JSON header.

    offset  bytes  content
    0       4      magic (ASCII)
    4       4      uint32 LE  H = header length in bytes, a multiple of 4
    8       H      UTF-8 JSON object, padded at the end with spaces (0x20)
    8+H     ...    body, defined by the format

Because 8 + H is a multiple of 4, the body starts 4-byte aligned.
"""

import json
import struct


class FormatError(ValueError):
    """A file does not follow its format. Readers raise nothing else."""


def canonical_json(obj) -> str:
    """The one JSON spelling writers use: compact, key order as given,
    UTF-8 (no \\u escapes), NaN and Infinity refused."""
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def pack_header(magic: bytes, header: dict) -> bytes:
    """magic + H + the header padded with spaces to a multiple of 4."""
    if len(magic) != 4:
        raise ValueError('magic must be 4 bytes')
    text = canonical_json(header).encode('utf-8')
    text += b' ' * (-len(text) % 4)
    return magic + struct.pack('<I', len(text)) + text


def _no_duplicates(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise FormatError(f'header repeats the key "{key}"')
        out[key] = value
    return out


def _no_constants(name):
    raise FormatError(f'header contains {name}, which is not JSON')


def unpack_header(buf, magic: bytes):
    """Return (header dict, offset of the body). Raises FormatError."""
    buf = memoryview(buf)
    if len(buf) < 8:
        raise FormatError('truncated: no room for the magic and header length')
    got = bytes(buf[:4])
    if got != magic:
        raise FormatError(f'bad magic {got!r}, expected {magic!r}')
    (hlen,) = struct.unpack_from('<I', buf, 4)
    if hlen == 0 or hlen % 4:
        raise FormatError(f'header length {hlen} is not a positive multiple of 4')
    if 8 + hlen > len(buf):
        raise FormatError(f'truncated: header says {hlen} bytes, file has {len(buf) - 8} after the prefix')
    raw = bytes(buf[8:8 + hlen]).rstrip(b' ')
    if not (raw.startswith(b'{') and raw.endswith(b'}')):
        raise FormatError('header is not a JSON object padded with spaces')
    try:
        header = json.loads(raw.decode('utf-8'), object_pairs_hook=_no_duplicates,
                            parse_constant=_no_constants)
    except UnicodeDecodeError as err:
        raise FormatError(f'header is not UTF-8: {err}') from None
    except json.JSONDecodeError as err:
        raise FormatError(f'header is not JSON: {err}') from None
    return header, 8 + hlen


# ---------------------------------------------------------------- fields ---
# Small checks shared by the header validators. Each raises FormatError with
# the field named, so a builder sees which value was wrong.

def need_keys(obj: dict, required, what='header'):
    """Every required field is present. Fields beyond them are allowed: a
    reader ignores what it does not know and a writer passes it through."""
    missing = [k for k in required if k not in obj]
    if missing:
        raise FormatError(f'{what} is missing {", ".join(missing)}')


def only_keys(obj: dict, required, optional=(), what='object'):
    """Exactly the required fields, plus any of the optional ones."""
    need_keys(obj, required, what)
    unknown = [k for k in obj if k not in required and k not in optional]
    if unknown:
        raise FormatError(f'{what} has unknown field(s) {", ".join(unknown)}')


def merge_extra(header: dict, extra, what='header') -> dict:
    """Add a writer's extra fields to a header, refusing to overwrite one the
    format defines."""
    for key, value in (extra or {}).items():
        if key in header:
            raise ValueError(f'extra field "{key}" would overwrite a field the {what} defines')
        header[key] = value
    return header


def is_int(x) -> bool:
    return isinstance(x, int) and not isinstance(x, bool)


def is_number(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x == x and abs(x) != float('inf')


def need_int(x, what, lo=None, hi=None):
    if not is_int(x) or (lo is not None and x < lo) or (hi is not None and x > hi):
        raise FormatError(f'{what} must be an integer{_range(lo, hi)}, got {x!r}')
    return x


def need_number(x, what, lo=None, hi=None):
    if not is_number(x) or (lo is not None and x < lo) or (hi is not None and x > hi):
        raise FormatError(f'{what} must be a finite number{_range(lo, hi)}, got {x!r}')
    return x


def need_str(x, what, pattern=None):
    if not isinstance(x, str) or not x.strip():
        raise FormatError(f'{what} must be a non-empty string, got {x!r}')
    if pattern is not None and not pattern.fullmatch(x):
        raise FormatError(f'{what} {x!r} does not match {pattern.pattern}')
    return x


def need_choice(x, choices, what):
    if not isinstance(x, str) or x not in choices:
        raise FormatError(f'{what} must be one of {", ".join(choices)}, got {x!r}')
    return x


def need_bool(x, what):
    if not isinstance(x, bool):
        raise FormatError(f'{what} must be true or false, got {x!r}')
    return x


def need_vec3(x, what):
    if not isinstance(x, list) or len(x) != 3 or not all(is_number(c) for c in x):
        raise FormatError(f'{what} must be three finite numbers, got {x!r}')
    return x


def _range(lo, hi):
    if lo is not None and hi is not None:
        return f' in [{lo}, {hi}]'
    if lo is not None:
        return f' >= {lo}'
    if hi is not None:
        return f' <= {hi}'
    return ''
