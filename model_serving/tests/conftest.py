import sys
from pathlib import Path

# Run from anywhere: the packages live in model/, beside this folder.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
