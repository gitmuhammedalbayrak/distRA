"""Spreadsheet formula engine for distRA work sheets (#50).

Pure Python, no `eval`: formulas are tokenized and parsed into a small AST and then
interpreted with a fixed set of functions. Turkish and English function names are both
accepted (`TOPLA` = `SUM`), arguments may be separated by `;` or `,`.

`Workbook` keeps a dependency graph so a change recalculates only the cells that
depend on it, and reports circular references as `#DÖNGÜ!`.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any

# ----------------------------------------------------------------------------
# Errors and addresses
# ----------------------------------------------------------------------------


class FormulaSyntaxError(ValueError):
    """The formula text cannot be parsed."""


@dataclass(frozen=True)
class CellError:
    code: str

    def __str__(self) -> str:
        return self.code


DIV0 = CellError("#SAYI/0!")
VALUE = CellError("#DEĞER!")
REF = CellError("#BAŞV!")
NAME = CellError("#AD?")
NA = CellError("#YOK")
CIRC = CellError("#DÖNGÜ!")
NUM = CellError("#SAYI!")

EXCEL_ERROR_NAMES = {DIV0: "#DIV/0!", VALUE: "#VALUE!", REF: "#REF!", NAME: "#NAME?", NA: "#N/A", CIRC: "#REF!",
                     NUM: "#NUM!"}

MAX_ROWS = 1_048_576
MAX_COLS = 16_384
_ADDR_RE = re.compile(r"^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$")


def col_to_index(letters: str) -> int:
    idx = 0
    for ch in letters.upper():
        idx = idx * 26 + (ord(ch) - 64)
    return idx


def index_to_col(idx: int) -> str:
    out = ""
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        out = chr(65 + rem) + out
    return out


def parse_address(addr: str) -> tuple[int, int]:
    """'B12' -> (col 2, row 12). Raises ValueError on a bad address."""
    m = _ADDR_RE.match(addr.strip())
    if not m:
        raise ValueError(f"Geçersiz hücre adresi: {addr!r}")
    col, row = col_to_index(m.group(1)), int(m.group(2))
    if not (1 <= col <= MAX_COLS and 1 <= row <= MAX_ROWS):
        raise ValueError(f"Hücre adresi sınır dışında: {addr!r}")
    return col, row


def normalize_address(addr: str) -> str:
    col, row = parse_address(addr)
    return f"{index_to_col(col)}{row}"


CellKey = tuple[str, str]  # (sheet name, "A1")


# ----------------------------------------------------------------------------
# Tokenizer
# ----------------------------------------------------------------------------
_TOKEN_RE = re.compile(
    r"""
    (?P<ws>\s+)
  | (?P<string>"(?:[^"]|"")*")
  | (?P<sheetref>(?:'(?:[^']|'')+'|[^\W\d][\w.]*)!\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?)
  | (?P<range>\$?[A-Za-z]{1,3}\$?\d+:\$?[A-Za-z]{1,3}\$?\d+)
  | (?P<number>(?:\d+(?:[.]\d*)?|[.]\d+)(?:[eE][+-]?\d+)?(?![A-Za-z_]))
  | (?P<cell>\$?[A-Za-z]{1,3}\$?\d+(?![\w(]))
  | (?P<error>\#[A-ZÇĞİÖŞÜa-zçğıöşü/0-9]+[!?]?)
  | (?P<name>[^\W\d][\w.]*)
  | (?P<op><>|<=|>=|[-+*/^&=<>%(),;])
    """,
    re.VERBOSE | re.UNICODE,
)


@dataclass
class Token:
    kind: str
    text: str


_TR_NUMBER_RE = re.compile(r"(?:\d+(?:[.,]\d+)?|,\d+)(?:[eE][+-]?\d+)?(?![A-Za-z_\d])")


def _uses_semicolons(text: str) -> bool:
    """Turkish-style formulas separate arguments with ';' and may use ',' as the decimal mark."""
    bare = re.sub(r'"(?:[^"]|"")*"', "", text)
    # With ';' the formula is Turkish-style. Without any call there is no argument list,
    # so a comma between digits can only be a decimal mark (=A1*1,2).
    return ";" in bare or "(" not in bare


def tokenize(text: str) -> list[Token]:
    tokens: list[Token] = []
    pos = 0
    comma_decimal = _uses_semicolons(text)
    while pos < len(text):
        if comma_decimal and text[pos].isdigit() or (comma_decimal and text[pos] == "," and pos + 1 < len(text)
                                                       and text[pos + 1].isdigit() and tokens
                                                       and tokens[-1].kind == "op" and tokens[-1].text != ")"):
            tm = _TR_NUMBER_RE.match(text, pos)
            if tm and not (pos > 0 and (text[pos - 1].isalpha() or text[pos - 1] == "$")):
                tokens.append(Token("number", tm.group()))
                pos = tm.end()
                continue
        m = _TOKEN_RE.match(text, pos)
        if not m:
            raise FormulaSyntaxError(f"Beklenmeyen karakter: {text[pos]!r} (konum {pos + 1})")
        kind = m.lastgroup or ""
        if kind != "ws":
            tokens.append(Token(kind, m.group()))
        pos = m.end()
    return tokens


# ----------------------------------------------------------------------------
# Parser -> AST (tuples)
# ----------------------------------------------------------------------------
# ("num", float) ("str", s) ("bool", b) ("err", CellError) ("ref", sheet|None, "A1")
# ("range", sheet|None, "A1", "B3") ("un", op, x) ("bin", op, a, b) ("pct", x) ("call", NAME, [args])
_BINARY_PRECEDENCE = {"=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4,
                      "^": 5}
_TRUE_NAMES = {"DOĞRU", "DOGRU", "TRUE"}
_FALSE_NAMES = {"YANLIŞ", "YANLIS", "FALSE"}


def _split_sheet(text: str) -> tuple[str, str]:
    sheet, _, ref = text.rpartition("!")
    if sheet.startswith("'") and sheet.endswith("'"):
        sheet = sheet[1:-1].replace("''", "'")
    return sheet, ref


class _Parser:
    def __init__(self, tokens: list[Token]) -> None:
        self.tokens = tokens
        self.i = 0

    def peek(self) -> Token | None:
        return self.tokens[self.i] if self.i < len(self.tokens) else None

    def take(self) -> Token:
        tok = self.peek()
        if tok is None:
            raise FormulaSyntaxError("Formül beklenmedik biçimde bitti.")
        self.i += 1
        return tok

    def expect(self, text: str) -> None:
        tok = self.take()
        if tok.text != text:
            raise FormulaSyntaxError(f"'{text}' bekleniyordu, '{tok.text}' bulundu.")

    def parse(self) -> Any:
        node = self.expr(0)
        if self.peek() is not None:
            raise FormulaSyntaxError(f"Fazladan ifade: '{self.peek().text}'")  # type: ignore[union-attr]
        return node

    def expr(self, min_prec: int) -> Any:
        left = self.unary()
        while True:
            tok = self.peek()
            if tok is None or tok.kind != "op" or tok.text not in _BINARY_PRECEDENCE:
                return left
            prec = _BINARY_PRECEDENCE[tok.text]
            if prec < min_prec:
                return left
            self.take()
            right = self.expr(prec + (0 if tok.text == "^" else 1))
            left = ("bin", tok.text, left, right)

    def unary(self) -> Any:
        tok = self.peek()
        if tok is not None and tok.kind == "op" and tok.text in ("+", "-"):
            self.take()
            return ("un", tok.text, self.unary())
        return self.postfix()

    def postfix(self) -> Any:
        node = self.primary()
        while (tok := self.peek()) is not None and tok.text == "%":
            self.take()
            node = ("pct", node)
        return node

    def primary(self) -> Any:
        tok = self.take()
        if tok.kind == "number":
            return ("num", float(tok.text.replace(",", ".")))
        if tok.kind == "string":
            return ("str", tok.text[1:-1].replace('""', '"'))
        if tok.kind == "error":
            return ("err", CellError(tok.text.upper()))
        if tok.kind == "cell":
            return ("ref", None, normalize_address(tok.text.replace("$", "")))
        if tok.kind == "range":
            a, b = tok.text.replace("$", "").split(":")
            return ("range", None, normalize_address(a), normalize_address(b))
        if tok.kind == "sheetref":
            sheet, ref = _split_sheet(tok.text)
            ref = ref.replace("$", "")
            if ":" in ref:
                a, b = ref.split(":")
                return ("range", sheet, normalize_address(a), normalize_address(b))
            return ("ref", sheet, normalize_address(ref))
        if tok.kind == "name":
            upper = _upper_tr(tok.text)
            nxt = self.peek()
            if nxt is not None and nxt.text == "(":
                self.take()
                args: list[Any] = []
                if self.peek() is not None and self.peek().text == ")":  # type: ignore[union-attr]
                    self.take()
                    return ("call", upper, args)
                while True:
                    if self.peek() is not None and self.peek().text in (";", ","):  # type: ignore[union-attr]
                        args.append(("blank",))
                    else:
                        args.append(self.expr(0))
                    sep = self.take()
                    if sep.text == ")":
                        return ("call", upper, args)
                    if sep.text not in (";", ","):
                        raise FormulaSyntaxError(f"';' veya ')' bekleniyordu, '{sep.text}' bulundu.")
            if upper in _TRUE_NAMES:
                return ("bool", True)
            if upper in _FALSE_NAMES:
                return ("bool", False)
            return ("name", upper)
        if tok.text == "(":
            node = self.expr(0)
            self.expect(")")
            return node
        raise FormulaSyntaxError(f"Beklenmeyen simge: '{tok.text}'")


def _upper_tr(text: str) -> str:
    return text.replace("i", "İ").replace("ı", "I").upper()


MAX_FORMULA_LENGTH = 8192


def parse_formula(text: str) -> Any:
    """Parse a formula (with or without the leading '=') into an AST."""
    body = text[1:] if text.startswith("=") else text
    if len(body) > MAX_FORMULA_LENGTH:
        raise FormulaSyntaxError("Formül çok uzun.")
    if not body.strip():
        raise FormulaSyntaxError("Boş formül.")
    return _Parser(tokenize(body)).parse()


def references(ast: Any, default_sheet: str) -> Iterable[CellKey]:
    """Every cell a formula reads, ranges expanded."""
    kind = ast[0]
    if kind == "ref":
        yield (ast[1] or default_sheet, ast[2])
    elif kind == "range":
        sheet = ast[1] or default_sheet
        c1, r1 = parse_address(ast[2])
        c2, r2 = parse_address(ast[3])
        for c in range(min(c1, c2), max(c1, c2) + 1):
            col = index_to_col(c)
            for r in range(min(r1, r2), max(r1, r2) + 1):
                yield (sheet, f"{col}{r}")
    elif kind in ("un", "pct"):
        yield from references(ast[-1], default_sheet)
    elif kind == "bin":
        yield from references(ast[2], default_sheet)
        yield from references(ast[3], default_sheet)
    elif kind == "call":
        for arg in ast[2]:
            yield from references(arg, default_sheet)


# ----------------------------------------------------------------------------
# Values and functions
# ----------------------------------------------------------------------------
EXCEL_EPOCH = date(1899, 12, 30)


@dataclass
class RangeValue:
    rows: list[list[Any]]

    def flat(self) -> list[Any]:
        return [v for row in self.rows for v in row]


def _num(v: Any) -> float | CellError:
    if isinstance(v, CellError):
        return v
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if v is None or v == "":
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        try:
            return float(v.replace(",", ".")) if v.count(",") <= 1 and "." not in v else float(v)
        except ValueError:
            return VALUE
    return VALUE


def _text(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "DOĞRU" if v else "YANLIŞ"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def _truthy(v: Any) -> bool | CellError:
    if isinstance(v, CellError):
        return v
    if isinstance(v, bool):
        return v
    if isinstance(v, str):
        up = _upper_tr(v)
        if up in _TRUE_NAMES:
            return True
        if up in _FALSE_NAMES:
            return False
        return VALUE
    n = _num(v)
    return n if isinstance(n, CellError) else n != 0


def _numbers(args: list[Any]) -> list[float] | CellError:
    """Numbers from arguments: ranges skip text/blank, direct arguments are coerced (Excel rules)."""
    out: list[float] = []
    for a in args:
        if isinstance(a, RangeValue):
            for v in a.flat():
                if isinstance(v, CellError):
                    return v
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    out.append(float(v))
        else:
            n = _num(a)
            if isinstance(n, CellError):
                return n
            out.append(n)
    return out


def _criteria(crit: Any) -> Callable[[Any], bool]:
    if isinstance(crit, (int, float)) and not isinstance(crit, bool):
        return lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and float(v) == float(crit)
    text = _text(crit)
    m = re.match(r"^(<=|>=|<>|<|>|=)?(.*)$", text, re.S)
    assert m
    op, rhs = m.group(1) or "=", m.group(2)
    try:
        num = float(rhs.replace(",", "."))
        is_num = True
    except ValueError:
        num, is_num = 0.0, False

    def check(v: Any) -> bool:
        if is_num and isinstance(v, (int, float)) and not isinstance(v, bool):
            a, b = float(v), num
        else:
            if is_num and op not in ("=", "<>"):
                return False
            a, b = _upper_tr(_text(v)), _upper_tr(rhs)  # type: ignore[assignment]
            if op in ("=", "<>") and ("*" in rhs or "?" in rhs):
                pattern = "^" + re.escape(_upper_tr(rhs)).replace(r"\*", ".*").replace(r"\?", ".") + "$"
                hit = re.match(pattern, str(a)) is not None
                return hit if op == "=" else not hit
        return {"=": a == b, "<>": a != b, "<": a < b, ">": a > b, "<=": a <= b, ">=": a >= b}[op]  # type: ignore[operator]

    return check


def _to_date(v: Any) -> date | CellError:
    if isinstance(v, str):
        try:
            return date.fromisoformat(v[:10])
        except ValueError:
            return VALUE
    n = _num(v)
    if isinstance(n, CellError):
        return n
    return EXCEL_EPOCH + timedelta(days=int(n))


def _serial(d: date) -> float:
    return float((d - EXCEL_EPOCH).days)


def _round(x: float, digits: int) -> float:
    q = 10.0 ** digits
    return math.floor(abs(x) * q + 0.5) / q * (1 if x >= 0 else -1)


def _fn_sum(args: list[Any]) -> Any:
    nums = _numbers(args)
    return nums if isinstance(nums, CellError) else sum(nums)


def _fn_average(args: list[Any]) -> Any:
    nums = _numbers(args)
    if isinstance(nums, CellError):
        return nums
    return sum(nums) / len(nums) if nums else DIV0


def _fn_min(args: list[Any]) -> Any:
    nums = _numbers(args)
    return nums if isinstance(nums, CellError) else (min(nums) if nums else 0.0)


def _fn_max(args: list[Any]) -> Any:
    nums = _numbers(args)
    return nums if isinstance(nums, CellError) else (max(nums) if nums else 0.0)


def _fn_count(args: list[Any]) -> Any:
    n = 0
    for a in args:
        vals = a.flat() if isinstance(a, RangeValue) else [a]
        n += sum(1 for v in vals if isinstance(v, (int, float)) and not isinstance(v, bool))
    return float(n)


def _fn_counta(args: list[Any]) -> Any:
    n = 0
    for a in args:
        vals = a.flat() if isinstance(a, RangeValue) else [a]
        n += sum(1 for v in vals if v not in (None, ""))
    return float(n)


def _fn_round(args: list[Any]) -> Any:
    if len(args) not in (1, 2):
        return VALUE
    x = _num(args[0])
    d = _num(args[1]) if len(args) == 2 else 0.0
    if isinstance(x, CellError):
        return x
    if isinstance(d, CellError):
        return d
    return _round(x, int(d))


def _fn_abs(args: list[Any]) -> Any:
    x = _num(args[0]) if len(args) == 1 else VALUE
    return x if isinstance(x, CellError) else abs(x)


def _fn_countif(args: list[Any]) -> Any:
    if len(args) != 2 or not isinstance(args[0], RangeValue):
        return VALUE
    check = _criteria(args[1])
    return float(sum(1 for v in args[0].flat() if check(v)))


def _fn_sumif(args: list[Any]) -> Any:
    if len(args) not in (2, 3) or not isinstance(args[0], RangeValue):
        return VALUE
    check = _criteria(args[1])
    crit_vals = args[0].flat()
    sum_vals = args[2].flat() if len(args) == 3 and isinstance(args[2], RangeValue) else crit_vals
    total = 0.0
    for c, s in zip(crit_vals, sum_vals, strict=False):
        if check(c) and isinstance(s, (int, float)) and not isinstance(s, bool):
            total += float(s)
    return total


def _fn_vlookup(args: list[Any]) -> Any:
    if len(args) not in (3, 4) or not isinstance(args[1], RangeValue):
        return VALUE
    key, table = args[0], args[1].rows
    col = _num(args[2])
    if isinstance(col, CellError):
        return col
    approx = True if len(args) == 3 else _truthy(args[3])
    if isinstance(approx, CellError):
        return approx
    ci = int(col)
    if ci < 1 or (table and ci > len(table[0])):
        return REF
    if not approx:
        for row in table:
            if _upper_tr(_text(row[0])) == _upper_tr(_text(key)) if not isinstance(key, (int, float)) else (
                    isinstance(row[0], (int, float)) and float(row[0]) == float(key)):
                return row[ci - 1]
        return NA
    found = None
    for row in table:
        v = row[0]
        try:
            if (float(v) if isinstance(key, (int, float)) else _upper_tr(_text(v))) <= (  # type: ignore[operator]
                    float(key) if isinstance(key, (int, float)) else _upper_tr(_text(key))):
                found = row
            else:
                break
        except (TypeError, ValueError):
            continue
    return found[ci - 1] if found is not None else NA


def _fn_concat(args: list[Any]) -> Any:
    parts: list[str] = []
    for a in args:
        for v in a.flat() if isinstance(a, RangeValue) else [a]:
            if isinstance(v, CellError):
                return v
            parts.append(_text(v))
    return "".join(parts)


def _fn_and(args: list[Any]) -> Any:
    vals = [v for a in args for v in (a.flat() if isinstance(a, RangeValue) else [a]) if v not in (None, "")]
    result = True
    for v in vals:
        t = _truthy(v)
        if isinstance(t, CellError):
            return t
        result = result and t
    return result


def _fn_or(args: list[Any]) -> Any:
    vals = [v for a in args for v in (a.flat() if isinstance(a, RangeValue) else [a]) if v not in (None, "")]
    result = False
    for v in vals:
        t = _truthy(v)
        if isinstance(t, CellError):
            return t
        result = result or t
    return result


def _fn_not(args: list[Any]) -> Any:
    t = _truthy(args[0]) if len(args) == 1 else VALUE
    return t if isinstance(t, CellError) else (not t)


def _fn_today(args: list[Any]) -> Any:
    return _serial(date.today()) if not args else VALUE


def _fn_date(args: list[Any]) -> Any:
    if len(args) != 3:
        return VALUE
    nums = [_num(a) for a in args]
    for n in nums:
        if isinstance(n, CellError):
            return n
    y, m, d = (int(n) for n in nums)  # type: ignore[arg-type]
    try:
        y += (m - 1) // 12
        m = (m - 1) % 12 + 1
        return _serial(date(y, m, 1) + timedelta(days=d - 1))
    except (ValueError, OverflowError):
        return NUM


def _date_part(part: str) -> Callable[[list[Any]], Any]:
    def fn(args: list[Any]) -> Any:
        if len(args) != 1:
            return VALUE
        d = _to_date(args[0])
        return d if isinstance(d, CellError) else float(getattr(d, part))
    return fn


def _fn_days(args: list[Any]) -> Any:
    if len(args) != 2:
        return VALUE
    a, b = _to_date(args[0]), _to_date(args[1])
    if isinstance(a, CellError):
        return a
    if isinstance(b, CellError):
        return b
    return float((a - b).days)


def _fn_iferror(args: list[Any]) -> Any:
    if len(args) != 2:
        return VALUE
    return args[1] if isinstance(args[0], CellError) else args[0]


# Canonical (English, as stored in XLSX) -> implementation. IF/IFERROR are lazy, handled in the evaluator.
FUNCTIONS: dict[str, Callable[[list[Any]], Any]] = {
    "SUM": _fn_sum, "AVERAGE": _fn_average, "MIN": _fn_min, "MAX": _fn_max, "COUNT": _fn_count,
    "COUNTA": _fn_counta, "ROUND": _fn_round, "ABS": _fn_abs, "COUNTIF": _fn_countif, "SUMIF": _fn_sumif,
    "VLOOKUP": _fn_vlookup, "CONCAT": _fn_concat, "AND": _fn_and, "OR": _fn_or, "NOT": _fn_not,
    "TODAY": _fn_today, "DATE": _fn_date, "YEAR": _date_part("year"), "MONTH": _date_part("month"),
    "DAY": _date_part("day"), "DAYS": _fn_days, "IFERROR": _fn_iferror,
}
LAZY_FUNCTIONS = {"IF"}

TURKISH_NAMES: dict[str, str] = {
    "TOPLA": "SUM", "ORTALAMA": "AVERAGE", "MİN": "MIN", "MAK": "MAX", "MAKS": "MAX", "BAĞ_DEĞ_SAY": "COUNT",
    "SAY": "COUNT", "BAĞ_DEĞ_DOLU_SAY": "COUNTA", "DOLUSAY": "COUNTA", "YUVARLA": "ROUND", "MUTLAK": "ABS",
    "EĞERSAY": "COUNTIF", "ETOPLA": "SUMIF", "EĞERTOPLA": "SUMIF", "DÜŞEYARA": "VLOOKUP", "BİRLEŞTİR": "CONCAT",
    "VE": "AND", "YADA": "OR", "DEĞİL": "NOT", "BUGÜN": "TODAY", "TARİH": "DATE", "YIL": "YEAR", "AY": "MONTH",
    "GÜN": "DAY", "GÜNSAY": "DAYS", "EĞERHATA": "IFERROR", "EĞER": "IF",
}
ENGLISH_TO_TURKISH = {"SUM": "TOPLA", "AVERAGE": "ORTALAMA", "MIN": "MİN", "MAX": "MAK", "COUNT": "BAĞ_DEĞ_SAY",
                      "COUNTA": "BAĞ_DEĞ_DOLU_SAY", "ROUND": "YUVARLA", "ABS": "MUTLAK", "COUNTIF": "EĞERSAY",
                      "SUMIF": "ETOPLA", "VLOOKUP": "DÜŞEYARA", "CONCAT": "BİRLEŞTİR", "AND": "VE", "OR": "YADA",
                      "NOT": "DEĞİL", "TODAY": "BUGÜN", "DATE": "TARİH", "YEAR": "YIL", "MONTH": "AY", "DAY": "GÜN",
                      "DAYS": "GÜNSAY", "IFERROR": "EĞERHATA", "IF": "EĞER"}
# Excel also writes e.g. "_xlfn.CONCAT" and "_xlfn.DAYS".
_XLFN = {"CONCAT", "DAYS", "IFERROR"}


def canonical_function(name: str) -> str | None:
    up = _upper_tr(name)
    if up.startswith("_XLFN."):
        up = up[6:]
    if up in FUNCTIONS or up in LAZY_FUNCTIONS:
        return up
    if up in TURKISH_NAMES:
        return TURKISH_NAMES[up]
    ascii_up = name.upper()
    if ascii_up in FUNCTIONS or ascii_up in LAZY_FUNCTIONS:
        return ascii_up
    return None


# ----------------------------------------------------------------------------
# Formatting back to text (for XLSX export and display)
# ----------------------------------------------------------------------------
def _quote_sheet(name: str) -> str:
    return name if re.fullmatch(r"[^\W\d]\w*", name) else "'" + name.replace("'", "''") + "'"


def unparse(ast: Any, *, english: bool = True) -> str:
    """AST back to formula text (without '='). English names and ',' when `english`."""
    sep = "," if english else ";"
    kind = ast[0]
    if kind == "num":
        v = ast[1]
        txt = str(int(v)) if float(v).is_integer() and abs(v) < 1e15 else repr(v)
        return txt
    if kind == "str":
        return '"' + ast[1].replace('"', '""') + '"'
    if kind == "bool":
        return ("TRUE" if ast[1] else "FALSE") if english else ("DOĞRU" if ast[1] else "YANLIŞ")
    if kind == "err":
        return EXCEL_ERROR_NAMES.get(ast[1], ast[1].code) if english else ast[1].code
    if kind == "ref":
        return (f"{_quote_sheet(ast[1])}!" if ast[1] else "") + ast[2]
    if kind == "range":
        return (f"{_quote_sheet(ast[1])}!" if ast[1] else "") + f"{ast[2]}:{ast[3]}"
    if kind == "un":
        return ast[1] + unparse(ast[2], english=english)
    if kind == "pct":
        return unparse(ast[1], english=english) + "%"
    if kind == "bin":
        return f"{_wrap(ast[2], english)}{ast[1]}{_wrap(ast[3], english)}"
    if kind == "call":
        canon = canonical_function(ast[1]) or ast[1]
        name = (("_xlfn." + canon) if canon in _XLFN else canon) if english else ENGLISH_TO_TURKISH.get(canon, ast[1])
        return f"{name}({sep.join(unparse(a, english=english) for a in ast[2])})"
    if kind == "blank":
        return ""
    if kind == "name":
        return ast[1]
    raise ValueError(kind)


def _wrap(ast: Any, english: bool) -> str:
    text = unparse(ast, english=english)
    return f"({text})" if ast[0] == "bin" else text


# ----------------------------------------------------------------------------
# Workbook with dependency graph
# ----------------------------------------------------------------------------
def parse_input(raw: Any) -> tuple[Any, Any]:
    """Cell input -> (constant value, ast). Exactly one of them is meaningful."""
    if raw is None:
        return None, None
    if isinstance(raw, bool):
        return raw, None
    if isinstance(raw, (int, float)):
        return float(raw), None
    text = str(raw)
    if text.startswith("=") and len(text) > 1:
        try:
            return None, parse_formula(text)
        except (FormulaSyntaxError, ValueError):
            return VALUE, ("err", VALUE)
    stripped = text.strip()
    if re.fullmatch(r"[-+]?(\d+([.,]\d*)?|[.,]\d+)([eE][-+]?\d+)?", stripped):
        return float(stripped.replace(",", ".")), None
    if stripped.endswith("%") and re.fullmatch(r"[-+]?\d+([.,]\d+)?%", stripped):
        return float(stripped[:-1].replace(",", ".")) / 100.0, None
    up = _upper_tr(stripped)
    if up in _TRUE_NAMES:
        return True, None
    if up in _FALSE_NAMES:
        return False, None
    return text, None


@dataclass
class Workbook:
    """Cells keyed by (sheet, address). Inputs are strings/numbers; formulas start with '='."""

    sheets: list[str] = field(default_factory=lambda: ["Sayfa1"])
    inputs: dict[CellKey, Any] = field(default_factory=dict)
    values: dict[CellKey, Any] = field(default_factory=dict)
    _asts: dict[CellKey, Any] = field(default_factory=dict)
    _precedents: dict[CellKey, set[CellKey]] = field(default_factory=dict)
    _dependents: dict[CellKey, set[CellKey]] = field(default_factory=dict)
    last_recalc_count: int = 0

    # -- building -------------------------------------------------------------
    def _key(self, sheet: str, addr: str) -> CellKey:
        if sheet not in self.sheets:
            raise ValueError(f"Bilinmeyen sayfa: {sheet!r}")
        return (sheet, normalize_address(addr))

    def add_sheet(self, name: str) -> None:
        clean = name.strip()
        if not clean or "!" in clean or len(clean) > 31:
            raise ValueError("Sayfa adı boş olamaz, '!' içeremez ve en çok 31 karakter olabilir.")
        if clean in self.sheets:
            raise ValueError(f"'{clean}' adlı sayfa zaten var.")
        self.sheets.append(clean)

    def load(self, cells: dict[CellKey, Any]) -> None:
        """Bulk load and compute everything once."""
        for key, raw in cells.items():
            self._store(key, raw)
        self.recalculate_all()

    def _store(self, key: CellKey, raw: Any) -> None:
        for p in self._precedents.pop(key, set()):
            deps = self._dependents.get(p)
            if deps is not None:
                deps.discard(key)
        self._asts.pop(key, None)
        if raw is None or raw == "":
            self.inputs.pop(key, None)
            return
        self.inputs[key] = raw
        const, ast = parse_input(raw)
        if ast is not None:
            self._asts[key] = ast
            precs: set[CellKey] = set()
            if ast[0] != "err":
                for ref in references(ast, key[0]):
                    precs.add(ref)
            self._precedents[key] = precs
            for p in precs:
                self._dependents.setdefault(p, set()).add(key)
        else:
            self.values[key] = const

    # -- evaluation -------------------------------------------------------------
    def get(self, sheet: str, addr: str) -> Any:
        return self.values.get((sheet, normalize_address(addr)))

    def set(self, sheet: str, addr: str, raw: Any) -> set[CellKey]:
        """Change one cell and recalculate only what depends on it. Returns the cells recalculated."""
        return self.set_many({(sheet, addr): raw})

    def set_many(self, changes: dict[tuple[str, str], Any]) -> set[CellKey]:
        keys = []
        for (sheet, addr), raw in changes.items():
            key = self._key(sheet, addr)
            self._store(key, raw)
            if key not in self._asts:
                if key not in self.inputs:
                    self.values.pop(key, None)
            keys.append(key)
        affected = self._affected(keys)
        self._recalc(affected)
        return affected

    def _affected(self, roots: list[CellKey]) -> set[CellKey]:
        seen: set[CellKey] = set()
        stack = list(roots)
        while stack:
            k = stack.pop()
            if k in seen:
                continue
            seen.add(k)
            stack.extend(self._dependents.get(k, ()))
        return seen

    def recalculate_all(self) -> None:
        self._recalc(set(self._asts))

    def _recalc(self, cells: set[CellKey]) -> None:
        formulas = [c for c in cells if c in self._asts]
        self.last_recalc_count = len(formulas)
        # Topological order inside the affected set (Kahn); leftovers are in a cycle.
        target = set(formulas)
        indeg = {c: 0 for c in formulas}
        for c in formulas:
            for p in self._precedents.get(c, ()):
                if p in target:
                    indeg[c] += 1
        ready = [c for c, d in indeg.items() if d == 0]
        order: list[CellKey] = []
        while ready:
            c = ready.pop()
            order.append(c)
            for d in self._dependents.get(c, ()):
                if d in indeg:
                    indeg[d] -= 1
                    if indeg[d] == 0:
                        ready.append(d)
        cyclic = target - set(order)
        for c in cyclic:
            self.values[c] = CIRC
        for c in order:
            if any(p in cyclic for p in self._precedents.get(c, ())):
                self.values[c] = CIRC
                cyclic.add(c)
                continue
            self.values[c] = self._eval(self._asts[c], c[0])

    def _cell(self, sheet: str, addr: str) -> Any:
        if sheet not in self.sheets:
            return REF
        return self.values.get((sheet, addr))

    def _eval(self, ast: Any, sheet: str) -> Any:
        try:
            v = self._ev(ast, sheet)
        except RecursionError:
            return VALUE
        except (OverflowError, ValueError, ZeroDivisionError):
            return NUM
        if isinstance(v, RangeValue):
            return VALUE
        if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            return NUM
        return v

    def _ev(self, ast: Any, sheet: str) -> Any:
        kind = ast[0]
        if kind in ("num", "str", "bool"):
            return ast[1]
        if kind == "err":
            return ast[1]
        if kind == "blank":
            return None
        if kind == "name":
            return NAME
        if kind == "ref":
            v = self._cell(ast[1] or sheet, ast[2])
            return v
        if kind == "range":
            sh = ast[1] or sheet
            if sh not in self.sheets:
                return REF
            c1, r1 = parse_address(ast[2])
            c2, r2 = parse_address(ast[3])
            rows = []
            for r in range(min(r1, r2), max(r1, r2) + 1):
                rows.append([self.values.get((sh, f"{index_to_col(c)}{r}")) for c in range(min(c1, c2), max(c1, c2) + 1)])
            return RangeValue(rows)
        if kind == "un":
            x = _num(self._ev(ast[2], sheet))
            if isinstance(x, CellError):
                return x
            return -x if ast[1] == "-" else x
        if kind == "pct":
            x = _num(self._ev(ast[1], sheet))
            return x if isinstance(x, CellError) else x / 100.0
        if kind == "bin":
            return self._binary(ast[1], self._ev(ast[2], sheet), self._ev(ast[3], sheet))
        if kind == "call":
            canon = canonical_function(ast[1])
            if canon is None:
                return NAME
            if canon == "IF":
                args = ast[2]
                if len(args) not in (2, 3):
                    return VALUE
                cond = _truthy(self._ev(args[0], sheet))
                if isinstance(cond, CellError):
                    return cond
                if cond:
                    return self._ev(args[1], sheet)
                return self._ev(args[2], sheet) if len(args) == 3 else False
            values = [self._ev(a, sheet) for a in ast[2]]
            if canon != "IFERROR":
                for v in values:
                    if isinstance(v, CellError):
                        return v
            return FUNCTIONS[canon](values)
        return VALUE

    @staticmethod
    def _binary(op: str, a: Any, b: Any) -> Any:
        if isinstance(a, RangeValue) or isinstance(b, RangeValue):
            return VALUE
        if isinstance(a, CellError):
            return a
        if isinstance(b, CellError):
            return b
        if op == "&":
            return _text(a) + _text(b)
        if op in ("=", "<>", "<", ">", "<=", ">="):
            if isinstance(a, str) or isinstance(b, str):
                x, y = _upper_tr(_text(a)), _upper_tr(_text(b))
            else:
                x, y = _num(a), _num(b)  # type: ignore[assignment]
            return {"=": x == y, "<>": x != y, "<": x < y, ">": x > y, "<=": x <= y, ">=": x >= y}[op]  # type: ignore[operator]
        x, y = _num(a), _num(b)
        if isinstance(x, CellError):
            return x
        if isinstance(y, CellError):
            return y
        if op == "+":
            return x + y
        if op == "-":
            return x - y
        if op == "*":
            return x * y
        if op == "/":
            return DIV0 if y == 0 else x / y
        if op == "^":
            if x == 0 and y < 0:
                return DIV0
            r = x ** y
            return NUM if isinstance(r, complex) else float(r)
        return VALUE


# ----------------------------------------------------------------------------
# Display formats
# ----------------------------------------------------------------------------
CURRENCY_SYMBOLS = {"TRY": "₺", "USD": "$", "EUR": "€"}
FORMAT_TYPES = ("general", "number", "currency", "percent", "date", "text")


def _group(n: float, decimals: int) -> str:
    s = f"{abs(n):,.{decimals}f}"  # 1,234.50
    s = s.replace(",", "\0").replace(".", ",").replace("\0", ".")  # Turkish: 1.234,50
    return ("-" if n < 0 else "") + s


def format_value(value: Any, fmt: dict[str, Any] | None = None) -> str:
    """Display text for a computed value with a cell format (Turkish number conventions)."""
    if isinstance(value, CellError):
        return value.code
    if value is None:
        return ""
    fmt = fmt or {}
    kind = fmt.get("type", "general")
    decimals = int(fmt.get("decimals", 2))
    if kind == "text" or isinstance(value, str):
        return _text(value)
    if isinstance(value, bool):
        return _text(value)
    n = float(value)
    if kind == "number":
        return _group(n, decimals)
    if kind == "currency":
        code = str(fmt.get("currency", "TRY")).upper()
        sym = CURRENCY_SYMBOLS.get(code, code)
        body = _group(n, decimals)
        return f"{body} {sym}" if code == "TRY" else f"{sym}{body}"
    if kind == "percent":
        return _group(n * 100, decimals) + "%"
    if kind == "date":
        try:
            return (EXCEL_EPOCH + timedelta(days=int(n))).strftime("%d.%m.%Y")
        except OverflowError:
            return NUM.code
    if n.is_integer() and abs(n) < 1e15:
        return str(int(n))
    return f"{n:.10g}".replace(".", ",")


def to_json_value(value: Any) -> Any:
    if isinstance(value, CellError):
        return {"error": value.code}
    if isinstance(value, datetime):
        return value.isoformat()
    return value
