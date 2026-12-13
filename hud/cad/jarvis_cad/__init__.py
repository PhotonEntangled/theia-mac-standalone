"""Jarvis's 3D modeling tools.

A model is a folder with a `model.py` that builds its parts from named
parameters. `python cad.py build` runs it, measures and checks everything,
draws it, and writes the files a printer or another CAD program can open.
Start with GUIDE.md.
"""
from . import hardware, shapes
from .looks import COLORS
from .model import Part, fit, part

__all__ = ["Part", "part", "fit", "hardware", "shapes", "COLORS"]
__version__ = "2.0.0"
