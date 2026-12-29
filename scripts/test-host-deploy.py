#!/usr/bin/env python3
"""Operate on a dedicated test release only. Always pass --target test."""
from pathlib import Path
import sys
import subprocess
import tarfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'deploy/test'))
import host

if __name__ == '__main__':
    try:
        print(host.encode(host.main()).decode())
    except (ValueError,TypeError,KeyError,OSError,EOFError,tarfile.TarError,subprocess.SubprocessError) as error:
        print('Covex Test action stopped.',str(error),file=sys.stderr)
        raise SystemExit(1)
