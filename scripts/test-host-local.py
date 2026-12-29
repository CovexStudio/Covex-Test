#!/usr/bin/env python3
"""Run the isolated, unsigned local test origins. No connections outside the namespace."""
import argparse
from pathlib import Path
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'deploy/test'))
import local

if __name__ == '__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--dist',type=Path,required=True)
    cli.add_argument('--production-dist',type=Path)
    cli.add_argument('--revision',required=True)
    cli.add_argument('--ready',required=True)
    local.run(cli.parse_args())
