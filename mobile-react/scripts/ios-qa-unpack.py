#!/usr/bin/env python3
"""Validate all archive entries before extracting a canonical unsigned QA app."""
import json
from pathlib import Path, PurePosixPath
import shutil
import stat
import sys
import tarfile
import tempfile
import zipfile

MAX_TAR_BYTES = 1024 ** 3
MAX_APP_BYTES = 2 * 1024 ** 3
MAX_ENTRIES = 65536


def unpack(zip_path, output):
    output = Path(output)
    if output.exists() or output.is_symlink():
        raise ValueError('Extraction output must be new')
    with zipfile.ZipFile(zip_path) as archive:
        entries = archive.infolist()
        if len(entries) != 1 or entries[0].filename != 'agentsdock-ios-simulator-qa.tar.gz':
            raise ValueError('ZIP must contain only the canonical tarball')
        entry = entries[0]
        mode = entry.external_attr >> 16
        if entry.is_dir() or (stat.S_IFMT(mode) not in (0, stat.S_IFREG)) or entry.flag_bits & 1:
            raise ValueError('ZIP entry must be a regular unencrypted file')
        if not 0 < entry.file_size <= MAX_TAR_BYTES:
            raise ValueError('Tarball exceeds extraction limit')
        # Bounded temporary payload remains beside the caller-owned output.
        with tempfile.TemporaryFile(dir=output.parent) as payload:
            with archive.open(entry) as stream:
                shutil.copyfileobj(stream, payload, length=1024 * 1024)
            if payload.tell() != entry.file_size:
                raise ValueError('ZIP payload length mismatch')
            payload.seek(0)
            with tarfile.open(fileobj=payload, mode='r:gz') as tar:
                members, seen, total = [], set(), 0
                for member in tar:
                    if len(members) >= MAX_ENTRIES:
                        raise ValueError('Too many archive entries')
                    name = member.name.rstrip('/')
                    parts = name.split('/')
                    if not name or name.startswith('/') or any(part in ('', '.', '..') for part in parts) or '\\' in name:
                        raise ValueError('Unsafe archive path')
                    if name != str(PurePosixPath(name)) or name in seen:
                        raise ValueError('Noncanonical or duplicate archive path')
                    if name not in ('manifest.json', 'AgentsDock.app') and not name.startswith('AgentsDock.app/'):
                        raise ValueError('Unexpected package root')
                    if not member.isfile() and not member.isdir():
                        raise ValueError('Links and special files are forbidden')
                    if member.size < 0:
                        raise ValueError('Negative archive entry size')
                    if name == 'AgentsDock.app' and not member.isdir():
                        raise ValueError('App root must be a directory')
                    if name == 'manifest.json' and not member.isfile():
                        raise ValueError('Manifest must be a regular file')
                    total += member.size
                    if total > MAX_APP_BYTES:
                        raise ValueError('App exceeds extraction limit')
                    members.append((member, name))
                    seen.add(name)
                if not {'AgentsDock.app', 'manifest.json'}.issubset(seen):
                    raise ValueError('Missing app or manifest')
                output.mkdir()
                root = output.resolve()
                for member, name in members:
                    target = output / name
                    if not target.resolve().is_relative_to(root):
                        raise ValueError('Path escaped extraction root')
                    if member.isdir():
                        target.mkdir(parents=True, exist_ok=True)
                    else:
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with tar.extractfile(member) as source, target.open('xb') as destination:
                            shutil.copyfileobj(source, destination, length=1024 * 1024)
                        target.chmod(member.mode & 0o777)
                return {'entryCount': len(members), 'unpackedBytes': total, 'pathContainment': True, 'linksOrDevices': False}


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: ios-qa-unpack.py <verified-artifact.zip> <new-output-directory>')
    print(json.dumps(unpack(sys.argv[1], sys.argv[2])))
