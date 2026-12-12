import os
import sys

# Make the backend package importable when running `pytest` from backend/.
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
