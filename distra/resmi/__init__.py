"""Official correspondence digital twin (#55): model and rules (#56), types (#57),
registers and deadlines (#58), initial chain and signature authority (#59).

distRA's own office simulation: it does not imitate e-Devlet, uses distRA unit ids instead of
real institution numbers, and its seal is an integrity mark, not a legal electronic signature.
"""

from .belge import ResmiError, asli_gibidir, check, create, effective, load, pdf, update
from .kurallar import lint
from .model import load_settings, save_settings
from .turler import TURLER, tur_listesi

__all__ = ["TURLER", "ResmiError", "asli_gibidir", "check", "create", "effective", "lint", "load", "load_settings",
           "pdf", "save_settings", "tur_listesi", "update"]
