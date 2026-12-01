"""Reject redirected cache paths and serialize cooperating maintenance writers."""

from contextlib import contextmanager
from pathlib import Path
import stat

from filelock import FileLock


def require_unredirected(path: Path) -> Path:
    absolute = Path(path.absolute())
    for ancestor in (absolute, *absolute.parents):
        try:
            metadata = ancestor.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("缓存路径包含符号链接、junction或重解析点，拒绝操作。")
    if absolute.resolve() != absolute:
        raise ValueError("缓存路径已被重定向，拒绝操作。")
    return absolute


def require_cache_path(root: Path, path: Path) -> Path:
    safe_root = require_unredirected(root)
    safe_path = require_unredirected(path)
    if not safe_path.is_relative_to(safe_root) or safe_path == safe_root:
        raise ValueError("缓存路径超出已确认的目录边界。")
    return safe_path


@contextmanager
def checkpoint_directory_lock(root: Path):
    root = require_unredirected(root)
    root.mkdir(parents=True, exist_ok=True)
    root = require_unredirected(root)
    lock_path = require_cache_path(root, root / ".maintenance.lock")
    with FileLock(str(lock_path), timeout=5):
        require_cache_path(root, lock_path)
        yield root
