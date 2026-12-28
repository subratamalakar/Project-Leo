import os, stat, json, mimetypes, socket, select, shutil, time, zipfile, io, threading
from collections import OrderedDict
from typing import NamedTuple
import hashlib, secrets, sys, queue, tempfile, subprocess, importlib
import errno, re, math
from concurrent.futures import Future, ThreadPoolExecutor

sys.dont_write_bytecode = True

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CACHE_ROOT = os.path.join(os.path.dirname(BASE_DIR), "cache")
CACHE_DIR = os.path.join(CACHE_ROOT, "media")
TMP_DIR = os.path.join(CACHE_ROOT, "tmp")
_SOURCE_INDEX = os.path.join(CACHE_DIR, ".source-index.json")
_SOURCE_INDEX_TMP = _SOURCE_INDEX + ".tmp"
_MEDIA_KINDS = frozenset(("thumb", "vthumb", "prev", "cov", "covfull", "sub", "vframe"))
_MEDIA_DATA_KINDS = _MEDIA_KINDS
_CACHE_OWNER = None
_HOUSEKEEPING = set()
_CACHE_SIZE_AT_START = None
_CACHE_UI = None


def _plain(st):
    return not (
        stat.S_ISLNK(st.st_mode) or getattr(st, "st_file_attributes", 0) & 0x400
    )


def _directory(path, create=False):
    parent = os.path.dirname(path)
    parent_stat = None
    if parent != path:
        parent_stat = _directory(parent, create=False if path == CACHE_ROOT else create)
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        if not create:
            raise
        try:
            os.mkdir(path)
        except FileExistsError:
            pass
        st = os.lstat(path)
    if not _plain(st) or not stat.S_ISDIR(st.st_mode):
        raise OSError("Unsafe cache directory: " + path)
    if (
        parent_stat
        and path.startswith(CACHE_ROOT + os.sep)
        and st.st_dev != parent_stat.st_dev
    ):
        raise OSError("Cache subtree crosses a filesystem boundary: " + path)
    return st


def _windows_installation_names(kernel, project):
    import ctypes
    from ctypes import wintypes as w

    kernel.CreateFileW.argtypes = (
        w.LPCWSTR,
        w.DWORD,
        w.DWORD,
        w.LPVOID,
        w.DWORD,
        w.DWORD,
        w.HANDLE,
    )
    kernel.CreateFileW.restype = w.HANDLE
    directory = kernel.CreateFileW(project, 0x80, 7, None, 3, 0x02000000, None)
    if directory == w.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:

        class LegacyId(ctypes.Structure):
            _fields_ = [
                ("attributes", w.DWORD),
                ("times", w.FILETIME * 3),
                ("volume", w.DWORD),
                ("size_high", w.DWORD),
                ("size_low", w.DWORD),
                ("links", w.DWORD),
                ("index_high", w.DWORD),
                ("index_low", w.DWORD),
            ]

        legacy = LegacyId()
        if not kernel.GetFileInformationByHandle(
            w.HANDLE(directory), ctypes.byref(legacy)
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        old_index = (legacy.index_high << 32) | legacy.index_low
        identity = (ctypes.c_ulonglong * 3)()
        if kernel.GetFileInformationByHandleEx(
            w.HANDLE(directory), 18, ctypes.byref(identity), ctypes.sizeof(identity)
        ):
            volume, low, high = identity
            index = (high << 64) | low
        else:
            error = ctypes.get_last_error()
            if error not in (1, 50, 87, 120):
                raise ctypes.WinError(error)
            volume, index = legacy.volume, old_index
    finally:
        kernel.CloseHandle(w.HANDLE(directory))
    if not index:
        raise OSError("Cannot identify the Leo installation directory")
    name = "Global\\ProjectLeoCache-%x-%x"
    return name % (volume, index), name % (legacy.volume, old_index)


def _verify_startup_handle(kernel, named_handle, supplied):
    import ctypes
    from ctypes import wintypes as w

    kernel.OpenProcess.argtypes = (w.DWORD, w.BOOL, w.DWORD)
    kernel.OpenProcess.restype = w.HANDLE
    parent = kernel.OpenProcess(0x0040, False, os.getppid())
    if not parent:
        raise ctypes.WinError(ctypes.get_last_error())
    copy = w.HANDLE()
    try:
        kernel.DuplicateHandle.argtypes = (
            w.HANDLE,
            w.HANDLE,
            w.HANDLE,
            ctypes.POINTER(w.HANDLE),
            w.DWORD,
            w.BOOL,
            w.DWORD,
        )
        if not kernel.DuplicateHandle(
            parent, supplied, w.HANDLE(-1), ctypes.byref(copy), 0, False, 2
        ):
            raise ctypes.WinError(ctypes.get_last_error())
        same_object = getattr(ctypes.WinDLL("kernelbase"), "CompareObjectHandles", None)
        if same_object is None:
            raise OSError("Windows cannot verify the launcher ownership handle")
        same_object.argtypes = (w.HANDLE, w.HANDLE)
        if not same_object(copy, named_handle):
            raise OSError("The launcher no longer owns this installation")
    finally:
        if copy:
            kernel.CloseHandle(copy)
        kernel.CloseHandle(w.HANDLE(parent))


def _claim_cache():
    project = os.path.dirname(CACHE_ROOT)
    _directory(project)
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes as w

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        name, legacy_name = _windows_installation_names(kernel, project)
        if legacy_name != name:
            kernel.OpenMutexW.argtypes = (w.DWORD, w.BOOL, w.LPCWSTR)
            kernel.OpenMutexW.restype = w.HANDLE
            old_owner = kernel.OpenMutexW(0x100000, False, legacy_name)
            if old_owner:
                kernel.CloseHandle(w.HANDLE(old_owner))
                raise OSError(
                    "An earlier Project Leo server is already running from this installation"
                )
            if ctypes.get_last_error() != 2:
                raise ctypes.WinError(ctypes.get_last_error())
        kernel.CreateMutexW.argtypes = (w.LPVOID, w.BOOL, w.LPCWSTR)
        kernel.CreateMutexW.restype = w.HANDLE
        ctypes.set_last_error(0)
        handle = kernel.CreateMutexW(None, False, name)
        existed = ctypes.get_last_error() == 183
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            if sys.argv[1:2] == ["--startup-owner"]:
                if (
                    not existed
                    or len(sys.argv) != 3
                    or not (sys.argv[2].isdecimal() and len(sys.argv[2]) <= 20)
                ):
                    raise OSError("Missing or expired launcher ownership")
                _verify_startup_handle(kernel, handle, int(sys.argv[2]))
            elif existed:
                raise OSError(
                    "Project Leo is already running or starting from this installation"
                )
            if kernel.WaitForSingleObject(w.HANDLE(handle), 0) != 0:
                raise OSError("Another server already owns this installation")
            return handle
        except BaseException:
            kernel.CloseHandle(w.HANDLE(handle))
            raise
    import fcntl

    fd = os.open(project, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        raise
    return fd


def _owned_entries(path):
    try:
        _directory(path)
        return os.listdir(path)
    except OSError:
        return ()


def _discard_owned(path, tree=False, identity=None):
    try:
        _directory(os.path.dirname(path))
        st = os.lstat(path)
        if not _plain(st) or (
            identity is not None and (st.st_dev, st.st_ino) != identity
        ):
            return
        if tree and stat.S_ISDIR(st.st_mode):
            _directory(path)
            for name in os.listdir(path):
                _discard_owned(os.path.join(path, name), True)
            os.rmdir(path)
        elif stat.S_ISREG(st.st_mode):
            os.unlink(path)
    except OSError:
        pass


def _pmap(fn, items):
    items = list(items)
    if len(items) < 48:
        for item in items:
            yield fn(item)
        return
    workers = min(24, max(6, (os.cpu_count() or 2) * 3))
    with ThreadPoolExecutor(
        max_workers=workers, thread_name_prefix="leo-cache"
    ) as pool:
        yield from pool.map(fn, items)


def _file_size_if_plain(path):
    try:
        st = os.lstat(path)
    except OSError:
        return 0
    return st.st_size if _plain(st) and stat.S_ISREG(st.st_mode) else 0


def _cache_tree_size(path):
    try:
        _directory(path)
    except OSError:
        return 0
    files, stack = [], [path]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if _plain(os.lstat(entry.path)):
                                stack.append(entry.path)
                        elif entry.is_file(follow_symlinks=False):
                            files.append(entry.path)
                    except OSError:
                        continue
        except OSError:
            continue
    return sum(_pmap(_file_size_if_plain, files))


def _remove_media_entry(path):
    root = os.path.abspath(CACHE_DIR)
    path = os.path.abspath(path)
    try:
        if os.path.commonpath((root, path)) != root or path == root:
            return False
        _directory(os.path.dirname(path))
        st = os.lstat(path)
        if _plain(st) and stat.S_ISDIR(st.st_mode):
            for name in os.listdir(path):
                _remove_media_entry(os.path.join(path, name))
            os.rmdir(path)
        else:
            try:
                os.unlink(path)
            except IsADirectoryError:
                os.rmdir(path)
        return True
    except OSError:
        return False


def _media_entry_ok(path):
    try:
        st = os.lstat(path)
        return _owned_regular(st) and st.st_size >= _HEADER_SIZE
    except OSError:
        return False


def _sanitize_media_cache(preserve_paths=(), check_files=True):
    try:
        _directory(CACHE_DIR, create=True)
    except OSError:
        return 0
    root = os.path.abspath(CACHE_DIR)
    preserve = {os.path.normcase(os.path.abspath(path)) for path in preserve_paths}
    before = _cache_tree_size(root) if check_files else 0
    unknown_bytes = 0
    try:
        names = os.listdir(root)
    except OSError:
        return 0
    for name in names:
        path = os.path.join(root, name)
        if name == ".source-index.json":
            if not check_files:
                continue
            valid = False
            try:
                st = os.lstat(path)
                if _owned_regular(st) and st.st_size <= 16 * _MIB:
                    with open(path, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    valid = (
                        isinstance(data, dict)
                        and data.get("version") == 1
                        and isinstance(data.get("sources"), dict)
                    )
            except (OSError, ValueError, TypeError):
                pass
            if not valid:
                _remove_media_entry(path)
            continue
        if name in _MEDIA_KINDS:
            try:
                _directory(path)
                shards = os.listdir(path)
            except OSError:
                _remove_media_entry(path)
                continue
            pending, shard_paths = [], []
            for shard in shards:
                shard_path = os.path.join(path, shard)
                try:
                    shard_stat = os.lstat(shard_path)
                except OSError:
                    continue
                if (
                    not re.fullmatch(r"[0-9a-f]{2}", shard)
                    or not _plain(shard_stat)
                    or not stat.S_ISDIR(shard_stat.st_mode)
                ):
                    unknown_bytes += _remove_unknown(
                        "media cache", shard_path, f"{name}/{shard}"
                    )
                    continue
                try:
                    files = os.listdir(shard_path)
                except OSError:
                    continue
                shard_paths.append(shard_path)
                for filename in files:
                    cache_path = os.path.join(shard_path, filename)
                    cache_key = os.path.normcase(os.path.abspath(cache_path))
                    if cache_key in preserve:
                        continue
                    if not re.fullmatch(shard + r"[0-9a-f]{38}\.bin", filename):
                        if not re.fullmatch(
                            shard + r"[0-9a-f]{38}\.bin\.[0-9a-f]{8}\.tmp", filename
                        ):
                            unknown_bytes += _remove_unknown(
                                "media cache", cache_path, f"{name}/{shard}/{filename}"
                            )
                        continue
                    if check_files:
                        pending.append(cache_path)
            for cache_path, valid in zip(pending, _pmap(_media_entry_ok, pending)):
                _cache_tick()
                if not valid:
                    _remove_media_entry(cache_path)
            for shard_path in shard_paths:
                try:
                    if not os.listdir(shard_path):
                        os.rmdir(shard_path)
                except OSError:
                    pass
            try:
                if not os.listdir(path):
                    os.rmdir(path)
            except OSError:
                pass
            continue
        if name in (os.path.basename(_SOURCE_INDEX_TMP), ".write_test"):
            _remove_media_entry(path)
            continue
        unknown_bytes += _remove_unknown("media cache", path, name)
    if not check_files:
        return 0
    return max(0, before - unknown_bytes - _cache_tree_size(root))


_STARTUP_NOTES = []


def _cache_console(line):
    try:
        if _STARTUP_NOTES is not None:
            _STARTUP_NOTES.append(line)
            return
        print(line, flush=True)
    except Exception:
        pass


def _force_remove(path):
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    is_link = stat.S_ISLNK(st.st_mode) or bool(
        getattr(st, "st_file_attributes", 0) & 0x400
    )
    try:
        if stat.S_ISDIR(st.st_mode) and not is_link:
            try:
                names = os.listdir(path)
            except OSError:
                names = []
            for name in names:
                _force_remove(os.path.join(path, name))
            for attempt in (0, 1):
                try:
                    os.rmdir(path)
                    break
                except PermissionError:
                    if attempt:
                        raise
                    try:
                        os.chmod(path, stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)
                    except OSError:
                        pass
        elif is_link and stat.S_ISDIR(st.st_mode):
            os.rmdir(path)
        else:
            for attempt in (0, 1):
                try:
                    os.unlink(path)
                    break
                except PermissionError:
                    if attempt:
                        raise
                    try:
                        os.chmod(path, stat.S_IWRITE | stat.S_IREAD)
                    except OSError:
                        pass
    except OSError:
        pass
    return not os.path.lexists(path)


_CORE_FILES = frozenset(
    (
        "server.py",
        "leo_auth.py",
        "tags.py",
        "qr.py",
        "index.html",
        "login.html",
        "app.js",
        "app.css",
        "viewer.css",
        "viewer.js",
        "firewall_rule.ps1",
        "setup_runtime.ps1",
    )
)
_CORE_DIRS = frozenset(("assets", "credentials", "runtime"))
_CORE_ASSETS = (
    "assets/icons/bootstrap-icons.min.css",
    "assets/fonts/fonts.css",
    "assets/logos/project-leo.svg",
    "assets/logos/favicon.ico",
    "assets/logos/leo-180.png",
    "assets/logos/leo-192.png",
    "assets/logos/leo-512.png",
    "assets/pdfjs/pdf.min.js",
    "assets/pdfjs/pdf.worker.min.js",
)

_UNKNOWN_REMOVED = {}


def _remove_unknown(where, path, label):
    root = os.path.abspath(CACHE_ROOT)
    target = os.path.abspath(path)
    try:
        if target == root or os.path.commonpath((root, target)) != root:
            return 0
    except ValueError:
        return 0
    size, is_dir = 0, False
    try:
        st = os.lstat(target)
        is_dir = stat.S_ISDIR(st.st_mode)
        if stat.S_ISREG(st.st_mode):
            size = st.st_size
        elif is_dir and _plain(st):
            size = _cache_tree_size(target)
    except OSError:
        pass
    if _force_remove(target):
        _UNKNOWN_REMOVED.setdefault(where, set()).add(label + ("/" if is_dir else ""))
        return size
    return 0


def _core_missing():
    missing = []
    for name in sorted(_CORE_FILES):
        path = os.path.join(BASE_DIR, name)
        if not os.path.isfile(path):
            missing.append("core\\" + name)
    for rel in _CORE_ASSETS:
        path = os.path.join(BASE_DIR, *rel.split("/"))
        if not os.path.isfile(path):
            missing.append("core\\" + rel.replace("/", "\\"))
    if not os.path.isfile(os.path.join(os.path.dirname(BASE_DIR), "Start-Leo.bat")):
        missing.append("Start-Leo.bat")
    return missing


def _scan_core():
    missing = _core_missing()
    if not missing:
        return
    _cache_console(
        f"\n  {AMBER}{BOLD}⚠ {len(missing)} Project Leo file{'s' if len(missing) != 1 else ''} missing{RESET} "
        f"{MUTED}- Leo may not work correctly{RESET}"
    )
    for name in missing[:6]:
        _cache_console(f"     {RED}✗{RESET} {TEXT}{name}{RESET}")
    if len(missing) > 6:
        _cache_console(f"     {MUTED}... and {len(missing) - 6} more{RESET}")
    _cache_console(
        f"  {MUTED}Download Project Leo again and copy it over this folder: https://github.com/subratamalakar/Project-Leo/releases/latest{RESET}"
    )


_CACHE_ROOT_KEEP = ("media", "leopart.journal")
_CACHE_ROOT_EXPECTED = ("tmp", "pycache", "leopart.journal.tmp")


def _sweep_cache_root(busy=False):
    if _CACHE_OWNER is None:
        return 0
    unknown = 0
    for name in _owned_entries(CACHE_ROOT):
        low = name.lower()
        path = os.path.join(CACHE_ROOT, name)
        try:
            st = os.lstat(path)
        except OSError:
            continue
        if low == "media" and _plain(st) and stat.S_ISDIR(st.st_mode):
            continue
        if low == "leopart.journal" and _owned_regular(st):
            continue
        if low in _CACHE_ROOT_EXPECTED:
            if busy and low in ("tmp", "leopart.journal.tmp"):
                continue
            _force_remove(path)
            continue
        _remove_unknown("cache folder", path, name)
        unknown += 1
    return unknown


def _clean_cache_artifacts(busy=False):
    if _CACHE_OWNER is None:
        return
    _sweep_cache_root(busy)
    if not busy:
        _discard_owned(_SOURCE_INDEX_TMP)
    if busy:
        for name in _owned_entries(TMP_DIR):
            if not name.startswith("leosub"):
                _discard_owned(os.path.join(TMP_DIR, name), True)
    else:
        _discard_owned(TMP_DIR, True)
    for kind in ("sub",):
        if busy:
            continue
        directory = os.path.join(CACHE_DIR, kind)
        for shard in _owned_entries(directory):
            if not re.fullmatch("[0-9a-f]{2}", shard):
                continue
            parent = os.path.join(directory, shard)
            for name in _owned_entries(parent):
                path = os.path.join(parent, name)
                if kind == "sub" and re.fullmatch(
                    shard + r"[0-9a-f]{38}\.bin(?:\.[0-9a-f]{8}\.tmp)?", name
                ):
                    if name.endswith(".tmp"):
                        _discard_owned(path)
                    else:
                        try:
                            st = os.lstat(path)
                        except OSError:
                            continue
                        if _owned_regular(st):
                            try:
                                with open(path, "rb") as f:
                                    valid = f.read(len(_MEDIA_MAGIC)) == _MEDIA_MAGIC
                            except OSError:
                                valid = True
                            if not valid:
                                _discard_owned(path)
    _discard_owned(os.path.join(CACHE_DIR, ".write_test"))


_CACHE_STAGES = {
    "size": (0, 4, "measuring cache"),
    "clean": (4, 6, "removing leftovers"),
    "check": (6, 36, "checking cache files"),
    "scan": (36, 84, "indexing thumbnails and covers"),
    "prune": (84, 90, "dropping entries for missing files"),
    "trim": (90, 98, "keeping the cache within its limit"),
    "done": (98, 100, "finishing"),
    "exit_trim": (0, 40, "keeping the cache within its limit"),
    "exit_scan": (40, 92, "saving the thumbnail and cover index"),
    "exit_done": (92, 100, "finishing"),
}


def _cache_file_count():
    count = 0
    for kind in _MEDIA_KINDS:
        base = os.path.join(CACHE_DIR, kind)
        try:
            for shard in os.listdir(base):
                try:
                    count += len(os.listdir(os.path.join(base, shard)))
                except OSError:
                    pass
        except OSError:
            pass
    return count


def _cache_draw(force=False):
    ui = _CACHE_UI
    if ui is None or not ui["tty"]:
        return
    now = time.monotonic()
    if not force and now < ui["next"]:
        return
    ui["next"] = now + 0.08
    low, high, what = _CACHE_STAGES[ui["stage"]]
    share = (
        min(1.0, ui["n"] / ui["total"])
        if ui["stage"] in ("check", "scan", "exit_scan")
        else 0.0
    )
    pct = max(ui["pct"], int(low + (high - low) * share))
    ui["pct"] = pct
    try:
        cols = shutil.get_terminal_size((100, 20)).columns - 1
    except Exception:
        cols = 99
    bar_w = max(8, min(24, cols - 50))
    fill = pct * bar_w // 100
    label = ui.get("label", "Cache check")
    plain = f"  {label} [{'█' * fill}{'░' * (bar_w - fill)}] {pct:>3}%"
    tail = f"  {what}"
    if len(plain) + len(tail) >= cols:
        tail = ""
    line = (
        f"  {AMBER}{label}{RESET} {MUTED}[{RESET}{AMBER}{'█' * fill}{RESET}{MUTED}{'░' * (bar_w - fill)}]{RESET} "
        f"{TEXT}{pct:>3}%{RESET}{MUTED}{tail}{RESET}"
    )
    pad = " " * max(0, cols - len(plain) - len(tail))
    try:
        sys.stdout.write("\r" + line + pad)
        sys.stdout.flush()
    except Exception:
        pass


def _cache_stage(name):
    ui = _CACHE_UI
    if ui is None:
        return
    ui["stage"] = name
    ui["n"] = 0
    _cache_draw(True)


def _cache_tick():
    ui = _CACHE_UI
    if ui is not None:
        ui["n"] += 1
        _cache_draw()


def _fresh_cache():
    global _CACHE_SIZE_AT_START
    _cache_stage("size")
    _CACHE_SIZE_AT_START = _cache_tree_size(CACHE_DIR)
    _cache_stage("clean")
    _clean_cache_artifacts()
    _cache_stage("check")
    removed = _sanitize_media_cache()
    _MEDIA.quiet = True
    try:
        _cache_stage("scan")
        _MEDIA.maintain(reconcile=True)
        _cache_stage("prune")
        _MEDIA.prune_missing_sources()
        _cache_stage("trim")
        _MEDIA.trim_at_start()
    finally:
        _MEDIA.quiet = False
    if removed:
        _cache_console(
            f"  {AMBER}⚠ Removed {_cache_size_text(removed)} of damaged Leo cache files from the persistent cache.{RESET}"
        )
    _cache_stage("done")
    _CACHE_SIZE_AT_START = _cache_tree_size(CACHE_DIR)


def _cache_phase():
    global _CACHE_UI
    tty = bool(getattr(sys.stdout, "isatty", lambda: False)())
    print(
        f"\n  {AMBER}{BOLD}◆ Cache{RESET}  {MUTED}Checking the media cache so thumbnails stay fresh and the cache stays in its size limit{RESET}",
        flush=True,
    )
    _CACHE_UI = {
        "tty": tty,
        "stage": "size",
        "n": 0,
        "total": max(1, _cache_file_count()),
        "pct": 0,
        "next": 0.0,
    }
    try:
        _fresh_cache()
    except Exception as exc:
        _cache_console(
            f"  {AMBER}⚠ Cache start-up check could not finish: {exc}{RESET}"
        )
    finally:
        _CACHE_UI = None
    if tty:
        try:
            cols = shutil.get_terminal_size((100, 20)).columns - 1
            sys.stdout.write("\r" + " " * cols + "\r")
        except Exception:
            pass
    size = _cache_size_text(_CACHE_SIZE_AT_START or 0)
    print(f"  {GREEN}{BOLD}✓ Cache OK{RESET} {MUTED}({size}){RESET}", flush=True)
    global _STARTUP_NOTES
    if _STARTUP_NOTES:
        for line in _STARTUP_NOTES:
            print(line, flush=True)
        del _STARTUP_NOTES[:]


_STARTUP = {"threads": [], "auth_err": None}


def _startup_auth_job():
    try:
        _AUTH.open()
    except BaseException as exc:
        _STARTUP["auth_err"] = exc


def _startup_warm_job():
    for fn in (
        lambda: get_lan_ips(),
        lambda: _ffmpeg_version(_ffmpeg_exe()),
        _ffprobe_exe,
        lambda: __import__("PIL"),
        lambda: __import__("importlib.metadata"),
    ):
        try:
            fn()
        except Exception:
            pass


def _startup_begin():
    for name, job in (("auth", _startup_auth_job), ("warm", _startup_warm_job)):
        t = threading.Thread(target=job, name="leo-start-" + name, daemon=True)
        _HOUSEKEEPING.add(t)
        _STARTUP["threads"].append((name, t))
        t.start()


def _startup_join(name):
    for n, t in _STARTUP["threads"]:
        if n == name:
            t.join()


def _startup_finish():
    global _STARTUP_NOTES
    _startup_join("cache")
    _startup_join("warm")
    notes, _STARTUP_NOTES = _STARTUP_NOTES or [], None
    if _UNKNOWN_REMOVED:
        total = sum(len(v) for v in _UNKNOWN_REMOVED.values())
        print(
            f"\n  {AMBER}{BOLD}ℹ {total} unknown item{'s' if total != 1 else ''} removed from the cache{RESET} {MUTED}- not Leo's; Leo rebuilds what it needs{RESET}"
        )
        for where, names in _UNKNOWN_REMOVED.items():
            names = sorted(names, key=str.lower)
            shown = ", ".join(names[:3]) + (
                f" +{len(names) - 3} more" if len(names) > 3 else ""
            )
            print(f"     {MUTED}{where:<13}{RESET}{TEXT}{shown}{RESET}")
    for line in notes:
        print(line, flush=True)


def _cache_busy():
    return any(
        t is not threading.main_thread()
        and t is not threading.current_thread()
        and t not in _HOUSEKEEPING
        for t in threading.enumerate()
    )


def _wipe_cache(fast=False):
    if _CACHE_OWNER is None:
        return
    _sweep_cache_root(_cache_busy())
    _MEDIA.finish_session(1.5 if fast else 10)
    _clean_cache_artifacts(_cache_busy())
    try:
        _sanitize_media_cache(check_files=False)
    except Exception:
        pass
    _discard_owned(os.path.join(CACHE_ROOT, "pycache"), True)


def _purge_tmp_now():
    try:
        _up_abort_all()
    except Exception:
        pass
    try:
        for _j in list(_VS_JOBS.values()):
            _j["cancel"] = True
            _p = _j.get("proc")
            if _p:
                try:
                    _p.kill()
                except Exception:
                    pass
    except Exception:
        pass
    try:
        as_stop_all()
    except Exception:
        pass
    try:
        for _j in list(_ZIP_JOBS.values()):
            _zip_drop_tmp(_j)
    except Exception:
        pass
    for _i in range(12):
        try:
            if not os.path.lexists(TMP_DIR):
                return
            if not _plain(os.lstat(TMP_DIR)):
                return
            shutil.rmtree(TMP_DIR, ignore_errors=True)
            if not os.path.lexists(TMP_DIR):
                return
        except OSError:
            pass
        time.sleep(0.1)


def _start_tmp_watchdog():
    if sys.platform != "win32":
        return
    code = (
        "import ctypes,os,shutil,stat,sys,time\n"
        "pid=int(sys.argv[1]);tmp=sys.argv[2];root=sys.argv[3]\n"
        "k=ctypes.windll.kernel32;k.OpenProcess.restype=ctypes.c_void_p;k.WaitForSingleObject.argtypes=(ctypes.c_void_p,ctypes.c_uint32)\n"
        "h=k.OpenProcess(0x00100000,False,pid)\n"
        "if h: k.WaitForSingleObject(h,0xFFFFFFFF)\n"
        "else: time.sleep(1)\n"
        "for _ in range(80):\n"
        " try:\n"
        "  st=os.lstat(tmp)\n"
        "  if st.st_file_attributes & 0x400 or stat.S_ISLNK(st.st_mode): break\n"
        "  shutil.rmtree(tmp,ignore_errors=True)\n"
        "  if not os.path.lexists(tmp): break\n"
        " except FileNotFoundError: break\n"
        " except OSError: pass\n"
        " time.sleep(0.25)\n"
        "own=('pycache','leopart.journal.tmp')\n"
        "for _ in range(8):\n"
        " left=0\n"
        " try: names=os.listdir(root)\n"
        " except OSError: break\n"
        " for n in names:\n"
        "  if n.lower() not in own: continue\n"
        "  p=os.path.join(root,n)\n"
        "  try:\n"
        "   st=os.lstat(p)\n"
        "   if st.st_file_attributes & 0x400 or stat.S_ISLNK(st.st_mode): continue\n"
        "   if stat.S_ISDIR(st.st_mode): shutil.rmtree(p,ignore_errors=True)\n"
        "   else: os.unlink(p)\n"
        "  except OSError: pass\n"
        "  if os.path.lexists(p): left+=1\n"
        " if not left: break\n"
        " time.sleep(0.25)\n"
        "try:\n"
        " import json\n"
        " items=json.load(open(os.path.join(root,'leopart.journal'),encoding='utf-8'))\n"
        " for p in items:\n"
        "  if not isinstance(p,str) or not p.lower().endswith('.leopart'): continue\n"
        "  for _ in range(20):\n"
        "   try:\n"
        "    st=os.lstat(p)\n"
        "    if st.st_file_attributes & 0x400 or stat.S_ISLNK(st.st_mode): break\n"
        "    if stat.S_ISDIR(st.st_mode):\n"
        "     shutil.rmtree(p,ignore_errors=True)\n"
        "     if not os.path.lexists(p): break\n"
        "     time.sleep(0.25); continue\n"
        "    if not stat.S_ISREG(st.st_mode): break\n"
        "    os.unlink(p); break\n"
        "   except FileNotFoundError: break\n"
        "   except OSError: time.sleep(0.25)\n"
        "except Exception: pass\n"
    )
    exe = sys.executable
    _w = os.path.join(os.path.dirname(exe), "pythonw.exe")
    if os.path.isfile(_w):
        exe = _w
    for flags in (
        0x00000008 | 0x00000200 | 0x08000000 | 0x01000000,
        0x00000008 | 0x00000200 | 0x08000000,
    ):
        try:
            subprocess.Popen(
                [exe, "-c", code, str(os.getpid()), TMP_DIR, CACHE_ROOT],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                close_fds=True,
                creationflags=flags,
            )
            return
        except OSError:
            continue


_EXIT_DONE = [False]
_CTRLC = [False]


def _leo_exit_cleanup(fast=False):
    if not _EXIT_DONE[0]:
        try:
            _sweep_cache_root(True)
        except Exception:
            pass
    _purge_tmp_now()
    if _EXIT_DONE[0]:
        return
    _EXIT_DONE[0] = True
    try:
        for _j in list(_ZIP_JOBS.values()):
            _zip_drop_tmp(_j)
    except Exception:
        pass
    try:
        _wipe_cache(fast)
    except Exception:
        pass


def _exit_with_progress():
    global _CACHE_UI, _STARTUP_NOTES
    tty = bool(getattr(sys.stdout, "isatty", lambda: False)())
    print(
        f"\n  {AMBER}{BOLD}◆ Cache{RESET}  {MUTED}Cleaning the media cache before Leo closes{RESET}",
        flush=True,
    )
    _STARTUP_NOTES = []
    _CACHE_UI = {
        "tty": tty,
        "stage": "exit_trim",
        "n": 0,
        "total": max(1, _cache_file_count()),
        "pct": 0,
        "next": 0.0,
        "label": "Cache cleanup",
    }
    _cache_draw(True)
    try:
        _leo_exit_cleanup()
    except BaseException:
        pass
    finally:
        _CACHE_UI = None
    if tty:
        try:
            cols = shutil.get_terminal_size((100, 20)).columns - 1
            sys.stdout.write("\r" + " " * cols + "\r")
        except Exception:
            pass
    try:
        size = _cache_size_text(_cache_tree_size(CACHE_DIR))
    except Exception:
        size = "0 MB"
    print(f"  {GREEN}{BOLD}✓ Cache OK{RESET} {MUTED}({size}){RESET}", flush=True)
    notes, _STARTUP_NOTES = _STARTUP_NOTES or [], None
    for line in notes:
        print(line, flush=True)


def _install_exit_hooks():
    import atexit, signal

    atexit.register(_leo_exit_cleanup)

    def _sig(*_a):
        _leo_exit_cleanup()
        os._exit(0)

    for _n in ("SIGTERM", "SIGBREAK", "SIGINT"):
        try:
            if _n != "SIGINT":
                signal.signal(getattr(signal, _n), _sig)
        except Exception:
            pass
    if sys.platform == "win32":
        try:
            import ctypes

            _H = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_uint)

            def _ctrl(ev):
                if ev in (0, 1):
                    if _CTRLC[0]:
                        return 1
                    _CTRLC[0] = True
                    _purge_tmp_now()
                elif ev in (2, 5, 6):
                    _t = threading.Thread(
                        target=_leo_exit_cleanup, kwargs={"fast": True}, daemon=True
                    )
                    _t.start()
                    _t.join(4.2)
                return 0

            _install_exit_hooks._h = _H(_ctrl)
            ctypes.windll.kernel32.SetConsoleCtrlHandler(_install_exit_hooks._h, 1)
        except Exception:
            pass


if __name__ == "__main__":
    try:
        _CACHE_OWNER = _claim_cache()
        for _path in (
            CACHE_ROOT,
            CACHE_DIR,
            TMP_DIR,
            os.path.join(CACHE_ROOT, "pycache"),
        ):
            try:
                _directory(_path)
            except (FileNotFoundError, PermissionError):
                pass
    except OSError as exc:
        raise SystemExit(f"Leo cannot safely own its cache: {exc}")
    _discard_owned(os.path.join(CACHE_ROOT, "pycache"), True)
import tags as audiotags
from http.server import HTTPServer, BaseHTTPRequestHandler
from socketserver import ThreadingMixIn
from urllib.parse import urlparse, unquote, parse_qs, quote

LEO_VERSION = "3.0"
PORT = 8000
_LOCAL_ONLY = False
ROOT_FOLDER = "auto"
ALLOW_DRIVE_SWITCH = True


def _available_roots():
    if os.name == "nt":
        import string

        return [l + ":/" for l in string.ascii_uppercase if os.path.exists(l + ":\\")]
    return [os.path.expanduser("~")]


def _drive_kind(letter):
    try:
        import ctypes

        t = ctypes.windll.kernel32.GetDriveTypeW(letter + ":\\")
        return {
            2: "USB / removable",
            3: "Local disk",
            4: "Network drive",
            5: "CD / DVD",
            6: "RAM disk",
        }.get(t, "Drive")
    except Exception:
        return "Drive"


def _drive_label(letter):
    try:
        import ctypes

        buf = ctypes.create_unicode_buffer(261)
        ok = ctypes.windll.kernel32.GetVolumeInformationW(
            letter + ":\\", buf, 261, None, None, None, None, 0
        )
        return buf.value if ok else ""
    except Exception:
        return ""


def _suggest_drive():
    import string

    sysd = os.environ.get("SystemDrive", "C:")[:1].upper()
    infos = []
    for l in string.ascii_uppercase:
        if not os.path.exists(l + ":\\"):
            continue
        try:
            du = shutil.disk_usage(l + ":\\")
        except Exception:
            continue
        if du.total > 0:
            infos.append((l, _drive_kind(l), du.used))
    gb = lambda n: f"{n / 1024**3:,.0f} GB"
    local = [i for i in infos if i[0] != sysd and i[1] == "Local disk"]
    if local:
        l, _k, used = max(local, key=lambda i: i[2])
        return (
            l,
            f"it is a local disk, not the Windows drive, and holds the most data ({gb(used)} used) — usually where your movies, music and photos are.",
        )
    other = [i for i in infos if i[0] != sysd]
    if other:
        l, k, used = max(other, key=lambda i: i[2])
        return (
            l,
            f"it is the only drive besides the Windows drive ({k}, {gb(used)} used).",
        )
    return (infos[0][0] if infos else sysd), "it is the only drive on this PC."


def _default_root():
    if os.name == "nt":
        return _suggest_drive()[0] + ":/"
    roots = _available_roots()
    return (roots or ["/"])[0]


_ROOT_AUTO = ROOT_FOLDER.strip().lower() == "auto" or not os.path.exists(ROOT_FOLDER)
if _ROOT_AUTO:
    ROOT_FOLDER = _default_root()


class DriveContext(NamedTuple):
    root: str
    prefix: str
    drive: str

    def contains(self, path):
        return path == self.root or path.startswith(self.prefix)


def _drive_context(folder, drive):
    root = os.path.normpath(os.path.abspath(folder))
    return DriveContext(root, root if root.endswith(os.sep) else root + os.sep, drive)


_CTX_CACHE = {}


def _context_for(label):
    cur = _DRIVE
    label = (label or "").strip().upper()
    if not label or label == str(cur.drive).upper():
        return cur
    if (
        os.name == "nt"
        and ALLOW_DRIVE_SWITCH
        and re.fullmatch(r"[A-Z]:", label)
        and os.path.exists(label + "\\")
    ):
        ctx = _CTX_CACHE.get(label)
        if ctx is None:
            ctx = _CTX_CACHE[label] = _drive_context(label + "/", label)
        return ctx
    return cur


def _migrate_old_cache():
    if _CACHE_OWNER is None:
        return
    try:
        _directory(CACHE_ROOT, create=True)
        old = os.path.join(BASE_DIR, ".leo_cache")
        if os.path.lexists(old) and not os.path.lexists(CACHE_DIR):
            _directory(old)
            os.rename(old, CACHE_DIR)
        _discard_owned(os.path.join(BASE_DIR, "__pycache__"), True)
    except OSError:
        pass


_DRIVE = _drive_context(
    ROOT_FOLDER,
    ROOT_FOLDER.split(":")[0].upper() + ":" if ":" in ROOT_FOLDER else ROOT_FOLDER,
)


def _rgb(r, g, b):
    return f"\033[38;2;{r};{g};{b}m"


RESET, BOLD = "\033[0m", "\033[1m"
AMBER = _rgb(245, 166, 35)
GOLD = _rgb(255, 200, 87)
LINE = _rgb(120, 84, 20)
TEXT = _rgb(236, 236, 236)
MUTED = _rgb(140, 140, 140)
GREEN = _rgb(74, 222, 128)
RED = _rgb(248, 113, 113)


def _ansi_len(s):
    import re

    return len(re.sub(r"\x1b\[[0-9;]*m", "", s))


import re as _re

_ANSI = _re.compile(r"\x1b\[[0-9;]*m")
_ART_CHARS = _re.compile(r"[█▀▄▌▐░▒▓╗╔╝╚║═╦╩╠╣╬│┌┐└┘├┤─┬┴┼]")
_raw_print = print


def _term_cols():
    try:
        return shutil.get_terminal_size((100, 30)).columns
    except Exception:
        return 100


def _hard_split(tok, room, width):
    out, cur, w = [], "", 0
    for part in _re.split(r"(\x1b\[[0-9;]*m)", tok):
        if not part:
            continue
        if part.startswith("\x1b["):
            cur += part
            continue
        for ch in part:
            if w >= room:
                out.append(cur)
                cur, w, room = "", 0, width
            cur += ch
            w += 1
    out.append(cur)
    return out


def _wrap_ansi(line, cols):
    vis = _ANSI.sub("", line)
    width = max(20, cols - 1)
    if len(vis) <= width or _ART_CHARS.search(vis):
        return [line]
    lead = len(vis) - len(vis.lstrip(" "))
    hang = lead + (3 if vis.lstrip(" ")[:1] == "◆" else 0)
    hang = min(hang, width // 3)
    pad = " " * hang
    lines, cur, curw, pend = [], "", 0, ""
    for t in _re.split(r"( +)", line):
        if not t:
            continue
        if t.strip(" ") == "":
            if curw == 0 and not lines:
                cur += t
                curw += len(t)
            else:
                pend = t
            continue
        w = len(_ANSI.sub("", t))
        gap = len(pend) if curw else 0
        if curw + gap + w <= width:
            cur += (pend if curw else "") + t
            curw += gap + w
        else:
            if curw > (hang if lines else lead) or (lines == [] and curw > lead):
                lines.append(cur)
                cur, curw = pad, hang
            if curw + w <= width:
                cur += t
                curw += w
            else:
                pieces = _hard_split(t, width - curw, width - hang)
                for k, pc in enumerate(pieces):
                    if k:
                        lines.append(cur)
                        cur, curw = pad, hang
                    cur += pc
                    curw += len(_ANSI.sub("", pc))
        pend = ""
    lines.append(cur)
    return lines


def print(*args, **kw):
    try:
        if (
            kw.get("file") is None
            and kw.get("sep", " ") == " "
            and kw.get("end", "\n") == "\n"
        ):
            text = " ".join(str(a) for a in args)
            if "\r" not in text:
                cols = _term_cols()
                out = []
                for ln in text.split("\n"):
                    out += _wrap_ansi(ln, cols)
                kw.pop("sep", None)
                kw.pop("end", None)
                return _raw_print("\n".join(out), **kw)
    except Exception:
        pass
    return _raw_print(*args, **kw)


from leo_auth import (
    Auth,
    StoreError,
    MIN_LEN,
    digest as _tkey,
    valid_user,
    valid_secret,
)
import ssl
from http.cookies import SimpleCookie, CookieError

_AUTH = Auth(BASE_DIR, CACHE_ROOT)

_LOGQ = queue.Queue(maxsize=5000)

_ZIP_JOBS = {}
_ZIP_READERS = threading.Lock()
_PENDING_RM = set()
_PENDING_LOCK = threading.Lock()
_JSET = set()
_JLOCK = threading.Lock()


def _rm_file(path, tries=6):
    for _t in range(tries):
        try:
            if not os.path.exists(path):
                return True
            if os.path.isdir(path) and not os.path.islink(path):
                try:
                    shutil.rmtree(path, onexc=_rm_readonly)
                except TypeError:
                    shutil.rmtree(path, onerror=_rm_readonly)
                if not os.path.exists(path):
                    return True
                raise OSError("folder not removed yet")
            os.remove(path)
            return True
        except FileNotFoundError:
            return True
        except OSError:
            time.sleep(0.15)
    return not os.path.exists(path)


def _rm_or_queue(path):
    ok = _rm_file(path)
    if not ok:
        with _PENDING_LOCK:
            _PENDING_RM.add(path)
    return ok


def _pending_retry():
    with _PENDING_LOCK:
        items = list(_PENDING_RM)
    for p in items:
        if _rm_file(p, tries=1):
            with _PENDING_LOCK:
                _PENDING_RM.discard(p)
            _journal_del(p)


def _journal_save():
    try:
        os.makedirs(CACHE_ROOT, exist_ok=True)
        jp = os.path.join(CACHE_ROOT, "leopart.journal")
        with open(jp + ".tmp", "w", encoding="utf-8") as f:
            json.dump(sorted(_JSET), f)
        os.replace(jp + ".tmp", jp)
    except Exception:
        pass


def _journal_add(p):
    with _JLOCK:
        _JSET.add(p)
        _journal_save()


def _journal_del(p):
    with _JLOCK:
        if p in _JSET:
            _JSET.discard(p)
            _journal_save()


def _journal_sweep():
    removed = 0
    try:
        with open(os.path.join(CACHE_ROOT, "leopart.journal"), encoding="utf-8") as f:
            old = json.load(f)
    except Exception:
        old = []
    for p in old:
        try:
            if isinstance(p, str) and p.lower().endswith(".leopart"):
                if os.path.exists(p):
                    if _rm_or_queue(p):
                        removed += 1
                    else:
                        _JSET.add(p)
        except Exception:
            pass
    _journal_save()
    return removed


_ZIP_STAGES = set()
_ZIP_STAGES_LOCK = threading.Lock()


def _stage_key(path):
    return os.path.normcase(os.path.abspath(path))


def _zip_stage_candidates(paths):
    out = []

    def add(c):
        if c and c not in out:
            out.append(c)

    if paths:
        p = os.path.abspath(paths[0])
        drv = os.path.splitdrive(p)[0]
        if drv and not drv.startswith("\\\\"):
            add(drv + os.sep)
        add(os.path.dirname(p) or p)
    return out


def _zip_stage_make(paths, did):
    last = None
    for base in _zip_stage_candidates(paths):
        folder = os.path.join(base, ".leozip-" + did + ".leopart")
        try:
            os.mkdir(folder)
        except OSError as exc:
            last = exc
            continue
        _journal_add(folder)
        with _ZIP_STAGES_LOCK:
            _ZIP_STAGES.add(_stage_key(folder))
        if os.name == "nt":
            try:
                import ctypes

                ctypes.windll.kernel32.SetFileAttributesW(folder, 0x2)
            except Exception:
                pass
        return folder
    raise OSError(
        "Cannot create a temporary folder on the same drive as the files ("
        + (str(last) or "access denied")
        + ")"
    )


def _zip_stage_drop(folder):
    if not folder:
        return
    gone = _rm_or_queue(folder)
    if gone:
        _journal_del(folder)
    with _ZIP_STAGES_LOCK:
        _ZIP_STAGES.discard(_stage_key(folder))


def _sweep_dir(full, names):
    for name in names:
        if not name.lower().endswith(".leopart"):
            continue
        fp = os.path.join(full, name)
        if os.path.normcase(fp) in _UP_ACTIVE:
            continue
        with _ZIP_STAGES_LOCK:
            if _stage_key(fp) in _ZIP_STAGES:
                continue
        try:
            if time.time() - os.path.getmtime(fp) < 5:
                continue
        except OSError:
            continue
        if _rm_or_queue(fp):
            _journal_del(fp)


def _keepalive(conn):
    try:
        conn.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        if (
            sys.platform == "win32"
            and hasattr(conn, "ioctl")
            and hasattr(socket, "SIO_KEEPALIVE_VALS")
        ):
            conn.ioctl(socket.SIO_KEEPALIVE_VALS, (1, 5000, 2000))
        else:
            for opt, val in (
                ("TCP_KEEPIDLE", 5),
                ("TCP_KEEPINTVL", 2),
                ("TCP_KEEPCNT", 3),
            ):
                if hasattr(socket, opt):
                    conn.setsockopt(socket.IPPROTO_TCP, getattr(socket, opt), val)
    except Exception:
        pass


_UP_ACTIVE = {}
_UP_LOCK = threading.Lock()
_UP_ADMISSION = threading.Lock()


def _upload_key(path):
    key = os.path.normcase(os.path.realpath(path))
    if os.name == "nt" and not key.startswith("\\\\?\\"):
        key = key.rstrip(" .")
    return key


def _upload_conflict(handler, path, drain=True, message=None, code=409):
    handler.close_connection = True
    if drain:
        try:
            left = int(handler.headers.get("Content-Length", 0) or 0)
            if 0 < left <= (16 << 20):
                handler.connection.settimeout(5)
                while left > 0:
                    chunk = handler.rfile.read(min(262144, left))
                    if not chunk:
                        break
                    left -= len(chunk)
        except Exception:
            pass
    handler.send_json(
        {
            "error": message
            or (
                'A file named "'
                + os.path.basename(path)
                + '" already exists - rename it to upload'
            )
        },
        code,
    )


class _UploadNoSpace(OSError):
    pass


def _write_upload_body(reader, destination, length, state):
    block = memoryview(bytearray(min(262144, length)))
    remaining = length
    while remaining and not state["cancel"] and not state.get("abort"):
        target = block if remaining >= len(block) else block[:remaining]
        count = reader.readinto(target)
        if not count:
            break
        destination.write(target if count == len(target) else target[:count])
        remaining -= count
    return remaining


def _up_drop_conn(st):
    conn = st.get("conn")
    if conn is not None:
        try:
            conn.shutdown(socket.SHUT_RDWR)
        except Exception:
            pass


def _up_abort_all(wait=1.5):
    owners = []
    for _ in range(5):
        try:
            owners = list(_UP_ACTIVE.values())
            break
        except RuntimeError:
            time.sleep(0.01)
    for st in owners:
        st["cancel"] = True
        _up_drop_conn(st)
    end = time.monotonic() + wait
    for st in owners:
        if st.get("chunked") and not st["lock"].locked():
            continue
        st["done"].wait(max(0.0, end - time.monotonic()))
    try:
        _journal_sweep()
    except Exception:
        pass


class _UploadOffset(OSError):
    pass


def _up_chunk_drop(key, st, remove=True):
    if remove:
        _rm_or_queue(st["part"])
    if not os.path.lexists(st["part"]):
        _journal_del(st["part"])
    st["done"].set()
    if _UP_ACTIVE.get(key) is st and not st["waiters"]:
        _UP_ACTIVE.pop(key, None)


def _up_chunk_discard(key, st):
    st["cancel"] = True
    st["abort"] = True
    _up_drop_conn(st)
    got = st["lock"].acquire(timeout=8)
    try:
        with _UP_LOCK:
            _up_chunk_drop(key, st)
    finally:
        if got:
            st["lock"].release()
    return not os.path.lexists(st["part"])


_BOOT = os.urandom(8).hex()
_UP_RETRY_GRACE = 600


def _up_reap():
    now = time.monotonic()
    try:
        items = list(_UP_ACTIVE.items())
    except RuntimeError:
        return
    for key, st in items:
        if not st.get("chunked") or now - st["last"] <= _UP_RETRY_GRACE:
            continue
        if not st["lock"].acquire(False):
            continue
        try:
            with _UP_LOCK:
                if _UP_ACTIVE.get(key) is st and not st["waiters"]:
                    _up_chunk_drop(key, st)
        finally:
            st["lock"].release()


def _byte_range(header, size, viewer=False):
    if size == 0:
        return 200, 0, 0
    match = _re.fullmatch(r"bytes=([0-9]*)-([0-9]*)", (header or "").strip(), _re.I)
    if not match or not any(match.groups()):
        return 200, 0, size
    first, last = match.groups()

    def offset(value):
        value = value.lstrip("0")
        return size if len(value) > len(str(size)) else min(int(value or "0"), size)

    if first:
        start = offset(first)
        if start >= size:
            return 416, 0, 0
        end = min(offset(last), size - 1) if last else size - 1
    else:
        start, end = size - offset(last), size - 1
    if start > end:
        return 416, 0, 0
    length = end - start + 1
    if viewer:
        cap = (2 if first and start == 0 and not last else 8) * 1024 * 1024
        length = min(length, cap)
        if not first:
            start = size - length
    return 206, start, length


def _stream_range(handler, f, length, chunk_size=262144, media=False):
    try:
        block = memoryview(bytearray(min(chunk_size, length)))
        while length:
            target = block if length >= len(block) else block[:length]
            count = f.readinto(target)
            if not count:
                break
            handler.wfile.write(target if count == len(target) else target[:count])
            length -= count
            if media:
                _MEDIA_ACT.beat()
        if length == 0:
            return True
    except (OSError, ValueError):
        pass
    handler.close_connection = True
    return False


def _log(line):
    try:
        _LOGQ.put_nowait(line)
    except queue.Full:
        pass


_RQ_WHAT = {
    "/": "Open Leo",
    "/index.html": "Open Leo",
    "/login": "Login page",
    "/login.html": "Login page",
    "/api/login": "Sign in",
    "/api/logout": "Sign out",
    "/api/files": "Browse folder",
    "/api/drives": "Drives",
    "/api/setdrive": "Switch drive",
    "/api/thumb": "Thumbnails",
    "/api/preview": "Previews",
    "/api/cover": "Album covers",
    "/api/audiometa": "Track info",
    "/api/lyrics": "Lyrics",
    "/api/view": "View file",
    "/api/download": "Download",
    "/api/zipprep": "ZIP download",
    "/api/zip": "ZIP download",
    "/api/zipget": "ZIP download",
    "/api/dlcancel": "Download cancel",
    "/api/upload": "Upload",
    "/api/upcancel": "Upload cancel",
    "/api/mkdir": "New folder",
    "/api/rename": "Rename",
    "/api/move": "Move",
    "/api/delete": "Delete",
    "/api/delete_bulk": "Delete",
    "/api/props": "Properties",
    "/api/propscancel": "Properties cancel",
    "/api/vtracks": "Video tracks",
    "/api/vsub": "Subtitles",
    "/api/vsubprep": "Subtitles",
    "/api/vastream": "Audio track",
    "/api/vdiag": "Video check",
    "/api/streamlink": "Stream link",
    "/speedtest": "Speed test",
    "/api/speedtest": "Speed test",
}
_RQ_GROUPED = frozenset(("/api/thumb", "/api/preview", "/api/cover", "/api/audiometa"))
_RQ_QUIET = frozenset(
    (
        "/api/upkeep",
        "/api/zippause",
        "/api/ping",
        "/api/info",
        "/api/zipstatus",
        "/api/propsstatus",
        "/api/myip",
        "/api/drives",
        "/app.css",
        "/login.css",
        "/viewer.css",
        "/app.js",
        "/viewer.js",
        "/favicon.ico",
        "/manifest.webmanifest",
    )
)
_RQ_POLL = frozenset(
    ("/api/ping", "/api/info", "/api/zipstatus", "/api/propsstatus", "/api/myip")
)
_RQ_WHY = {
    400: "bad request",
    401: "sign-in needed",
    403: "not allowed",
    404: "not found",
    405: "not allowed",
    409: "conflict",
    413: "too large",
    416: "bad range",
    429: "too many tries",
    500: "server error",
    503: "busy, will retry",
}
_RQ_PENDING = {}


def _short(n, w=30):
    return n if len(n) <= w else n[: w - 10] + "…" + n[-9:]


def _evt(ip, method, what, kind, text):
    try:
        _LOGQ.put_nowait((ip or "·", method, what, (kind, text), 0.0))
    except Exception:
        pass


def _zip_evt(job, kind, text):
    _evt(
        job.get("ip"),
        "ZIP",
        "ZIP · " + _short(job.get("name") or "download.zip"),
        kind,
        text,
    )


def _rq_target(query):
    try:
        raw = parse_qs(query).get("path", [""])[0]
    except Exception:
        raw = ""
    name = os.path.basename(raw.replace("\\", "/").rstrip("/")) or raw
    return (name[:12] + "…" + name[-9:]) if len(name) > 22 else name


def _rq_describe(method, path, query, status, cancelled):
    if cancelled:
        kind, text = "cancel", "cancelled"
    elif status is None:
        kind, text = "cancel", "cancelled"
    elif status >= 400:
        kind, text = "error", f"{status} {_RQ_WHY.get(status, 'error')}"
    elif status == 304:
        kind, text = "cached", "cached"
    else:
        kind, text = "ok", "done"
    if path in _RQ_POLL and (status is None or status < 500):
        return None
    quiet = (
        path in _RQ_QUIET
        or path.startswith("/assets/")
        or method in ("OPTIONS", "HEAD")
        or path.endswith((".woff2", ".woff", ".svg", ".png", ".ico", ".webmanifest"))
    )
    if quiet and kind in ("ok", "cached"):
        return None
    what = _RQ_WHAT.get(path) or (path[:24] if path else "request")
    if path.startswith("/s/"):
        what = "Shared stream"
    if path not in _RQ_GROUPED:
        target = _rq_target(query)
        if target and path not in ("/api/login", "/api/logout"):
            what = f"{what} · {target}"
    return (kind, text), what


def _rq_add(item, now):
    ip, method, what, (kind, text), secs = item
    key = (ip, method, what, kind, text)
    row = _RQ_PENDING.get(key)
    if row:
        row[0] += 1
        row[2] = now
        row[3] = max(row[3], secs)
    else:
        _RQ_PENDING[key] = [1, now, now, secs]


def _rq_flush(now, force=False):
    for key in list(_RQ_PENDING):
        n, first, last, secs = _RQ_PENDING[key]
        if not (force or now - last >= 0.6 or now - first >= 3.0):
            continue
        del _RQ_PENDING[key]
        ip, method, what, kind, text = key
        col, sym = {
            "ok": (GREEN, "✓"),
            "cached": (GREEN, "✓"),
            "error": (RED, "✗"),
            "cancel": (AMBER, "⊘"),
        }[kind]
        if kind == "error" and text.endswith("will retry"):
            col, sym = AMBER, "…"
        extra = (
            f" {MUTED}×{n}{RESET}"
            if n > 1
            else (f" {MUTED}{secs:.1f}s{RESET}" if secs >= 1.0 else "")
        )
        print(_log_row(ip, method, what, f"{col}{sym} {text}{RESET}{extra}"))


_ROW_W = 44


def _log_row(ip, method, what, status, tail=""):
    room = _ROW_W - len(tail)
    if len(what) > room:
        what = what[: max(1, room - 1)] + "…"
    pad = " " * max(0, _ROW_W - len(what) - len(tail))
    return (
        f"  {MUTED}{ip:<15}{RESET}  {MUTED}{method:<6}{RESET}{TEXT}{what}{RESET}"
        f"{MUTED}{tail}{RESET}{pad} {status}"
    )


_VIDEO_EXT = (
    ".mkv",
    ".mp4",
    ".m4v",
    ".webm",
    ".avi",
    ".mov",
    ".ts",
    ".m2ts",
    ".wmv",
    ".flv",
    ".mpg",
    ".mpeg",
    ".3gp",
    ".ogv",
    ".vob",
)
_AUDIO_EXT = (
    ".mp3",
    ".flac",
    ".wav",
    ".wave",
    ".aiff",
    ".aif",
    ".aifc",
    ".bwf",
    ".m4a",
    ".aac",
    ".ogg",
    ".oga",
    ".opus",
    ".wma",
    ".alac",
    ".ape",
    ".mka",
    ".wv",
)
_ACT_FOLLOW = frozenset(
    (
        "/api/view",
        "/api/vastream",
        "/api/vsub",
        "/api/vsubprep",
        "/api/vtracks",
        "/api/vdiag",
        "/api/streamlink",
        "/api/preview",
        "/api/cover",
        "/api/audiometa",
        "/api/lyrics",
    )
)
_ACT_BURST = {
    "/api/thumb": "thumbnails",
    "/api/preview": "previews",
    "/api/cover": "covers",
    "/api/audiometa": "track info",
}
_ACT_VERB = {
    "watch": ("▶ Watching", "watched"),
    "listen": ("♪ Listening", "listened"),
    "view": ("◉ Viewing", "viewed"),
    "stream": ("⇄ Streaming", "streamed"),
}
_ACT = {}
_ACT_ENDED = {}
_BURSTS = {}
_ACT_LOCK = threading.Lock()
_ACT_IDLE = {"watch": 45.0, "listen": 45.0, "view": 45.0, "stream": 20.0}


def _watch_time(secs):
    secs = int(max(0, secs))
    h, rem = divmod(secs, 3600)
    m, sec = divmod(rem, 60)
    return f"{h}h {m:02d}m" if h else (f"{m}m {sec:02d}s" if m else f"{sec}s")


def _short_name(name):
    name = os.path.basename(name.replace("\\", "/").rstrip("/")) or name
    return (name[:12] + "…" + name[-9:]) if len(name) > 22 else name


def _act_kind(name):
    low = name.lower()
    return (
        "watch"
        if low.endswith(_VIDEO_EXT)
        else "listen"
        if low.endswith(_AUDIO_EXT)
        else "view"
    )


def _act_start_line(ip, kind, name):
    return _log_row(ip, "", name, f"{GREEN}{BOLD}{_ACT_VERB[kind][0]}{RESET}")


def _act_stop_line(ip, kind, name, secs):
    return _log_row(
        ip,
        "",
        name,
        f"{AMBER}{BOLD}■ Stopped{RESET}",
        f" · {_ACT_VERB[kind][1]} {_watch_time(secs)}",
    )


def _act_burst_line(ip, row):
    parts = " · ".join(f"{k} ×{n}" if n > 1 else k for k, n in row["c"].items())
    secs = row["last"] - row["t0"]
    tail = f" · {secs:.1f}s" if secs >= 1.0 else ""
    return _log_row(ip, "", parts, f"{GREEN}{BOLD}✓ Loaded{RESET}", tail)


def _act_find(ip, name):
    return _ACT.get((ip, name))


def _act_begin(h):
    ip = h.address_string()
    parsed = urlparse(getattr(h, "path", "") or "")
    path = unquote(parsed.path)
    now = time.monotonic()
    line = None
    key = None
    if path.startswith("/s/"):
        parts = path.split("/", 3)
        tok = parts[2] if len(parts) > 2 else ""
        ent = _STREAM_TOK.get(tok) if re.fullmatch("[0-9a-f]{32}", tok) else None
        if not ent or ent[1] <= time.time():
            h._act_key = None
            return
        name = _short_name(os.path.basename(ent[0]))
        key = (ip, name)
        with _ACT_LOCK:
            row = _ACT.get(key)
            if row is None:
                row = _ACT[key] = {"kind": "stream", "t0": now, "last": now, "n": 0}
                line = _act_start_line(ip, "stream", name)
            row["n"] += 1
            row["last"] = now
    elif path in _ACT_FOLLOW:
        name = _rq_target(parsed.query)
        key = (ip, name)
        with _ACT_LOCK:
            row = _ACT.get(key)
            if row is None:
                key = None
            else:
                row["n"] += 1
                row["last"] = now
    h._act_key = key
    if line:
        _log(line)


def _act_end(h, path, query, status, cancelled):
    ip = h.address_string()
    now = time.monotonic()
    key = getattr(h, "_act_key", None)
    h._act_key = None
    lines = []
    quiet_ok = status is None or cancelled or status < 400 or status in (416, 503)
    try:
        q = parse_qs(query)
    except Exception:
        q = {}
    swallow = False
    with _ACT_LOCK:
        if key is not None:
            row = _ACT.get(key)
            if row:
                row["n"] = max(0, row["n"] - 1)
                row["last"] = now
            if path.startswith("/s/") and quiet_ok:
                swallow = True
        if path == "/api/viewing":
            swallow = True
            raw = q.get("path", [""])[0]
            name = _short_name(raw)
            k = (ip, name)
            ending = q.get("end") == ["1"]
            if raw and (status is None or status < 400):
                row = _ACT.get(k)
                if ending:
                    if row:
                        del _ACT[k]
                        _ACT_ENDED[k] = now
                        lines.append(
                            _act_stop_line(ip, row["kind"], name, now - row["t0"])
                        )
                elif row:
                    row["last"] = now
                elif now - _ACT_ENDED.get(k, -99.0) > 4.0:
                    kind = _act_kind(raw)
                    _ACT[k] = {"kind": kind, "t0": now, "last": now, "n": 0}
                    lines.append(_act_start_line(ip, kind, name))
        elif path == "/api/view" and quiet_ok:
            swallow = True
        elif path in _ACT_FOLLOW and path in _ACT_BURST or path == "/api/thumb":
            if quiet_ok:
                swallow = True
                if (
                    status is not None
                    and not cancelled
                    and status < 400
                    or status == 304
                ):
                    row = _BURSTS.get(ip)
                    if row is None:
                        row = _BURSTS[ip] = {"c": {}, "t0": now, "last": now}
                    lab = _ACT_BURST[path]
                    row["c"][lab] = row["c"].get(lab, 0) + 1
                    row["last"] = now
        elif path in _ACT_FOLLOW and quiet_ok:
            swallow = True
    for ln in lines:
        _log(ln)
    return swallow


def _act_sweep(now, force=False):
    out = []
    with _ACT_LOCK:
        for k, row in list(_ACT.items()):
            if force or (row["n"] <= 0 and now - row["last"] >= _ACT_IDLE[row["kind"]]):
                del _ACT[k]
                _ACT_ENDED[k] = now
                out.append(
                    _act_stop_line(k[0], row["kind"], k[1], row["last"] - row["t0"])
                )
        for k, t in list(_ACT_ENDED.items()):
            if now - t > 60:
                del _ACT_ENDED[k]
        for ip, row in list(_BURSTS.items()):
            if force or now - row["last"] >= 1.2 or now - row["t0"] >= 8.0:
                del _BURSTS[ip]
                out.append(_act_burst_line(ip, row))
    for ln in out:
        _log(ln)


def _log_worker():
    while True:
        try:
            item = _LOGQ.get(timeout=0.25)
        except queue.Empty:
            item = None
        try:
            now = time.monotonic()
            if isinstance(item, tuple):
                _rq_add(item, now)
            elif item is not None:
                _rq_flush(now, force=True)
                print(item)
            _rq_flush(now)
            _act_sweep(now)
        except Exception:
            pass


def read_password_win(prompt):
    import msvcrt

    sys.stdout.write(prompt)
    sys.stdout.flush()
    pw = []
    while True:
        ch = msvcrt.getwch()
        if ch in ("\r", "\n"):
            sys.stdout.write("\n")
            sys.stdout.flush()
            break
        elif ch == "\x03":
            sys.stdout.write("\n")
            raise KeyboardInterrupt
        elif ch == "\x08":
            if pw:
                pw.pop()
                sys.stdout.write("\b \b")
                sys.stdout.flush()
        elif ch == "\x00" or ch == "\xe0":
            msvcrt.getwch()
        elif ord(ch) >= 32:
            pw.append(ch)
            sys.stdout.write("*")
            sys.stdout.flush()
    return "".join(pw)


def read_password(prompt):
    if sys.platform == "win32":
        try:
            return read_password_win(prompt)
        except Exception:
            pass
    try:
        import getpass as _gp

        return _gp.getpass(prompt)
    except Exception:
        raise SystemExit("A private terminal is required for password entry.")


_RT_LABEL = 14


def _rt_sub(label, value):
    return f"     {MUTED}{label:<{_RT_LABEL}}{RESET}{TEXT}{value}{RESET}"


def _cache_use_value(used, limit):
    if not limit:
        return f"{AMBER}{BOLD}{_cache_size_text(used)}{RESET}"
    frac = min(1.0, used / limit)
    cells = min(10, max(1 if used else 0, round(frac * 10)))
    bar = f"{AMBER}{'▰' * cells}{LINE}{'▱' * (10 - cells)}{RESET}"
    return f"{AMBER}{BOLD}{_cache_size_text(used)}{RESET}{TEXT} of {_cache_size_text(limit)}{RESET}   {bar} {MUTED}{frac * 100:.0f}%{RESET}"


def print_runtime_info():
    import shutil as _sh

    W = max(20, min(75, _sh.get_terminal_size((100, 30)).columns - 4))
    rule = f"  {LINE}{'─' * W}{RESET}"

    def row(label, value):
        print(f"  {AMBER}◆{RESET}  {MUTED}{label:<{_RT_LABEL}}{RESET}{value}")

    def sub(label, value):
        print(_rt_sub(label, value))

    def pkg_ver(name):
        try:
            import importlib.metadata as _md

            return _md.version(name)
        except Exception:
            return ""

    try:
        own = (
            os.path.abspath(sys.executable)
            .lower()
            .startswith(os.path.join(BASE_DIR, "runtime").lower() + os.sep)
        )
    except Exception:
        own = False
    bits = 64 if sys.maxsize > 2**32 else 32
    pyver = sys.version.split()[0]

    print()
    print(f"  {AMBER}{BOLD}Runtime{RESET}")
    print(rule)
    row("Project Leo", f"{TEXT}{BOLD}v{LEO_VERSION}{RESET}")
    row("Python", f"{TEXT}{BOLD}{pyver}{RESET} {MUTED}({bits}-bit){RESET}")
    sub("Location", sys.executable)
    try:
        import PIL

        pil_ver = pkg_ver("pillow") or getattr(PIL, "__version__", "?")
        row("Pillow", f"{TEXT}{BOLD}{pil_ver}{RESET}")
        sub("Location", os.path.dirname(os.path.abspath(PIL.__file__)))
    except ImportError:
        row(
            "Pillow",
            f"{RED}not installed{RESET} {MUTED}(no thumbnails / cover art){RESET}",
        )
    pip_ver = pkg_ver("pip")
    if pip_ver:
        row("pip", f"{TEXT}{pip_ver}{RESET}")
    ff = _ffmpeg_exe()
    if ff:
        if _ffprobe_exe():
            row(
                "ffmpeg+probe",
                f"{TEXT}{BOLD}{_ffmpeg_version(ff)}{RESET} {MUTED}(ffmpeg + ffprobe, same build){RESET}",
            )
            sub("Location", os.path.dirname(ff))
        else:
            row(
                "ffmpeg+probe",
                f"{AMBER}ffprobe missing{RESET} {MUTED}(ffmpeg + ffprobe come together - run Start-Leo.bat to download them){RESET}",
            )
            sub("Location", os.path.dirname(ff))
    else:
        row(
            "ffmpeg",
            f"{RED}missing{RESET} {MUTED}(required: ffmpeg + ffprobe - run Start-Leo.bat to download them){RESET}",
        )
    row(
        "Source",
        f"{GREEN}Leo's own portable Python{RESET} {MUTED}(core\\runtime){RESET}"
        if own
        else f"{TEXT}Python installed on this PC{RESET}",
    )
    row("Leo folder", f"{TEXT}{BASE_DIR}{RESET}")
    row("Cache", f"{TEXT}{globals().get('CACHE_DIR', '')}{RESET}")
    started_size = globals().get("_CACHE_SIZE_AT_START") or 0
    cache = globals().get("_MEDIA")
    slab = getattr(cache, "slab", None)
    if slab:
        _s = _SLABS[slab]
        limit, keep_days, target = _s[1], _s[2] // 86400, _s[3]
        sub("In use", _cache_use_value(started_size, limit))
        sub("Note", f"{MUTED}size at start, not live{RESET}")
        sub(
            "Auto-trim",
            f"{TEXT}to {AMBER}{BOLD}{_cache_size_text(target)}{RESET}{MUTED} at start and exit{RESET}",
        )
        sub(
            "Keeps",
            f"{TEXT}up to {keep_days} day{'s' if keep_days != 1 else ''}{RESET}{MUTED} · size set by this drive's free space{RESET}",
        )
    else:
        sub("In use", _cache_use_value(started_size, 0))
        sub("Note", f"{MUTED}size at start, not live{RESET}")
        sub("Limit", f"{MUTED}could not read cache-drive space{RESET}")
    print(rule)


_OFFLINE_OK = {"on": False}


def _has_network():
    try:
        sk = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sk.connect(("10.255.255.254", 9))
            if not sk.getsockname()[0].startswith("127."):
                return True
        finally:
            sk.close()
    except OSError:
        pass
    try:
        ips = get_lan_ips(max_age=0)
        return bool(ips) and ips[0][0] != "127.0.0.1"
    except Exception:
        return True


def _wait_for_network_back():
    sys.stdout.write("\r\n")
    print(f"  {RED}{BOLD}✗ Network connection lost{RESET}")
    print(
        f"  {MUTED}Leo is paused. Waiting for a network (Wi-Fi, LAN cable, hotspot...) to come back...{RESET}"
    )
    print(f"  {AMBER}{BOLD}Q{RESET} {MUTED}= quit (type Q, then press Enter){RESET}")
    sys.stdout.write(f"  {AMBER}›{RESET} ")
    sys.stdout.flush()
    try:
        import msvcrt
    except Exception:
        msvcrt = None
    pend = False
    while True:
        t = time.time()
        while time.time() - t < 3:
            if msvcrt and msvcrt.kbhit():
                ch = msvcrt.getwch()
                if ch in ("\r", "\n") and pend:
                    print(f"\n\n  {AMBER}{BOLD}◆ Project Leo — Bye! 🦁{RESET}\n")
                    sys.exit(0)
                if ch == "\x08" and pend:
                    pend = False
                    sys.stdout.write("\b \b")
                    sys.stdout.flush()
                elif ch.lower() == "q" and not pend:
                    pend = True
                    sys.stdout.write(f"{AMBER}{BOLD}Q{RESET}")
                    sys.stdout.flush()
                if ch == "\x03":
                    raise KeyboardInterrupt
                if ch in ("\x00", "\xe0"):
                    msvcrt.getwch()
            time.sleep(0.05)
        if _has_network():
            break
    print(f"\n  {GREEN}{BOLD}✓ Network is back{RESET} {MUTED}- resuming{RESET}\n")


def _net_idle_check():
    if _OFFLINE_OK["on"] or _has_network():
        return False
    _wait_for_network_back()
    return True


def _startup_input(prompt, secret=False, letters=False, net=True):
    if sys.platform != "win32" or not sys.stdin or not sys.stdin.isatty():
        return read_password(prompt) if secret else input(prompt)
    import msvcrt

    if net:
        _net_idle_check()
    buf = []

    def draw():
        sys.stdout.write(prompt + ("*" * len(buf) if secret else "".join(buf)))
        sys.stdout.flush()

    draw()
    last = time.time()
    while True:
        if not msvcrt.kbhit():
            time.sleep(0.05)
            if net and time.time() - last >= 3:
                last = time.time()
                if _net_idle_check():
                    buf.clear()
                    sys.stdout.write(
                        f"  {MUTED}Network was lost - what you typed was cleared. Please type it again.{RESET}\n"
                    )
                    draw()
            continue
        ch = msvcrt.getwch()
        if ch in ("\r", "\n"):
            sys.stdout.write("\n")
            sys.stdout.flush()
            return "".join(buf)
        if ch == "\x03":
            sys.stdout.write("\n")
            raise KeyboardInterrupt
        if ch == "\x08":
            if buf:
                buf.pop()
                sys.stdout.write("\b \b")
                sys.stdout.flush()
        elif ch in ("\x00", "\xe0"):
            msvcrt.getwch()
        elif ord(ch) >= 32:
            if letters:
                if not ch.isalnum():
                    continue
                if buf:
                    buf.clear()
                    sys.stdout.write("\b \b")
                ch = ch.upper()
            buf.append(ch)
            sys.stdout.write("*" if secret else ch)
            sys.stdout.flush()


def setup_credentials():
    try:
        if any(n == "auth" for n, _t in _STARTUP["threads"]):
            _startup_join("auth")
            if _STARTUP["auth_err"] is not None:
                raise _STARTUP["auth_err"]
        else:
            _AUTH.open()
        reset = "--reset-login" in sys.argv[1:]
        if _AUTH.state and not reset:
            print(
                f"\n  {AMBER}{BOLD}◆ Login{RESET}  {MUTED}saved account:{RESET} {TEXT}{BOLD}{_AUTH.state['user']}{RESET}"
            )
            print(
                f"  {MUTED}Forgot password? type {AMBER}{BOLD}R{RESET}{MUTED} + Enter to set a new one.{RESET}"
            )
            print(
                f"  {MUTED}Remember it? type {AMBER}{BOLD}S{RESET}{MUTED} + Enter (or just Enter) to skip.{RESET}"
            )
            while True:
                ans = (
                    _startup_input(
                        f"  {TEXT}R / S{RESET}  {AMBER}›{RESET} ", letters=True
                    )
                    .strip()
                    .lower()[:1]
                )
                if ans in ("", "s"):
                    break
                if ans == "r":
                    reset = True
                    break
        if reset or not _AUTH.state:
            print(
                f"\n  {AMBER}{BOLD}◆ {'New login' if _AUTH.state else 'Create your login'}{RESET}"
            )
            print(
                f"  {MUTED}Min {MIN_LEN} characters each. Make a strong password to prevent unauthorized access.{RESET}"
            )
            if _AUTH.state:
                print(
                    f"  {MUTED}Leave the username empty to cancel and keep the old login.{RESET}"
                )
            saved = False
            while True:
                user = _startup_input(
                    f"  {TEXT}Username{RESET}  {AMBER}›{RESET} "
                ).strip()
                if not user and _AUTH.state:
                    print(f"  {MUTED}Cancelled - keeping the saved login.{RESET}")
                    break
                password = _startup_input(
                    f"  {TEXT}Password{RESET}  {AMBER}›{RESET} ", secret=True
                )
                try:
                    _AUTH.configure(user, password, reset=reset)
                    saved = True
                    break
                except ValueError as exc:
                    if isinstance(exc, json.JSONDecodeError):
                        raise StoreError(
                            "Invalid account JSON; preserve the original for recovery."
                        ) from exc
                    print(f"  {RED}✗{RESET} {MUTED}{exc}{RESET}\n")
            if saved:
                print(f"  {GREEN}{BOLD}✓ Login saved{RESET}")
    except (OSError, StoreError, ValueError, subprocess.SubprocessError) as exc:
        raise SystemExit(
            f"Leo cannot safely initialize authentication: {exc}"
        ) from None
    _startup_finish()
    print_runtime_info()


def set_root(drive_letter):
    global _DRIVE
    folder = drive_letter.rstrip("/\\") + "/"
    drive = drive_letter.rstrip("/\\").upper()
    context = _drive_context(folder, drive if drive.endswith(":") else drive + ":")
    _DRIVE = context
    return context


def get_drives(all_drives=False, context=None):
    if context is None:
        context = _DRIVE
    drives = []
    if os.name == "nt":
        import string

        for letter in string.ascii_uppercase:
            path = letter + ":\\"
            if os.path.exists(path):
                try:
                    du = shutil.disk_usage(path)
                    drives.append(
                        {
                            "letter": letter + ":",
                            "path": path,
                            "total": du.total,
                            "used": du.used,
                            "free": du.free,
                            "active": (letter + ":") == context.drive,
                        }
                    )
                except:
                    drives.append(
                        {
                            "letter": letter + ":",
                            "path": path,
                            "total": 0,
                            "used": 0,
                            "free": 0,
                            "active": (letter + ":") == context.drive,
                        }
                    )
    else:
        try:
            du = shutil.disk_usage("/")
            drives.append(
                {
                    "letter": "/",
                    "path": "/",
                    "total": du.total,
                    "used": du.used,
                    "free": du.free,
                    "active": True,
                }
            )
        except:
            pass
    if not all_drives and not ALLOW_DRIVE_SWITCH:
        drives = [d for d in drives if d["active"]]
    return drives


def choose_drive_at_start():
    if not _ROOT_AUTO or os.name != "nt":
        return
    drives = get_drives(all_drives=True)
    if len(drives) < 2:
        return
    sysd = os.environ.get("SystemDrive", "C:")[:1].upper()
    sug, _why = _suggest_drive()
    gb = lambda n: f"{n / 1024**3:,.0f} GB"
    print(f"\n  {AMBER}{BOLD}◆ Root drive{RESET}")
    if ALLOW_DRIVE_SWITCH:
        print(f"  {MUTED}Leo opens this drive first.{RESET}")
        print(f"  {MUTED}Your other drives stay available in the web page.{RESET}\n")
    else:
        print(f"  {MUTED}This is the only drive Leo will share.{RESET}\n")
    for d in drives:
        l = d["letter"][0]
        label, kind = _drive_label(l), _drive_kind(l)
        name = label or kind
        if label and kind != "Local disk":
            name += " · " + {"USB / removable": "USB", "Network drive": "Network"}.get(
                kind, kind
            )
        name = name[:23]
        tag = ""
        if l == sug:
            tag = f"   {AMBER}← suggested{RESET}"
        elif l == sysd:
            tag = f"   {MUTED}Windows drive{RESET}"
        space = f"{gb(d['free'])} free of {gb(d['total'])}"
        if _term_cols() >= 72:
            print(
                f"    {TEXT}{BOLD}{d['letter']}{RESET}  {TEXT}{name:<22}{RESET}{MUTED}{space}{RESET}{tag}"
            )
        else:
            print(f"    {TEXT}{BOLD}{d['letter']}{RESET}  {TEXT}{name}{RESET}")
            tag_len = _ansi_len(tag)
            if 8 + len(space) + tag_len <= _term_cols() - 1:
                print(f"        {MUTED}{space}{RESET}{tag}")
            else:
                print(f"        {MUTED}{space}{RESET}")
                if tag:
                    print(f"        {tag.strip()}")
    while True:
        try:
            ans = _startup_input(
                f"\n  {TEXT}Press Enter for {sug}:, or type a drive letter, then Enter{RESET}  {AMBER}›{RESET} ",
                letters=True,
            ).strip()
        except (EOFError, KeyboardInterrupt):
            break
        if not ans:
            break
        letter = ans[0].upper() + ":"
        if len(ans.rstrip(":\\/")) == 1 and any(d["letter"] == letter for d in drives):
            set_root(letter)
            break
        print(
            f'  {RED}No drive "{ans}" here.{RESET} {MUTED}Choose one of: '
            + ", ".join(d["letter"][0] for d in drives)
            + f"{RESET}"
        )
    print(f"\n  {GREEN}{BOLD}✓ Root drive  {_DRIVE.root}{RESET}")


EXTRA_MIMES = {
    ".mp4": "video/mp4",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".avi": "video/x-msvideo",
    ".mov": "video/quicktime",
    ".m4v": "video/mp4",
    ".3gp": "video/3gpp",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ac3": "audio/ac3",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".wave": "audio/wav",
    ".bwf": "audio/wav",
    ".aif": "audio/aiff",
    ".aiff": "audio/aiff",
    ".aifc": "audio/aiff",
    ".mka": "audio/x-matroska",
    ".weba": "audio/webm",
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".bmp": "image/bmp",
}


def get_mime(path):
    ext = os.path.splitext(path)[1].lower()
    return (
        EXTRA_MIMES.get(ext)
        or mimetypes.guess_type(path)[0]
        or "application/octet-stream"
    )


_INSTALLATION = os.path.normcase(os.path.realpath(os.path.dirname(BASE_DIR)))


def _under(path, root):
    try:
        return os.path.commonpath((path, root)) == root
    except ValueError:
        return False


def _shareable(path):
    name = os.path.normcase(os.path.abspath(path))
    if (
        name.lower().endswith(".leopart")
        or _under(name, _INSTALLATION)
        or os.path.normcase(os.path.realpath(path)) != name
    ):
        return False
    try:
        st = os.lstat(path)
        return _plain(st) and (
            stat.S_ISDIR(st.st_mode) or (stat.S_ISREG(st.st_mode) and st.st_nlink == 1)
        )
    except FileNotFoundError:
        return True
    except OSError:
        return False


def _safe_parts(rel):
    if not isinstance(rel, str) or any(ord(c) < 32 for c in rel):
        return False
    for part in rel.replace("\\", "/").split("/"):
        if not part:
            continue
        if (
            part in (".", "..")
            or part.lower().endswith(".leopart")
            or part.endswith((" ", "."))
            or any(c in part for c in ':<>|?*"')
            or re.fullmatch(
                r"(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?", part, re.I
            )
        ):
            return False
    return not rel.startswith(("/", "\\"))


def safe_path(rel, context):
    if not _safe_parts(rel):
        return None
    full = os.path.normpath(os.path.join(context.root, rel.replace("\\", os.sep)))
    return full if context.contains(full) and _shareable(full) else None


def _mutable(path, context):
    return bool(
        path
        and path != context.root
        and not _under(_INSTALLATION, os.path.normcase(path))
    )


_ANY_TREE = {
    "$recycle.bin": "Windows Recycle Bin. Windows manages it",
    "recycler": "Windows Recycle Bin. Windows manages it",
    "system volume information": "Windows restore data (System Volume Information)",
}
_WIN_TREE = {
    "windows": "Windows system folder. Changing it can stop the host PC from working",
    "program files": "Installed programs folder. Changing it can break your apps",
    "program files (x86)": "Installed programs folder. Changing it can break your apps",
    "programdata": "Windows and app data folder. Changing it can break your apps",
    "recovery": "Windows recovery folder",
    "boot": "Windows startup folder. Changing it can stop the host PC from starting",
    "efi": "Windows startup folder. Changing it can stop the host PC from starting",
    "config.msi": "Windows installer data",
    "msocache": "Microsoft Office installer cache",
    "perflogs": "Windows performance logs folder",
    "documents and settings": "Windows compatibility link to user profiles",
    "$winreagent": "Windows recovery data",
    "$sysreset": "Windows reset data",
    "$windows.~bt": "Windows update data",
    "$windows.~ws": "Windows update data",
}
_ROOT_FILES = {
    "pagefile.sys": "Windows uses this file as memory right now",
    "hiberfil.sys": "Windows uses this file for sleep and fast startup",
    "swapfile.sys": "Windows uses this file as memory right now",
    "dumpstack.log": "Windows crash log in use by Windows",
    "dumpstack.log.tmp": "Windows crash log in use by Windows",
}
_WIN_ROOT_SELF = {
    "users": "Windows user accounts folder",
    "bootmgr": "Windows startup file",
    "bootnxt": "Windows startup file",
    "bootsect.bak": "Windows startup file",
}
_WIN_ROOTS = {}
_ROOT_ATTR = {}
_KNOWN = None
_KNOWN_LOCK = threading.Lock()
_KNOWN_REGISTRY = {}


def _has_windows(root):
    key = os.path.normcase(root)
    v = _WIN_ROOTS.get(key)
    if v is None:
        try:
            v = os.path.isdir(os.path.join(root, "Windows", "System32"))
        except OSError:
            v = False
        _WIN_ROOTS[key] = v
    return v


_FALLBACK_KNOWN_IDS = (
    "008CA0B1-55B4-4C56-B8A8-4DE4B299D3BE",
    "724EF170-A42D-4FEF-9F26-B60E846FBA4F",
    "EDC0FE71-98D8-4F4A-B920-C8DC133CB165",
    "B2C5E279-7ADD-439F-B28C-C41FE1BBF672",
    "7BE16610-1F7F-44AC-BFF0-83E15F2FFCA1",
    "7CFBEFBC-DE1F-45AA-B843-A542AC536CC9",
    "559D40A3-A036-40FA-AF61-84CB430A4D34",
    "A3918781-E5F2-4890-B3D9-A7E54332328C",
    "AB5FB87B-7CE2-4F83-915D-550846C9537B",
    "9E52AB10-F80D-49DF-ACB8-4330F5687855",
    "56784854-C6CB-462B-8169-88E350ACB882",
    "2B0F765D-C0E9-4171-908E-08A611B84FF6",
    "3DB40B20-2A30-4DBE-917E-771DD21DD099",
    "B4BFCC3A-DB2C-424C-B029-7FE99A87C641",
    "DBE8E08E-3053-4BBC-B183-2A7B2B191E59",
    "FDD39AD0-238F-46AF-ADB4-6C85480369C7",
    "374DE290-123F-4565-9164-39C4925E467B",
    "1777F761-68AD-4D8A-87BD-30B759FA33DD",
    "054FAE61-4DD8-4787-80B6-090220C4B700",
    "D9DC8A3B-B784-432E-A781-5A1130A75963",
    "BCB5256F-79F6-4CEE-B725-DC34E402FD46",
    "352481E8-33BE-4251-BA85-6007CAEDCF9D",
    "1B3EA5DC-B587-4786-B4EF-BD1DC332AEAE",
    "BFB9D5E0-C6A9-404C-B2B2-AE6DB6AF4968",
    "F1B32785-6FBA-4FCF-9D55-7B8E7F157091",
    "A520A1A4-1780-4FF6-BD18-167343C5AF16",
    "F42EE2D3-909F-4907-8871-4C22FC0BF756",
    "7D83EE9B-2244-4E70-B1F5-5393042AF1E4",
    "A0C69A99-21C8-4671-8703-7934162FCF1D",
    "0DDD015D-B06C-45D5-8C4C-F59713854639",
    "35286A68-3C57-41A1-BBB1-0EAE73D76C95",
    "4BD8D571-6D19-48D3-BE97-422220080E43",
    "C5ABBF53-E17F-4121-8900-86626FC2C973",
    "31C0DD25-9439-4F12-BF41-7FF4EDA38722",
    "2C36C0AA-5812-4B87-BFD0-4CD0DFB19B39",
    "69D2CF90-FC33-4FB7-9A0C-EBB0F0FCB43C",
    "33E28130-4E1E-4676-835A-98395C3BC3BB",
    "DE92C1C7-837F-4F69-A3BB-86E631204A23",
    "9274BD8D-CFD1-41C3-B35E-B13F55A758F4",
    "5E6C858F-0E22-4760-9AFE-EA3317B67173",
    "A77F5D77-2E2B-44C3-A6A2-ABA601054A51",
    "52A4F021-7B75-48A9-9F6B-4B87A210BC8F",
    "AE50C081-EBD2-438A-8655-8A092E34987A",
    "2F8B40C2-83ED-48EE-B383-A1F157EC6F9A",
    "C870044B-F49E-4126-A9C3-B52A1FF411E8",
    "AAA8D5A5-F1D6-4259-BAA8-78E7EF60835E",
    "3EB685DB-65F9-4CF6-A03A-E3EF65729F3D",
    "00BCFC5A-ED94-4E48-96A1-3F6217F21990",
    "4C5C32FF-BB9D-43B0-B5B4-2D72E54EAAA4",
    "3B193882-D3AD-4EAB-965A-69829D1FB59F",
    "7D1D3A04-DEBB-4115-95CF-2F29DA2920DA",
    "B7BEDE81-DF94-4682-A7D8-57A52620B86F",
    "0D4C3DB6-03A3-462F-A0E6-08924C41B5D4",
    "7E636BFE-DFA9-4D5E-B456-D7B39851D8A9",
    "8983036C-27C0-404B-8F08-102D10DCFD74",
    "A75D362E-50FC-4FB7-AC2C-A8BEAA314493",
    "A52BBA46-E9E1-435F-B3D9-28DAA648C0F6",
    "767E6811-49CB-4273-87C2-20F355E1085B",
    "24D89E24-2F19-4534-9DDE-6A6671FBB8FE",
    "C3F2459E-80D6-45DC-BFEF-1F769F2BE730",
    "339719B5-8C47-4894-94C2-D8F77ADD44A6",
    "625B53C3-AB48-4EC1-BA1F-A1EF4146FC19",
    "B97D20BB-F46A-4C97-BA10-5E3608430854",
    "A63293E8-664E-48DB-A079-DF759E0509F7",
    "9E3995AB-1F9C-4F13-B827-48B24B6C7174",
    "5CD7AEE2-2219-4A67-B85D-6C9CE15660CB",
    "BCBD3057-CA5C-4622-B42D-BC56DB0AE516",
    "18989B1D-99B5-455B-841C-AB7C74E4DDFC",
)
_KNOWN_EXPLORER_KEY = r"Software\Microsoft\Windows\CurrentVersion\Explorer"
_KNOWN_VIRTUAL = 1
_KNOWN_PERUSER = 4
_KNOWN_PATH_FLAGS = 0x4000


def _known_registry_items(winreg, hive, path, *, values=False):
    opened = False
    for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY, 0):
        if view == 0 and opened:
            break
        try:
            with winreg.OpenKey(hive, path, 0, winreg.KEY_READ | view) as key:
                stamp = winreg.QueryInfoKey(key)
                opened = True
                cache_key = (hive, path, view)
                cached = _KNOWN_REGISTRY.get(cache_key)
                if cached and cached[0] == stamp:
                    items = cached[1]
                else:
                    count = stamp[1 if values else 0]
                    read = winreg.EnumValue if values else winreg.EnumKey
                    items = []
                    for index in range(count):
                        try:
                            items.append(read(key, index))
                        except OSError:
                            break
                    if len(items) == count:
                        _KNOWN_REGISTRY[cache_key] = (stamp, items)
                yield from items
        except OSError:
            continue


def _registered_folder_ids():
    import winreg

    path = _KNOWN_EXPLORER_KEY + r"\FolderDescriptions"
    return dict.fromkeys(
        name.strip("{}").upper()
        for name in _known_registry_items(winreg, winreg.HKEY_LOCAL_MACHINE, path)
    )


def _registry_folders(resolved, rejected, unresolved):
    import winreg

    values = {}
    have_personal = any(personal for _, personal in resolved.values())
    for subkey in ("User Shell Folders", "Shell Folders"):
        if have_personal and subkey == "Shell Folders":
            break
        path = _KNOWN_EXPLORER_KEY + "\\" + subkey
        for name, value, kind in _known_registry_items(
            winreg, winreg.HKEY_CURRENT_USER, path, values=True
        ):
            key = name.strip("{}").upper()
            if (
                key in resolved
                or key in rejected
                or (have_personal and key not in unresolved)
            ):
                continue
            if kind in (winreg.REG_SZ, winreg.REG_EXPAND_SZ) and isinstance(value, str):
                values.setdefault(key, os.path.expandvars(value))
    return values.values()


def _shell_known_folders():
    import ctypes, uuid
    from ctypes import wintypes as w

    class GUID(ctypes.Structure):
        _fields_ = [
            ("data1", ctypes.c_uint32),
            ("data2", ctypes.c_uint16),
            ("data3", ctypes.c_uint16),
            ("data4", ctypes.c_ubyte * 8),
        ]

    hresult = ctypes.c_int32
    pointer = ctypes.c_void_p
    guid_ptr = ctypes.POINTER(GUID)
    out_ptr = ctypes.POINTER(pointer)
    ole = ctypes.WinDLL("ole32")
    shell = ctypes.WinDLL("shell32")
    ole.CoInitializeEx.argtypes = (pointer, w.DWORD)
    ole.CoInitializeEx.restype = hresult
    ole.CoUninitialize.argtypes = ()
    ole.CoUninitialize.restype = None
    ole.CoCreateInstance.argtypes = (guid_ptr, pointer, w.DWORD, guid_ptr, out_ptr)
    ole.CoCreateInstance.restype = hresult
    ole.CoTaskMemFree.argtypes = (pointer,)
    ole.CoTaskMemFree.restype = None
    get_path = shell.SHGetKnownFolderPath
    get_path.argtypes = (guid_ptr, w.DWORD, w.HANDLE, out_ptr)
    get_path.restype = hresult

    def com_method(obj, slot, result, *args):
        table = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(pointer)))[0]
        return ctypes.WINFUNCTYPE(result, pointer, *args)(table[slot])

    def release(obj):
        if obj:
            com_method(obj, 2, w.ULONG)(obj)

    resolved, rejected, unresolved = {}, set(), set()
    init = ole.CoInitializeEx(None, 2)
    if init < 0 and init != hresult(0x80010106).value:
        return resolved, rejected, unresolved
    manager = pointer()
    try:
        clsid = GUID.from_buffer_copy(
            uuid.UUID("4DF0C730-DF9D-4AE3-9153-AA6B82E9795A").bytes_le
        )
        iid = GUID.from_buffer_copy(
            uuid.UUID("8BE2D872-86AA-4D47-B776-32CCA40C7018").bytes_le
        )
        ids = {}
        get_folder = None
        if (
            ole.CoCreateInstance(
                ctypes.byref(clsid), None, 1, ctypes.byref(iid), ctypes.byref(manager)
            )
            >= 0
            and manager
        ):
            get_ids = com_method(
                manager, 5, hresult, ctypes.POINTER(guid_ptr), ctypes.POINTER(w.UINT)
            )
            get_folder = com_method(manager, 6, hresult, guid_ptr, out_ptr)
            array, count = guid_ptr(), w.UINT()
            try:
                if (
                    get_ids(manager, ctypes.byref(array), ctypes.byref(count)) >= 0
                    and array
                ):
                    ids.update(
                        dict.fromkeys(
                            str(uuid.UUID(bytes_le=bytes(array[i]))).upper()
                            for i in range(count.value)
                        )
                    )
            finally:
                if array:
                    ole.CoTaskMemFree(ctypes.cast(array, pointer))

        try:
            ids.update(_registered_folder_ids())
        except (OSError, ImportError):
            pass
        ids.update(dict.fromkeys(_FALLBACK_KNOWN_IDS))
        for name in ids:
            try:
                guid = GUID.from_buffer_copy(uuid.UUID(name).bytes_le)
            except ValueError:
                continue
            category = ctypes.c_int()
            if get_folder is not None:
                folder = pointer()
                try:
                    if (
                        get_folder(manager, ctypes.byref(guid), ctypes.byref(folder))
                        >= 0
                        and folder
                    ):
                        get_category = com_method(
                            folder, 4, hresult, ctypes.POINTER(ctypes.c_int)
                        )
                        if get_category(folder, ctypes.byref(category)) < 0:
                            category.value = 0
                finally:
                    release(folder)
            if category.value == _KNOWN_VIRTUAL:
                rejected.add(name)
                continue

            personal = (
                category.value in (0, _KNOWN_PERUSER) or name in _FALLBACK_KNOWN_IDS
            )
            out = pointer()
            try:
                if (
                    get_path(
                        ctypes.byref(guid), _KNOWN_PATH_FLAGS, None, ctypes.byref(out)
                    )
                    >= 0
                    and out
                ):
                    resolved[name] = (ctypes.wstring_at(out.value), personal)
                elif personal:
                    unresolved.add(name)
            finally:
                if out:
                    ole.CoTaskMemFree(out)
    finally:
        try:
            release(manager)
        finally:
            if init >= 0:
                ole.CoUninitialize()
    return resolved, rejected, unresolved


def _known_path_key(path):
    if "\0" in path:
        return ""
    path = os.path.normcase(os.path.normpath(path))
    if path.startswith("\\\\?\\unc\\"):
        path = "\\\\" + path[8:]
    elif path.startswith("\\\\?\\"):
        if path[5:7] == ":\\":
            path = path[4:]
        elif not re.match(r"^\\\\\?\\volume\{[0-9a-f-]{36}\}\\", path):
            return ""
    drive, tail = os.path.splitdrive(path)
    if (
        drive
        and tail.startswith("\\")
        and tail != "\\"
        and not path.startswith("\\\\.\\")
        and not path.endswith((".library-ms", ".search-ms"))
    ):
        return path
    return ""


def _known_folders(refresh=False):
    global _KNOWN
    if os.name != "nt":
        return {}, {}
    max_age = 5.0 if refresh else 60.0
    cached = _KNOWN
    if cached and time.monotonic() - cached[0] < max_age:
        return cached[1]
    with _KNOWN_LOCK:
        cached = _KNOWN
        if cached and time.monotonic() - cached[0] < max_age:
            return cached[1]
        try:
            resolved, rejected, unresolved = _shell_known_folders()
        except (OSError, AttributeError, ImportError):
            resolved, rejected, unresolved = {}, set(), set()
        paths = {}
        for path, personal in resolved.values():
            key = _known_path_key(path)
            if key:
                paths[key] = paths.get(key, False) or personal
        try:
            for path in _registry_folders(resolved, rejected, unresolved):
                key = _known_path_key(path)
                if key:
                    paths[key] = True
        except (OSError, ImportError):
            pass

        folders, parents = {}, {}
        for path, personal in paths.items():
            try:
                target = _known_path_key(os.path.realpath(path))
            except OSError:
                target = ""
            for key in (path, target) if target and target != path else (path,):
                folders.setdefault(key, os.path.basename(path))
                if personal:
                    parent = os.path.dirname(key)
                    while parent != os.path.dirname(parent):
                        parents.setdefault(parent, set()).add(key)
                        parent = os.path.dirname(parent)

        snapshot = (folders, parents) if folders or cached is None else cached[1]
        _KNOWN = (time.monotonic(), snapshot)
        return snapshot


def _known_directory(path):
    try:
        return stat.S_ISDIR(os.stat(path).st_mode)
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        return True


def _known_folder_protection(path, *, directory=None, refresh=False):
    if os.name != "nt" or directory is False:
        return ""
    folders, parents = _known_folders(refresh)
    key = _known_path_key(path)
    name = folders.get(key)
    if name and (directory or _known_directory(path)):
        return (
            "\u201c" + name + "\u201d is a Windows folder on this PC. "
            "The folder itself is protected, what is inside can be changed"
        )
    if any(_known_directory(child) for child in parents.get(key, ())):
        return "This folder contains a protected Windows folder"
    return ""


def _root_item_hidden_system(root, top):
    if os.name != "nt":
        return False
    path = os.path.join(root, top)
    key = os.path.normcase(path)
    now = time.time()
    hit = _ROOT_ATTR.get(key)
    if hit and now - hit[0] < 30:
        return hit[1]
    try:
        val = (getattr(os.lstat(path), "st_file_attributes", 0) & 0x6) == 0x6
    except OSError:
        val = False
    if len(_ROOT_ATTR) > 500:
        _ROOT_ATTR.clear()
    _ROOT_ATTR[key] = (now, val)
    return val


def _protect_info(full, context, *, known=True, directory=None, refresh=False):
    try:
        path = os.path.normpath(full)
        if os.path.normcase(path) == os.path.normcase(context.root):
            return None
        parts = [x for x in os.path.relpath(path, context.root).split(os.sep) if x]
    except (ValueError, TypeError):
        return None
    if not parts or parts[0] == "..":
        return None
    low = [x.lower() for x in parts]
    top = low[0]
    if top in _ANY_TREE:
        return (_ANY_TREE[top], True)
    win = _has_windows(context.root)
    if win and top in _WIN_TREE:
        return (_WIN_TREE[top], True)
    if len(parts) == 1:
        if top in _ROOT_FILES:
            return (_ROOT_FILES[top], False)
        if win and top in _WIN_ROOT_SELF:
            return (_WIN_ROOT_SELF[top], False)
    if _root_item_hidden_system(context.root, parts[0]):
        return ("Hidden Windows system item", True)
    if win and top == "users":
        if len(parts) == 2:
            return (
                "Windows user profile. Moving or deleting it breaks that account",
                False,
            )
        if len(parts) == 3 and low[2] == "appdata":
            return (
                "Windows app settings folder. Changing it can break your apps",
                False,
            )
        if len(parts) == 3 and low[2].startswith("ntuser.dat"):
            return ("Windows user settings file in use by Windows", False)
    if known:
        reason = _known_folder_protection(path, directory=directory, refresh=refresh)
        if reason:
            return (reason, False)
    return None


_IN_USE_MSG = "It is open on the host PC in another program (Windows or an app)"


def _shell_display_name(path):
    try:
        import ctypes
        from ctypes import wintypes as w

        class _FI(ctypes.Structure):
            _fields_ = [
                ("hIcon", ctypes.c_void_p),
                ("iIcon", ctypes.c_int),
                ("dwAttributes", w.DWORD),
                ("szDisplayName", w.WCHAR * 260),
                ("szTypeName", w.WCHAR * 80),
            ]

        sh = ctypes.WinDLL("shell32", use_last_error=True)
        sh.SHGetFileInfoW.argtypes = [
            w.LPCWSTR,
            w.DWORD,
            ctypes.POINTER(_FI),
            w.UINT,
            w.UINT,
        ]
        sh.SHGetFileInfoW.restype = ctypes.c_size_t
        fi = _FI()
        if sh.SHGetFileInfoW(
            os.path.abspath(path), 0, ctypes.byref(fi), ctypes.sizeof(fi), 0x200
        ):
            return fi.szDisplayName
    except Exception:
        pass
    return ""


def _rename_lock(full, new_name=""):
    if os.name != "nt" or not os.path.isdir(full):
        return ""
    try:
        if not (os.stat(full).st_file_attributes & 5):
            return ""
        ini = os.path.join(full, "desktop.ini")
        with open(ini, "rb") as f:
            raw = f.read(65536)
        if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
            text = raw.decode("utf-16", "ignore")
        else:
            text = raw.decode("utf-8", "ignore")
        if not re.search(r"(?im)^\s*LocalizedResourceName\s*=", text):
            return ""
        shown = _shell_display_name(full).strip()
        if not shown:
            return ""
        real = os.path.basename(os.path.normpath(full))
        if (
            new_name
            and shown.casefold() == new_name.casefold()
            and real.casefold() != shown.casefold()
        ):
            return ""
        if real.casefold() != shown.casefold():
            return (
                "Windows shows this folder as \u201c%s\u201d in Explorer whatever its real name is. "
                "Rename it back to \u201c%s\u201d to undo an earlier rename"
                % (shown, shown)
            )
        return (
            "Windows shows this folder under the fixed name \u201c%s\u201d, so a new name would not appear in Explorer "
            "and Windows could create a second \u201c%s\u201d folder" % (shown, shown)
        )
    except Exception:
        return ""


def _win_probe():
    import ctypes
    from ctypes import wintypes

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateFileW.restype = ctypes.c_void_p
    k.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
    ]
    k.CloseHandle.argtypes = [ctypes.c_void_p]
    invalid = ctypes.c_void_p(-1).value

    def busy(path):
        p = os.path.abspath(path)
        if len(p) > 240 and not p.startswith("\\\\"):
            p = "\\\\?\\" + p
        h = k.CreateFileW(p, 0x00010000, 7, None, 3, 0x02000000, None)
        if h is None or h == invalid:
            return ctypes.get_last_error() in (32, 33, 1224)
        k.CloseHandle(h)
        return False

    return busy


_IGNORED_EXE = frozenset(
    (
        "explorer.exe",
        "searchprotocolhost.exe",
        "searchindexer.exe",
        "searchfilterhost.exe",
        "msmpeng.exe",
        "dllhost.exe",
        "svchost.exe",
        "ffmpeg.exe",
        "ffprobe.exe",
        "system",
        "taskhostw.exe",
        "runtimebroker.exe",
        "sihost.exe",
        "dwm.exe",
    )
)


def _proc_image(pid):
    try:
        import ctypes
        from ctypes import wintypes as w

        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.OpenProcess.restype = ctypes.c_void_p
        k.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
        k.CloseHandle.argtypes = [ctypes.c_void_p]
        k.QueryFullProcessImageNameW.argtypes = [
            ctypes.c_void_p,
            w.DWORD,
            w.LPWSTR,
            ctypes.POINTER(w.DWORD),
        ]
        h = k.OpenProcess(0x1000, False, pid)
        if not h:
            return ""
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = w.DWORD(1024)
            if k.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                return os.path.basename(buf.value).lower()
        finally:
            k.CloseHandle(h)
    except Exception:
        pass
    return ""


def _rm_holders(paths, images=None):
    try:
        import ctypes
        from ctypes import wintypes as w

        class RM_UNIQUE_PROCESS(ctypes.Structure):
            _fields_ = [("dwProcessId", w.DWORD), ("ProcessStartTime", w.FILETIME)]

        class RM_PROCESS_INFO(ctypes.Structure):
            _fields_ = [
                ("Process", RM_UNIQUE_PROCESS),
                ("strAppName", w.WCHAR * 256),
                ("strServiceShortName", w.WCHAR * 64),
                ("ApplicationType", ctypes.c_int),
                ("AppStatus", ctypes.c_ulong),
                ("TSSessionId", w.DWORD),
                ("bRestartable", w.BOOL),
            ]

        rm = ctypes.WinDLL("rstrtmgr", use_last_error=True)
        sess, key = w.DWORD(0), ctypes.create_unicode_buffer(33)
        if rm.RmStartSession(ctypes.byref(sess), 0, key) != 0:
            return []
        try:
            arr = (w.LPCWSTR * len(paths))(*paths)
            if rm.RmRegisterResources(sess, len(paths), arr, 0, None, 0, None) != 0:
                return []
            need, have, why = w.UINT(0), w.UINT(0), w.DWORD(0)
            r = rm.RmGetList(
                sess, ctypes.byref(need), ctypes.byref(have), None, ctypes.byref(why)
            )
            if r == 0 and not need.value:
                return []
            if r not in (0, 234):
                return []
            n = need.value + 4
            info = (RM_PROCESS_INFO * n)()
            have = w.UINT(n)
            if (
                rm.RmGetList(
                    sess,
                    ctypes.byref(need),
                    ctypes.byref(have),
                    info,
                    ctypes.byref(why),
                )
                != 0
            ):
                return []
            names, me = [], os.getpid()
            for i in range(have.value):
                p = info[i]
                pid = p.Process.dwProcessId
                if pid == me:
                    continue
                img = _proc_image(pid)
                if images is not None:
                    images.append(img)
                if p.ApplicationType in (3, 4, 1000):
                    continue
                if img in _IGNORED_EXE:
                    continue
                names.append(p.strAppName or "a program")
            return names
        finally:
            rm.RmEndSession(sess)
    except Exception:
        return []


def _rm_find(paths, deadline, found):
    if not paths or time.monotonic() > deadline:
        return
    if not _rm_holders(paths):
        return
    if len(paths) == 1:
        found.add(paths[0])
        return
    mid = len(paths) // 2
    _rm_find(paths[:mid], deadline, found)
    _rm_find(paths[mid:], deadline, found)


_wt_cache = [0.0, []]


def _window_titles():
    now = time.monotonic()
    if now - _wt_cache[0] < 0.8:
        return _wt_cache[1]
    res = _window_titles_raw()
    _wt_cache[0], _wt_cache[1] = time.monotonic(), res
    return res


def _window_titles_raw():
    out = []
    try:
        import ctypes
        from ctypes import wintypes as w

        u = ctypes.WinDLL("user32", use_last_error=True)
        proc = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)

        def each(hwnd, _):
            try:
                if not u.IsWindowVisible(hwnd):
                    return True
                n = u.GetWindowTextLengthW(hwnd)
                if n <= 0:
                    return True
                buf = ctypes.create_unicode_buffer(n + 1)
                u.GetWindowTextW(hwnd, buf, n + 1)
                pid = w.DWORD(0)
                u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value == os.getpid() or _proc_image(pid.value) in _IGNORED_EXE:
                    return True
                out.append(buf.value)
            except Exception:
                pass
            return True

        u.EnumWindows(proc(each), 0)
    except Exception:
        pass
    return out


def _title_names(titles):
    names = set()
    for t in titles:
        whole = t.strip().lstrip("*\u25cf ").strip()
        if whole:
            names.add(whole.casefold())
        parts = [
            p.strip().lstrip("*\u25cf ").strip()
            for p in re.split(r"\s[-\u2013\u2014|\u00b7]\s", t)
        ]
        parts = [p for p in parts if p]
        if len(parts) >= 2:
            names.update(p.casefold() for p in parts[:-1])
            names.add(" - ".join(parts[:-1]).casefold())
        elif parts and "." in parts[0]:
            names.add(parts[0].casefold())
    return names


def _shown_in_window(name, names):
    n = name.casefold()
    stem = os.path.splitext(n)[0]
    if n in names or (bool(stem) and stem in names):
        return True
    if "." in n and len(n) >= 5:
        pat = re.compile(r"(?<![\w])" + re.escape(n) + r"(?![\w])")
        return any(pat.search(x) for x in names)
    return False


def _open_on_pc(names):
    names = list(dict.fromkeys(n.strip() for n in names if n and n.strip()))
    if not names:
        return _IN_USE_MSG
    return "It is open on the host PC in " + (
        names[0]
        if len(names) == 1
        else names[0] + " and " + names[1]
        if len(names) == 2
        else "%s and %d more" % (names[0], len(names) - 1)
    )


def _in_use_reason(path, skip_share=False, budget=0.0):
    if os.name != "nt":
        return ""
    try:
        busy = _win_probe()
        if not os.path.isdir(path):
            if skip_share or not busy(path):
                return ""
            time.sleep(0.25)
            if not busy(path):
                return ""
            ap, imgs = os.path.abspath(path), []
            names = _rm_holders([ap], imgs) if len(ap) < 260 else []
            if "explorer.exe" in imgs:
                return _shell_hold(path)
            return _open_on_pc(names)
        if skip_share or budget <= 0 or os.path.islink(path):
            return ""
        used, complete = [], True
        deadline = time.monotonic() + budget
        for dirpath, dirnames, filenames in os.walk(path, followlinks=False):
            dirnames[:] = [
                d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))
            ]
            for name in filenames:
                fp = os.path.join(dirpath, name)
                if busy(fp):
                    used.append(fp)
            if time.monotonic() > deadline:
                complete = False
                break
        if used:
            time.sleep(0.25)
            used = [fp for fp in used if busy(fp)]
        if not used:
            return ""
        names = []
        for fp in used[:12]:
            p = os.path.abspath(fp)
            if len(p) < 260:
                names.extend(_rm_holders([p]))
        names = list(dict.fromkeys(n.strip() for n in names if n and n.strip()))
        who = (
            "another program"
            if not names
            else (
                names[0]
                if len(names) == 1
                else "%s and %d more" % (names[0], len(names) - 1)
            )
        )
        count = len(used)
        return "%s%d item%s inside %s open on the host PC in %s" % (
            "" if complete else "At least ",
            count,
            "" if count == 1 else "s",
            "is" if count == 1 else "are",
            who,
        )
    except Exception:
        pass
    return ""


_shell_cache = [0.0, None]
_QUOTED = "[\u2018\u201c'\"]([^'\"\u2019\u201d]{2,})['\"\u2019\u201d]"
_BADCH = '[<>"|?*]'
_shell_seen = {}


def _shell_job():
    if os.name != "nt":
        return None
    now = time.monotonic()
    if now - _shell_cache[0] < 0.6:
        return _shell_cache[1]
    job = [None]
    try:
        import ctypes
        from ctypes import wintypes as w

        u = ctypes.WinDLL("user32", use_last_error=True)
        top = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
        u.IsWindowVisible.argtypes = [w.HWND]
        u.GetClassNameW.argtypes = [w.HWND, w.LPWSTR, ctypes.c_int]
        u.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, ctypes.c_int]
        u.GetWindowThreadProcessId.argtypes = [w.HWND, ctypes.POINTER(w.DWORD)]
        u.EnumChildWindows.argtypes = [w.HWND, top, w.LPARAM]
        u.SendMessageTimeoutW.restype = ctypes.c_ssize_t
        u.SendMessageTimeoutW.argtypes = [
            w.HWND,
            w.UINT,
            w.WPARAM,
            ctypes.c_void_p,
            w.UINT,
            w.UINT,
            ctypes.POINTER(ctypes.c_size_t),
        ]

        def cls(hwnd):
            b = ctypes.create_unicode_buffer(256)
            u.GetClassNameW(hwnd, b, 256)
            return b.value

        def title(hwnd):
            b = ctypes.create_unicode_buffer(512)
            u.GetWindowTextW(hwnd, b, 512)
            return b.value

        def text_of(h):
            b = ctypes.create_unicode_buffer(1024)
            res = ctypes.c_size_t(0)
            if u.SendMessageTimeoutW(
                h, 0x000D, 1024, ctypes.addressof(b), 2, 80, ctypes.byref(res)
            ):
                return b.value
            return ""

        def inspect(hwnd):
            texts, inner, bar = [], [0], [False]

            def child(h, _):
                if cls(h) == "msctls_progress32":
                    bar[0] = True
                t = text_of(h).strip()
                if t:
                    texts.append(t)
                inner[0] += 1
                return True

            u.EnumChildWindows(hwnd, top(child), 0)
            return texts, bar[0]

        def each(hwnd, _):
            try:
                if not u.IsWindowVisible(hwnd):
                    return True
                c = cls(hwnd)
                if c == "OperationStatusWindow":
                    texts, _bar = inspect(hwnd)
                elif c == "#32770":
                    pid = w.DWORD(0)
                    u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                    if _proc_image(pid.value) != "explorer.exe":
                        return True
                    texts, bar = inspect(hwnd)
                    if not bar:
                        return True
                else:
                    return True
                job[0] = {"title": title(hwnd).strip(), "texts": texts}
                return False
            except Exception:
                return True

        u.EnumWindows(top(each), 0)
    except Exception:
        job[0] = None
    _shell_cache[0], _shell_cache[1] = now, job[0]
    return job[0]


def _shell_verb(job):
    blob = " ".join([job.get("title", "")] + job.get("texts", [])).casefold()
    for key, text in (
        ("compress", "zipping"),
        ("zip", "zipping"),
        ("extract", "extracting"),
        ("unpack", "extracting"),
        ("renam", "renaming"),
        ("delet", "deleting"),
        ("recycl", "deleting"),
        ("moving", "moving"),
        ("copying", "copying"),
    ):
        if key in blob:
            return text
    return ""


def _shell_say(verb, target):
    if verb:
        return "The host PC is %s %s right now. Wait until it finishes" % (verb, target)
    return (
        "The host PC seems busy with %s (zipping, extracting, copying, moving, deleting\u2026). Wait until it finishes"
        % target
    )


def _job_tokens(job):
    out = []
    for t in [job.get("title", "")] + list(job.get("texts", [])):
        for line in str(t).splitlines():
            line = line.strip()
            if line:
                out.append(line)
            out.extend(m.strip() for m in re.findall(_QUOTED, line))
    seen, res = set(), []
    for t in out:
        t = t.rstrip(". \u2026")
        if 0 < len(t) <= 260 and t.casefold() not in seen and not re.search(_BADCH, t):
            seen.add(t.casefold())
            res.append(t)
    return res


def _shell_block(full):
    job = _shell_job()
    if not job:
        return ""
    verb = _shell_verb(job)
    isdir = os.path.isdir(full)
    parent = os.path.dirname(full)
    where = [parent] + ([full] if isdir else [])
    norm = os.path.normcase(os.path.normpath(full))
    toks = _job_tokens(job)
    for tok in toks:
        try:
            if os.path.isabs(tok):
                p = os.path.normcase(os.path.normpath(tok))
                if (
                    p == norm
                    or p.startswith(norm + os.sep)
                    or os.path.dirname(p) == os.path.normcase(parent)
                ):
                    return _shell_say(verb, "this item")
                continue
            for f in where:
                if os.path.lexists(os.path.join(f, tok)):
                    return _shell_say(verb, "files in this folder")
        except (OSError, ValueError):
            pass
    if isdir and toks:
        names = {t.casefold() for t in toks}
        deadline = time.monotonic() + 1.0
        for _d, dirnames, filenames in os.walk(full, followlinks=False):
            if any(n.casefold() in names for n in filenames + dirnames):
                return _shell_say(verb, "files inside this folder")
            if time.monotonic() > deadline:
                break
    now = time.monotonic()
    for f in where:
        t = _shell_seen.get(os.path.normcase(os.path.normpath(f)))
        if t and now - t < 8:
            return _shell_say(verb, "files in this folder")
    return ""


def _shell_hold(path):
    job = _shell_job()
    folder = os.path.normcase(os.path.normpath(os.path.dirname(os.path.abspath(path))))
    if job:
        if len(_shell_seen) > 64:
            _shell_seen.clear()
        _shell_seen[folder] = time.monotonic()
        return _shell_say(_shell_verb(job), "this file")
    return _shell_say("", "this file")


def _block_reason(full, context, probe=True, owner=None, deep=False):
    if not full:
        return "This item can\u2019t be changed from here"
    if os.path.normcase(os.path.normpath(full)) == os.path.normcase(context.root):
        return "The drive itself can\u2019t be changed"
    if _under(_INSTALLATION, os.path.normcase(full)):
        return "Project Leo is stored here and needs it to run"
    info = _protect_info(full, context, refresh=True)
    if info:
        return info[0]
    who = _leo_using(full, ignore=owner)
    if who and who != "self":
        return _busy_text(who)
    _drop_idle_streams(full)
    if probe:
        r = _shell_block(full)
        if r:
            return r
        own = bool(owner) and bool(_leo_using(full))
        r = _in_use_reason(full, skip_share=own, budget=1.2 if deep else 0.0)
        if r:
            return r
    return ""


def _write_block(folder, context):
    if not folder:
        return "This folder isn\u2019t available"
    if os.path.normcase(os.path.normpath(folder)) == os.path.normcase(context.root):
        return ""
    info = _protect_info(folder, context, known=False)
    if info and info[1]:
        return "View only: " + info[0]
    return ""


def _list_reason(e, full, context):
    we = getattr(e, "winerror", None)
    info = _protect_info(full, context)
    if isinstance(e, PermissionError) or we == 5:
        if info:
            return info[0] + ". Windows doesn\u2019t allow opening it"
        return "Windows doesn\u2019t allow opening this folder (protected, or it needs administrator rights)"
    if isinstance(e, NotADirectoryError) or we == 267:
        return "This isn\u2019t a folder"
    return _move_reason(e)


class LeoBusy(Exception):
    pass


class PathTooLong(Exception):
    pass


_BUSY = {}
_BUSY_LOCK = threading.Lock()
_BUSY_ROUTES = {
    "/api/preview",
    "/api/thumb",
    "/api/vtracks",
    "/api/vsub",
    "/api/vsubprep",
    "/api/vastream",
    "/api/vdiag",
    "/api/streamlink",
    "/api/view",
    "/api/download",
    "/api/audiometa",
    "/api/cover",
}
_FG_COND = threading.Condition()
_FG_ACTIVE = 0
_FG_EXTS = frozenset(
    (
        ".jpg",
        ".jpeg",
        ".jfif",
        ".png",
        ".gif",
        ".webp",
        ".bmp",
        ".svg",
        ".avif",
        ".ico",
        ".pdf",
    )
)
_BG_WAIT = 45.0
_FG_GRACE = 1.5
_FG_UNTIL = 0.0


def _fg_enter():
    global _FG_ACTIVE
    with _FG_COND:
        _FG_ACTIVE += 1


def _fg_leave():
    global _FG_ACTIVE, _FG_UNTIL
    with _FG_COND:
        _FG_ACTIVE = max(0, _FG_ACTIVE - 1)
        _FG_UNTIL = time.monotonic() + _FG_GRACE
        _FG_COND.notify_all()


def _fg_busy():
    return _FG_ACTIVE > 0 or time.monotonic() < _FG_UNTIL


def _peer_gone(conn):
    try:
        if not select.select([conn], [], [], 0)[0]:
            return False
        return conn.recv(1, socket.MSG_PEEK) == b""
    except ValueError:
        return False
    except OSError:
        return True


def _bg_wait(conn=None):
    end = time.monotonic() + _BG_WAIT
    with _FG_COND:
        while _fg_busy():
            left = end - time.monotonic()
            if left <= 0:
                return True
            _FG_COND.wait(min(0.25, left))
            if conn is not None and _peer_gone(conn):
                return False
    return True


_DL = "\0leo-download"
_STREAM = "\0leo-stream"
_STREAM_IDLE = 1800.0
_STREAM_LIVE = 10.0


_LU = threading.local()


def _is_local_ip(ip):
    try:
        return (
            ip.startswith("127.") or ip == "::1" or ip in {i for i, _l in get_lan_ips()}
        )
    except Exception:
        return ip.startswith("127.")


def _where(ips):
    ips = sorted(i for i in ips if i)
    if not ips:
        return "another device"
    parts, seen = [], set()
    for i in ips:
        t = "the host PC" if _is_local_ip(i) else "device " + i
        if t not in seen:
            seen.add(t)
            parts.append(t)
    return " and ".join(parts[:3])


def _busy_text(who):
    where = _where(getattr(_LU, "ips", ()))
    if who == "download":
        return "It is being downloaded by %s right now" % where
    if who == "stream":
        return (
            "It is streaming in another app (VLC or a media player) on %s right now"
            % where
        )
    if who.startswith("paused:"):
        return (
            "It is open in another app on %s but paused. Close or stop it there to delete, move or rename it"
            % where
        )
    if who == "zip":
        return "It is being zipped by Leo right now"
    return "It is being viewed in Leo on %s right now" % where


def _busy_key(p):
    return os.path.normcase(os.path.abspath(p))


def _busy_add(key, d, owner=None, handler=None):
    with _BUSY_LOCK:
        lst = _BUSY.setdefault(key, [])
        if d > 0:
            lst.append((owner, handler))
        else:
            for i, (_o, h) in enumerate(lst):
                if h is handler:
                    del lst[i]
                    break
        if not lst:
            _BUSY.pop(key, None)


def _leo_using(path, ignore=None):
    k = _busy_key(path)
    now = time.monotonic()
    dl = stream = view = mine = zipping = False
    wait = 0.0
    ips = {"dl": set(), "stream": set(), "view": set()}

    def ip_of(h):
        try:
            return h.client_address[0]
        except Exception:
            return ""

    with _BUSY_LOCK:
        for b, lst in _BUSY.items():
            if b == k or b.startswith(k + os.sep):
                for o, h in lst:
                    if o == _DL:
                        dl = True
                        ips["dl"].add(ip_of(h))
                    elif o == _STREAM:
                        idle = now - getattr(h, "_rq_prog", 0.0)
                        if idle < _STREAM_LIVE:
                            stream = True
                            ips["stream"].add(ip_of(h))
                        elif idle < _STREAM_IDLE:
                            wait = max(wait, _STREAM_IDLE - idle)
                            ips["stream"].add(ip_of(h))
                    elif ignore is not None and o == ignore:
                        mine = True
                    else:
                        view = True
                        ips["view"].add(o if isinstance(o, str) else ip_of(h))
        wall = time.time()
        for b in list(_VIEW):
            d = _VIEW[b]
            for o in [o for o, exp in d.items() if exp <= wall]:
                del d[o]
            if not d:
                del _VIEW[b]
                continue
            if b == k or b.startswith(k + os.sep):
                for o in d:
                    if ignore is not None and o == ignore:
                        mine = True
                    else:
                        view = True
                        ips["view"].add(o)
    for job in list(_ZIP_JOBS.values()):
        if job.get("state") in ("queued", "scanning", "zipping"):
            for _rel, full in job.get("valid", ()):
                z = _busy_key(full)
                if z == k or z.startswith(k + os.sep) or k.startswith(z + os.sep):
                    zipping = True
    _LU.ips = ()
    if dl:
        _LU.ips = tuple(ips["dl"])
        return "download"
    if stream:
        _LU.ips = tuple(ips["stream"])
        return "stream"
    if wait > 0:
        _LU.ips = tuple(ips["stream"])
        return "paused:%d" % math.ceil(wait)
    if zipping:
        return "zip"
    if view:
        _LU.ips = tuple(ips["view"])
        return "other"
    return "self" if mine else ""


_VIEW = {}
_VIEW_TTL = 20.0


def _view_lease(path, owner, on, ttl=None):
    k = _busy_key(path)
    with _BUSY_LOCK:
        if on:
            _VIEW.setdefault(k, {})[owner] = time.time() + (ttl or _VIEW_TTL)
        else:
            d = _VIEW.get(k)
            if d:
                d.pop(owner, None)
                if not d:
                    _VIEW.pop(k, None)


def _drop_idle_streams(path, wait=3.0):
    k = _busy_key(path)

    def idle():
        with _BUSY_LOCK:
            return [
                h
                for b, lst in _BUSY.items()
                if b == k or b.startswith(k + os.sep)
                for o, h in lst
                if o == _STREAM and h is not None
            ]

    hs = idle()
    if not hs:
        return False
    for h in hs:
        try:
            h.connection.shutdown(socket.SHUT_RDWR)
        except Exception:
            pass
    end = time.monotonic() + wait
    while idle() and time.monotonic() < end:
        time.sleep(0.05)
    time.sleep(0.05)
    return True


def _release_own(path, owner, wait=3.0):
    if not owner:
        return False
    k = _busy_key(path)

    def mine():
        with _BUSY_LOCK:
            return [
                h
                for b, lst in _BUSY.items()
                if b == k or b.startswith(k + os.sep)
                for o, h in lst
                if (o == owner or o == _STREAM) and h is not None
            ]

    _view_lease(path, owner, False)
    handlers = mine()
    if not handlers:
        return False
    for h in handlers:
        try:
            h.connection.shutdown(socket.SHUT_RDWR)
        except Exception:
            pass
    with _AS_LOCK:
        procs = []
        for e in _AS_LIVE.values():
            tok = e.get("token")
            if isinstance(tok, tuple) and tok and isinstance(tok[0], str):
                z = _busy_key(tok[0])
                if z == k or z.startswith(k + os.sep):
                    procs.append(e["proc"])
    for p in procs:
        _as_kill(p)
    end = time.monotonic() + wait
    while mine() and time.monotonic() < end:
        time.sleep(0.05)
    time.sleep(0.05)
    return True


def _name_problem(name):
    if not isinstance(name, str) or not name.strip():
        return "Name can\u2019t be empty"
    if any(ord(c) < 32 for c in name):
        return "Name has invalid characters"
    if "/" in name or "\\" in name:
        return "Name can\u2019t contain / or \\"
    if name in (".", ".."):
        return "Invalid name"
    bad = sorted({c for c in name if c in ':<>|?*"'})
    if bad:
        return "Name can\u2019t contain " + " ".join(bad)
    if name.endswith((" ", ".")):
        return "Name can\u2019t end with a space or a dot"
    if name.lower().endswith(".leopart"):
        return "This extension is reserved by Leo"
    if re.fullmatch(
        r"(CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(?:\..*)?",
        name,
        re.I,
    ):
        return "\u201c" + name.split(".")[0] + "\u201d is a reserved Windows name"
    if len(name) > 255:
        return "Name too long (255 characters max)"
    return "Invalid name"


def _move_reason(e, path=None):
    if isinstance(e, LeoBusy):
        return str(e) or _busy_text("other")
    if isinstance(e, PathTooLong):
        return "Path too long (Windows limit is about 260 characters)"
    we = getattr(e, "winerror", None)
    en = getattr(e, "errno", None)
    if path and we in (5, 32, 33, 1224):
        try:
            found = _in_use_reason(path, budget=2.0)
        except Exception:
            found = ""
        if found:
            return found
    if we in (32, 33, 1224):
        return "It is open on the host PC in another program"
    if we == 5 or (isinstance(e, PermissionError) and we is None):
        return "Windows denied access (protected by the system, read-only, or needs administrator rights)"
    if we in (2, 3) or isinstance(e, FileNotFoundError):
        return "Item not found (moved or deleted already)"
    if we in (80, 183) or isinstance(e, FileExistsError):
        return "Same name already exists in the destination"
    if we in (112, 39) or en == 28:
        return "Not enough free disk space"
    if we in (123, 206, 267) or en == 36:
        return "Invalid name or path too long"
    if we == 17 or en == 18:
        return "Different drive or volume (not supported)"
    if we == 19 or en == 30:
        return "Drive or file is write-protected (read-only)"
    if we in (21, 55, 59, 64, 67, 1167) or en in (19, 5) and we is None:
        return "Drive or network location not available"
    if we in (145,) or en in (39, 41):
        return "Folder is not empty or still in use"
    if we in (1392, 23, 1117):
        return "Disk error or damaged file system"
    if we in (1314,):
        return "Windows permission required"
    if we == 1920:
        return "Windows cannot access this item (link or cloud file)"
    if we == 4390:
        return "Not a normal file or folder (special link)"
    detail = ""
    try:
        msg = (getattr(e, "strerror", "") or "").strip().rstrip(".")
        if msg:
            detail = ": " + msg[:80]
    except Exception:
        pass
    code = we or en
    return "Unexpected error" + (" (code %s)" % code if code else "") + detail


def _rename_retry(src, dst):
    delay = 0.12
    for attempt in range(4):
        try:
            os.rename(src, dst)
            return
        except OSError as e:
            if (
                attempt == 3
                or os.name != "nt"
                or getattr(e, "winerror", None) not in (5, 32, 33, 1224)
            ):
                raise
            time.sleep(delay)
            delay *= 2


def _move_item(src, dst, owner=None):
    who = _leo_using(src, ignore=owner)
    if who and who != "self":
        raise LeoBusy(_busy_text(who))
    if os.path.lexists(dst) and os.path.normcase(
        os.path.abspath(src)
    ) != os.path.normcase(os.path.abspath(dst)):
        raise FileExistsError(183, "exists")
    reason = _known_folder_protection(src, refresh=True)
    if reason:
        raise LeoBusy(reason)
    try:
        _rename_retry(src, dst)
    except OSError as e:
        if (
            os.name == "nt"
            and len(os.path.abspath(dst)) >= 260
            and getattr(e, "winerror", None) in (2, 3, 123, 206)
        ):
            raise PathTooLong() from e
        raise


def _rm_readonly(func, path, *_exc):
    os.chmod(path, stat.S_IWRITE)
    func(path)


def _delete_item(full, owner=None):
    who = _leo_using(full, ignore=owner)
    if who and who != "self":
        raise LeoBusy(_busy_text(who))
    reason = _known_folder_protection(full, refresh=True)
    if reason:
        raise LeoBusy(reason)
    if os.path.isfile(full) or os.path.islink(full):
        try:
            os.remove(full)
        except PermissionError:
            os.chmod(full, stat.S_IWRITE)
            os.remove(full)
        return
    if not os.path.isdir(full):
        raise FileNotFoundError(2, "missing")
    tmp = os.path.join(
        os.path.dirname(full), ".leodel-" + secrets.token_hex(6) + ".leopart"
    )
    _rename_retry(full, tmp)
    _journal_add(tmp)
    try:
        try:
            shutil.rmtree(tmp, onexc=_rm_readonly)
        except TypeError:
            shutil.rmtree(tmp, onerror=_rm_readonly)
    except Exception:
        try:
            os.rename(tmp, full)
            _journal_del(tmp)
        except OSError:
            pass
        raise
    _journal_del(tmp)


def _delete_for(full, owner):
    for attempt in range(3):
        try:
            _delete_item(full, owner)
            return
        except OSError as e:
            if (
                attempt < 2
                and getattr(e, "winerror", None) in (32, 33)
                and _release_own(full, owner)
            ):
                continue
            raise


_PROPS_JOBS = {}
_CLUSTER = {}


def _cluster_size(path):
    if os.name != "nt":
        return 4096
    drv = os.path.splitdrive(os.path.abspath(path))[0].upper()
    if drv in _CLUSTER:
        return _CLUSTER[drv]
    cl = 4096
    try:
        import ctypes

        spc, bps, fc, tc = (ctypes.c_ulong() for _ in range(4))
        if ctypes.windll.kernel32.GetDiskFreeSpaceW(
            ctypes.c_wchar_p(drv + "\\"),
            ctypes.byref(spc),
            ctypes.byref(bps),
            ctypes.byref(fc),
            ctypes.byref(tc),
        ):
            cl = max(512, spc.value * bps.value)
    except Exception:
        pass
    _CLUSTER[drv] = cl
    return cl


def _disk_size(full, st, cl):
    size = st.st_size
    attrs = getattr(st, "st_file_attributes", 0) or 0
    try:
        if os.name == "nt" and attrs & (0x800 | 0x200):
            import ctypes

            fn = ctypes.windll.kernel32.GetCompressedFileSizeW
            fn.restype = ctypes.c_ulong
            hi = ctypes.c_ulong(0)
            lo = fn(ctypes.c_wchar_p(full), ctypes.byref(hi))
            if lo != 0xFFFFFFFF:
                size = (hi.value << 32) | lo
        elif os.name != "nt" and hasattr(st, "st_blocks"):
            return st.st_blocks * 512
    except Exception:
        pass
    return -(-size // cl) * cl if size else 0


def _prop_type(name, isdir):
    if isdir:
        return "File folder", "", ""
    ext = os.path.splitext(name)[1].lstrip(".")
    mime = get_mime(name)
    major = mime.split("/")[0]
    E = ext.upper()
    if not ext:
        desc = "File"
    elif ext.lower() == "pdf":
        desc = "PDF Document"
    elif major == "video":
        desc = E + " Video File"
    elif major == "audio":
        desc = E + " Audio File"
    elif major == "image":
        desc = E + " Image"
    elif major == "text":
        desc = E + " Text Document"
    else:
        desc = E + " File"
    return desc, ext.lower(), mime


_AUD_PROP_EXTS = {
    "mp3",
    "wav",
    "ogg",
    "flac",
    "m4a",
    "aac",
    "opus",
    "wma",
    "aiff",
    "aif",
    "aifc",
    "wave",
    "bwf",
    "ape",
    "wv",
    "mka",
    "weba",
    "dsf",
    "dff",
    "mp2",
    "amr",
    "ac3",
    "tta",
    "caf",
}


def _prop_item(rel, full, media=False, *, st=None):
    if st is None:
        st = os.stat(full)
    isdir = stat.S_ISDIR(st.st_mode)
    name = os.path.basename(full) or full
    attrs = getattr(st, "st_file_attributes", None)
    if attrs is not None:
        ro, hid, sysf = bool(attrs & 1), bool(attrs & 2), bool(attrs & 4)
    else:
        ro, hid, sysf = (not os.access(full, os.W_OK)), name.startswith("."), False
    desc, ext, mime = _prop_type(name, isdir)
    it = {
        "name": name,
        "rel": rel,
        "is_dir": isdir,
        "type": desc,
        "ext": ext,
        "mime": mime,
        "location": os.path.dirname(full) if os.path.dirname(full) else full,
        "size": 0 if isdir else st.st_size,
        "created": getattr(st, "st_birthtime", None) or st.st_ctime,
        "modified": st.st_mtime,
        "accessed": st.st_atime,
        "readonly": ro,
        "hidden": hid,
        "system": sysf,
    }
    if not isdir:
        if (
            ext
            in (
                "jpg",
                "jpeg",
                "png",
                "gif",
                "webp",
                "bmp",
                "tif",
                "tiff",
                "ico",
                "jfif",
            )
            and media
            and st.st_size < 300 * 1024 * 1024
        ):
            try:
                from PIL import Image

                with Image.open(full) as im:
                    it["dims"] = [im.size[0], im.size[1]]
            except Exception:
                pass
        if media and ext in _VID_THUMB_EXTS:
            try:
                vi = video_info(full)
                if vi:
                    it["video"] = vi
            except Exception:
                pass
        if media and ext in _AUD_PROP_EXTS:
            try:
                ai = audio_info(full)
                if ai:
                    it["audio"] = ai
            except Exception:
                pass
        if media and "." + ext in _MUSIC_EXTS:
            try:
                m = audio_meta(full) or {}
                tg = {
                    k: m.get(k)
                    for k in ("title", "artist", "album", "year")
                    if m.get(k)
                }
                if tg:
                    it["tags"] = tg
            except Exception:
                pass
    return it


def _props_walk(job):
    cl = job["cl"]
    try:
        stack = list(job["dirs"])
        while stack and not job["cancel"]:
            if time.time() - job["last_poll"] > 30:
                job["cancel"] = True
                break
            d = stack.pop()
            try:
                with os.scandir(d) as it:
                    for e in it:
                        if not _shareable(e.path):
                            continue
                        if job["cancel"]:
                            break
                        try:
                            if e.name.lower().endswith(".leopart"):
                                continue
                            st = e.stat(follow_symlinks=False)
                            attrs = getattr(st, "st_file_attributes", 0) or 0
                            if e.is_dir(follow_symlinks=False):
                                job["folders"] += 1
                                if not attrs & 0x400:
                                    stack.append(e.path)
                            else:
                                job["files"] += 1
                                job["size"] += st.st_size
                                job["disk"] += _disk_size(e.path, st, cl)
                        except OSError:
                            job["skipped"] += 1
            except OSError:
                job["skipped"] += 1
    finally:
        job["done"] = True


def props_start(rels, context):
    now = time.time()
    for k in [k for k, j in _PROPS_JOBS.items() if now - j["t0"] > 600]:
        _PROPS_JOBS.pop(k, None)
    items, dirs, files, folders, size, disk = [], [], 0, 0, 0, 0
    cl = 4096
    for rel in rels:
        full = safe_path(rel, context)
        if not full:
            continue
        try:
            st = os.stat(full)
            it = _prop_item(rel, full, media=(len(rels) == 1), st=st)
        except OSError:
            continue
        items.append(it)
        cl = _cluster_size(full)
        if it["is_dir"]:
            dirs.append(full)
        else:
            files += 1
            size += st.st_size
            disk += _disk_size(full, st, cl)
    if not items:
        return {"error": "Nothing found"}
    multi = len(items) > 1
    if multi:
        folders += len(dirs)
    jid = secrets.token_hex(6)
    job = {
        "t0": now,
        "last_poll": now,
        "cancel": False,
        "done": not dirs,
        "cl": cl,
        "dirs": dirs,
        "files": files,
        "folders": folders,
        "size": size,
        "disk": disk,
        "skipped": 0,
    }
    _PROPS_JOBS[jid] = job
    if dirs:
        threading.Thread(target=_props_walk, args=(job,), daemon=True).start()
    return {"job": jid, "items": items, "cluster": cl, **props_status(jid)}


def props_status(jid):
    j = _PROPS_JOBS.get(jid)
    if not j:
        return {"error": "Unknown job", "done": True}
    j["last_poll"] = time.time()
    return {
        "done": bool(j["done"]),
        "files": j["files"],
        "folders": j["folders"],
        "total": j["size"],
        "disk": j["disk"],
        "skipped": j["skipped"],
    }


def props_cancel(jid):
    j = _PROPS_JOBS.get(jid)
    if j:
        j["cancel"] = True


_MIB = 1024**2
_GIB = 1024**3
_TRIM_PCT = 80
_SLABS = (
    (0, 0, 0, 0),
    (2 * _GIB, 128 * _MIB, 86400, 128 * _MIB * _TRIM_PCT // 100),
    (8 * _GIB, 500 * _MIB, 7 * 86400, 500 * _MIB * _TRIM_PCT // 100),
    (32 * _GIB, _GIB, 14 * 86400, _GIB * _TRIM_PCT // 100),
    (128 * _GIB, 2 * _GIB, 30 * 86400, 2 * _GIB * _TRIM_PCT // 100),
)
_MEDIA_MAGIC = b"LeoMedia\x01"
_HEADER_SIZE = len(_MEDIA_MAGIC) + 32
_MEDIA_VERSION = "leo-media-2"
_MEDIA_MEM_LIMIT = 64 * _MIB
_MEDIA_MEM_ITEM = 8 * _MIB


def _cache_size_text(size):
    if size <= 0:
        return "0 MB"
    for unit, label in ((_GIB, "GB"), (_MIB, "MB"), (1024, "KB")):
        if size >= unit:
            return f"{size / unit:.1f} {label}"
    return f"{size} B"


def _file_identity(st):
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def _cache_owner(full, st=None, related=(), scope="file"):
    try:
        full = os.path.normcase(os.path.abspath(full))
        st = st or os.stat(full)
        facts = [(full, _file_identity(st))]
        for path in related:
            path = os.path.normcase(os.path.abspath(path))
            try:
                dep = _file_identity(os.stat(path))
            except OSError:
                dep = None
            facts.append((path, dep))
    except OSError:
        return None
    owner = hashlib.sha1(
        (scope + "|" + full).encode("utf-8", "surrogatepass")
    ).hexdigest()
    version = hashlib.sha256(repr(tuple(facts)).encode("utf-8", "replace")).hexdigest()
    return owner, version, full, tuple(related), scope


def _source_cache_path(rel):
    if not isinstance(rel, str) or len(rel) > 256:
        return None
    parts = rel.replace("\\", "/").split("/")
    if (
        len(parts) != 3
        or parts[0] not in _MEDIA_KINDS
        or not re.fullmatch(r"[0-9a-f]{2}", parts[1])
    ):
        return None
    pattern = parts[1] + r"[0-9a-f]{38}\.bin"
    if not re.fullmatch(pattern, parts[2]):
        return None
    return os.path.join(CACHE_DIR, *parts)


def _source_cache_relpath(path):
    try:
        rel = os.path.relpath(path, CACHE_DIR).replace("\\", "/")
    except ValueError:
        return None
    return rel if _source_cache_path(rel) == os.path.normpath(path) else None


class _Entry(NamedTuple):
    identity: tuple
    size: int
    published: float
    reclaimable: int


if os.name == "nt":
    import ctypes
    import msvcrt
    from ctypes import wintypes

    class _AllocationInfo(ctypes.Structure):
        _fields_ = [
            ("allocation", ctypes.c_longlong),
            ("length", ctypes.c_longlong),
            ("links", wintypes.DWORD),
            ("pending", ctypes.c_byte),
            ("directory", ctypes.c_byte),
        ]


def _media_entry(st, file, published_here):
    reclaim = 0
    if published_here and _owned_regular(st):
        if os.name == "nt":
            info = _AllocationInfo()
            handle = wintypes.HANDLE(msvcrt.get_osfhandle(file.fileno()))
            if (
                not st.st_file_attributes & (0x1 | 0x200 | 0x800)
                and ctypes.windll.kernel32.GetFileInformationByHandleEx(
                    handle, 1, ctypes.byref(info), ctypes.sizeof(info)
                )
                and info.links == 1
                and not info.pending
            ):
                reclaim = min(st.st_size, max(0, info.allocation))
        elif not getattr(st, "st_flags", 0):
            reclaim = min(st.st_size, getattr(st, "st_blocks", 0) * 512)
    return _Entry(_file_identity(st), st.st_size, st.st_mtime, reclaim)


def _owned_regular(st):
    return (
        _plain(st)
        and stat.S_ISREG(st.st_mode)
        and st.st_nlink == 1
        and (not hasattr(os, "geteuid") or st.st_uid == os.geteuid())
    )


class _MediaCache:
    def __init__(self):
        self.lock = threading.RLock()
        self.entries = {}
        self.readers = {}
        self.writers = {}
        self.verified = {}
        self.data_cache = OrderedDict()
        self.data_cache_size = 0
        self.sources = {}
        self.path_owners = {}
        self.pending_source_deletes = set()
        self.source_index_loaded = self.source_index_dirty = False
        self.total = self.reclaimable = 0
        self.slab = self.candidate = None
        self.complete = self.closed = False
        self.next_scan = self.next_check = self.allocation_unit = 0
        self.over_limit_mark = None
        self.quiet = False

    def _load_source_index(self):
        if self.source_index_loaded:
            return
        self.source_index_loaded = True
        try:
            st = os.lstat(_SOURCE_INDEX)
            if not _owned_regular(st) or st.st_size > 16 * _MIB:
                return
            with open(_SOURCE_INDEX, "r", encoding="utf-8") as f:
                data = json.load(f)
            if (
                not isinstance(data, dict)
                or data.get("version") != 1
                or not isinstance(data.get("sources"), dict)
            ):
                return
            for owner, row in data["sources"].items():
                if not re.fullmatch(r"[0-9a-f]{40}", owner) or not isinstance(
                    row, dict
                ):
                    continue
                version, files = row.get("version"), row.get("files")
                if (
                    not isinstance(version, str)
                    or not re.fullmatch(r"[0-9a-f]{64}", version)
                    or not isinstance(files, list)
                ):
                    continue
                valid = set()
                for rel in files:
                    if _source_cache_path(rel):
                        valid.add(rel.replace("\\", "/"))
                if valid:
                    row_data = {"version": version, "files": valid}
                    source_path, scope = row.get("path"), row.get("scope", "file")
                    if (
                        isinstance(source_path, str)
                        and len(source_path) <= 32768
                        and os.path.isabs(source_path)
                        and isinstance(scope, str)
                        and re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", scope)
                    ):
                        normalized = os.path.normcase(os.path.abspath(source_path))
                        expected = hashlib.sha1(
                            (scope + "|" + normalized).encode("utf-8", "surrogatepass")
                        ).hexdigest()
                        if expected == owner:
                            row_data.update(path=normalized, scope=scope)
                    self.sources[owner] = row_data
                    for rel in valid:
                        path = _source_cache_path(rel)
                        self.path_owners.setdefault(path, set()).add(owner)
            pending = data.get("pendingDeletes", [])
            if isinstance(pending, list):
                self.pending_source_deletes.update(
                    path
                    for path in (_source_cache_path(rel) for rel in pending)
                    if path
                )
        except (OSError, ValueError, TypeError):
            pass

    def _save_source_index(self):
        if not self.source_index_dirty:
            return
        data = {
            "version": 1,
            "sources": {
                owner: {
                    "version": row["version"],
                    "files": sorted(row["files"]),
                    **(
                        {"path": row["path"], "scope": row["scope"]}
                        if row.get("path")
                        else {}
                    ),
                }
                for owner, row in self.sources.items()
                if row["files"]
            },
            "pendingDeletes": sorted(
                rel
                for rel in (
                    _source_cache_relpath(path) for path in self.pending_source_deletes
                )
                if rel
            ),
        }
        try:
            _directory(CACHE_DIR, create=True)
            if os.path.lexists(_SOURCE_INDEX):
                st = os.lstat(_SOURCE_INDEX)
                if not _owned_regular(st):
                    return
            if os.path.lexists(_SOURCE_INDEX_TMP):
                _discard_owned(_SOURCE_INDEX_TMP)
            with open(_SOURCE_INDEX_TMP, "xb") as f:
                f.write(json.dumps(data, separators=(",", ":")).encode("utf-8"))
                f.flush()
                if hasattr(os, "fsync"):
                    os.fsync(f.fileno())
            st = os.lstat(_SOURCE_INDEX_TMP)
            if _owned_regular(st):
                os.replace(_SOURCE_INDEX_TMP, _SOURCE_INDEX)
                self.source_index_dirty = False
        except OSError:
            _discard_owned(_SOURCE_INDEX_TMP)

    def _current_sources(self, sources, allow_new=False):
        current = []
        with self.lock:
            for source in sources or ():
                if not isinstance(source, tuple) or len(source) < 2:
                    continue
                owner, version = source[:2]
                if owner not in self.sources and not allow_new:
                    continue
                if len(source) >= 4:
                    scope = source[4] if len(source) >= 5 else "file"
                    actual = _cache_owner(source[2], related=source[3], scope=scope)
                    if not actual or actual[:2] != (owner, version):
                        continue
                current.append((owner, version))
        return current

    def source_versions(self, sources, verify=True):
        details = {}
        for source in sources or ():
            if not isinstance(source, tuple) or len(source) < 3:
                continue
            owner, _version, source_path = source[:3]
            scope = source[4] if len(source) >= 5 else "file"
            if not isinstance(source_path, str) or not isinstance(scope, str):
                continue
            try:
                normalized = os.path.normcase(os.path.abspath(source_path))
            except (OSError, TypeError, ValueError):
                continue
            if len(normalized) > 32768 or not re.fullmatch(
                r"[a-zA-Z0-9_-]{1,32}", scope
            ):
                continue
            expected = hashlib.sha1(
                (scope + "|" + normalized).encode("utf-8", "surrogatepass")
            ).hexdigest()
            if expected == owner:
                details[owner] = (normalized, scope)
        with self.lock:
            self._load_source_index()
        if verify:
            sources = self._current_sources(sources)
        else:
            sources = [
                (source[0], source[1])
                for source in sources
                if isinstance(source, tuple) and len(source) >= 2
            ]
        if not sources:
            return
        with self.lock:
            self._load_source_index()
            changed = False
            for owner, version in sources:
                if not re.fullmatch(r"[0-9a-f]{40}", owner or "") or not re.fullmatch(
                    r"[0-9a-f]{64}", version or ""
                ):
                    continue
                row = self.sources.get(owner)
                if row and row["version"] == version:
                    detail = details.get(owner)
                    if detail and (row.get("path"), row.get("scope")) != detail:
                        row.update(path=detail[0], scope=detail[1])
                        changed = self.source_index_dirty = True
                    continue
                if not row:
                    continue
                for rel in tuple(row["files"]):
                    path = _source_cache_path(rel)
                    if not path:
                        continue
                    if path in self.readers or path in self.writers:
                        self.pending_source_deletes.add(path)
                        self.source_index_dirty = True
                    elif path in self.entries:
                        if not self._remove(path):
                            self.pending_source_deletes.add(path)
                            self.source_index_dirty = True
                    else:
                        _discard_owned(path)
                        if os.path.lexists(path):
                            self.pending_source_deletes.add(path)
                            self.source_index_dirty = True
                self.sources.pop(owner, None)
                changed = True
            if changed:
                self.source_index_dirty = True
                self._drain_source_deletes()
                self._save_source_index()

    def prune_missing_sources(self):
        with self.lock:
            self._load_source_index()
            changed = False
            for owner, row in tuple(self.sources.items()):
                source_path, scope = row.get("path"), row.get("scope", "file")
                if not source_path or not isinstance(scope, str):
                    continue
                expected = hashlib.sha1(
                    (scope + "|" + source_path).encode("utf-8", "surrogatepass")
                ).hexdigest()
                if expected != owner:
                    continue
                parent = os.path.dirname(source_path)
                try:
                    parent_stat = os.stat(parent)
                    if not stat.S_ISDIR(parent_stat.st_mode):
                        continue
                    os.stat(source_path)
                    continue
                except FileNotFoundError:
                    pass
                except OSError:
                    continue
                for rel in tuple(row["files"]):
                    path = _source_cache_path(rel)
                    if not path:
                        continue
                    if path in self.readers or path in self.writers:
                        self.pending_source_deletes.add(path)
                        self.source_index_dirty = True
                    elif path in self.entries:
                        if not self._remove(path):
                            self.pending_source_deletes.add(path)
                            self.source_index_dirty = True
                    else:
                        _remove_media_entry(path)
                        if os.path.lexists(path):
                            self.pending_source_deletes.add(path)
                            self.source_index_dirty = True
                self.sources.pop(owner, None)
                changed = True
            if changed:
                self.source_index_dirty = True
                self._drain_source_deletes()
                self._save_source_index()

    def track_sources(self, path, sources):
        details = {}
        for source in sources or ():
            if (
                not isinstance(source, tuple)
                or len(source) < 3
                or not isinstance(source[2], str)
            ):
                continue
            scope = source[4] if len(source) >= 5 else "file"
            if not isinstance(scope, str):
                continue
            normalized = os.path.normcase(os.path.abspath(source[2]))
            expected = hashlib.sha1(
                (scope + "|" + normalized).encode("utf-8", "surrogatepass")
            ).hexdigest()
            if expected == source[0]:
                details[source[0]] = (normalized, scope)
        with self.lock:
            self._load_source_index()
        sources = self._current_sources(sources, allow_new=True)
        if not sources:
            return
        rel = _source_cache_relpath(path)
        if not rel:
            return
        with self.lock:
            self._load_source_index()
            changed = False
            for owner, version in sources:
                row = self.sources.get(owner)
                if row and row["version"] != version:
                    continue
                if row is None:
                    row = self.sources[owner] = {"version": version, "files": set()}
                    changed = True
                detail = details.get(owner)
                if detail and (row.get("path"), row.get("scope")) != detail:
                    row.update(path=detail[0], scope=detail[1])
                    changed = True
                if rel not in row["files"]:
                    row["files"].add(rel)
                    self.path_owners.setdefault(path, set()).add(owner)
                    changed = True
            if changed:
                self.source_index_dirty = True
                self._save_source_index()

    def _drain_source_deletes(self):
        for path in tuple(self.pending_source_deletes):
            if path in self.readers or path in self.writers:
                continue
            if path in self.entries:
                if not self._remove(path) and path in self.entries:
                    continue
            else:
                _discard_owned(path)
                if os.path.lexists(path):
                    continue
            self.pending_source_deletes.discard(path)
            self.source_index_dirty = True

    def discard(self, path):
        with self.lock:
            if path in self.readers or path in self.writers:
                self.pending_source_deletes.add(path)
                self.source_index_dirty = True
                self._save_source_index()
                return False
            if path in self.entries:
                removed = self._remove(path)
                if not removed and path in self.entries:
                    self.pending_source_deletes.add(path)
                    self.source_index_dirty = True
                    self._save_source_index()
                return removed
            _discard_owned(path)
            return not os.path.lexists(path)

    def _record(self, path, entry=None):
        old = self.entries.pop(path, None)
        if old:
            self.total -= old.size
            self.reclaimable -= old.reclaimable
        self.verified.pop(path, None)
        memo = self.data_cache.pop(path, None)
        if memo:
            self.data_cache_size -= len(memo[1])
        rel = _source_cache_relpath(path)
        for owner in self.path_owners.pop(path, set()):
            row = self.sources.get(owner)
            if row and rel:
                row["files"].discard(rel)
                if not row["files"]:
                    self.sources.pop(owner, None)
                self.source_index_dirty = True
        if entry:
            self.entries[path] = entry
            self.total += entry.size
            self.reclaimable += entry.reclaimable

    def _scan(self):
        found = {}
        items = []
        try:
            for kind in _MEDIA_KINDS:
                try:
                    directory = os.path.join(CACHE_DIR, kind)
                    _directory(directory)
                except FileNotFoundError:
                    continue
                for shard in os.listdir(directory):
                    if not re.fullmatch("[0-9a-f]{2}", shard):
                        continue
                    parent = os.path.join(directory, shard)
                    st = os.lstat(parent)
                    if not _plain(st) or not stat.S_ISDIR(st.st_mode):
                        continue
                    _directory(parent)
                    pattern = re.compile(
                        shard + r"[0-9a-f]{38}\.bin(?:\.[0-9a-f]{8}\.tmp)?"
                    )
                    for name in os.listdir(parent):
                        if pattern.fullmatch(name):
                            items.append((os.path.join(parent, name), name))
            prior_entries = self.entries

            def probe(item):
                path, name = item
                st = os.lstat(path)
                if not _owned_regular(st):
                    return path, "skip", None
                if name.endswith(".tmp"):
                    return path, "tmp", None
                with open(path, "rb") as f:
                    opened = os.fstat(f.fileno())
                    if _file_identity(opened)[:4] != _file_identity(st)[:4]:
                        raise OSError("Cache entry changed during inventory")
                    if (
                        st.st_size >= _HEADER_SIZE
                        and f.read(len(_MEDIA_MAGIC)) == _MEDIA_MAGIC
                    ):
                        prior = prior_entries.get(path)
                        return (
                            path,
                            "ok",
                            (
                                prior
                                if prior and prior.identity == _file_identity(st)
                                else _media_entry(st, f, True)
                            ),
                        )
                return path, "bad", None

            for path, state, entry in _pmap(probe, items):
                _cache_tick()
                if state == "ok":
                    found[path] = entry
                elif state in ("tmp", "bad"):
                    _discard_owned(path)
        except OSError:
            self.complete = False
            return
        self.entries = found
        self.total = sum(e.size for e in found.values())
        self.reclaimable = sum(e.reclaimable for e in found.values())
        for path in tuple(self.path_owners):
            if path in found:
                continue
            rel = _source_cache_relpath(path)
            for owner in self.path_owners.pop(path, set()):
                row = self.sources.get(owner)
                if row and rel:
                    row["files"].discard(rel)
                    if not row["files"]:
                        self.sources.pop(owner, None)
                    self.source_index_dirty = True
        self.verified = {
            p: ident
            for p, ident in self.verified.items()
            if p in found and found[p].identity == ident
        }
        self.complete = True

    def _capacity(self):
        directory = CACHE_ROOT
        while True:
            try:
                _directory(directory)
                break
            except FileNotFoundError:
                directory = os.path.dirname(directory)
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes

            kernel = ctypes.windll.kernel32
            available = ctypes.c_ulonglong()
            if not kernel.GetDiskFreeSpaceExW(
                directory, ctypes.byref(available), None, None
            ):
                raise ctypes.WinError()
            if not self.allocation_unit:
                volume = ctypes.create_unicode_buffer(32768)
                sectors, sector_size = wintypes.DWORD(), wintypes.DWORD()
                if not kernel.GetVolumePathNameW(directory, volume, len(volume)):
                    raise ctypes.WinError()
                if not kernel.GetDiskFreeSpaceW(
                    volume, ctypes.byref(sectors), ctypes.byref(sector_size), None, None
                ):
                    raise ctypes.WinError()
                self.allocation_unit = sectors.value * sector_size.value
            free = available.value
        else:
            usage = os.statvfs(directory)
            self.allocation_unit = usage.f_frsize or usage.f_bsize
            free = usage.f_bavail * self.allocation_unit
        if not self.allocation_unit or free < 0:
            raise OSError("Unknown cache volume capacity")
        return free

    def _disk_reservation(self, size):
        unit = self.allocation_unit or 1
        return ((size + unit - 1) // unit) * unit

    def _observe(self, admission=True):
        try:
            free = self._capacity()
        except OSError:
            self.candidate = None
            return None
        held = self.readers.keys() | self.writers.keys()
        eligible = (
            free
            + self.reclaimable
            - sum(self.entries[p].reclaimable for p in held if p in self.entries)
        )
        level = max(i for i, row in enumerate(_SLABS) if row[0] <= eligible)
        if (
            self.slab is None
            or level <= self.slab
            or (admission and level == self.candidate)
        ):
            if self.slab is not None and level < self.slab:
                self.next_check = 0
            self.slab, self.candidate = level, None
        elif admission:
            self.candidate = level
        return free

    def _report_over_limit(self):
        if self.slab is None or self.quiet:
            return
        limit = _SLABS[self.slab][1]
        if self.total <= limit:
            self.over_limit_mark = None
            return
        if not limit:
            mark = (self.slab, self.total // (50 * _MIB))
            if self.over_limit_mark == mark:
                return
            self.over_limit_mark = mark
            _log(
                f"  {AMBER}⚠ Cache is {_cache_size_text(self.total)}; this drive's cache limit is 0 MB. It is cleared when Leo closes or starts.{RESET}"
            )
            return
        over = self.total - limit
        pct = (over * 100 + limit - 1) // limit
        mark = (self.slab, pct // 10)
        if self.over_limit_mark == mark:
            return
        self.over_limit_mark = mark
        _log(
            f"  {AMBER}⚠ Cache is {pct}% over its {_cache_size_text(limit)} limit ({_cache_size_text(self.total)} used). It is trimmed to its slab target ({_cache_size_text(_SLABS[self.slab][3])}) when Leo closes or starts.{RESET}"
        )

    def _remove(self, path):
        if path in self.writers or path in self.readers:
            return False
        try:
            _directory(os.path.dirname(path))
            st = os.lstat(path)
            if (
                not _owned_regular(st)
                or _file_identity(st) != self.entries[path].identity
            ):
                self.complete = False
                return False
            os.remove(path)
        except FileNotFoundError:
            pass
        except OSError:
            entry = self.entries[path]
            if entry.reclaimable:
                self._record(path, entry._replace(reclaimable=0))
            return False
        self._record(path)
        return True

    def _expire(self):
        ttl = _SLABS[self.slab][2]
        if not ttl:
            return
        now = time.time()
        for p, e in tuple(self.entries.items()):
            if now - e.published >= ttl:
                self._remove(p)
                if not self.complete:
                    break

    def maintain(self, reconcile=False, writing=False):
        with self.lock:
            if self.closed or _CACHE_OWNER is None:
                return None
            self._load_source_index()
            t = time.monotonic()
            if (reconcile or (not self.complete and t >= self.next_scan)) and not (
                self.readers or self.writers
            ):
                self._scan()
                self.next_scan = t + (300 if self.complete else 10)
                self._drain_source_deletes()
            if not self.complete:
                self._save_source_index()
                return None
            if writing or reconcile or t >= self.next_check:
                old = self.slab
                free = self._observe()
                due = t >= self.next_check or old != self.slab or reconcile
                if due:
                    self.next_check = t + 30
                    self._drain_source_deletes()
                    self._save_source_index()
                self._report_over_limit()
                return free
            return None

    def read(self, path):
        with self.lock:
            self.maintain()
            e = self.entries.get(path)
            if self.closed or not self.complete or self.slab is None or not e:
                return None
            memo = self.data_cache.get(path)
            if memo and memo[0] == e.identity:
                self.data_cache.move_to_end(path)
                return memo[1]
            self.readers[path] = self.readers.get(path, 0) + 1
            verified = self.verified.get(path) == e.identity
        try:
            _directory(os.path.dirname(path))
            st = os.lstat(path)
            if not _owned_regular(st) or _file_identity(st) != e.identity:
                return None
            with open(path, "rb") as f:
                if (
                    _file_identity(os.fstat(f.fileno()))[:4] != e.identity[:4]
                    or f.read(len(_MEDIA_MAGIC)) != _MEDIA_MAGIC
                ):
                    return None
                digest = f.read(32)
                data = f.read()
            if len(data) + _HEADER_SIZE == e.size and (
                verified or hashlib.sha256(data).digest() == digest
            ):
                with self.lock:
                    self.verified[path] = e.identity
                    if len(data) <= _MEDIA_MEM_ITEM:
                        prior = self.data_cache.pop(path, None)
                        if prior:
                            self.data_cache_size -= len(prior[1])
                        self.data_cache[path] = (e.identity, data)
                        self.data_cache_size += len(data)
                        while (
                            self.data_cache_size > _MEDIA_MEM_LIMIT and self.data_cache
                        ):
                            _old_path, (_old_identity, _old_data) = (
                                self.data_cache.popitem(last=False)
                            )
                            self.data_cache_size -= len(_old_data)
                return data
        except OSError:
            pass
        finally:
            with self.lock:
                self.readers[path] -= 1
                if not self.readers[path]:
                    del self.readers[path]
                self._drain_source_deletes()
                self._save_source_index()
        return None

    def _destination_ok(self, path):
        try:
            st = os.lstat(path)
        except FileNotFoundError:
            return path not in self.entries
        e = self.entries.get(path)
        return e is not None and _owned_regular(st) and _file_identity(st) == e.identity

    def write(self, path, data):
        size = len(data) + _HEADER_SIZE
        tmp = identity = None
        try:
            with self.lock:
                free = self.maintain(writing=True)
                if free is None or path in self.writers or path in self.readers:
                    return
                planned = sum(self._disk_reservation(n) for n in self.writers.values())
                if free - planned - self._disk_reservation(size) < _GIB:
                    return
                if not self.complete:
                    return
                _directory(os.path.dirname(path), create=True)
                if not self._destination_ok(path):
                    return
                self.writers[path] = size
            try:
                staging = path + "." + secrets.token_hex(4) + ".tmp"
                with open(staging, "xb") as f:
                    st = os.fstat(f.fileno())
                    identity = (st.st_dev, st.st_ino)
                    tmp = staging
                    f.write(_MEDIA_MAGIC)
                    f.write(hashlib.sha256(data).digest())
                    f.write(data)
                with self.lock:
                    if self.closed or path in self.readers or not self.complete:
                        return
                    _directory(os.path.dirname(path))
                    free = self._observe(admission=False)
                    others = sum(
                        self._disk_reservation(n)
                        for p, n in self.writers.items()
                        if p != path
                    )
                    if (
                        free is None
                        or free - others < _GIB
                        or not self._destination_ok(path)
                    ):
                        return
                    stage = os.lstat(tmp)
                    if (
                        not _owned_regular(stage)
                        or (stage.st_dev, stage.st_ino) != identity
                        or stage.st_size != size
                    ):
                        return
                    if os.utime in os.supports_follow_symlinks:
                        os.utime(tmp, None, follow_symlinks=False)
                    os.replace(tmp, path)
                    tmp = None
                    try:
                        with open(path, "rb") as published:
                            entry = _media_entry(os.lstat(path), published, True)
                            self._record(path, entry)
                            self.verified[path] = entry.identity
                            self._report_over_limit()
                    except OSError:
                        self.complete = False
                        self.next_scan = 0
            finally:
                with self.lock:
                    if tmp:
                        _discard_owned(tmp, identity=identity)
                    self.writers.pop(path, None)
        except OSError as exc:
            if exc.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", -1)) or getattr(
                exc, "winerror", None
            ) in (39, 112):
                with self.lock:
                    self.slab, self.candidate = 0, None
                    self.next_check = 0
            warn_once("cachewrite", f"Optional media cache unavailable: {exc}")

    def valid(self, path):
        with self.lock:
            self.maintain()
            entry = self.entries.get(path)
            if not entry or not self.complete or self.slab is None:
                return False
            try:
                st = os.lstat(path)
            except OSError:
                self._record(path)
                return False
            if not _owned_regular(st) or _file_identity(st) != entry.identity:
                self._record(path)
                self.complete = False
                self.next_scan = 0
                return False
            return True

    def pin(self, path):
        with self.lock:
            if not self.valid(path):
                return False
            self.readers[path] = self.readers.get(path, 0) + 1
            return True

    def unpin(self, path):
        with self.lock:
            count = self.readers.get(path, 0)
            if count <= 1:
                self.readers.pop(path, None)
            else:
                self.readers[path] = count - 1

    def adopt(self, staging, path):
        try:
            stage = os.lstat(staging)
            if not _owned_regular(stage) or stage.st_size <= 1024:
                return False
            identity = (stage.st_dev, stage.st_ino)
            size = stage.st_size
            with self.lock:
                free = self.maintain(writing=True)
                if (
                    free is None
                    or self.closed
                    or path in self.writers
                    or path in self.readers
                ):
                    return False
                if not self.complete:
                    return False
                _directory(os.path.dirname(path), create=True)
                if not self._destination_ok(path):
                    return False
                self.writers[path] = size
            try:
                with self.lock:
                    if self.closed or not self.complete:
                        return False
                    _directory(os.path.dirname(path))
                    free = self._observe(admission=False)
                    others = sum(
                        self._disk_reservation(n)
                        for p, n in self.writers.items()
                        if p != path
                    )
                    if (
                        free is None
                        or free - others < _GIB
                        or not self._destination_ok(path)
                    ):
                        return False
                    stage = os.lstat(staging)
                    if (
                        not _owned_regular(stage)
                        or (stage.st_dev, stage.st_ino) != identity
                        or stage.st_size != size
                    ):
                        return False
                    os.replace(staging, path)
                    with open(path, "rb") as published:
                        st = os.fstat(published.fileno())
                        self._record(path, _media_entry(st, published, True))
                        self._report_over_limit()
                return True
            finally:
                with self.lock:
                    self.writers.pop(path, None)
        except OSError as exc:
            if exc.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", -1)) or getattr(
                exc, "winerror", None
            ) in (39, 112):
                with self.lock:
                    self.slab, self.candidate = 0, None
                    self.next_check = 0
            warn_once("cachewrite", f"Optional media cache unavailable: {exc}")
            return False

    def stop(self):
        with self.lock:
            self.closed = True

    def _trim_locked(self, active_paths, before, phase, rescan=True):
        limit = _SLABS[self.slab][1]
        target = min(limit, _SLABS[self.slab][3])
        pct = (target * 100 // limit) if limit else 0
        if self.complete:
            self._expire()
        current = _cache_tree_size(CACHE_DIR)
        trimmed = False
        if current > target:
            groups = sorted(
                (
                    (kind, _cache_tree_size(os.path.join(CACHE_DIR, kind)))
                    for kind in _MEDIA_DATA_KINDS
                ),
                key=lambda item: item[1],
                reverse=True,
            )
            for kind, size in groups:
                if current <= target:
                    break
                if not size:
                    continue
                kind_root = os.path.abspath(os.path.join(CACHE_DIR, kind))
                if any(
                    os.path.commonpath((kind_root, os.path.abspath(path))) == kind_root
                    for path in active_paths
                ):
                    continue
                if current - size > target or target == 0:
                    _remove_media_entry(kind_root)
                    trimmed = True
                else:
                    shards = []
                    for shard in _owned_entries(kind_root):
                        sp = os.path.join(kind_root, shard)
                        try:
                            sst = os.lstat(sp)
                        except OSError:
                            continue
                        if _plain(sst) and stat.S_ISDIR(sst.st_mode):
                            shards.append((_cache_tree_size(sp), sp))
                    shards.sort(reverse=True)
                    for ssize, sp in shards:
                        if current <= target:
                            break
                        if any(
                            os.path.commonpath(
                                (os.path.abspath(sp), os.path.abspath(path))
                            )
                            == os.path.abspath(sp)
                            for path in active_paths
                        ):
                            continue
                        _remove_media_entry(sp)
                        trimmed = True
                        left = _cache_tree_size(sp) if os.path.lexists(sp) else 0
                        current -= ssize - left
                    continue
                left = _cache_tree_size(kind_root) if os.path.lexists(kind_root) else 0
                current -= size - left
        if rescan:
            if trimmed or not self.complete:
                self.complete = False
                self._scan()
            self._drain_source_deletes()
            self._save_source_index()
            if target == 0:
                _remove_media_entry(_SOURCE_INDEX)
        elif trimmed:
            self.complete = False
        removed = max(0, before - current)
        where = "at start" if phase == "start" else "at exit"
        if current <= target:
            if removed or phase == "exit":
                _cache_console(
                    f"  {GREEN}✓ Cache cleanup {where}: {_cache_size_text(removed)} removed; {_cache_size_text(current)} kept of {_cache_size_text(limit)} (slab target {_cache_size_text(target)}, {pct}%).{RESET}"
                )
        else:
            _cache_console(
                f"  {AMBER}⚠ Cache is {_cache_size_text(current)}; its target {where} is {_cache_size_text(target)} ({pct}% of {_cache_size_text(limit)}, this drive's slab). Some cache folders could not be removed or are still in use.{RESET}"
            )
        self.over_limit_mark = None

    def trim_at_start(self):
        with self.lock:
            if self.closed:
                return
            if self.slab is None:
                self._observe(admission=False)
            if self.slab is None:
                _cache_console(
                    f"  {AMBER}⚠ Cache trim skipped: could not read this drive's free space.{RESET}"
                )
                return
            self._trim_locked((), _cache_tree_size(CACHE_DIR), "start")

    def finish_session(self, max_wait=10):
        _cache_stage("exit_trim")
        self.stop()
        for _ in range(max(1, int(max_wait * 10))):
            with self.lock:
                active = bool(self.readers or self.writers)
            if not active:
                break
            time.sleep(0.1)
        with self.lock:
            active_paths = set(self.readers) | set(self.writers)
            before = _cache_tree_size(CACHE_DIR)
            prior_slab = self.slab
            self.slab = self.candidate = None
            if self._observe(admission=False) is None or self.slab is None:
                self.slab = prior_slab
            if self.slab is None:
                _cache_console(
                    f"  {AMBER}⚠ Cache cleanup could not determine this drive's limit.{RESET}"
                )
            else:
                self._trim_locked(active_paths, before, "exit", rescan=False)
            unrecognized = _sanitize_media_cache(active_paths)
            if unrecognized:
                _cache_console(
                    f"  {AMBER}⚠ Removed {_cache_size_text(unrecognized)} of damaged Leo cache files from the persistent cache.{RESET}"
                )
            self.complete = False
            _cache_stage("exit_scan")
            self._scan()
            _cache_stage("exit_done")
            self._load_source_index()
            self.prune_missing_sources()
            self._drain_source_deletes()
            self._save_source_index()


_MEDIA = _MediaCache()


def cache_prune():
    _MEDIA.maintain(reconcile=True)


def _cpath(kind, key):
    if kind in _MEDIA_DATA_KINDS:
        key = _MEDIA_VERSION + "|" + key
    h = hashlib.sha1(key.encode("utf-8", "ignore")).hexdigest()
    return os.path.join(CACHE_DIR, kind, h[:2], h + ".bin")


_WARNED = set()


def warn_once(key, msg):
    if key in _WARNED:
        return
    _WARNED.add(key)
    _log(f"  \033[93m⚠ {msg}\033[0m")


PIL_HINT = f'Pillow is NOT installed for this Python → nothing is resized or cached. Run:  "{sys.executable}" -m pip install pillow'


def cache_read(kind, key, sources=()):
    if kind in _MEDIA_DATA_KINDS:
        path = _cpath(kind, key)
        _MEDIA.source_versions(sources)
        data = _MEDIA.read(path)
        if data is not None:
            _MEDIA.track_sources(path, sources)
        return data
    return None


def cache_write(kind, key, data, sources=()):
    if kind in _MEDIA_DATA_KINDS:
        path = _cpath(kind, key)
        with _MEDIA.lock:
            _MEDIA._load_source_index()
        current = _MEDIA._current_sources(sources, allow_new=True)
        if sources and len(current) != len(sources):
            return
        _MEDIA.source_versions(current)
        _MEDIA.write(path, data)
        if sources and len(_MEDIA._current_sources(sources, allow_new=True)) != len(
            sources
        ):
            _MEDIA.discard(path)
            return
        with _MEDIA.lock:
            stored = path in _MEDIA.entries
        if stored:
            _MEDIA.track_sources(path, sources)


_STORE_EXTS = {
    ".mp4",
    ".mkv",
    ".webm",
    ".mov",
    ".avi",
    ".m4v",
    ".3gp",
    ".mp3",
    ".m4a",
    ".aac",
    ".ogg",
    ".opus",
    ".flac",
    ".wma",
    ".jpg",
    ".jpeg",
    ".png",
    ".gif",
    ".webp",
    ".heic",
    ".avif",
    ".zip",
    ".rar",
    ".7z",
    ".gz",
    ".bz2",
    ".xz",
    ".pdf",
    ".docx",
    ".xlsx",
    ".pptx",
    ".apk",
    ".iso",
}


def _zip_gate(job):
    if job is None or not job.get("paused"):
        return
    _ZIP_GOV.release(job)
    while job.get("paused") and not job["cancel"]:
        time.sleep(0.2)
    if job["cancel"]:
        raise _ZipCancel()
    prev = job["state"]
    job["state"] = "queued"
    try:
        ok = _ZIP_GOV.acquire(job)
    finally:
        if job["state"] == "queued":
            job["state"] = prev
    if not ok:
        raise _ZipCancel()


def _zip_member(archive, path, name, job=None):
    try:
        src = open(path, "rb")
    except OSError:
        return None
    with src:
        initial = os.fstat(src.fileno())
        try:
            info = zipfile.ZipInfo.from_file(path, name, strict_timestamps=job is None)
        except (OSError, ValueError):
            return None
        if os.path.splitext(path)[1].lower() not in _STORE_EXTS:
            info.compress_type = zipfile.ZIP_DEFLATED
            if hasattr(info, "compress_level"):
                info.compress_level = 1
            else:
                info._compresslevel = 1
        block = memoryview(bytearray(min(1024 * 1024, initial.st_size)))
        copied = 0
        with archive.open(info, "w") as dest:
            while copied < initial.st_size:
                if job is not None and job["cancel"]:
                    raise _ZipCancel()
                if job is not None and job.get("paused"):
                    _zip_gate(job)
                if job is not None and job["cancel"]:
                    raise _ZipCancel()
                count = src.readinto(block)
                if not count:
                    break
                dest.write(block if count == len(block) else block[:count])
                copied += count
                if job is not None:
                    job["bytes_done"] += count
                pause = _ZIP_GOV.pause()
                if pause and count >= 65536:
                    time.sleep(pause * count / (1024 * 1024))
        if copied != initial.st_size or _file_identity(initial) != _file_identity(
            os.fstat(src.fileno())
        ):
            raise OSError(
                "A source file changed while building the ZIP: "
                + os.path.basename(path)
            )
        return copied


class _StagedTemp(io.BufferedRandom):
    def __init__(self, path, stage):
        super().__init__(io.FileIO(path, "w+"))
        self._stage = stage

    def close(self):
        try:
            super().close()
        finally:
            stage, self._stage = getattr(self, "_stage", None), None
            if stage:
                _zip_stage_drop(stage)


def build_zip(entries, hint):
    _gj = {"cancel": False, "bytes_total": 256 * 1024 * 1024}
    _ZIP_GOV.acquire(_gj)
    try:
        stage = _zip_stage_make(list(hint), secrets.token_hex(8))
        try:
            tf = _StagedTemp(os.path.join(stage, "zip.part"), stage)
        except BaseException:
            _zip_stage_drop(stage)
            raise
        try:
            with zipfile.ZipFile(
                tf, "w", zipfile.ZIP_DEFLATED, allowZip64=True, compresslevel=1
            ) as zf:
                for fp, arc in entries:
                    _zip_member(zf, fp, arc)
            size = tf.tell()
            tf.seek(0)
            return tf, size
        except BaseException:
            tf.close()
            raise
    finally:
        _ZIP_GOV.release(_gj)


def zip_entries(full_list):
    for full in full_list:
        if os.path.isfile(full):
            yield full, os.path.basename(full)
        elif os.path.isdir(full):
            base = os.path.basename(full) or "folder"
            for root_dir, dirs, files in os.walk(full):
                dirs[:] = [n for n in dirs if _shareable(os.path.join(root_dir, n))]
                for name in files:
                    fp = os.path.join(root_dir, name)
                    if _shareable(fp):
                        yield fp, os.path.join(base, os.path.relpath(fp, full))


class _ZipCancel(Exception):
    pass


def _zip_drop_tmp(job):
    tp = job.get("tmp")
    stage = job.get("stage")
    if tp:
        _rm_or_queue(tp)
        job["tmp"] = None
    if stage:
        job["stage"] = None
        _zip_stage_drop(stage)


def _content_disp(name):
    name = "".join(c for c in name if ord(c) >= 32 and ord(c) != 127)
    ascii_name = (
        name.encode("ascii", "replace")
        .decode()
        .replace("?", "_")
        .replace('"', "")
        .replace("\\", "_")
    )
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}"


def _zip_scan(full_list, job):
    items = []

    def walk(d, base):
        n_before = len(items)
        try:
            with os.scandir(d) as it:
                for e in it:
                    if not _shareable(e.path):
                        continue
                    if job["cancel"]:
                        raise _ZipCancel()
                    try:
                        if e.is_dir(follow_symlinks=False):
                            walk(e.path, base + "/" + e.name)
                        elif e.is_file():
                            if e.name.lower().endswith(".leopart"):
                                continue
                            sz = e.stat().st_size
                            items.append((e.path, base + "/" + e.name, sz))
                            job["files"] += 1
                            job["bytes_total"] += sz
                    except OSError:
                        continue
        except OSError:
            pass
        if len(items) == n_before:
            items.append((None, base + "/", 0))

    for full in full_list:
        if job["cancel"]:
            raise _ZipCancel()
        if os.path.isfile(full):
            sz = os.path.getsize(full)
            items.append((full, os.path.basename(full), sz))
            job["files"] += 1
            job["bytes_total"] += sz
        elif os.path.isdir(full):
            walk(full, os.path.basename(full) or "folder")
    return items


class _MediaActivity:
    def __init__(self):
        self.last = 0.0

    def beat(self):
        self.last = time.monotonic()

    def busy(self):
        if time.monotonic() - self.last < 3.0:
            return True
        try:
            if _AS_LIVE:
                return True
        except NameError:
            pass
        try:
            if any(
                j.get("state") in ("run", "running", "load")
                for j in list(_VS_JOBS.values())
            ):
                return True
        except Exception:
            pass
        return False


_MEDIA_ACT = _MediaActivity()


class _SysProbe:
    def __init__(self, path):
        self.cpu_prev = None
        self.disk_prev = None
        self.disk_h = None
        self.disk_ok = False
        self.ncpu = os.cpu_count() or 2
        self.win = os.name == "nt"
        if self.win:
            try:
                import ctypes
                from ctypes import wintypes as w

                self.ct, self.w = ctypes, w
                k = ctypes.WinDLL("kernel32", use_last_error=True)
                k.CreateFileW.restype = w.HANDLE
                k.CreateFileW.argtypes = [
                    w.LPCWSTR,
                    w.DWORD,
                    w.DWORD,
                    w.LPVOID,
                    w.DWORD,
                    w.DWORD,
                    w.HANDLE,
                ]
                k.DeviceIoControl.restype = w.BOOL
                k.DeviceIoControl.argtypes = [
                    w.HANDLE,
                    w.DWORD,
                    w.LPVOID,
                    w.DWORD,
                    w.LPVOID,
                    w.DWORD,
                    ctypes.POINTER(w.DWORD),
                    w.LPVOID,
                ]
                k.GetSystemTimes.argtypes = [ctypes.c_void_p] * 3
                self.k = k
                drive = os.path.splitdrive(os.path.abspath(path))[0]
                if len(drive) == 2 and drive[1] == ":":
                    h = k.CreateFileW("\\\\.\\" + drive, 0, 3, None, 3, 0, None)
                    if h not in (
                        None,
                        w.HANDLE(-1).value,
                        0xFFFFFFFFFFFFFFFF,
                        0xFFFFFFFF,
                    ):
                        self.disk_h = h
            except Exception:
                self.win = False

    def cpu(self):
        try:
            if self.win:
                ct = self.ct
                idle, kern, user = (ct.c_uint64(), ct.c_uint64(), ct.c_uint64())
                if not self.k.GetSystemTimes(
                    ct.byref(idle), ct.byref(kern), ct.byref(user)
                ):
                    return None
                cur = (idle.value, kern.value + user.value)
                prev, self.cpu_prev = self.cpu_prev, cur
                if not prev or cur[1] <= prev[1]:
                    return None
                return max(
                    0.0,
                    min(100.0, 100.0 * (1.0 - (cur[0] - prev[0]) / (cur[1] - prev[1]))),
                )
            return max(0.0, min(100.0, os.getloadavg()[0] / self.ncpu * 100.0))
        except Exception:
            return None

    def mem_free(self):
        try:
            if self.win:
                ct = self.ct

                class MS(ct.Structure):
                    _fields_ = [
                        ("len", ct.c_uint32),
                        ("load", ct.c_uint32),
                        ("tp", ct.c_uint64),
                        ("ap", ct.c_uint64),
                        ("tpf", ct.c_uint64),
                        ("apf", ct.c_uint64),
                        ("tv", ct.c_uint64),
                        ("av", ct.c_uint64),
                        ("ae", ct.c_uint64),
                    ]

                m = MS()
                m.len = ct.sizeof(MS)
                if not ct.windll.kernel32.GlobalMemoryStatusEx(ct.byref(m)):
                    return None
                return m.ap / 1048576.0, 100.0 * m.ap / max(1, m.tp)
            tot = av = 0
            with open("/proc/meminfo") as f:
                for ln in f:
                    if ln.startswith("MemTotal:"):
                        tot = int(ln.split()[1]) * 1024
                    elif ln.startswith("MemAvailable:"):
                        av = int(ln.split()[1]) * 1024
            if tot:
                return av / 1048576.0, 100.0 * av / tot
        except Exception:
            pass
        return None

    def disk(self):
        if not (self.win and self.disk_h):
            return None
        try:
            import struct

            ct, w = self.ct, self.w
            buf = ct.create_string_buffer(256)
            ret = w.DWORD(0)
            if not self.k.DeviceIoControl(
                self.disk_h, 0x70020, None, 0, buf, 256, ct.byref(ret), None
            ):
                self.disk_h = None
                return None
            idle, qry = (
                struct.unpack_from("<q", buf, 32)[0],
                struct.unpack_from("<q", buf, 56)[0],
            )
            cur = (idle, qry)
            prev, self.disk_prev = self.disk_prev, cur
            if not prev or cur[1] <= prev[1]:
                return None
            return max(
                0.0, min(100.0, 100.0 * (1.0 - (cur[0] - prev[0]) / (cur[1] - prev[1])))
            )
        except Exception:
            self.disk_h = None
            return None


class _ZipGovernor:
    def __init__(self):
        self.cv = threading.Condition()
        self.queue = []
        self.running = 0
        self.drives = {}
        self.cost = 0.0
        self.max = max(1, min(4, (os.cpu_count() or 2) // 2))
        self.limit = 1
        self.good = 0
        self.cpu = self.disk = 0.0
        self.mem_mb = 99999.0
        self.mem_pct = 100.0
        self.media = False
        self.started = False
        self.probe = None

    def _ensure(self):
        if self.started:
            return
        self.started = True
        try:
            self.probe = _SysProbe(TMP_DIR)
        except Exception:
            self.probe = None
        threading.Thread(target=self._loop, daemon=True).start()

    def _ema(self, old, new):
        return new if new is None else (new if old is None else old * 0.5 + new * 0.5)

    def _target(self):
        cap = self.max
        if self.media:
            cap = min(cap, 1)
        if self.cpu >= 88:
            cap = 1
        elif self.cpu >= 72:
            cap = min(cap, 2)
        if self.mem_mb < 700 or self.mem_pct < 10:
            cap = 1
        elif self.mem_mb < 1800 or self.mem_pct < 20:
            cap = min(cap, 2)
        if self.disk >= 90:
            cap = 1
        elif self.disk >= 75:
            cap = min(cap, 2)
        return max(1, cap)

    def _loop(self):
        while True:
            try:
                p = self.probe
                if p:
                    c = p.cpu()
                    if c is not None:
                        self.cpu = c if not self.cpu else self.cpu * 0.5 + c * 0.5
                    m = p.mem_free()
                    if m is not None:
                        self.mem_mb, self.mem_pct = m
                    d = p.disk()
                    if d is not None:
                        self.disk = d if not self.disk else self.disk * 0.5 + d * 0.5
                self.media = _MEDIA_ACT.busy()
                tgt = self._target()
                with self.cv:
                    if tgt < self.limit:
                        self.limit = tgt
                        self.good = 0
                    elif tgt > self.limit:
                        self.good += 1
                        if self.good >= 3:
                            self.limit += 1
                            self.good = 0
                    else:
                        self.good = 0
                    self.cv.notify_all()
            except Exception:
                pass
            time.sleep(1.0)

    @staticmethod
    def _dkey(job):
        try:
            return os.path.splitdrive(os.path.abspath(job["valid"][0][1]))[0].upper()
        except Exception:
            return ""

    @staticmethod
    def _cost(job):
        try:
            n = float(job.get("bytes_total") or 0)
        except Exception:
            n = 0.0
        return min(1.0, max(0.12, n / (768 * 1024 * 1024)))

    def _can(self, job, key):
        i = self.queue.index(job)
        cost = self._cost(job)
        if self.running >= 8:
            return False
        if self.running == 0:
            return True
        if self.cost + cost <= self.limit + 1e-9 and (i == 0 or cost <= 0.25):
            return True
        if (
            cost <= 0.25
            and self.cost + cost <= self.limit + 0.5
            and self.cpu < 80
            and not self.media
        ):
            return True
        if (
            key not in self.drives
            and self.running < 4
            and self.cpu < 88
            and not self.media
            and not any(self._dkey(o) == key for o in self.queue[:i])
        ):
            return True
        return False

    def acquire(self, job):
        with self.cv:
            self._ensure()
            self.queue.append(job)
            key = self._dkey(job)
            try:
                while True:
                    if job["cancel"]:
                        return False
                    if self._can(job, key):
                        self.running += 1
                        c = self._cost(job)
                        self.cost += c
                        self.drives[key] = self.drives.get(key, 0) + 1
                        job["_gkey"], job["_gcost"], job["_gheld"] = key, c, True
                        return True
                    self.cv.wait(0.5)
            finally:
                if job in self.queue:
                    self.queue.remove(job)
                self.cv.notify_all()

    def release(self, job=None):
        with self.cv:
            if job is not None and not job.get("_gheld"):
                return
            self.running = max(0, self.running - 1)
            if job is not None:
                job["_gheld"] = False
                self.cost = max(0.0, self.cost - job.get("_gcost", 0.0))
                key = job.get("_gkey")
                n = self.drives.get(key, 0) - 1
                if n > 0:
                    self.drives[key] = n
                else:
                    self.drives.pop(key, None)
            self.cv.notify_all()

    def ahead(self, job):
        with self.cv:
            try:
                return self.queue.index(job) + self.running
            except ValueError:
                return 0

    def pause(self):
        if self.media:
            return 0.006
        if self.running > 1 and (self.cpu >= 80 or self.disk >= 85):
            return 0.004
        return 0.0


_ZIP_GOV = _ZipGovernor()

_ZIP_POLL_GRACE = 600
_ZIP_RESUME_GRACE = 1800


def _zip_work(did, job, items):
    try:
        stage = _zip_stage_make([full for _rel, full in job["valid"]], did)
        job["stage"] = stage
        free = shutil.disk_usage(stage).free
        if free < job["bytes_total"] + 64 * 1024 * 1024:
            raise RuntimeError(
                "Not enough free space on drive "
                + (os.path.splitdrive(stage)[0] or stage)
                + " to build the zip ("
                + str(job["bytes_total"] // (1024 * 1024))
                + " MB needed)"
            )
        job["tmp"] = os.path.join(stage, "zip.part")
        job["state"] = "zipping"
        job["zt0"] = time.time()
        compression_level = 1
        with open(job["tmp"], "wb") as raw:
            try:
                zf = zipfile.ZipFile(
                    raw,
                    "w",
                    zipfile.ZIP_DEFLATED,
                    allowZip64=True,
                    compresslevel=compression_level,
                )
            except TypeError:
                zf = zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED, allowZip64=True)
            with zf:
                for fp, arc, sz in items:
                    if job.get("paused"):
                        _zip_gate(job)
                    if job["cancel"]:
                        raise _ZipCancel()
                    if fp is None:
                        zf.writestr(arc, b"")
                        continue
                    job["cur"] = os.path.basename(fp)
                    copied = _zip_member(zf, fp, arc, job)
                    if copied is None:
                        job["skipped"] += 1
                        job["bytes_done"] += sz
                    else:
                        job["files_done"] += 1
                        job["bytes_total"] += copied - sz
        job["size"] = os.path.getsize(job["tmp"])
        job["t"] = time.time()
        job["state"] = "ready"
        job["drop_at"] = time.time() + _ZIP_RESUME_GRACE
        _zip_evt(
            job,
            "ok",
            "ready · %.1f MB" % (job["size"] / 1048576.0)
            + (" · %d skipped" % job["skipped"] if job["skipped"] else ""),
        )
    except _ZipCancel:
        _zip_drop_tmp(job)
        job["state"] = "cancelled"
        job["t"] = time.time()
        _zip_evt(job, "cancel", "stopped · temp folder removed")
    except Exception as e:
        _zip_drop_tmp(job)
        job["error"] = str(e) or e.__class__.__name__
        job["state"] = "failed"
        job["t"] = time.time()
        _zip_evt(
            job, "error", "failed · " + job["error"][:60] + " · temp folder removed"
        )
    finally:
        if job["state"] != "ready":
            _zip_drop_tmp(job)


_ZIP_SCAN = threading.Semaphore(2)


def _zip_worker(did, job):
    try:
        job["state"] = "scanning"
        with _ZIP_SCAN:
            items = _zip_scan([full for _rel, full in job["valid"]], job)
        if job["cancel"]:
            raise _ZipCancel()
    except _ZipCancel:
        job["state"] = "cancelled"
        job["t"] = time.time()
        _zip_evt(job, "cancel", "cancelled")
        return
    except Exception as e:
        job["error"] = str(e) or e.__class__.__name__
        job["state"] = "failed"
        job["t"] = time.time()
        _zip_evt(job, "error", "failed · " + job["error"][:60])
        return
    job["state"] = "queued"
    if not _ZIP_GOV.acquire(job):
        job["state"] = "cancelled"
        job["t"] = time.time()
        _zip_evt(job, "cancel", "cancelled")
        return
    _zip_evt(
        job,
        "ok",
        "started · %d files, %.1f MB" % (job["files"], job["bytes_total"] / 1048576.0),
    )
    try:
        _zip_work(did, job, items)
    finally:
        _ZIP_GOV.release(job)


def _zip_janitor():
    while True:
        time.sleep(2)
        try:
            with _UP_ADMISSION:
                _pending_retry()
        except Exception:
            pass
        try:
            _up_reap()
        except Exception:
            pass
        now = time.time()
        for did, job in list(_ZIP_JOBS.items()):
            try:
                if job["state"] in ("queued", "scanning", "zipping"):
                    if now - job["poll"] > _ZIP_POLL_GRACE:
                        job["cancel"] = True
                else:
                    with _ZIP_READERS:
                        if job.get("readers") or _ZIP_JOBS.get(did) is not job:
                            continue
                        idle = job.get("drop_at")
                        if (job["state"] == "ready" and idle and now >= idle) or (
                            job["state"] in ("failed", "cancelled")
                            and now - job["t"] > 600
                        ):
                            _ZIP_JOBS.pop(did, None)
                        else:
                            continue
                    _zip_drop_tmp(job)
            except Exception:
                pass


def _zip_cleanup_leftovers():
    try:
        d = TMP_DIR
        for n in os.listdir(d):
            if n.startswith("leozip-"):
                try:
                    os.remove(os.path.join(d, n))
                except OSError:
                    pass
    except OSError:
        pass


class _ImageWorkers:
    def __init__(self, slots):
        self.available = slots
        self.waiting_views = 0
        self.condition = threading.Condition()

    def acquire(self, blocking=True, *, foreground=False):
        with self.condition:
            if foreground:
                self.waiting_views += 1
            try:
                while not self.available or (self.waiting_views and not foreground):
                    if not blocking:
                        return False
                    self.condition.wait()
                self.available -= 1
                return True
            finally:
                if foreground:
                    self.waiting_views -= 1

    def release(self):
        with self.condition:
            self.available += 1
            self.condition.notify_all()

    def __enter__(self):
        self.acquire()

    def __exit__(self, *exc):
        self.release()


_HEAVY = _ImageWorkers(3)


def _source_key(full, st):
    return repr((full, _file_identity(st)))


def grid_thumb(full, size=300, *, conn=None):
    from PIL import Image

    st = os.stat(full)
    key = f"{_source_key(full, st)}|{size}"
    source = _cache_owner(full, st)
    sources = (source,) if source else ()
    data = cache_read("thumb", key, sources)
    if data:
        return data
    with _HEAVY:
        if conn is not None and _peer_gone(conn):
            return None
        data = cache_read("thumb", key, sources)
        if data:
            return data
        img = Image.open(full)
        try:
            img.draft("RGB", (size * 2, size * 2))
        except Exception:
            pass
        img = img.convert("RGB")
        img.thumbnail((size, size), Image.LANCZOS, reducing_gap=None)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=80, optimize=True, subsampling=0)
        data = buf.getvalue()
    cache_write("thumb", key, data, sources)
    return data


_VID_THUMB_EXTS = {
    "mp4",
    "mkv",
    "webm",
    "mov",
    "avi",
    "m4v",
    "3gp",
    "wmv",
    "flv",
    "ts",
    "mpg",
    "mpeg",
    "ogv",
    "mts",
    "m2ts",
}
_FFMPEG = None
_FFMPEG_VER = ""
_VHEAVY = threading.BoundedSemaphore(3)
_V_FAIL = {}
RUNTIME_DIR = os.path.join(BASE_DIR, "runtime")
FFMPEG_DIR = os.path.join(RUNTIME_DIR, "ffmpeg")
FFMPEG_HINT = (
    "ffmpeg is not installed, so videos show a play icon and no details (resolution, bitrate...). "
    "Run Start-Leo.bat again and choose to download ffmpeg whenever you want video thumbnails."
)


def _runtime_ffmpeg():
    exe = os.path.join(FFMPEG_DIR, "ffmpeg.exe")
    if os.path.isfile(exe) and os.path.isfile(os.path.join(FFMPEG_DIR, "source.txt")):
        return exe
    return ""


_FF_INPUT = [
    "-protocol_whitelist",
    "file,pipe",
    "-format_whitelist",
    "mov,matroska,webm,avi,asf,flv,mpeg,mpegts,mpegvideo,h264,hevc,ogg,mp3,aac,flac,wav,aiff,ape,wv,ac3,eac3,dts,amr,dsf,iff,tta,caf,webvtt,srt,ass,ssa,subviewer,microdvd",
]


def _ffmpeg_exe():
    global _FFMPEG
    if _FFMPEG is None:
        _FFMPEG = _runtime_ffmpeg()
    return _FFMPEG


_FFPROBE = None


def _ffprobe_exe():
    global _FFPROBE
    if _FFPROBE is None:
        exe = os.path.join(FFMPEG_DIR, "ffprobe.exe")
        _FFPROBE = exe if (_ffmpeg_exe() and os.path.isfile(exe)) else ""
    return _FFPROBE


_PROBE_ENTRIES = (
    "format=format_name,duration,bit_rate,start_time,probe_score:format_tags"
    ":stream=index,codec_type,codec_name,profile,sample_rate,channels,channel_layout,sample_fmt,"
    "bits_per_raw_sample,bits_per_sample,bit_rate,width,height,avg_frame_rate,pix_fmt,"
    "color_transfer,color_primaries"
    ":stream_disposition=default,forced,attached_pic:stream_tags=language,title,comment"
)


def _probe_run(full, timeout=20):
    exe = _ffprobe_exe()
    if not exe:
        return None, ""
    try:
        r = subprocess.run(
            [
                exe,
                "-v",
                "error",
                "-hide_banner",
                *_FF_INPUT,
                "-print_format",
                "json",
                "-show_entries",
                _PROBE_ENTRIES,
                "-i",
                full,
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            **_hide_kw(),
        )
    except Exception:
        return None, ""
    err = r.stderr.decode("utf-8", "replace")
    if r.returncode != 0 or not r.stdout:
        return None, err
    try:
        data = json.loads(r.stdout.decode("utf-8", "replace"))
    except ValueError:
        return None, err
    return (
        data
        if isinstance(data, dict) and isinstance(data.get("streams"), list)
        else None
    ), err


def _probe_json(full, timeout=20):
    return _probe_run(full, timeout)[0]


def video_info(full):
    info = media_info(full, timeout=10)
    if not info.get("video"):
        return {}
    v = info["video"][0]
    out = {
        "duration": info["duration"],
        "bitrate_total": info["bitrate_total"],
        "width": v["width"],
        "height": v["height"],
        "codec": v["codec"],
    }
    if v["bitrate"]:
        out["bitrate_video"] = v["bitrate"]
    if v["fps"]:
        out["fps"] = v["fps"]
    return out if (out["width"] or out["bitrate_total"]) else {}


def video_chapters(full):
    exe = _ffprobe_exe()
    if not exe:
        return []
    try:
        r = subprocess.run(
            [
                exe,
                "-v",
                "error",
                *_FF_INPUT,
                "-print_format",
                "json",
                "-show_chapters",
                "-i",
                full,
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20,
            **_hide_kw(),
        )
        rows = json.loads(r.stdout.decode("utf-8", "replace")).get("chapters", [])
        return [
            {
                "t": max(0.0, float(c["start_time"])),
                "title": str((c.get("tags") or {}).get("title") or f"Chapter {i}")[
                    :200
                ],
            }
            for i, c in enumerate(rows[:300], 1)
        ]
    except Exception:
        return []


def video_thumb(full, size=320, at=None):
    exe = _ffmpeg_exe()
    if not exe:
        raise FileNotFoundError("ffmpeg not found")
    st = os.stat(full)
    key = f"{_source_key(full, st)}|v{size}" + ("" if at is None else f"|{at:.1f}|f3")
    kind = "vthumb" if at is None else "vframe"
    source = _cache_owner(full, st)
    sources = (source,) if source else ()
    data = cache_read(kind, key, sources)
    if data:
        return data
    if _V_FAIL.get(key, 0) > time.time():
        raise RuntimeError("no frame")
    with _VHEAVY:
        data = cache_read(kind, key, sources)
        if data:
            return data
        kw = {"creationflags": 0x08000000} if sys.platform == "win32" else {}
        for ss in (
            ("1", "0")
            if at is None
            else (f"{at + 3:.2f}", f"{at + 15:.2f}", f"{at + 40:.2f}", f"{at:.2f}")
        ):
            cmd = [
                exe,
                "-v",
                "error",
                "-nostdin",
                *(() if at is None else ("-skip_frame", "nokey")),
                "-ss",
                ss,
                *_FF_INPUT,
                "-i",
                full,
                "-frames:v",
                "1",
                "-an",
                "-sn",
                "-vf",
                f"scale='min({size},iw)':-2",
                "-q:v",
                "5",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "-",
            ]
            try:
                r = subprocess.run(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=20,
                    **kw,
                )
            except Exception:
                continue
            if (
                r.returncode == 0
                and r.stdout[:2] == b"\xff\xd8"
                and len(r.stdout) > 200
            ):
                if not data or len(r.stdout) > len(data):
                    data = r.stdout
                if at is None or len(data) > 3000:
                    break
        if not data:
            _V_FAIL[key] = time.time() + 120
            raise RuntimeError("no frame")
    cache_write(kind, key, data, sources)
    return data


_MI_CACHE = {}
_MI_LOCK = threading.Lock()
_MI_PENDING = {}
_AUD_LOSSLESS = {
    "flac",
    "alac",
    "ape",
    "wavpack",
    "tta",
    "tak",
    "shorten",
    "mlp",
    "truehd",
    "wmalossless",
    "ofr",
    "mpeg4als",
    "dst",
}
_AUD_NATIVE = {"aac", "mp3", "opus", "vorbis", "flac", "alac"}
_SUB_TEXT = {
    "subrip",
    "srt",
    "ass",
    "ssa",
    "mov_text",
    "webvtt",
    "text",
    "microdvd",
    "subviewer",
    "subviewer1",
    "sami",
    "realtext",
    "jacosub",
    "stl",
    "pjs",
    "vplayer",
    "mpl2",
    "ttml",
}
_CODEC_NAMES = {
    "mp3": "MP3",
    "mp2": "MP2",
    "aac": "AAC",
    "flac": "FLAC",
    "alac": "ALAC (Apple Lossless)",
    "opus": "Opus",
    "vorbis": "Vorbis",
    "ac3": "Dolby Digital (AC-3)",
    "eac3": "Dolby Digital Plus (E-AC-3)",
    "dts": "DTS",
    "truehd": "Dolby TrueHD",
    "wmav1": "WMA",
    "wmav2": "WMA",
    "wmapro": "WMA Pro",
    "wmalossless": "WMA Lossless",
    "ape": "Monkey's Audio (APE)",
    "wavpack": "WavPack",
    "tta": "TTA",
    "amr_nb": "AMR-NB",
    "amr_wb": "AMR-WB",
    "speex": "Speex",
    "mlp": "MLP",
}
_CONTAINER_NAMES = {
    "mp3": "MP3",
    "flac": "FLAC",
    "wav": "WAV",
    "ogg": "Ogg",
    "aac": "AAC (ADTS)",
    "aiff": "AIFF",
    "ape": "Monkey's Audio",
    "asf": "ASF / WMA",
    "matroska,webm": "Matroska / WebM",
    "mov,mp4,m4a,3gp,3g2,mj2": "MPEG-4",
    "avi": "AVI",
    "mpegts": "MPEG-TS",
    "flv": "FLV",
    "dsf": "DSF (DSD)",
    "wv": "WavPack",
    "tta": "TTA",
    "amr": "AMR",
    "caf": "Core Audio (CAF)",
    "w64": "Wave64",
    "ac3": "AC-3",
    "eac3": "E-AC-3",
    "dts": "DTS",
}
_LAYOUT_FIX = {
    "mono": (1, "Mono (1.0)"),
    "stereo": (2, "Stereo (2.0)"),
    "quad": (4, "Quad (4.0)"),
    "hexagonal": (6, "Hexagonal (6.0)"),
    "octagonal": (8, "Octagonal (8.0)"),
    "downmix": (2, "Stereo (downmix)"),
}


def _ff_layout(tok):
    t = tok.strip().lower()
    m = _re.match(r"^(\d+) channels?", t)
    if m:
        n = int(m.group(1))
        return n, (
            "Mono (1.0)" if n == 1 else "Stereo (2.0)" if n == 2 else f"{n} channels"
        )
    if t in _LAYOUT_FIX:
        return _LAYOUT_FIX[t]
    m = _re.match(r"^(\d+)\.(\d+)", t)
    if m:
        n = int(m.group(1)) + int(m.group(2))
        return n, f"{m.group(1)}.{m.group(2)}" + (" surround" if n >= 4 else "")
    return None, tok.strip()


def _aud_compression(codec, profile):
    c = (codec or "").lower()
    if c.startswith("pcm_") or c.startswith("dsd_"):
        return "Uncompressed"
    if c in _AUD_LOSSLESS or (
        c == "dts" and "ma" in (profile or "").lower().split()[-1:]
    ):
        return "Lossless"
    return "Lossy"


def _num(v, default=0.0):
    try:
        f = float(v)
        return f if f == f and f not in (float("inf"), float("-inf")) else default
    except (TypeError, ValueError):
        return default


_FP_FLOAT_FMT = {"flt", "fltp", "dbl", "dblp"}
_FP_FMT_BITS = {
    "u8": 8,
    "u8p": 8,
    "s16": 16,
    "s16p": 16,
    "s32": 32,
    "s32p": 32,
    "s64": 64,
    "s64p": 64,
    "flt": 32,
    "fltp": 32,
    "dbl": 64,
    "dblp": 64,
}


def _info_from_probe(data):
    fmt = data.get("format") or {}
    info = {
        "container": str(fmt.get("format_name") or ""),
        "duration": _num(fmt.get("duration")),
        "bitrate_total": int(_num(fmt.get("bit_rate"))),
        "start": _num(fmt.get("start_time")),
        "audio": [],
        "video": [],
        "subs": [],
    }
    tags = {str(k).lower(): str(v)[:200] for k, v in (fmt.get("tags") or {}).items()}
    if tags:
        info["tags"] = tags
    for stm in data.get("streams", []):
        if not isinstance(stm, dict):
            continue
        kind, idx = stm.get("codec_type"), int(_num(stm.get("index")))
        stags = {str(k).lower(): str(v) for k, v in (stm.get("tags") or {}).items()}
        disp = stm.get("disposition") or {}
        lang = stags.get("language", "").strip()
        lang = "" if lang in ("und", "") else lang
        title = stags.get("title", "").strip()[:80]
        codec = str(stm.get("codec_name") or "").lower()
        if kind == "audio":
            bits = int(_num(stm.get("bits_per_raw_sample"))) or int(
                _num(stm.get("bits_per_sample"))
            )
            sfmt = str(stm.get("sample_fmt") or "")
            if not bits and sfmt:
                bits = _FP_FMT_BITS.get(sfmt, 0)
            chans = int(_num(stm.get("channels"))) or None
            layout = str(stm.get("channel_layout") or "")
            if layout:
                n, label = _ff_layout(layout)
                chans = chans or n
                layout = label
            elif chans:
                layout = _ff_layout(f"{chans} channels")[1]
            a = {
                "codec": codec,
                "profile": str(stm.get("profile") or ""),
                "rate": int(_num(stm.get("sample_rate"))),
                "channels": chans,
                "layout": layout,
                "bits": bits or None,
                "float": sfmt in _FP_FLOAT_FMT,
                "bitrate": int(_num(stm.get("bit_rate"))),
                "default": bool(disp.get("default")),
                "forced": bool(disp.get("forced")),
                "n": len(info["audio"]),
                "idx": idx,
                "lang": lang,
                "title": title,
            }
            if codec.startswith("dsd_"):
                a["bits"], a["float"] = 1, False
            info["audio"].append(a)
        elif kind == "video":
            if disp.get("attached_pic"):
                info.setdefault("pictures", []).append(
                    {
                        "idx": idx,
                        "title": title,
                        "lang": "",
                        "comment": stags.get("comment", "").strip()[:80],
                    }
                )
            else:
                info["moving_video"] = True
                num, _, den = str(stm.get("avg_frame_rate") or "0/1").partition("/")
                fps = _num(num) / _num(den, 1.0) if _num(den, 1.0) else 0.0
                info["video"].append(
                    {
                        "idx": idx,
                        "codec": codec,
                        "profile": str(stm.get("profile") or ""),
                        "width": int(_num(stm.get("width"))),
                        "height": int(_num(stm.get("height"))),
                        "fps": round(fps, 3),
                        "bitrate": int(_num(stm.get("bit_rate"))),
                        "pix_fmt": str(stm.get("pix_fmt") or ""),
                        "transfer": str(stm.get("color_transfer") or ""),
                        "primaries": str(stm.get("color_primaries") or ""),
                        "bits": int(_num(stm.get("bits_per_raw_sample"))) or None,
                    }
                )
        elif kind == "subtitle":
            info["subs"].append(
                {
                    "n": len(info["subs"]),
                    "idx": idx,
                    "lang": lang,
                    "title": title,
                    "codec": codec,
                    "text": codec in _SUB_TEXT,
                    "default": bool(disp.get("default")),
                    "forced": bool(disp.get("forced")),
                }
            )
    return info


def media_info(full, timeout=20):
    if not _ffprobe_exe():
        return {}
    try:
        st = os.stat(full)
    except OSError:
        return {}
    key = (full, _file_identity(st))
    flight = key, timeout
    with _MI_LOCK:
        if key in _MI_CACHE:
            return _MI_CACHE[key]
        pending = _MI_PENDING.get(flight)
        if pending is None:
            _MI_PENDING[flight] = probe = Future()
    if pending is not None:
        return pending.result()
    try:
        data = _probe_json(full, timeout)
        info = _info_from_probe(data) if data is not None else {}
        if info and (info["audio"] or info["subs"] or info["container"]):
            with _MI_LOCK:
                if len(_MI_CACHE) > 600:
                    _MI_CACHE.clear()
                _MI_CACHE[key] = info
        else:
            info = {}
        probe.set_result(info)
        return info
    except BaseException as exc:
        probe.set_exception(exc)
        raise
    finally:
        with _MI_LOCK:
            del _MI_PENDING[flight]


def _riff_has_bext(path):
    import struct as _st

    try:
        with open(path, "rb") as f:
            head = f.read(12)
            if head[:4] not in (b"RIFF", b"RF64") or head[8:12] != b"WAVE":
                return False
            for _ in range(64):
                h = f.read(8)
                if len(h) < 8:
                    return False
                cid, ln = h[:4], _st.unpack("<I", h[4:])[0]
                if cid == b"bext":
                    return True
                if cid == b"data":
                    return False
                f.seek(ln + (ln & 1), os.SEEK_CUR)
    except OSError:
        return False
    return False


def audio_info(full):
    mi = media_info(full)
    if not mi or not mi["audio"]:
        return {}
    a = mi["audio"][0]
    codec, prof = a["codec"], a["profile"]
    comp = _aud_compression(codec, prof)
    if codec.startswith("pcm_"):
        name = "PCM " + codec[4:]
    elif codec.startswith("dsd_"):
        name = "DSD"
    else:
        name = _CODEC_NAMES.get(codec, codec.upper())
    bits = a["bits"] if comp != "Lossy" else None
    cont = _CONTAINER_NAMES.get(mi["container"], mi["container"])
    if mi["container"].startswith("mov,mp4") and full.lower().endswith(
        (".m4a", ".m4b")
    ):
        cont = "MPEG-4 Audio (M4A)"
    elif mi["container"] == "wav" and (
        full.lower().endswith(".bwf") or _riff_has_bext(full)
    ):
        cont = "Broadcast Wave (BWF)"
    elif mi["container"] == "aiff" and full.lower().endswith(".aifc"):
        cont = "AIFF-C"
    return {
        "container": cont,
        "codec": codec,
        "codec_name": name,
        "profile": prof,
        "compression": comp,
        "rate": a["rate"],
        "bits": bits,
        "float": bool(a["float"] and bits),
        "channels": a["channels"],
        "layout": a["layout"],
        "bitrate": a["bitrate"] or mi["bitrate_total"],
        "duration": mi["duration"],
    }


_AP_PCM_INT = _re.compile(r"^pcm_[us](8|16|24|32)(le|be)?(_planar)?$")
_AP_LOSSY_MUSIC = frozenset({"mp3", "aac", "opus", "vorbis", "wmav1", "wmav2", "ac3"})
_AP_LOSSY_MOVIE = _AP_LOSSY_MUSIC | {"mp2", "ac3", "eac3", "dts"}
_AP_AAC_PROFILES = frozenset({"", "LC", "HE-AAC", "HE-AACV2"})
_AP_DTS_CORE = frozenset({"", "DTS", "DTS-ES", "DTS 96/24"})
_AP_FLAC_MAX = (24, 192000, 8)
_AP_NEVER = {
    ".ape": "Monkey's Audio (APE)",
    ".wv": "WavPack",
    ".tta": "TTA",
    ".dsf": "DSD",
    ".dff": "DSD",
}


def _audio_label(track):
    codec, prof = track.get("codec", ""), (track.get("profile") or "").strip()
    if codec.startswith("pcm_"):
        m = _re.match(r"pcm_([usf])(\d+)", codec)
        return (
            ("PCM " + m.group(2) + "-bit" + (" float" if m.group(1) == "f" else ""))
            if m
            else "PCM"
        )
    if codec.startswith("dsd_"):
        return "DSD"
    if codec == "aac" and prof and prof.upper() != "LC":
        return "AAC " + prof
    if codec == "dts" and prof:
        return prof
    return _CODEC_NAMES.get(codec, codec.upper() or "Unknown")


_AP_NATIVE_PCM = (24, 48000)


def _pcm_bits(codec):
    m = _re.match(r"pcm_[us](\d+)", codec or "")
    return int(m.group(1)) if m else 0


_AP_MOVIE_MAX_CH = 8


def _ap_is_lossless(codec, prof):
    codec = codec or ""
    return (
        codec in _AUD_LOSSLESS
        or codec in ("flac", "alac")
        or codec.startswith(("pcm_", "dsd_"))
        or (codec == "dts" and prof == "DTS-HD MA")
    )


def audio_policy(track, music):
    codec, prof = track.get("codec", ""), (track.get("profile") or "").strip().upper()
    rate, bits, chans = (
        track.get("rate") or 0,
        track.get("bits") or 0,
        track.get("channels") or 0,
    )
    res = {
        "ok": False,
        "family": "",
        "transcode": "",
        "native_only": False,
        "label": _audio_label(track),
        "why": "",
        "uncompressed": False,
        "native_ok": True,
        "bits": bits,
        "short": "Format not supported",
        "downmix": False,
    }
    res["why"] = res["label"] + " audio isn't supported by Leo."
    pcm = bool(_AP_PCM_INT.match(codec))
    if not music and _ap_is_lossless(codec, prof):
        res["family"] = "lossless"
        res["why"] = (
            res["label"]
            + " is lossless audio, and Leo plays lossless audio in videos only when the browser supports it natively."
        )
        res.update(ok=True, native_only=True)
        return res
    if codec in ("flac", "alac") or pcm:
        res["family"] = "lossless"
        eff = bits or _pcm_bits(codec)
        res["bits"] = eff
        if pcm:
            res["uncompressed"] = True
            res["native_ok"] = rate <= _AP_NATIVE_PCM[1] and eff <= _AP_NATIVE_PCM[0]
        if eff > _AP_FLAC_MAX[0] or rate > _AP_FLAC_MAX[1] or chans > _AP_FLAC_MAX[2]:
            res["why"] = (
                res["label"]
                + " audio above 24-bit / 192 kHz / 7.1 channels isn't supported by Leo."
            )
            res["short"] = "Above 24-bit / 192 kHz / 7.1"
        else:
            res.update(ok=True, transcode="flac")
            if chans > 6:
                res.update(native_ok=False, downmix=True)
        return res
    if codec in (_AP_LOSSY_MUSIC if music else _AP_LOSSY_MOVIE):
        if (codec == "aac" and prof not in _AP_AAC_PROFILES) or (
            codec == "dts" and prof not in _AP_DTS_CORE
        ):
            res["short"] = "Profile not supported"
            return res
        res["family"] = "lossy"
        if not music and chans > _AP_MOVIE_MAX_CH:
            res["why"] = (
                res["label"] + " audio above 7.1 channels isn't supported in videos."
            )
            res["short"] = "Above 7.1 channels"
            return res
        res.update(ok=True, transcode="opus")
        if chans > 6:
            res.update(native_ok=False, downmix=True)
    return res


_AC_CACHE = {}
_AC_SLOT = threading.BoundedSemaphore(4)


def audio_support(full):
    ext = os.path.splitext(full)[1].lower()
    if ext in _AP_NEVER:
        return {
            "ok": False,
            "fmt": _AP_NEVER[ext],
            "why": _AP_NEVER[ext] + " audio isn't supported by Leo.",
        }
    if not _ffprobe_exe():
        return {"ok": True, "fmt": "", "why": ""}
    try:
        key = (full, _file_identity(os.stat(full)))
    except OSError:
        return {"ok": True, "fmt": "", "why": ""}
    hit = _AC_CACHE.get(key)
    if hit is not None:
        return hit
    with _AC_SLOT:
        info = media_info(full)
    if not info:
        return {
            "ok": False,
            "fmt": "Unreadable",
            "why": "Leo can't read this audio file.",
        }
    if not info["audio"]:
        res = {
            "ok": False,
            "fmt": "No audio",
            "why": "This file has no audio Leo can play.",
        }
    else:
        pol = audio_policy(info["audio"][0], True)
        res = {
            "ok": pol["ok"],
            "fmt": pol["label"],
            "why": "" if pol["ok"] else pol["why"],
        }
    if len(_AC_CACHE) > 8000:
        _AC_CACHE.clear()
    _AC_CACHE[key] = res
    return res


_VD_CACHE = {}
_VD_BROKEN = (
    "moov atom not found",
    "invalid data found when processing input",
    "could not find codec parameters",
    "partial file",
    "truncated",
    "end of file",
    "error while decoding",
    "no such file",
)


def video_diag(full):
    if not _ffprobe_exe():
        return {}
    try:
        st = os.stat(full)
    except OSError:
        return {}
    key = (full, _file_identity(st))
    hit = _VD_CACHE.get(key)
    if hit is not None:
        return hit
    data, err = _probe_run(full, 25)
    out = {
        "size": st.st_size,
        "container": "",
        "duration": 0,
        "bitrate": 0,
        "vcodec": "",
        "profile": "",
        "pix_fmt": "",
        "bits": 8,
        "width": 0,
        "height": 0,
        "fps": 0,
        "hdr": False,
        "acodecs": [],
        "broken": "",
    }
    if data is None:
        low = err.lower()
        if any(
            k in low
            for k in (
                "moov atom not found",
                "invalid data found when processing input",
                "truncated",
                "partial file",
            )
        ):
            out["broken"] = (
                "damaged"
                if "moov atom" in low or "truncated" in low or "partial file" in low
                else "unreadable"
            )
        elif any(k in low for k in _VD_BROKEN):
            out["broken"] = "unreadable"
        else:
            return {}
    else:
        if any(
            k in err.lower()
            for k in (
                "moov atom not found",
                "invalid data found when processing input",
                "truncated",
                "partial file",
            )
        ):
            out["broken"] = "damaged"
        info = _info_from_probe(data)
        out["container"] = info["container"].split(",")[0]
        out["duration"] = info["duration"]
        out["bitrate"] = info["bitrate_total"]
        for a_ in info["audio"]:
            if a_["codec"] and a_["codec"] not in out["acodecs"]:
                out["acodecs"].append(a_["codec"])
        if info["video"]:
            v = info["video"][0]
            out.update(
                vcodec=v["codec"],
                profile=v["profile"],
                pix_fmt=v["pix_fmt"],
                width=v["width"],
                height=v["height"],
                fps=v["fps"],
            )
            m = (
                _re.search(
                    r"(?:p|gray|rgb|gbrp)(9|10|12|14|16)(?:le|be)?\b", v["pix_fmt"]
                )
                if v["pix_fmt"]
                else None
            )
            if m:
                out["bits"] = int(m.group(1))
            elif v["bits"]:
                out["bits"] = v["bits"]
            elif _re.search(r"\b(10|12)\b", v["profile"]):
                out["bits"] = 10
            out["hdr"] = v["transfer"] in ("smpte2084", "arib-std-b67") or (
                v["primaries"] == "bt2020" and out["bits"] >= 10
            )
        elif not info["audio"]:
            out["broken"] = "unreadable"
    if out["broken"]:
        low = (err or "").lower()
        if "moov atom" in low:
            why = "The file is incomplete: its index (moov atom) is missing. This usually means the download or recording was cut off."
        elif "truncated" in low or "partial file" in low:
            why = "The file ends too early. It was probably only partly downloaded or copied."
        elif "invalid data found" in low:
            why = "The file's data is corrupted, so it can't be read."
        elif "could not find codec parameters" in low:
            why = "Leo couldn't find the video's codec details. The file header is damaged or incomplete."
        else:
            why = "The file has no readable video or audio. It is empty or damaged."
        out["brokenWhy"] = why
    if len(_VD_CACHE) > 100:
        _VD_CACHE.clear()
    _VD_CACHE[key] = out
    return out


_STREAM_TOK = {}
_STREAM_LOCK = threading.Lock()
_STREAM_TTL = 12 * 3600


def _lan_ip():
    import socket

    sk = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sk.connect(("8.8.8.8", 80))
        ip = sk.getsockname()[0]
        return None if ip.startswith("127.") else ip
    except OSError:
        return None
    finally:
        sk.close()


def _lan_host(host):
    h = (host or "").strip()
    m = re.match(r"^(\[[^\]]+\]|[^:]+)(?::(\d+))?$", h)
    if m and m.group(1).lower() in ("localhost", "127.0.0.1", "[::1]", "0.0.0.0"):
        ip = _lan_ip()
        if ip:
            return ip + (":" + m.group(2) if m.group(2) else "")
    return h


def make_stream_token(full):
    now = time.time()
    with _STREAM_LOCK:
        for k in [k for k, v in _STREAM_TOK.items() if v[1] <= now]:
            del _STREAM_TOK[k]
        for k, v in _STREAM_TOK.items():
            if v[0] == full:
                v[1] = now + _STREAM_TTL
                return k
        while len(_STREAM_TOK) >= 64:
            del _STREAM_TOK[min(_STREAM_TOK, key=lambda k: _STREAM_TOK[k][1])]
        tok = secrets.token_hex(16)
        _STREAM_TOK[tok] = [full, now + _STREAM_TTL]
        return tok


_SUB_EXTS = (
    ".srt",
    ".vtt",
    ".ass",
    ".ssa",
    ".sub",
    ".smi",
    ".sami",
    ".rt",
    ".jss",
    ".jsb",
    ".stl",
    ".pjs",
    ".mpl2",
    ".mpl",
    ".vpl",
    ".ttml",
    ".dfxp",
    ".sbv",
    ".txt",
)
_SUB_FORMATS = "srt,webvtt,ass,microdvd,subviewer,subviewer1,sami,realtext,jacosub,stl,pjs,vplayer,mpl2,ttml"
_SUB_WINDOW = 32
_SUB_LIMIT = 512 * 1024
_VS_JOBS = OrderedDict()
_VS_LOCK = threading.Condition()
_VS_RECENT = OrderedDict()
_VS_PENDING = OrderedDict()
_VS_WRITE_TTL = 15
_VS_CACHE_READERS = threading.BoundedSemaphore(2)
_SUB_CAP_LOCK = threading.Lock()
_SUB_CAP = None


def _hide_kw():
    return {"creationflags": 0x08000000} if sys.platform == "win32" else {}


def _track_caps(exe):
    global _SUB_CAP
    with _SUB_CAP_LOCK:
        if _SUB_CAP is not None:
            return _SUB_CAP
        caps = {kind: set() for kind in ("decoders", "encoders", "muxers", "demuxers")}
        caps["lossy_audio"], caps["lossless_audio"] = set(), set()
        for option in ("codecs", "formats"):
            p = subprocess.run(
                [exe, "-hide_banner", "-" + option],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=8,
                **_hide_kw(),
            )
            if p.returncode:
                raise ValueError("FFmpeg could not report its media capabilities.")
            for row in p.stdout.decode("ascii", "replace").splitlines():
                if option == "formats":
                    match = re.match(r"^\s*([DE]{1,2})\s+([\w,-]+)\s", row)
                    if match:
                        for flag, kind in (("D", "demuxers"), ("E", "muxers")):
                            if flag in match[1]:
                                caps[kind].update(match[2].split(","))
                else:
                    audio = re.match(r"^\s*[D.][E.]A[I.]([L.])([S.])\s+(\w+)\s", row)
                    if audio:
                        if audio[1] == "L":
                            caps["lossy_audio"].add(audio[3])
                        if audio[2] == "S":
                            caps["lossless_audio"].add(audio[3])
                    match = re.match(r"^\s*([D.])([E.])[A-Z.]{4}\s+(\w+)\s", row)
                    if match:
                        for index, kind in ((1, "decoders"), (2, "encoders")):
                            if match[index] != ".":
                                caps[kind].add(match[3])
                                aliases = re.search(r"\(" + kind + r": ([^)]*)\)", row)
                                if aliases:
                                    caps[kind].update(aliases[1].split())
        _SUB_CAP = caps
        return caps


def _track_failure(log):
    msg = log.lower()
    if "invalid data" in msg or "invalid utf" in msg or "invalid packet" in msg:
        return "The track contains invalid or corrupted data."
    if any(
        s in msg
        for s in (
            "decoder not found",
            "unknown encoder",
            "not on whitelist",
            "not implemented",
            "decoder (codec",
            "encoder not found",
            "not supported",
            "unknown input format",
        )
    ):
        return "This FFmpeg build lacks the required format or codec."
    if "matches no streams" in msg:
        return "The selected track is unavailable."
    if "memory" in msg or "resource temporarily unavailable" in msg:
        return "The server has insufficient resources."
    if "permission denied" in msg or "no such file" in msg:
        return "The source file is missing or inaccessible."
    return "FFmpeg could not process this track."


def _timed_text(path):
    with open(path, "rb") as src:
        sample = src.read(2048)
    enc = "utf-16" if sample.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    return any(
        _SUB_TIMES.match(line.strip())
        for line in sample.decode(enc, "replace").splitlines()[:12]
    )


def ext_subs(full):
    d, name = os.path.split(full)
    base = os.path.splitext(name)[0].lower()
    out = []
    try:
        names = sorted(os.listdir(d), key=str.lower)
    except OSError:
        return out
    for fn in names:
        stem, ext = os.path.splitext(fn.lower())
        if ext not in _SUB_EXTS:
            continue
        if stem == base:
            tag = ""
        elif stem.startswith(base) and stem[len(base)] in "._ -([":
            tag = fn[len(base) : -len(ext)].strip(" ._-()[]")
        else:
            continue
        fp = os.path.join(d, fn)
        try:
            st = os.stat(fp)
            if not stat.S_ISREG(st.st_mode) or not _shareable(fp):
                continue
            if ext == ".txt" and not _timed_text(fp):
                continue
            if ext == ".sub":
                with open(fp, "rb") as src:
                    if src.read(4) == b"\x00\x00\x01\xba":
                        continue
            out.append(
                {
                    "file": fn,
                    "label": tag,
                    "fmt": ext[1:],
                    "version": _cache_owner(fp, st)[1],
                }
            )
        except OSError:
            continue
        if len(out) >= 24:
            break
    return out


_SUB_STAMP = r"(?:(\d{1,9}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})"
_SUB_TIMES = re.compile(r"^" + _SUB_STAMP + r"\s+-->\s+" + _SUB_STAMP + r"(?:\s|$)")


def _sub_blocks(src, cancelled, offsets=False):
    block = []
    size = 0
    position = 0
    while True:
        if cancelled():
            raise InterruptedError()
        if offsets and not block:
            position = src.tell()
        line = src.readline(65537)
        size += len(line)
        if size > 65536:
            raise ValueError("A subtitle cue exceeds the playback size limit.")
        if line.strip():
            block.append(line.rstrip("\r\n"))
            continue
        if block and not re.match(r"^(?:NOTE|STYLE|REGION)(?:\s|$)", block[0]):
            for i, row in enumerate(block[:2]):
                m = _SUB_TIMES.match(row.strip("\ufeff "))
                if m:
                    nums = m.groups()

                    def millis(j):
                        h, minute, sec, frac = nums[j : j + 4]
                        return (
                            (int(h or 0) * 60 + int(minute)) * 60 + int(sec)
                        ) * 1000 + int(frac.ljust(3, "0"))

                    a, b = millis(0), millis(4)
                    if b > a and i + 1 < len(block):
                        cue = [a, b, "\n".join(block[i + 1 :])]
                        yield (cue, position) if offsets else cue
                    break
        block.clear()
        size = 0
        if not line:
            break


def _sub_wire(obj):
    return (
        json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        + b"\n"
    )


_SUB_ANCHORS = OrderedDict()
_SUB_SMALL = OrderedDict()


def _sub_small(window, job, emit):
    key = window.legacy
    with _VS_LOCK:
        cues = _SUB_SMALL.get(key)
    start = window.start * 1000
    end = start + _SUB_WINDOW * 1000

    def deliver(cue):
        if cue[0] < end and cue[1] > start:
            emit(cue)

    if cues is not None:
        for cue in cues:
            if cue[0] >= end:
                break
            deliver(cue)
        return
    with open(window.full, "rb") as raw:
        data = raw.read(262145)
    if len(data) > 262144:
        raise ValueError("The subtitle file changed during playback.")
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    try:
        text = data.decode(encoding)
    except UnicodeDecodeError:
        if encoding == "utf-16":
            raise ValueError(
                "The subtitle file contains invalid UTF-16 text."
            ) from None
        text = data.decode("cp1252", "replace")
    cues = []
    with io.StringIO(text, newline=None) as src:
        for cue in _sub_blocks(src, lambda: job["cancel"]):
            deliver(cue)
            cues.append(cue)
    if not cues:
        raise ValueError("The file contains no readable timed subtitles.")
    window.check()
    cues.sort(key=lambda cue: cue[0])
    with _VS_LOCK:
        _SUB_SMALL[key] = cues
        if len(_SUB_SMALL) > 4:
            _SUB_SMALL.popitem(last=False)


def _sub_native(window, job, emit):
    start = window.start * 1000
    end = start + _SUB_WINDOW * 1000
    key = window.legacy
    with _VS_LOCK:
        anchors = [
            (time_ms, value)
            for (identity, time_ms), value in _SUB_ANCHORS.items()
            if identity == key and time_ms <= start
        ]
    at, (offset, active) = max(anchors, default=(0, (0, [])))
    active = list(active)
    checkpoints = OrderedDict()
    with open(window.full, "rb") as raw:
        encoding = (
            "utf-16" if raw.peek(2)[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig"
        )
        with io.TextIOWrapper(raw, encoding=encoding, errors="surrogateescape") as src:
            if offset:
                src.seek(offset)
            for cue in active:
                if cue[1] > start:
                    emit(cue)
            found = False
            for cue, position in _sub_blocks(src, lambda: job["cancel"], offsets=True):
                found = True
                if any(0xDC80 <= ord(ch) <= 0xDCFF for ch in cue[2]):
                    cue[2] = (
                        cue[2]
                        .encode("utf-8", "surrogateescape")
                        .decode("cp1252", "replace")
                    )
                boundary = (cue[0] // (_SUB_WINDOW * 1000)) * (_SUB_WINDOW * 1000)
                if boundary > at:
                    active = [row for row in active if row[1] > boundary]
                    if sum(len(row[2]) + 32 for row in active) <= 8192:
                        checkpoints[(key, boundary)] = (position, tuple(active))
                        if len(checkpoints) > 64:
                            checkpoints.popitem(last=False)
                    at = boundary
                if cue[0] >= end:
                    break
                if cue[1] > start:
                    emit(cue)
                if cue[1] > boundary + _SUB_WINDOW * 1000:
                    active.append(cue)
                    if (
                        len(active) > 1024
                        or sum(len(row[2]) for row in active) > _SUB_LIMIT
                    ):
                        raise ValueError(
                            "The file contains too many overlapping subtitles."
                        )
            if not found and not offset and not start:
                raise ValueError("The file contains no readable timed subtitles.")
    window.check()
    with _VS_LOCK:
        _SUB_ANCHORS.update(checkpoints)
        while len(_SUB_ANCHORS) > 128:
            _SUB_ANCHORS.popitem(last=False)


_SUB_INDEX = OrderedDict()


def _ebml_header(src):
    def number(identifier):
        first = src.read(1)
        if not first or not first[0]:
            raise ValueError("Invalid Matroska element")
        n = 8 - first[0].bit_length()
        if identifier and n > 3:
            raise ValueError("Invalid Matroska identifier")
        rest = src.read(n)
        if len(rest) != n:
            raise ValueError("Truncated Matroska element")
        value = int.from_bytes(first + rest, "big")
        return value if identifier else value ^ (1 << (7 * (n + 1)))

    return number(True), number(False)


def _ebml_fields(data):
    src = io.BytesIO(data)
    while src.tell() < len(data):
        tag, size = _ebml_header(src)
        if size > len(data) - src.tell():
            raise ValueError("Truncated Matroska field")
        yield tag, src.read(size)


def _mkv_long_cues(path, identity):
    with _VS_LOCK:
        if identity in _SUB_INDEX:
            return _SUB_INDEX[identity]
    spans = []
    try:
        with open(path, "rb") as src:
            tag, size = _ebml_header(src)
            if tag != 0x1A45DFA3 or size > 65536:
                return ()
            src.seek(size, 1)
            if _ebml_header(src)[0] != 0x18538067:
                return ()
            base = src.tell()
            pointers = {}
            for _ in range(32):
                tag, size = _ebml_header(src)
                pos = src.tell()
                if tag == 0x114D9B74 and size <= 65536:
                    for kind, entry in _ebml_fields(src.read(size)):
                        if kind == 0x4DBB:
                            fields = dict(_ebml_fields(entry))
                            if 0x53AB in fields and 0x53AC in fields:
                                pointers[int.from_bytes(fields[0x53AB], "big")] = (
                                    base + int.from_bytes(fields[0x53AC], "big")
                                )
                    if 0x1C53BB6B in pointers:
                        break
                if tag == 0x1F43B675:
                    break
                src.seek(pos + size)

            def metadata(tag, maximum):
                if tag in pointers:
                    src.seek(pointers[tag])
                    actual, length = _ebml_header(src)
                    if tag == actual and length <= maximum:
                        return src.read(length)
                return b""

            info = dict(_ebml_fields(metadata(0x1549A966, 65536)))
            scale = int.from_bytes(info.get(0x2AD7B1, b"\x0f\x42\x40"), "big") / 1e9
            for tag, point in _ebml_fields(metadata(0x1C53BB6B, 2 * 1024 * 1024)):
                if tag != 0xBB:
                    continue
                fields = list(_ebml_fields(point))
                begin = next(
                    (int.from_bytes(v, "big") * scale for k, v in fields if k == 0xB3),
                    None,
                )
                for k, v in fields:
                    if k == 0xB7 and begin is not None:
                        duration = (
                            int.from_bytes(dict(_ebml_fields(v)).get(0xB2, b""), "big")
                            * scale
                        )
                        if duration > _SUB_WINDOW:
                            spans.append((begin, begin + duration))
                            if len(spans) > 4096:
                                raise ValueError("Oversized Matroska cue index")
    except (OSError, ValueError, OverflowError):
        spans = []
    with _VS_LOCK:
        _SUB_INDEX[identity] = tuple(spans)
        if len(_SUB_INDEX) > 12:
            _SUB_INDEX.popitem(last=False)
        return _SUB_INDEX[identity]


def _sub_intervals(window, info, seek, origin):
    end = window.start + _SUB_WINDOW + 2
    intervals = []
    if seek and info["container"].startswith("matroska"):
        spans = _mkv_long_cues(window.full, window.owner[1])
        for begin, finish in spans:
            if begin < seek + origin and finish > window.start + origin:
                t = max(0, begin - origin)
                intervals.append((max(0, t - 1), t + 2))
    intervals.append((seek, end))
    merged = []
    for a, b in sorted(intervals):
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    if len(merged) > 24:
        raise ValueError("This track has too many overlapping subtitle regions.")
    return merged


class _SubtitleWindow:
    def __init__(self, full, fn, n, start, version, side_version):
        self.video = full
        self.full = full
        self.n = n
        if fn:
            if (
                os.path.basename(fn) != fn
                or os.path.splitext(fn)[1].lower() not in _SUB_EXTS
                or not _safe_parts(fn)
            ):
                raise ValueError("Invalid subtitle file.")
            self.full = os.path.join(os.path.dirname(full), fn)
            if not _shareable(self.full):
                raise ValueError("The subtitle file is inaccessible.")
        self.start = start
        st = os.stat(self.full)
        self.size = st.st_size
        self.owner = _cache_owner(self.full, st)
        self.video_owner = _cache_owner(full) if fn else self.owner
        if (
            not self.video_owner
            or (version and self.video_owner[1] != version)
            or (fn and side_version and self.owner[1] != side_version)
        ):
            raise ValueError("The source file has changed. Reopen the video.")
        self.sources = (self.owner, self.video_owner) if fn else (self.owner,)
        self.side = bool(fn)
        self.legacy = _source_key(self.full, st) + ("|extsub" if fn else f"|sub{n}")
        self.prefix = f"{self.legacy}|window3|{self.video_owner[1]}|"
        self.key = self.prefix + str(start)
        self.native = fn and os.path.splitext(fn)[1].lower() in (".srt", ".vtt", ".txt")

    def check(self):
        for owner in self.sources:
            if not _shareable(owner[2]) or _cache_owner(owner[2]) != owner:
                raise ValueError(
                    "The source file has changed or is inaccessible. Reopen the video."
                )

    def coverage(self):
        duration = media_info(self.video).get("duration", 0)
        if not 0 < duration <= 4096 * _SUB_WINDOW:
            return {"complete": False, "fill": None}
        missing = []
        count = int(-(-duration // _SUB_WINDOW))
        with _MEDIA.lock:
            if not _MEDIA.complete or not _MEDIA.slab:
                return {"complete": False, "fill": None}
            for i in range(count):
                start = i * _SUB_WINDOW
                key = self.prefix + str(start)
                entry = _MEDIA.entries.get(_cpath("sub", key))
                if not entry:
                    missing.append(start)
                    if len(missing) > 2:
                        break
        return {
            "complete": not missing,
            "fill": missing[0] if missing and len(missing) <= 2 else None,
        }

    def extract(self, job, emit):
        def cancelled():
            return job["cancel"]

        def read(src):
            found = False
            for cue in _sub_blocks(src, cancelled):
                found = True
                if (
                    cue[0] < (self.start + _SUB_WINDOW) * 1000
                    and cue[1] > self.start * 1000
                ):
                    emit(cue)
            return found

        try:
            legacy = _vs_cache_read(self.legacy, self.sources[:1], 2 * 1024 * 1024)
            if legacy and (
                read(io.StringIO(legacy.decode("utf-8-sig")))
                or legacy.strip() == b"WEBVTT"
            ):
                return
        except UnicodeError:
            pass
        if self.native:
            if self.size <= 262144:
                _sub_small(self, job, emit)
            else:
                _sub_native(self, job, emit)
            return
        exe = _ffmpeg_exe()
        if not exe:
            raise ValueError("FFmpeg is unavailable on the server.")
        caps = _track_caps(exe)
        if "webvtt" not in caps["encoders"] or "webvtt" not in caps["muxers"]:
            raise ValueError("This FFmpeg build lacks WebVTT output support.")
        inputs = _FF_INPUT
        if self.side:
            required = {
                ".ttml": "ttml",
                ".dfxp": "ttml",
                ".sami": "sami",
                ".smi": "sami",
                ".rt": "realtext",
                ".pjs": "pjs",
                ".stl": "stl",
                ".vpl": "vplayer",
                ".mpl2": "mpl2",
                ".jss": "jacosub",
            }.get(os.path.splitext(self.full)[1].lower())
            if required and (
                required not in caps["demuxers"] or required not in caps["decoders"]
            ):
                raise ValueError(
                    "This FFmpeg build lacks the required subtitle format."
                )
            allowed = sorted(caps["demuxers"].intersection(_SUB_FORMATS.split(",")))
            if not allowed:
                raise ValueError("This FFmpeg build lacks text subtitle input support.")
            inputs = [
                "-protocol_whitelist",
                "file,pipe",
                "-format_whitelist",
                ",".join(allowed),
            ]
        else:
            info = media_info(self.full)
            track = next((s for s in info.get("subs", []) if s["n"] == self.n), None)
            if not track or not track["text"]:
                raise ValueError("The selected text track is unavailable.")
            if track["codec"] not in caps["decoders"]:
                raise ValueError(
                    "This FFmpeg build lacks the required subtitle decoder."
                )
        seek = max(0, self.start - _SUB_WINDOW)
        with _VS_LOCK:
            previous = _vs_recent(self.prefix + str(self.start - _SUB_WINDOW))
        if previous:
            for line in previous.splitlines():
                cue = json.loads(line).get("cue")
                if cue and cue[1] > self.start * 1000:
                    emit(cue)
            seek = self.start
        cmd = [exe, "-v", "error", "-xerror", "-nostdin", "-copyts"]
        if not self.side:
            cmd += ["-probesize", "2000000", "-analyzeduration", "1000000"]
        descriptor = None
        if (
            not self.side
            and "concat" in caps["demuxers"]
            and info["container"].split(",")[0] in ("mov", "matroska")
        ):
            origin = info.get("start", 0)
            name = os.path.abspath(self.full).replace(os.sep, "/").replace("'", "'\\''")
            if "\n" in name or "\r" in name:
                raise ValueError("This subtitle source name is unsupported.")
            intervals = _sub_intervals(self, info, seek, origin)
            lines = ["ffconcat version 1.0"]
            for i, (begin, end) in enumerate(intervals):
                lines.extend(
                    (
                        f"file 'file:{name}'",
                        f"option format_whitelist {inputs[-1]}",
                        f"inpoint {origin + begin:.6f}",
                        f"outpoint {origin + end:.6f}",
                    )
                )
                if i + 1 < len(intervals):
                    lines.append(f"duration {intervals[i + 1][0] - begin:.6f}")
            descriptor = ("\n".join(lines) + "\n").encode()
            cmd += [
                "-itsoffset",
                str(intervals[0][0]),
                "-protocol_whitelist",
                "file,pipe",
                "-format_whitelist",
                "concat," + inputs[-1],
                "-f",
                "concat",
                "-safe",
                "0",
                "-threads",
                "1",
                "-i",
                "pipe:0",
            ]
        else:
            if not self.side:
                cmd.append("-start_at_zero")
            if seek:
                cmd += ["-ss", str(seek), "-noaccurate_seek"]
            if self.side:
                with open(self.full, "rb") as src:
                    sample = src.read(16384)
                demux = required
                if not demux and re.match(rb"\s*\{\d+\}\{\d+\}", sample):
                    demux = "microdvd"
                if demux:
                    cmd += ["-f", demux]
                if not sample.startswith((b"\xff\xfe", b"\xfe\xff")):
                    try:
                        sample.decode("utf-8")
                    except UnicodeDecodeError as exc:
                        if exc.reason != "unexpected end of data":
                            cmd += ["-sub_charenc", "CP1252"]
            cmd += [*inputs, "-threads", "1", "-i", self.full]
        cmd += [
            "-map",
            f"0:s:{0 if self.side else self.n}",
            "-to",
            str(self.start + _SUB_WINDOW),
            "-avoid_negative_ts",
            "disabled",
            "-flush_packets",
            "1",
            "-f",
            "webvtt",
            "pipe:1",
        ]
        kw = _hide_kw()
        if os.name == "nt" and job.get("ahead"):
            kw["creationflags"] |= subprocess.BELOW_NORMAL_PRIORITY_CLASS
        if job.get("ahead") and (_AS_LIVE or time.monotonic() - _MEDIA_ACT.last < 0.10):
            with _VS_LOCK:
                if _VS_LOCK.wait_for(cancelled, 0.08):
                    raise InterruptedError()
        with subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE if descriptor else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            **kw,
        ) as proc:
            with _VS_LOCK:
                job["proc"] = proc
                if cancelled():
                    proc.kill()
            errors = bytearray()

            def drain():
                while chunk := proc.stderr.read(4096):
                    errors.extend(chunk[: max(0, 8192 - len(errors))])

            thread = threading.Thread(target=drain, daemon=True)
            thread.start()
            try:
                if descriptor:
                    proc.stdin.write(descriptor)
                    proc.stdin.close()
                with io.TextIOWrapper(proc.stdout, encoding="utf-8-sig") as src:
                    read(src)
                status = proc.wait()
                thread.join()
                if job.get("timeout"):
                    raise ValueError("Subtitle extraction timed out.")
                if cancelled():
                    raise InterruptedError()
                if status or errors:
                    raise ValueError(_track_failure(errors.decode("utf-8", "replace")))
            finally:
                _as_kill(proc)
                proc.wait()
                thread.join()
                with _VS_LOCK:
                    job["proc"] = None


def _vs_cache_read(key, sources, limit):
    path = _cpath("sub", key)
    if _MEDIA.complete and path not in _MEDIA.entries:
        return None
    if not _VS_CACHE_READERS.acquire(blocking=False):
        return None
    finished = threading.Event()
    result = []

    def lookup():
        try:
            if os.stat(path).st_size <= limit:
                result.append(cache_read("sub", key, sources))
        except OSError:
            pass
        finally:
            _VS_CACHE_READERS.release()
            finished.set()

    try:
        threading.Thread(target=lookup, daemon=True).start()
    except RuntimeError:
        _VS_CACHE_READERS.release()
        return None
    return result[0] if finished.wait(0.15) and result else None


def _vs_publish():
    if os.name == "nt":
        import ctypes

        try:
            kernel = ctypes.WinDLL("kernel32")
            kernel.GetCurrentThread.restype = ctypes.c_void_p
            kernel.SetThreadPriority.argtypes = (ctypes.c_void_p, ctypes.c_int)
            kernel.SetThreadPriority(kernel.GetCurrentThread(), 0x00010000)
        except (AttributeError, OSError):
            pass
    while True:
        with _VS_LOCK:
            key, (window, data, expires) = next(iter(_VS_PENDING.items()))
            queued = expires - _VS_WRITE_TTL
            while time.monotonic() < expires and not _MEDIA.closed:
                now = time.monotonic()
                startup = now - queued < 1 and (
                    _AS_LIVE or now - _MEDIA_ACT.last < 0.35
                )
                if (
                    not startup
                    and not _VS_JOBS
                    and len(_AS_LIVE) < 2
                    and not _vs_pressure()
                ):
                    break
                _VS_LOCK.wait(min(1, max(0, expires - time.monotonic())))
            publish = (
                time.monotonic() < expires and not _MEDIA.closed and _MEDIA.slab != 0
            )
        try:
            if publish:
                window.check()
                cache_write("sub", key, data, window.sources)
        except Exception:
            pass
        with _VS_LOCK:
            del _VS_PENDING[key]
            _VS_LOCK.notify_all()
            if not _VS_PENDING:
                return


def _vs_queue_write(window, data):
    if (
        _MEDIA.closed
        or not _CACHE_OWNER
        or _MEDIA.slab == 0
        or len(_VS_PENDING) >= 8
        or window.key in _VS_PENDING
    ):
        return
    _VS_PENDING[window.key] = (window, data, time.monotonic() + _VS_WRITE_TTL)
    if len(_VS_PENDING) == 1:
        try:
            threading.Thread(
                target=_vs_publish, name="subtitle-cache", daemon=True
            ).start()
        except RuntimeError:
            del _VS_PENDING[window.key]


def _vs_cancel(job):
    job["cancel"] = True
    if job["proc"]:
        _as_kill(job["proc"])
    _VS_LOCK.notify_all()


def _vs_run(window, job):
    seen = set()
    size = 0

    def emit(cue):
        nonlocal size
        identity = tuple(cue)
        if identity in seen:
            return
        row = _sub_wire({"cue": cue})
        size += len(row)
        if size > _SUB_LIMIT or len(seen) >= 4096:
            raise ValueError("This subtitle region exceeds the playback size limit.")
        seen.add(identity)
        with _VS_LOCK:
            if job["cancel"]:
                raise InterruptedError()
            job["rows"].append(row)
            _VS_LOCK.notify_all()

    timer = None
    try:
        with _VS_LOCK:

            def admitted():
                pending = [
                    j
                    for j in _VS_JOBS.values()
                    if j["state"] == "queued" and not j["cancel"]
                ]
                active = sum(j["state"] == "running" for j in _VS_JOBS.values())
                busy = (
                    _AS_LIVE or _VS_PRESSURE or time.monotonic() - _MEDIA_ACT.last < 3
                )
                limit = 1 if (busy and job["ahead"]) or _VS_PRESSURE else 2
                return job["cancel"] or (
                    pending and pending[0] is job and active < limit
                )

            if not _VS_LOCK.wait_for(admitted, 30):
                raise ValueError("The server is busy. Try this track again.")
            if job["cancel"]:
                raise InterruptedError()
            job["state"] = "running"

        def expire():
            with _VS_LOCK:
                job["timeout"] = True
                _vs_cancel(job)

        timer = threading.Timer(45, expire)
        timer.daemon = True
        timer.start()
        window.check()
        packed = _vs_cache_read(window.key, window.sources, _SUB_LIMIT + 1024)
        tail = _sub_wire({"end": window.start + _SUB_WINDOW})
        if packed:
            try:
                if len(packed) > _SUB_LIMIT + len(tail) or not packed.endswith(tail):
                    raise ValueError()
                rows = packed[: -len(tail)].splitlines(keepends=True)
                if len(rows) > 4096:
                    raise ValueError()
                for row in rows:
                    cue = json.loads(row)["cue"]
                    if (
                        not isinstance(cue, list)
                        or len(cue) != 3
                        or type(cue[0]) is not int
                        or type(cue[1]) is not int
                        or not isinstance(cue[2], str)
                        or cue[0] >= cue[1]
                        or cue[0] >= (window.start + _SUB_WINDOW) * 1000
                        or cue[1] <= window.start * 1000
                    ):
                        raise ValueError()
                with _VS_LOCK:
                    job["rows"].extend(rows)
            except (ValueError, KeyError, TypeError):
                packed = None
        extracted = not packed
        if extracted:
            window.extract(job, emit)
            packed = b"".join(job["rows"]) + tail
        window.check()
        with _VS_LOCK:
            if job["cancel"]:
                raise InterruptedError()
            _VS_RECENT[window.key] = (time.monotonic(), packed)
            while len(_VS_RECENT) > 12:
                _VS_RECENT.popitem(last=False)
            job["rows"].append(tail)
            if extracted:
                _vs_queue_write(window, packed)
    except Exception as exc:
        if job.get("timeout"):
            msg = "Subtitle loading timed out."
        elif isinstance(exc, (FileNotFoundError, PermissionError)):
            msg = "The source file is missing or inaccessible."
        elif isinstance(exc, ValueError) and not isinstance(exc, UnicodeError):
            msg = str(exc)
        elif isinstance(exc, MemoryError) or getattr(exc, "errno", None) in (
            errno.ENOMEM,
            errno.ENOSPC,
        ):
            msg = "The server has insufficient resources."
        else:
            msg = "Subtitle extraction was interrupted."
        with _VS_LOCK:
            job["rows"].append(_sub_wire({"error": msg}))
    finally:
        if timer:
            timer.cancel()
        with _VS_LOCK:
            job["state"] = "done"
            if _VS_JOBS.get(window.key) is job:
                del _VS_JOBS[window.key]
            _VS_LOCK.notify_all()


_VS_PROBE = None
_VS_SAMPLE_AT = 0
_VS_PRESSURE = False


def _vs_pressure():
    global _VS_PROBE, _VS_SAMPLE_AT, _VS_PRESSURE
    now = time.monotonic()
    if now >= _VS_SAMPLE_AT:
        _VS_SAMPLE_AT = now + 1
        if _VS_PROBE is None:
            _VS_PROBE = _SysProbe(TMP_DIR)
        cpu, disk, memory = _VS_PROBE.cpu(), _VS_PROBE.disk(), _VS_PROBE.mem_free()
        _VS_PRESSURE = (
            (cpu or 0) >= 85
            or (disk or 0) >= 85
            or bool(memory and (memory[0] < 512 or memory[1] < 10))
        )
    return _VS_PRESSURE


def _vs_recent(key):
    entry = _VS_RECENT.get(key)
    if entry:
        if time.monotonic() - entry[0] < 180:
            return entry[1]
        del _VS_RECENT[key]
    return None


def _vs_stream(window, ahead):
    with _VS_LOCK:
        packed = _vs_recent(window.key)
        if packed:
            _VS_RECENT.move_to_end(window.key)
        elif window.key in _VS_PENDING:
            packed = _VS_PENDING[window.key][1]
        job = _VS_JOBS.get(window.key)
        if not packed:
            if job and job["cancel"]:
                raise BlockingIOError()
            if not ahead:
                if job:
                    job["ahead"] = False
                else:
                    for optional in _VS_JOBS.values():
                        if optional["ahead"] and not optional["cancel"]:
                            _vs_cancel(optional)
            if not job:
                pressured = _vs_pressure() or len(_AS_LIVE) >= 2
                if len(_VS_JOBS) >= 12 or (ahead and (_VS_JOBS or pressured)):
                    raise BlockingIOError()
                job = {
                    "state": "queued",
                    "rows": [],
                    "proc": None,
                    "cancel": False,
                    "users": 0,
                    "ahead": ahead,
                }
                _VS_JOBS[window.key] = job
                try:
                    threading.Thread(
                        target=_vs_run, args=(window, job), daemon=True
                    ).start()
                except RuntimeError:
                    del _VS_JOBS[window.key]
                    raise BlockingIOError() from None
            if job["users"] >= 32:
                raise BlockingIOError()
            job["users"] += 1
    if packed:
        yield packed
        return
    try:
        cursor = 0
        while True:
            with _VS_LOCK:
                _VS_LOCK.wait_for(
                    lambda: len(job["rows"]) > cursor or job["state"] == "done", 0.75
                )
                rows = job["rows"][cursor:]
                cursor += len(rows)
                done = job["state"] == "done"
            yield b"".join(rows) if rows else b"\n"
            if done:
                break
    finally:
        with _VS_LOCK:
            job["users"] -= 1
            if not job["users"] and job["state"] != "done":
                _vs_cancel(job)


_AS_MAX = 6
_MUSIC_EXTS = frozenset(
    ".mp3 .wav .ogg .oga .flac .m4a .m4b .aac .opus .wma .wave .bwf .aif .aiff .aifc .ape .wv .alac .tta .caf .ac3 .mka .weba".split()
)
_AS_LOCK = threading.Lock()
_AS_LIVE = {}
_AS_SEQ = 0
_AS_ERRORS = OrderedDict()
_AS_ORIGINS = OrderedDict()
_AS_STOPPED = OrderedDict()


def _as_reason(token, message=None):
    if token:
        with _AS_LOCK:
            if message:
                _AS_ERRORS[token] = (time.monotonic(), message)
                _AS_ERRORS.move_to_end(token)
                if len(_AS_ERRORS) > 128:
                    _AS_ERRORS.popitem(last=False)
            saved = _AS_ERRORS.get(token)
            if saved and time.monotonic() - saved[0] < 90:
                return saved[1]
    return ""


def _as_kill(proc):
    try:
        proc.kill()
    except Exception:
        pass


def _as_start(cmd, token):
    global _AS_SEQ
    deadline = time.monotonic() + 1.5
    while True:
        with _AS_LOCK:
            if token and time.monotonic() - _AS_STOPPED.get(token, -1e9) < 30:
                return None, None
            old = next(
                (k for k, e in _AS_LIVE.items() if token and e["token"] == token), None
            )
            if old is not None:
                prior = _AS_LIVE.pop(old)
                _as_kill(prior["proc"])
                prior["wake"].set()
            if len(_AS_LIVE) < (min(2, _AS_MAX) if _VS_PRESSURE else _AS_MAX):
                proc = subprocess.Popen(
                    cmd,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    bufsize=0,
                    **_hide_kw(),
                )
                _AS_SEQ += 1
                _AS_LIVE[_AS_SEQ] = {
                    "proc": proc,
                    "token": token,
                    "clock": None,
                    "wake": threading.Event(),
                }
                return _AS_SEQ, proc
        if time.monotonic() >= deadline:
            return None, None
        time.sleep(0.03)


def _as_unregister(sid):
    with _AS_LOCK:
        return _AS_LIVE.pop(sid, None) is not None


def as_stop_all():
    with _AS_LOCK:
        procs = [e["proc"] for e in _AS_LIVE.values()]
        _AS_LIVE.clear()
    for p in procs:
        _as_kill(p)


_AS_OUTPUT = {
    "opus": ("ogg", "audio/ogg; codecs=opus"),
    "flac": ("flac", "audio/flac"),
    "copy-opus": ("ogg", "audio/ogg; codecs=opus"),
    "copy-opus-webm": ("webm", "audio/webm; codecs=opus"),
    "copy-opus-mp4": ("mp4", "audio/mp4; codecs=opus"),
    "copy-flac": ("flac", "audio/flac"),
    "copy-flac-ogg": ("ogg", "audio/ogg; codecs=flac"),
    "copy-flac-mp4": ("mp4", "audio/mp4; codecs=flac"),
    "copy-aac-mp4": ("mp4", "audio/mp4"),
    "copy-ac3-mp4": ("mp4", "audio/mp4"),
    "copy-eac3-mp4": ("mp4", "audio/mp4"),
    "copy-mp3": ("mp3", "audio/mpeg"),
    "copy-vorbis": ("ogg", "audio/ogg; codecs=vorbis"),
}

_AS_LOSSY_COPY = ("aac", "mp3", "vorbis", "ac3", "eac3")


def _as_modes(track, music, caps, policy=None):
    pol = policy if policy is not None else audio_policy(track, music)
    if not pol["ok"] or pol["native_only"]:
        return []
    codec = track["codec"]
    modes = []
    can_copy = "framecrc" in caps["muxers"]
    if (
        can_copy
        and music
        and codec in ("flac", "opus")
        and (track.get("channels") or 0) <= 6
    ):
        modes.extend(
            mode
            for mode, (mux, _) in _AS_OUTPUT.items()
            if mode.startswith("copy-" + codec) and mux in caps["muxers"]
        )
    if codec in caps["decoders"]:
        if (
            pol["transcode"] == "flac"
            and "flac" in caps["encoders"]
            and "flac" in caps["muxers"]
        ):
            modes.append("flac")
        elif (
            pol["transcode"] == "opus"
            and "libopus" in caps["encoders"]
            and "ogg" in caps["muxers"]
        ):
            modes.append("opus")
    return modes


def _as_command(
    exe, full, track, mode, position, complexity, pace=None, quick_probe=False
):
    cmd = [exe, "-hide_banner", "-v", "error", "-nostdin"]
    if mode.startswith("copy-"):
        cmd.append("-xerror")
    else:
        cmd += ["-err_detect", "ignore_err"]
    if quick_probe:
        cmd += ["-probesize", "2000000", "-analyzeduration", "1000000"]
    if position:
        cmd += ["-ss", f"{position:.6f}"]
    if pace:
        cmd += ["-readrate", str(pace)]
    cmd += [
        *_FF_INPUT,
        "-threads",
        "1",
        "-i",
        full,
        "-map",
        f"0:{track['idx']}",
        "-vn",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
    ]
    if mode.startswith("copy-"):
        if position:
            cmd += ["-ss", "0"]
        cmd += ["-c:a", "copy"]
    elif mode == "flac":
        if (track.get("channels") or 0) > 6:
            cmd += ["-af", "aformat=channel_layouts=5.1"]
        cmd += ["-c:a", "flac", "-compression_level", "0", "-threads", "1"]
    else:
        chans = track["channels"] or 2
        resample = "aresample=48000:async=1:first_pts=0"
        if chans == 1:
            shape, rate = ["-ac", "1"], "160k"
        elif chans <= 4:
            shape, rate = ["-ac", "2"], "320k"
        else:
            shape, rate = ["-ac", "6", "-mapping_family", "1"], "512k"
            resample += ",aformat=channel_layouts=5.1"
        cmd += [
            "-af",
            resample,
            *shape,
            "-c:a",
            "libopus",
            "-b:a",
            rate,
            "-vbr",
            "on",
            "-application",
            "audio",
            "-compression_level",
            str(complexity),
            "-threads",
            "1",
        ]
    mux = _AS_OUTPUT[mode][0]
    if mux == "ogg":
        cmd += ["-page_duration", "100000"]
    elif mux == "mp4":
        flags = "empty_moov+default_base_moof+frag_keyframe" + (
            "+delay_moov" if mode in ("copy-ac3-mp4", "copy-eac3-mp4") else ""
        )
        cmd += [
            "-movflags",
            flags,
            "-frag_duration",
            "200000",
            "-strict",
            "experimental",
        ]
    elif mux == "webm":
        cmd += ["-cluster_time_limit", "200", "-live", "1"]
    elif mux == "mp3":
        cmd += ["-write_xing", "0"]
    cmd += ["-f", mux]
    cmd += ["-flush_packets", "1", "pipe:1"]
    if mode.startswith("copy-"):
        cmd += ["-map", f"0:{track['idx']}"]
        if position:
            cmd += ["-ss", "0"]
        cmd += ["-c:a", "copy", "-frames:a", "1", "-f", "framecrc", "pipe:2"]
    return cmd


def _as_control(token, qs):
    stopping = qs.get("control") == ["stop"]
    if not stopping:
        with _VS_LOCK:
            _vs_pressure()
    with _AS_LOCK:
        if stopping and token:
            _AS_STOPPED[token] = time.monotonic()
            if len(_AS_STOPPED) > 256:
                _AS_STOPPED.popitem(last=False)
        entry = next(
            (e for e in _AS_LIVE.values() if token and e["token"] == token), None
        )
        if not entry:
            return
        if stopping:
            _as_kill(entry["proc"])
        else:
            try:
                played = float(qs["played"][0])
                rate = float(qs["rate"][0])
                health = float(qs["buffer"][0])
            except (KeyError, ValueError):
                return
            if not (0 <= played < 1e12 and 0 <= rate <= 16 and 0 <= health <= 3600):
                return
            entry["clock"] = (time.monotonic(), played, rate, health)
        entry["wake"].set()


def _as_blocks(pipe, first=16384, size=65536):
    with io.BufferedReader(pipe) as reader:
        want = first
        while block := reader.read(want):
            yield block, 0
            want = size


def _as_pages(pipe):
    def exact(size):
        data = bytearray()
        while len(data) < size:
            block = pipe.read(size - len(data))
            if not block:
                raise ValueError("Incomplete Ogg audio page.")
            data.extend(block)
        return data

    while marker := pipe.read(1):
        head = marker + exact(26)
        if head[:5] != b"OggS\x00":
            raise ValueError("Invalid Ogg audio stream.")
        lengths = exact(head[26])
        body = exact(sum(lengths))
        yield (
            head + lengths + body,
            int.from_bytes(head[6:14], "little", signed=True) / 48000,
        )


_META_CACHE = {}
_MEM_LOCK = threading.Lock()
_COVER_MEM = {}
_COVER_ORDER = []
_RAW_COVER = {}
_RAW_ORDER = []
_DIR_CACHE = {}
_COVER_NAMES = (
    "cover",
    "folder",
    "front",
    "album",
    "albumart",
    "artwork",
    "albumartsmall",
)
_COVER_EXTS = (
    ".jpg",
    ".jpeg",
    ".jfif",
    ".png",
    ".webp",
    ".gif",
    ".bmp",
    ".tif",
    ".tiff",
    ".avif",
    ".heic",
    ".heif",
)
_COV_BUCKETS = (32, 96, 240, 600, 1200, 1800, 2400)
_COV_MAX = 2400
_COV_WEB_MAX = 1200


def _bucket(w):
    if w <= 0:
        return _COV_MAX
    for b in _COV_BUCKETS:
        if w <= b:
            return b
    return _COV_MAX


def _cover_thumb(raw, w):
    from PIL import Image

    with _HEAVY:
        img = Image.open(io.BytesIO(raw))
        try:
            img.draft("RGB", (w * 2, w * 2))
        except Exception:
            pass
        if img.mode in ("RGBA", "LA", "PA") or (
            img.mode == "P" and "transparency" in img.info
        ):
            img = img.convert("RGBA")
            flat = Image.new("RGB", img.size, (24, 24, 24))
            flat.paste(img, mask=img.getchannel("A"))
            img = flat
        elif img.mode != "RGB":
            img = img.convert("RGB")
        if max(img.size) > w:
            img.thumbnail(
                (w, w), Image.BILINEAR if w <= 240 else Image.LANCZOS, reducing_gap=3.0
            )
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=82, subsampling=0 if w > 240 else 2)
        return buf.getvalue()


class _CoverBusy(Exception):
    pass


_COV_GEN_LOCKS = [threading.Lock() for _ in range(32)]


def _cover_fits(raw, w):
    try:
        from PIL import Image

        with Image.open(io.BytesIO(raw)) as img:
            return max(img.size) <= w
    except Exception:
        return False


def _cover_original(cov, w, max_bytes=None):
    from PIL import Image

    mime, raw = cov
    try:
        img = Image.open(io.BytesIO(raw))
        fmt = (img.format or "").upper()
        size = img.size
    except Exception:
        return cov
    if max(size) <= w:
        return cov
    with _HEAVY:
        if fmt == "JPEG":
            try:
                img.draft("RGB", (w * 2, w * 2))
            except Exception:
                pass
        img.thumbnail((w, w), Image.LANCZOS, reducing_gap=None)
        buf = io.BytesIO()
        if fmt == "JPEG":
            img.convert("RGB").save(buf, format="JPEG", quality=95, subsampling=0)
            return ("image/jpeg", buf.getvalue())
        if fmt == "WEBP":
            img.save(buf, format="WEBP", lossless=True, method=2)
            out = ("image/webp", buf.getvalue())
        else:
            img.save(buf, format="PNG", compress_level=3)
            out = ("image/png", buf.getvalue())
        return out


def folder_cover(full, refresh=False, max_age=20):
    d = os.path.dirname(full)
    now = time.time()
    hit = _DIR_CACHE.get(d)
    if not refresh and hit and now - hit[0] < max_age:
        names = hit[1]
    else:
        try:
            names = {n.lower(): n for n in os.listdir(d)}
        except OSError:
            return None
        if len(_DIR_CACHE) > 200:
            _DIR_CACHE.clear()
        _DIR_CACHE[d] = (now, names)
    for base in _COVER_NAMES:
        for e in _COVER_EXTS:
            if base + e in names:
                candidate = os.path.join(d, names[base + e])
                if _shareable(candidate):
                    return candidate
    return None


_ART_WORKER = threading.BoundedSemaphore(2)


def _art_valid(raw):
    if _sniff_mime(raw) == "application/octet-stream":
        return False
    try:
        from PIL import Image

        with Image.open(io.BytesIO(raw)) as img:
            img.verify()
    except ImportError:
        pass
    except Exception:
        return False
    return True


def _embedded_art(full):
    exe = _ffmpeg_exe()
    if not exe:
        return None
    if not _ART_WORKER.acquire(timeout=0.25):
        raise BlockingIOError()
    try:
        with _VS_LOCK:
            if _vs_pressure() and (
                _AS_LIVE or _VS_JOBS or time.monotonic() - _MEDIA_ACT.last < 3
            ):
                raise BlockingIOError()
        pictures = media_info(full).get("pictures", ())
        pictures = sorted(
            pictures, key=lambda p: "front" not in (p["title"] + p["comment"]).lower()
        )
        for pic in pictures:
            cmd = [
                exe,
                "-v",
                "error",
                "-nostdin",
                "-probesize",
                "1000000",
                "-analyzeduration",
                "0",
                *_FF_INPUT,
                "-i",
                full,
                "-map",
                f"0:{pic['idx']}",
                "-an",
                "-frames:v",
                "1",
                "-c:v",
                "copy",
                "-f",
                "image2pipe",
                "pipe:1",
            ]
            kw = _hide_kw()
            if os.name == "nt":
                kw["creationflags"] |= subprocess.BELOW_NORMAL_PRIORITY_CLASS
            with subprocess.Popen(
                cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **kw
            ) as proc:
                timer = threading.Timer(10, _as_kill, (proc,))
                timer.daemon = True
                timer.start()
                try:
                    data = bytearray()
                    while len(data) <= 40 * 1024 * 1024:
                        block = proc.stdout.read(65536)
                        if not block:
                            if not proc.wait(timeout=1) and _art_valid(data):
                                return _sniff_mime(data), bytes(data)
                            break
                        data.extend(block)
                except subprocess.TimeoutExpired:
                    pass
                finally:
                    timer.cancel()
                    _as_kill(proc)
                    proc.wait()
    finally:
        _ART_WORKER.release()
    return None


_RAW_KEYLOCKS = {}


def _raw_cover(full, mt, sidecar):
    key = (full, mt)
    with _MEM_LOCK:
        if key in _RAW_COVER:
            return _RAW_COVER[key]
        klock = _RAW_KEYLOCKS.setdefault(key, threading.Lock())
    with klock:
        with _MEM_LOCK:
            if key in _RAW_COVER:
                return _RAW_COVER[key]
        t = audiotags.read_tags(full)
        cov = t.get("cover")
        if not cov or not _art_valid(cov[1]):
            try:
                cov = _embedded_art(full)
            except (OSError, RuntimeError):
                with _MEM_LOCK:
                    _RAW_KEYLOCKS.pop(key, None)
                raise RuntimeError("Artwork temporarily unavailable.") from None
        if not cov and sidecar:
            try:
                with open(sidecar, "rb") as f:
                    cov = (get_mime(sidecar), f.read())
            except OSError:
                pass
        with _MEM_LOCK:
            _RAW_COVER[key] = cov
            _RAW_ORDER.append(key)
            while len(_RAW_ORDER) > 8:
                _RAW_COVER.pop(_RAW_ORDER.pop(0), None)
            _RAW_KEYLOCKS.pop(key, None)
    return cov


_LYR_CACHE = OrderedDict()
_LYR_LOCK = threading.Lock()


def _lyr_put(key, value):
    with _LYR_LOCK:
        _LYR_CACHE[key] = value
        _LYR_CACHE.move_to_end(key)
        while len(_LYR_CACHE) > 256:
            _LYR_CACHE.popitem(last=False)


def audio_lyrics(full):
    try:
        key = (full, _file_identity(os.stat(full)))
    except OSError:
        return {"sync": False, "lines": []}
    with _LYR_LOCK:
        hit = _LYR_CACHE.get(key)
        if hit is not None:
            _LYR_CACHE.move_to_end(key)
            return hit
    try:
        hit = audiotags.read_lyrics(full)
    except Exception:
        hit = {"sync": False, "lines": []}
    _lyr_put(key, hit)
    return hit


def audio_meta(full, fresh=False):
    try:
        key = (full, _file_identity(os.stat(full)))
    except OSError:
        return {}
    sup = audio_support(full)
    if not sup["ok"]:
        return {
            "title": "",
            "artist": "",
            "album": "",
            "year": "",
            "cover": False,
            "probeCover": False,
            "unsupported": True,
            "fmt": sup["fmt"],
            "why": sup["why"],
        }
    m = _META_CACHE.get(key)
    if m is None:
        t = audiotags.read_tags(full, include_cover=False)
        m = {
            "title": t["title"],
            "artist": t["artist"],
            "album": t["album"],
            "year": t["year"],
            "emb": bool(t["cover"]),
            "lyr": bool(t.get("lyr")),
        }
        if not t.get("_err"):
            if len(_META_CACHE) > 5000:
                _META_CACHE.clear()
            _META_CACHE[key] = m
            if t.get("lyr"):
                try:
                    _lyr_put(key, audiotags.pick_lyrics(t["lyr"]))
                except Exception:
                    pass
    out = {k: m[k] for k in ("title", "artist", "album", "year")}
    out["unsupported"] = False
    out["lyr"] = 1 if m.get("lyr") else 0
    try:
        first = (media_info(full).get("audio") or [{}])[0] if _ffprobe_exe() else {}
        out["rate"] = int(first.get("rate") or 0)
        out["ch"] = int(first.get("channels") or 0)
    except Exception:
        out["rate"] = out["ch"] = 0
    out["cover"] = m["emb"] or bool(folder_cover(full, refresh=fresh, max_age=1.5))
    if not out["cover"]:
        if _ffprobe_exe():
            out["probeCover"] = bool(media_info(full).get("pictures"))
        else:
            out["probeCover"] = os.path.splitext(full)[1].lower() in _MUSIC_EXTS
    else:
        out["probeCover"] = False
    return out


def _cover_state(full):
    try:
        source_stat = os.stat(full)
        source = _source_key(full, source_stat)
    except OSError:
        return None
    sidecar = folder_cover(full, refresh=False, max_age=1.5)
    try:
        art_stat = os.stat(sidecar) if sidecar else None
        art = _source_key(sidecar, art_stat) if sidecar else None
    except OSError:
        sidecar = art = art_stat = None
    return (source, art), sidecar, source_stat, art_stat


def cover_etag(full, w, orig):
    st = _cover_state(full)
    return (
        None
        if st is None
        else '"%s"' % _tkey(repr((st[0], _bucket(w), bool(orig))))[:24]
    )


_COV_RAW_MAGIC = b"LeoCover\x01"


def _pack_raw_cover(cov):
    mime = (cov[0] or "application/octet-stream").encode("ascii", "replace")[:255]
    return _COV_RAW_MAGIC + bytes((len(mime),)) + mime + cov[1]


def _unpack_raw_cover(data):
    if not data or not data.startswith(_COV_RAW_MAGIC):
        return None
    at = len(_COV_RAW_MAGIC)
    n = data[at]
    if not n or len(data) <= at + 1 + n:
        return None
    return data[at + 1 : at + 1 + n].decode("ascii", "replace"), data[at + 1 + n :]


def audio_cover(full, w=0, orig=False):
    if not audio_support(full)["ok"]:
        return None
    with _COV_GEN_LOCKS[hash(full) % len(_COV_GEN_LOCKS)]:
        return _audio_cover(full, w, orig)


def _audio_cover(full, w=0, orig=False):
    w = _bucket(w)
    state = _cover_state(full)
    if state is None:
        return None
    mt, sidecar, source_stat, art_stat = state
    sources = []
    owner = _cache_owner(
        full, source_stat, (sidecar,) if sidecar else (), scope="cover"
    )
    if owner:
        sources.append(owner)
    if sidecar and art_stat:
        art_owner = _cache_owner(sidecar, art_stat)
        if art_owner:
            sources.append(art_owner)
    sources = tuple(sources)
    key = (full, mt, w, bool(orig))
    with _MEM_LOCK:
        if key in _COVER_MEM:
            v = _COVER_MEM[key]
            if v is not None or time.time() < _NEG_UNTIL.get(key, 0):
                return v
    ckey = f"{full}|{mt}|{w}|{'orig' if orig else 'jpg'}"
    data = cache_read("cov", ckey, sources)
    if data:
        return (_sniff_mime(data), data)
    raw_key = "cover2400|" + repr(mt if mt[1] else mt[0])
    cov = _unpack_raw_cover(cache_read("covfull", raw_key, sources))
    if cov is None:
        try:
            cov = _raw_cover(full, mt, sidecar)
        except RuntimeError:
            raise _CoverBusy()
        if cov:
            try:
                original = cov
                cov = _cover_original(original, _COV_MAX)
                cache_write("covfull", raw_key, _pack_raw_cover(cov), sources)
            except ImportError:
                warn_once("pil", PIL_HINT)
            except Exception as e:
                warn_once(
                    "covfull:" + type(e).__name__,
                    f"Could not bound full cover art ({type(e).__name__}: {e})",
                )
    if not cov:
        with _MEM_LOCK:
            _COVER_MEM[key] = None
            _NEG_UNTIL[key] = time.time() + 60
        return None
    try:
        if orig:
            res = _cover_original(cov, w)
            if res is not cov:
                cache_write("cov", ckey, res[1], sources)
            cov = res
        else:
            if _cover_fits(cov[1], w):
                pass
            else:
                data = _cover_thumb(cov[1], w)
                cache_write("cov", ckey, data, sources)
                cov = ("image/jpeg", data)
    except ImportError:
        warn_once("pil", PIL_HINT)
    except Exception as e:
        warn_once(
            "cov:" + type(e).__name__,
            f"Could not resize a cover ({type(e).__name__}: {e}) - sending the original",
        )
    with _MEM_LOCK:
        _COVER_MEM[key] = cov
        _COVER_ORDER.append(key)
        while len(_COVER_ORDER) > 40:
            _COVER_MEM.pop(_COVER_ORDER.pop(0), None)
    return cov


def audio_cover_raw(full):
    return audio_cover(full, _COV_MAX, orig=True)


_NEG_UNTIL = {}


def _sniff_mime(b):
    if b[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if b[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "image/webp"
    if b[:4] == b"GIF8":
        return "image/gif"
    if b[:2] == b"BM":
        return "image/bmp"
    return "application/octet-stream"


PREVIEW_EXTS = (".jpg", ".jpeg", ".jfif", ".png", ".webp", ".bmp")


def image_preview(full, w, *, speculative=False):
    try:
        from PIL import Image, ImageOps
    except ImportError:
        warn_once("pil", PIL_HINT)
        return None
    st = os.stat(full)
    key = f"{_source_key(full, st)}|{w}"
    source = _cache_owner(full, st)
    sources = (source,) if source else ()
    _MEDIA.source_versions(sources)
    im = Image.open(full)
    ow, oh = im.size
    try:
        if im.getexif().get(274, 1) in (5, 6, 7, 8):
            ow, oh = oh, ow
    except Exception:
        pass
    alpha = im.mode in ("RGBA", "LA", "PA") or (
        im.mode == "P" and "transparency" in im.info
    )
    if max(ow, oh) <= w * 1.15 or alpha:
        return ("orig", ow, oh)
    data = cache_read("prev", key, sources)
    if data:
        return ("jpeg", data, ow, oh)
    is_jpeg = (im.format or "").upper() == "JPEG"
    if not _HEAVY.acquire(blocking=not speculative, foreground=not speculative):
        im.close()
        return ("defer",)
    try:
        try:
            im.draft("RGB", (w * 2, w * 2))
        except Exception:
            pass
        im = ImageOps.exif_transpose(im)
        im = im.convert("RGB")
        im.thumbnail((w, w), Image.LANCZOS, reducing_gap=None)
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=90, subsampling=0)
        data = buf.getvalue()
    finally:
        _HEAVY.release()
    cache_write("prev", key, data, sources)
    return ("jpeg", data, ow, oh)


SPEEDTEST_HTML = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Leo speed test</title><style>
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#0a0a0a;color:#eee;font-family:system-ui,sans-serif;text-align:center;padding:20px}
h1{font-size:18px;margin:0;color:#f5a623}.big{font:700 54px monospace;color:#f5a623}.sm{font:13px monospace;color:#888;max-width:420px;line-height:1.6}
button{background:#f5a623;border:0;border-radius:10px;padding:12px 26px;font-size:15px;font-weight:700;cursor:pointer}</style>
<h1>Project Leo - network speed test</h1><div class=big id=v>-</div><div class=sm id=t>Sends data from the PC's memory (no disk) to this device.</div>
<button id=b onclick=run()>Start test</button>
<script>
async function run(){const b=document.getElementById('b'),v=document.getElementById('v'),t=document.getElementById('t');b.disabled=true;
 const mb=200,t0=performance.now();let got=0,peak=0,lt=t0,lg=0;
 try{const r=await fetch('/api/speedtest?mb='+mb,{cache:'no-store'});const rd=r.body.getReader();
  for(;;){const {done,value}=await rd.read();if(done)break;got+=value.length;const n=performance.now();
   if(n-lt>500){const s=(got-lg)/1048576/((n-lt)/1000);peak=Math.max(peak,s);v.textContent=s.toFixed(1)+' MB/s';lt=n;lg=got;t.textContent=(got/1048576).toFixed(0)+' / '+mb+' MB'}}
  const avg=got/1048576/((performance.now()-t0)/1000);v.textContent=avg.toFixed(1)+' MB/s';
  t.textContent='average = '+(avg*8).toFixed(0)+' Mbps  |  peak '+peak.toFixed(1)+' MB/s. If this is close to your file download speed, the limit is the Wi-Fi / network, not Leo or the disk.';
 }catch(e){t.textContent='Test failed: '+e}b.disabled=false;b.textContent='Run again'}
</script>"""

PIP_CMD = [sys.executable, "-m", "pip", "install", "pillow"]


def offer_pillow_install():
    Y = "\033[93m"
    G = "\033[92m"
    C = "\033[96m"
    R = "\033[0m"
    DIM = "\033[2m"
    try:
        import PIL

        return True
    except ImportError:
        pass
    if not sys.stdin or not sys.stdin.isatty():
        return False
    print(
        f"\n  {Y}⚠ Pillow is not installed — thumbnails, music covers and photo previews can't be{R}"
    )
    print(f"  {Y}  made or cached, so big files are sent in full (slow).{R}")
    try:
        ans = (
            _startup_input(
                f"  {C}Install it now? (one-time, ~10 MB)  (Y = yes, N = no, then Enter): {R}",
                letters=True,
            )
            .strip()
            .lower()
        )
    except (EOFError, KeyboardInterrupt):
        return False
    if ans in ("n", "no"):
        print(
            f'  {DIM}Skipped. You can install it later with:  "{sys.executable}" -m pip install pillow{R}\n'
        )
        return False
    print(f"  {DIM}Installing Pillow…{R}\n")
    try:
        rc = subprocess.run(PIP_CMD).returncode
    except Exception as e:
        print(f"  {Y}Could not run pip: {e}{R}\n")
        return False
    importlib.invalidate_caches()
    try:
        import PIL

        print(
            f"\n  {G}✓ Pillow installed — thumbnails and covers will be cached from now on.{R}\n"
        )
        return True
    except ImportError:
        print(
            f"\n  {Y}Install finished (code {rc}) but Pillow still can't be loaded. Try running Leo again.{R}\n"
        )
        return False


_IS_WIN = sys.platform == "win32"


def _rel(p):
    try:
        return os.path.relpath(p, os.path.dirname(BASE_DIR))
    except Exception:
        return p


def _ffmpeg_works(path, tool="ffmpeg"):
    try:
        kw = {"creationflags": 0x08000000} if _IS_WIN else {}
        r = subprocess.run(
            [path, "-version"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=10,
            **kw,
        )
        return r.returncode == 0 and (tool + " version").encode() in r.stdout[:200]
    except Exception:
        return False


def _ffmpeg_version(path):
    global _FFMPEG_VER
    if not _FFMPEG_VER and path:
        try:
            kw = {"creationflags": 0x08000000} if _IS_WIN else {}
            r = subprocess.run(
                [path, "-version"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=10,
                **kw,
            )
            first = r.stdout.decode("utf-8", "replace").splitlines()[0]
            head = r.stdout.decode("utf-8", "replace")
            ver = (
                first.split()[2]
                if first.lower().startswith("ffmpeg version")
                else first[:30]
            )
            m = _re.match(r"(\d+(?:\.\d+)*)", ver) or _re.match(r"(N-\d+)", ver)
            ver = m.group(1) if m else ver
            _FFMPEG_VER = ver + (
                " (gyan.dev build)"
                if "gyan.dev" in head
                else " (BtbN build)"
                if "BtbN" in head
                else ""
            )
        except Exception:
            _FFMPEG_VER = "?"
    return _FFMPEG_VER


def _pkg_dir(name):
    try:
        import importlib.util

        spec = importlib.util.find_spec(name)
        if spec and spec.submodule_search_locations:
            return list(spec.submodule_search_locations)[0]
    except Exception:
        pass
    return ""


def _missing_in(folder, names):
    import glob

    out = []
    for n in names:
        if "*" in n:
            if not glob.glob(os.path.join(folder, n)):
                out.append(n)
        elif not os.path.exists(os.path.join(folder, n.replace("/", os.sep))):
            out.append(n)
    return out


def runtime_problems():
    P = []
    try:
        own = (
            os.path.abspath(sys.executable)
            .lower()
            .startswith(RUNTIME_DIR.lower() + os.sep)
        )
    except Exception:
        own = False
    if own:
        pyd = os.path.dirname(os.path.abspath(sys.executable))
        miss = _missing_in(pyd, ["python.exe", "python3*.dll"]) if _IS_WIN else []
        try:
            import ssl
        except Exception:
            miss.append("_ssl.pyd (HTTPS support)")
        if miss:
            P.append(
                {"key": "python", "name": "Python", "missing": miss, "folder": pyd}
            )
    pipd = _pkg_dir("pip")
    if not pipd:
        P.append(
            {
                "key": "pip",
                "name": "pip",
                "missing": ["pip folder (site-packages\\pip)"],
            }
        )
    else:
        miss = _missing_in(
            pipd,
            [
                "__init__.py",
                "__main__.py",
                "_internal/cli/main.py",
                "_vendor/__init__.py",
            ],
        )
        if miss:
            P.append(
                {
                    "key": "pip",
                    "name": "pip",
                    "missing": ["pip\\" + m.replace("/", "\\") for m in miss],
                }
            )
    pild = _pkg_dir("PIL")
    if not pild:
        P.append(
            {
                "key": "pillow",
                "name": "Pillow",
                "missing": ["PIL folder (site-packages\\PIL)"],
            }
        )
    else:
        miss = _missing_in(
            pild,
            [
                "__init__.py",
                "Image.py",
                "ImageFile.py",
                "_imaging*.pyd" if _IS_WIN else "_imaging*.so",
            ],
        )
        if not miss:
            try:
                from PIL import Image
            except Exception as e:
                miss = ["PIL is damaged: " + str(e)[:80]]
        if miss:
            P.append(
                {
                    "key": "pillow",
                    "name": "Pillow",
                    "missing": ["PIL\\" + m for m in miss],
                }
            )
    rf = _runtime_ffmpeg()
    if rf and not _ffmpeg_works(rf):
        P.append(
            {
                "key": "ffmpeg",
                "name": "ffmpeg",
                "missing": [_rel(rf) + " (does not start - damaged)"],
            }
        )
    elif rf:
        fp = os.path.join(FFMPEG_DIR, "ffprobe.exe")
        if not os.path.isfile(fp):
            P.append(
                {
                    "key": "ffmpeg",
                    "name": "ffprobe",
                    "missing": [
                        _rel(fp) + " (missing - ffmpeg needs to be downloaded again)"
                    ],
                }
            )
        elif not _ffmpeg_works(fp, "ffprobe"):
            P.append(
                {
                    "key": "ffmpeg",
                    "name": "ffprobe",
                    "missing": [_rel(fp) + " (does not start - damaged)"],
                }
            )
    return P


def check_runtime():
    probs = runtime_problems()
    if not probs:
        print(
            f"  {GREEN}✓ Runtime OK{RESET} {MUTED}(Python · pip · Pillow{' · ffmpeg · ffprobe' if _ffprobe_exe() else ' · ffmpeg' if _ffmpeg_exe() else ''}){RESET}"
        )
        return
    print(f"\n  {AMBER}{BOLD}Runtime check{RESET}")
    print(f"  {LINE}{'─' * 60}{RESET}")
    for p in probs:
        print(f"  {RED}✗ {p['name']}{RESET} {MUTED}— files missing or damaged{RESET}")
        for m in p["missing"][:6]:
            print(f"      {MUTED}{m}{RESET}")
        if len(p["missing"]) > 6:
            print(f"      {MUTED}… and {len(p['missing']) - 6} more{RESET}")
    print(f"  {LINE}{'─' * 60}{RESET}")
    print(
        f"  {TEXT}Close Leo and run {BOLD}Start-Leo.bat{RESET}{TEXT} again: it downloads and sets up what is missing.{RESET}\n"
    )


_ART = [
    "  ██████╗ ██████╗  ██████╗      ██╗███████╗ ██████╗████████╗",
    "  ██╔══██╗██╔══██╗██╔═══██╗     ██║██╔════╝██╔════╝╚══██╔══╝",
    "  ██████╔╝██████╔╝██║   ██║     ██║█████╗  ██║        ██║",
    "  ██╔═══╝ ██╔══██╗██║   ██║██   ██║██╔══╝  ██║        ██║",
    "  ██║     ██║  ██║╚██████╔╝╚█████╔╝███████╗╚██████╗   ██║",
    "  ╚═╝     ╚═╝  ╚═════╝  ╚════╝ ╚══════╝ ╚═════╝   ╚═╝",
    "               ██╗     ███████╗ ██████╗",
    "               ██║     ██╔════╝██╔═══██╗",
    "               ██║     █████╗  ██║   ██║",
    "               ██║     ██╔══╝  ██║   ██║",
    "               ███████╗███████╗╚██████╔╝",
    "               ╚══════╝╚══════╝ ╚═════╝",
]


def _grad(i, n):
    a, b = (255, 200, 87), (232, 112, 18)
    t = i / max(1, n - 1)
    return _rgb(*(int(a[k] + (b[k] - a[k]) * t) for k in range(3)))


def _copy_clipboard(text):
    try:
        return (
            subprocess.run(
                ["clip"],
                input=text.encode("utf-8"),
                creationflags=0x08000000,
                timeout=5,
            ).returncode
            == 0
        )
    except Exception:
        return False


_NET_STATE = {"down": False}
_COPY_LINKS = []


def _can_copy_key():
    return sys.platform == "win32" and bool(sys.stdin) and sys.stdin.isatty()


def _start_copy_key(links):
    WAIT = 5.0

    def copy(i):
        label, url = links[i]
        if _copy_clipboard(url):
            _log(
                f"  {GREEN}✓ Copied C{i + 1}{RESET} {MUTED}({label or 'Network'}  {url}) — paste it on your phone or any device{RESET}"
            )
        else:
            _log(f"  {RED}Could not copy — type the link in the browser instead{RESET}")

    def run():
        try:
            import msvcrt, _thread
        except Exception:
            return
        until, shown, pend = 0.0, None, ""

        def draw(secs):
            bar = "■" * secs + "□" * (int(WAIT) - secs)
            sys.stdout.write(
                f"\r  {AMBER}C…{RESET} {TEXT}type a number 1-{len(links)}, then Enter{RESET}  {AMBER}{bar}{RESET} {MUTED}{secs}s{RESET}  {AMBER}{BOLD}{pend}{RESET}   "
            )
            sys.stdout.flush()

        def prompt(text):
            sys.stdout.write(
                f"\r  {AMBER}{BOLD}{text}{RESET} {MUTED}press Enter{RESET}        "
            )
            sys.stdout.flush()

        def clear():
            sys.stdout.write("\r" + " " * 70 + "\r")
            sys.stdout.flush()

        while True:
            try:
                if until:
                    left = until - time.time()
                    if left <= 0:
                        clear()
                        until, shown, pend = 0.0, None, ""
                    else:
                        secs = int(left) + 1
                        if secs != shown:
                            shown = secs
                            draw(secs)
                if not msvcrt.kbhit():
                    time.sleep(0.05)
                    continue
                ch = msvcrt.getwch()
            except Exception:
                return
            if ch == "\x03":
                _thread.interrupt_main()
                return
            if ch in ("\x00", "\xe0"):
                try:
                    msvcrt.getwch()
                except Exception:
                    pass
                continue
            if ch in ("\r", "\n"):
                if until and pend.isdigit():
                    n = int(pend)
                    pend = ""
                    if 1 <= n <= len(links):
                        clear()
                        until, shown = 0.0, None
                        copy(n - 1)
                    else:
                        shown = None
                elif pend == "Q" and _NET_STATE["down"]:
                    _thread.interrupt_main()
                    return
                elif pend == "C" and links:
                    pend = ""
                    if len(links) == 1:
                        clear()
                        copy(0)
                    else:
                        until, shown = time.time() + WAIT, None
                else:
                    pend = ""
                    if until:
                        shown = None
                    else:
                        clear()
                continue
            if ch == "\x08":
                pend = ""
                shown = None
                if until:
                    draw(int(until - time.time()) + 1)
                else:
                    clear()
                continue
            if until and ch.isdigit():
                pend = ch
                shown = None
            elif ch.lower() == "c" and links:
                pend = "C"
                prompt("C")
            elif ch.lower() == "q" and _NET_STATE["down"]:
                pend = "Q"
                prompt("Q")

    threading.Thread(target=run, daemon=True).start()


def banner():
    import shutil as _sh

    ip = get_lan_ips()[0][0]
    net = ip != "127.0.0.1"
    pc_link, lan_link = f"http://127.0.0.1:{PORT}", f"http://{ip}:{PORT}"
    can_copy = net and _can_copy_key()
    W = max(20, min(75, _sh.get_terminal_size((100, 30)).columns - 4))
    rule = f"  {LINE}{'─' * W}{RESET}"

    cols_now = _sh.get_terminal_size((100, 30)).columns
    print()
    if cols_now >= 63:
        for i, ln in enumerate(_ART):
            print(f"{_grad(i, len(_ART))}{BOLD}{ln}{RESET}")
    elif cols_now >= 44:
        leo = [ln[13:].rstrip() for ln in _ART[6:]]
        lw = max(len(x) for x in leo)
        padl = " " * max(2, (W + 4 - lw) // 2)
        label = "P  R  O  J  E  C  T"
        print(
            f"{padl}{' ' * ((lw - len(label)) // 2)}{_grad(0, 2)}{BOLD}{label}{RESET}"
        )
        print()
        for i, ln in enumerate(leo):
            print(f"{padl}{_grad(i, 6)}{BOLD}{ln}{RESET}")
    else:
        print(f"  {_grad(0, 2)}{BOLD}🦁 PROJECT LEO{RESET}")
    print()
    print(rule)
    if W >= 52:
        print(
            f"  {GOLD}{BOLD}{'Project Leo  ·  Local Network File Manager  ·  v' + LEO_VERSION:^{W}}{RESET}"
        )
    else:
        print(f"  {GOLD}{BOLD}{'Project Leo  ·  v' + LEO_VERSION:^{W}}{RESET}")
        print(f"  {GOLD}{'Local Network File Manager':^{W}}{RESET}")
    print(rule)
    print()

    def row(label, value):
        print(f"  {AMBER}◆{RESET}  {MUTED}{label:<12}{RESET}{value}")

    def fmt(b):
        if not b:
            return "?"
        for u, s in [
            (1 << 40, "TB"),
            (1 << 30, "GB"),
            (1 << 20, "MB"),
            (1 << 10, "KB"),
        ]:
            if b >= u:
                return f"{b / u:.1f} {s}"
        return f"{b} B"

    row("Root drive", f"{AMBER}{BOLD}{_DRIVE.root}{RESET}")
    drives = get_drives() if ALLOW_DRIVE_SWITCH else []
    if len(drives) > 1:
        parts = []
        for d in drives:
            if d["active"]:
                parts.append(
                    f"{AMBER}{BOLD}{d['letter']}{RESET} {MUTED}{fmt(d['free'])} free · root{RESET}"
                )
            else:
                parts.append(
                    f"{TEXT}{d['letter']}{RESET} {MUTED}{fmt(d['free'])} free{RESET}"
                )
        if cols_now >= 70:
            row("All drives", "    ".join(parts))
        else:
            row("All drives", ("\n" + " " * 17).join(parts))
    try:
        import PIL
    except ImportError:
        row("Thumbnails", f"{RED}OFF — Pillow is missing{RESET}")
        print(
            f'  {" " * 3} {" " * 12}{MUTED}"{sys.executable}" -m pip install pillow{RESET}'
        )

    print()
    print(rule)
    print()
    if not net:
        print(f"  {AMBER}{BOLD}On this PC only{RESET}")
        print(f"  {TEXT}{BOLD}{pc_link}{RESET}\n")
        print(
            f"  {RED}No network found.{RESET} {MUTED}Connect to Wi-Fi / LAN and restart Leo so other devices can open it.{RESET}"
        )
    else:
        lans = get_lan_ips()
        lan_link = f"http://{lans[0][0]}:{PORT}"
        print(f"  {AMBER}{BOLD}On this PC only{RESET}")
        print(f"  {TEXT}{BOLD}{pc_link}{RESET}")
        print(
            f"  {MUTED}Works only on this computer. Other devices can't use this address.{RESET}\n"
        )
        print(f"  {AMBER}{BOLD}On phones, tablets & other PCs{RESET}")
        if len(lans) == 1:
            print(f"  {TEXT}{BOLD}{lan_link}{RESET}")
            print(f"  {MUTED}Connect them to the same Wi-Fi as this PC.{RESET}")
        else:
            for n, (ipx, lab) in enumerate(lans, 1):
                print(
                    f"  {AMBER}{('C' + str(n)) if can_copy else ' ':<3}{RESET}{MUTED}{(lab or 'Network'):<10}{RESET}{TEXT}{BOLD}http://{ipx}:{PORT}{RESET}"
                )
            print(
                f"  {MUTED}Use the one on the same network as that device. Each has its own QR code below.{RESET}"
            )
        print()
        print(rule)
        print()
        steps = [
            (
                "Scan the QR code",
                [
                    "Point your phone camera at the code",
                    "for the network it is connected to.",
                ]
                if len(lans) > 1
                else ["Point your phone camera at the code."],
            )
        ]
        if can_copy:
            if len(lans) > 1:
                opts = [
                    f"{AMBER}{BOLD}C{n}{RESET}{MUTED}  {(lab or 'Network')[:9]:<9} {TEXT}{ipx}{RESET}"
                    for n, (ipx, lab) in enumerate(lans, 1)
                ]
                steps.append(
                    (
                        "Copy the link",
                        ["Press C, then a number:"]
                        + opts
                        + [
                            "Then paste it on the other device.",
                            "(Not Ctrl+C — that would stop Leo.)",
                        ],
                    )
                )
            else:
                steps.append(
                    (
                        "Copy the link",
                        [
                            "Press the letter C in this window,",
                            "then paste it on the other device.",
                            "(Not Ctrl+C — that would stop Leo.)",
                        ],
                    )
                )
        steps.append(
            ("Type it yourself", ["Enter the link in the browser's", "address bar."])
        )
        left = [
            f"{MUTED}{'Three' if len(steps) == 3 else 'Two'} ways to open it there{RESET}",
            "",
        ]
        for k, (title, subs) in enumerate(steps, 1):
            left.append(f"{AMBER}{BOLD}{k}{RESET}  {TEXT}{BOLD}{title}{RESET}")
            left += [f"   {MUTED}{t}{RESET}" for t in subs]
            left.append("")
        left.pop()
        cols = _sh.get_terminal_size((100, 30)).columns
        qlines = []
        try:
            import qr

            blocks = []
            for n, (ipx, lab) in enumerate(lans, 1):
                ql = qr.qr_terminal(f"http://{ipx}:{PORT}", border=3, indent="")
                w = _ansi_len(ql[0])
                head = f"{AMBER}{BOLD}{((lab or 'Network') + (f'  [C{n}]' if can_copy and len(lans) > 1 else '')):^{w}}{RESET}"
                foot = f"{MUTED}{ipx:^{w}}{RESET}"
                blocks.append(([head] + ql + [foot], w))
            GAP = 4
            total = sum(w for _b, w in blocks) + GAP * (len(blocks) - 1)
            if len(blocks) == 1 or total + 6 <= cols:
                h = max(len(b) for b, _w in blocks)
                for i in range(h):
                    row = []
                    for b, w in blocks:
                        row.append(b[i] if i < len(b) else " " * w)
                    qlines.append((" " * GAP).join(row))
            else:
                for n, (b, _w) in enumerate(blocks):
                    if n:
                        qlines.append("")
                    qlines += b
        except Exception as e:
            qlines = []
            print(
                f"  {RED}QR not shown: {e}{RESET}  {MUTED}(qr.py must be next to server.py){RESET}\n"
            )
        LW = 42
        qw = max((_ansi_len(q) for q in qlines), default=0)
        if qlines and cols >= LW + qw + 6:
            padded = [""] * max(0, (len(qlines) - len(left)) // 2) + left
            for i in range(max(len(padded), len(qlines))):
                l = padded[i] if i < len(padded) else ""
                q = qlines[i] if i < len(qlines) else ""
                print("  " + l + " " * (LW - _ansi_len(l)) + "  " + q)
        else:
            for l in left:
                print("  " + l)
            if qlines:
                print()
                for q in qlines:
                    print("    " + q)

    print()
    print(rule)
    print(f"  {MUTED}Press {AMBER}Ctrl+C{MUTED} to stop{RESET}")
    print(rule)
    print()
    for msg in ["Starting…", "Loading files…", "Almost ready…"]:
        sys.stdout.write(f"\r  {AMBER}{msg}{RESET}{' ' * 12}")
        sys.stdout.flush()
        time.sleep(0.3)
    print(f"\r  {GREEN}{BOLD}✓ Leo is live on port {PORT}{RESET}{' ' * 20}\n")
    print(rule)
    print(f"  {MUTED}Request log{RESET}")
    print(rule)
    _COPY_LINKS[:] = [(lab, f"http://{ipx}:{PORT}") for ipx, lab in lans] if net else []
    _NET_STATE["down"] = not net
    if _can_copy_key():
        _start_copy_key(_COPY_LINKS)


_MEDIA_MIME_ALIASES = {
    ".wav": ("audio/x-wav", "audio/wave"),
    ".wave": ("audio/x-wav", "audio/wave"),
    ".bwf": ("audio/x-wav", "audio/wave"),
    ".aif": ("audio/x-aiff",),
    ".aiff": ("audio/x-aiff",),
    ".aifc": ("audio/x-aiff",),
    ".flac": ("audio/x-flac",),
    ".m4a": ("audio/x-m4a",),
    ".m4v": ("video/x-m4v",),
}
_NEIGHBOR_SLOT = threading.BoundedSemaphore(1)
_HOST_SAMPLE_LOCK = threading.Lock()
_HOST_SAMPLE = (float("-inf"), None, "host-unknown")


def _read_host_load():
    if os.name != "nt":
        return None, None
    import ctypes

    class MemoryStatus(ctypes.Structure):
        _fields_ = [
            ("length", ctypes.c_uint32),
            ("load", ctypes.c_uint32),
            ("sizes", ctypes.c_uint64 * 7),
        ]

    memory = MemoryStatus()
    memory.length = ctypes.sizeof(memory)
    kernel = ctypes.windll.kernel32
    load = memory.load if kernel.GlobalMemoryStatusEx(ctypes.byref(memory)) else None
    idle, system, user = (ctypes.c_uint64() for _ in range(3))
    ticks = None
    if kernel.GetSystemTimes(
        ctypes.byref(idle), ctypes.byref(system), ctypes.byref(user)
    ):
        ticks = (idle.value, system.value + user.value)
    return load, ticks


def _optional_preview_reason(link):
    global _HOST_SAMPLE
    with _FG_COND:
        if _FG_ACTIVE:
            return "foreground-active"
    if link != "ready":
        return (
            link
            if link in ("active-transfer", "save-data", "unstable", "slow")
            else "link-unknown"
        )
    if _MEDIA.closed or not _MEDIA.complete or _MEDIA.slab in (None, 0):
        return "storage-unavailable"
    now = time.monotonic()
    if not _HOST_SAMPLE_LOCK.acquire(blocking=False):
        return "host-sampling"
    try:
        checked, previous, reason = _HOST_SAMPLE
        if now - checked >= 10:
            try:
                memory, ticks = _read_host_load()
            except (OSError, AttributeError):
                memory, ticks = None, None
            reason = "host-unknown"
            if memory is not None and memory >= 90:
                reason = "memory-pressure"
            elif memory is not None and ticks and previous and now - checked <= 90:
                idle, total = ticks[0] - previous[0], ticks[1] - previous[1]
                if 0 <= idle <= total and total > 0:
                    reason = "cpu-pressure" if idle * 10 <= total else "allow"
            _HOST_SAMPLE = (now, ticks, reason)
        return reason
    finally:
        _HOST_SAMPLE_LOCK.release()


def _audio_decision(full, container, track, headers):
    if headers.get("X-Leo-Media-Error") == "2":
        return "retry-existing-after-network-error"
    if headers.get("X-Leo-Media-Error") in ("3", "4"):
        return "existing-fallback-after-error"
    ext = os.path.splitext(full)[1].lower()
    containers = container.lower().split(",")
    probe = headers.get("X-Leo-Audio-Probe", "")
    codec = track["codec"]
    if ext == ".webm" and "webm" in containers:
        codecs = ("opus", "vorbis")
    elif ext in (".mp4", ".m4v") and "mp4" in containers:
        codecs = ("aac", "ac3", "eac3", "alac")
        if codec == "aac" and track.get("profile", "").upper() != "LC":
            return "unknown-profile"
    else:
        return "unknown-container"
    if (
        codec not in codecs
        or len(probe) != len(codecs)
        or any(c not in "pmnu" for c in probe)
    ):
        return "unknown-codec"
    support = probe[codecs.index(codec)]
    if support == "p" and track["n"] == 0:
        return "prefer-direct"
    if support == "n" and headers.get("X-Leo-Prepared-Audio") == "p":
        return "prepared-audio-on-request"
    return "existing-selection"


def _defer_preview(handler, reason):
    handler.send_response(204)
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Leo-Decision", reason)
    handler.end_headers()


_AUTH_PATHS = {"/api/login", "/api/logout"}


class _TrackedWriter:
    def __init__(self, inner, owner):
        self._inner, self._owner = inner, owner

    def write(self, data):
        try:
            r = self._inner.write(data)
            self._owner._rq_prog = time.monotonic()
            return r
        except OSError:
            self._owner._rq_cancel = True
            raise

    def flush(self):
        try:
            return self._inner.flush()
        except OSError:
            self._owner._rq_cancel = True
            raise

    def __getattr__(self, name):
        return getattr(self._inner, name)


class LeoHandler(BaseHTTPRequestHandler):
    timeout = 120
    disable_nagle_algorithm = True
    _rq_t0 = None
    _rq_status = None
    _rq_cancel = False
    _rq_prog = 0.0

    def setup(self):
        super().setup()
        self.wfile = _TrackedWriter(self.wfile, self)

    def handle_one_request(self):
        self._rq_t0, self._rq_status, self._rq_cancel = None, None, False
        self._rq_note = None
        self._act_key = None
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self._rq_cancel = True
            self.close_connection = True
        finally:
            self._rq_emit()

    def _rq_emit(self):
        if self._rq_t0 is None:
            return
        try:
            parsed = urlparse(getattr(self, "path", "") or "")
            if _act_end(
                self,
                unquote(parsed.path),
                parsed.query,
                self._rq_status,
                self._rq_cancel,
            ):
                self._rq_t0 = None
                return
            note = getattr(self, "_rq_note", None)
            info = (
                ((note[0], note[2]), note[1])
                if note
                else _rq_describe(
                    getattr(self, "command", None) or "HTTP",
                    unquote(parsed.path),
                    parsed.query,
                    self._rq_status,
                    self._rq_cancel,
                )
            )
            if info:
                outcome, what = info
                _LOGQ.put_nowait(
                    (
                        self.address_string(),
                        getattr(self, "command", None) or "HTTP",
                        what,
                        outcome,
                        time.monotonic() - self._rq_t0,
                    )
                )
        except Exception:
            pass
        self._rq_t0 = None

    def log_request(self, code="-", size="-"):
        try:
            self._rq_status = int(code)
        except (TypeError, ValueError):
            pass

    _BROWSER_CACHE_PATHS = frozenset(("/api/thumb", "/api/preview", "/api/cover"))

    def parse_request(self):
        self._rq_t0 = time.monotonic()
        self._api_cache_control = "no-store"
        self._request_path = ""
        if not super().parse_request():
            return False
        try:
            _act_begin(self)
        except Exception:
            self._act_key = None
        host = self.headers.get("Host", "")
        scheme = "https" if isinstance(self.connection, ssl.SSLSocket) else "http"
        try:
            address = urlparse("//" + host)
            local, port = self.connection.getsockname()[:2]
            names = {
                local.lower(),
                "localhost",
                socket.gethostname().lower(),
                socket.gethostname().lower() + ".local",
            }
            if (
                len(self.headers.get_all("Host", [])) != 1
                or address.hostname not in names
                or address.netloc != host
                or address.username is not None
                or (address.port or (443 if scheme == "https" else 80)) != port
            ):
                raise ValueError()
            origin = self.headers.get("Origin")
            path = self._request_path = unquote(urlparse(self.path).path)
            write = (
                self.command in ("POST", "PATCH", "DELETE") or path == "/api/vsubprep"
            )
            if (
                self.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site")
                or (origin and origin.lower() != scheme + "://" + host.lower())
                or (write and not origin and self.headers.get("X-Leo-Request") != "1")
            ):
                self.send_json({"error": "Same-origin request required"}, 403)
                return False
            lengths = self.headers.get_all("Content-Length", [])
            if (
                self.headers.get("Transfer-Encoding")
                or len(lengths) > 1
                or (lengths and not re.fullmatch(r"[0-9]{1,18}", lengths[0]))
            ):
                raise ValueError()
            limit = 8192 if path in _AUTH_PATHS else 1048576
            if path != "/api/upload" and lengths and int(lengths[0]) > limit:
                self.send_json({"error": "Request too large"}, 413)
                return False
        except (ValueError, UnicodeError):
            self.send_json({"error": "Invalid request"}, 400)
            return False
        return True

    def send_header(self, keyword, value):
        if keyword.lower() == "cache-control" and getattr(
            self, "_request_path", ""
        ).startswith("/api/"):
            if value.lower() == "no-store":
                self._api_cache_control = "no-store"
            elif (
                getattr(self, "_request_path", "") in self._BROWSER_CACHE_PATHS
                and getattr(self, "command", "") == "GET"
                and getattr(_MEDIA, "slab", None) == 0
            ):
                self._api_cache_control = value
            return
        super().send_header(keyword, value)

    def end_headers(self):
        if getattr(self, "_request_path", "").startswith("/api/"):
            cache_control = getattr(self, "_api_cache_control", "no-store")
            if (
                getattr(self, "_request_path", "") not in self._BROWSER_CACHE_PATHS
                or getattr(self, "command", "") != "GET"
                or getattr(_MEDIA, "slab", None) != 0
                or cache_control == "no-store"
            ):
                cache_control = "no-store"
            super().send_header("Cache-Control", cache_control)
            self.send_header("Content-Security-Policy", "sandbox; default-src 'none'")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    def _cookie(self, name):
        try:
            jar = SimpleCookie(self.headers.get("Cookie", ""))
            return jar[name].value if name in jar and len(jar[name].value) == 64 else ""
        except (CookieError, ValueError):
            return ""

    def get_token(self):
        return self._cookie("leo_session")

    def _set_cookie(self, name, value, age=None):
        flags = "; Path=/; HttpOnly; SameSite=Strict"
        if isinstance(self.connection, ssl.SSLSocket):
            flags += "; Secure"
        if age is not None:
            flags += "; Max-Age=" + str(age)
        self.send_header("Set-Cookie", name + "=" + value + flags)

    def auth_check(self):
        if _AUTH.valid(self.get_token(), self.client_address[0]):
            return True
        self.send_json({"error": "Unauthorized", "auth": False}, 401)
        return False

    def _auth_request(self, path):
        token, device = self.get_token(), ""
        try:
            if self.headers.get_content_type() != "application/json":
                self.send_json({"error": "JSON required"}, 415)
                return
            length = int(self.headers.get("Content-Length", 0))
            self.connection.settimeout(8)
            raw_body = self.rfile.read(length)
            if len(raw_body) != length:
                raise ValueError()
            body = json.loads(raw_body)
            if not isinstance(body, dict):
                raise ValueError()
            if path == "/api/login":
                user, password = body.get("username"), body.get("password")
                if not valid_user(user) or not valid_secret(password):
                    raise ValueError()
                if not _AUTH.limiter.enter(self.client_address[0]):
                    self.send_json({"error": "Please wait before trying again"}, 429)
                    return
                try:
                    verified = _AUTH.verify(user, password)
                finally:
                    _AUTH.limiter.active.release()
                if not verified:
                    self.send_json({"error": "Invalid username or password"}, 401)
                    return
            if path == "/api/logout":
                _AUTH.logout(token, device)
                session, age = "", 0
            else:
                session, age = _AUTH.login(token, self.client_address[0])
            self.send_response(200)
            self._set_cookie("leo_session", session, age)
            self._set_cookie("leo_device", "", 0)
            result = b'{"success":true}'
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(result)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(result)
        except (ValueError, TypeError, RecursionError):
            self.send_json({"error": "Invalid authentication input"}, 400)
        except (OSError, StoreError):
            self.send_json({"error": "Authentication storage unavailable"}, 503)

    def serve_login(self):
        path = os.path.join(BASE_DIR, "login.html")
        if not os.path.isfile(path):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(b"<h1>Login page missing</h1>")
            return
        with open(path, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.end_headers()
        try:
            self.wfile.write(body)
            self.wfile.flush()
        except:
            pass

    def log_message(self, fmt, *args):
        pass

    def send_fileobj(self, f, size, mime, filename):
        with f:
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(size))
            self.send_header("Content-Disposition", _content_disp(filename))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            try:
                if _stream_range(self, f, size):
                    self.wfile.flush()
            except OSError:
                self.close_connection = True

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
            self.wfile.flush()
        except:
            pass

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    _ASSET_MIME = {
        ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".woff2": "font/woff2",
        ".woff": "font/woff",
        ".png": "image/png",
        ".ico": "image/x-icon",
        ".svg": "image/svg+xml",
    }

    def serve_asset(self, rel):
        root = os.path.realpath(os.path.join(BASE_DIR, "assets"))
        full = os.path.realpath(os.path.join(root, rel.replace("/", os.sep)))
        mime = self._ASSET_MIME.get(os.path.splitext(full)[1].lower())
        if not mime or not full.startswith(root + os.sep) or not os.path.isfile(full):
            self.send_json({"error": "Not found"}, 404)
            return
        with open(full, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=2592000")
        self.end_headers()
        try:
            self.wfile.write(body)
            self.wfile.flush()
        except:
            pass

    def serve_manifest(self):
        data = {
            "name": "Project Leo",
            "short_name": "Leo",
            "start_url": "/",
            "scope": "/",
            "display": "standalone",
            "background_color": "#0d0d0f",
            "theme_color": "#0d0d0f",
            "icons": [
                {
                    "src": "/assets/logos/project-leo.svg",
                    "sizes": "any",
                    "type": "image/svg+xml",
                    "purpose": "any",
                },
                {
                    "src": "/assets/logos/leo-192.png",
                    "sizes": "192x192",
                    "type": "image/png",
                    "purpose": "any",
                },
                {
                    "src": "/assets/logos/leo-512.png",
                    "sizes": "512x512",
                    "type": "image/png",
                    "purpose": "any",
                },
            ],
        }
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/manifest+json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        try:
            self.wfile.write(body)
            self.wfile.flush()
        except:
            pass

    def serve_static(self, filename, mime):
        path = os.path.join(BASE_DIR, filename)
        try:
            f = open(path, "rb")
        except OSError:
            self.send_json({"error": "Not found"}, 404)
            return
        with f:
            st = os.fstat(f.fileno())
            etag = '"%x-%x"' % (int(st.st_mtime), st.st_size)
            if self.headers.get("If-None-Match") == etag:
                self.send_response(304)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                return
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            for i in range(0, len(body), 8192):
                self.wfile.write(body[i : i + 8192])
            self.wfile.flush()
        except:
            pass

    def _range_response(self, size, viewer=False, etag=None):
        ranges = self.headers.get_all("Range", [])
        header = ranges[0] if len(ranges) == 1 else None
        if header and self.headers.get("If-Range", "").strip() not in ("", etag):
            header = None
        status, start, length = _byte_range(header, size, viewer)
        self.send_response(status)
        self.send_header("Content-Length", str(length))
        if status == 416:
            self.send_header("Content-Range", f"bytes */{size}")
        elif status == 206:
            self.send_header(
                "Content-Range", f"bytes {start}-{start + length - 1}/{size}"
            )
        return status, start, length

    def serve_ranged(
        self, fpath, mime, cc="private, max-age=3600", *, viewer=False, attachment=False
    ):
        try:
            f = open(fpath, "rb", buffering=0)
        except OSError:
            self.send_json({"error": "Not found"}, 404)
            return
        with f:
            st = os.fstat(f.fileno())
            etag = '"%x-%x-%x-%x-%x"' % _file_identity(st)
            inm = self.headers.get("If-None-Match", "")
            if inm == "*" or etag in [tag.strip() for tag in inm.split(",")]:
                self.send_response(304)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", cc)
                self.end_headers()
                return
            media = (not attachment) and (
                str(mime).startswith("video/") or str(mime).startswith("audio/")
            )
            keep = (
                (media or (attachment and self.headers.get("Range")))
                and self.command == "GET"
                and self.request_version == "HTTP/1.1"
                and self.headers.get("Connection", "").lower() != "close"
            )
            if keep:
                self.protocol_version = "HTTP/1.1"
            status, start, length = self._range_response(st.st_size, viewer, etag)
            if keep:
                self.send_header(
                    "Connection", "keep-alive" if status in (200, 206) else "close"
                )
            self.send_header("Content-Type", mime)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", cc)
            self.send_header("ETag", etag)
            if attachment:
                self.send_header(
                    "Content-Disposition", _content_disp(os.path.basename(fpath))
                )
                self.send_header("Last-Modified", self.date_time_string(st.st_mtime))
            self.end_headers()
            if status == 416:
                self.__dict__.pop("protocol_version", None)
                return
            if keep and status in (200, 206):
                self.close_connection = False
            try:
                f.seek(start)
                if _stream_range(
                    self,
                    f,
                    length,
                    262144
                    if attachment
                    else 524288
                    if media or str(mime).startswith("image/")
                    else 65536,
                    media,
                ):
                    self.wfile.flush()
            except OSError:
                self.close_connection = True
            finally:
                self.__dict__.pop("protocol_version", None)

    def serve_stream_link(self, p):
        parts = p.split("/", 3)
        tok = parts[2] if len(parts) > 2 else ""
        ent = _STREAM_TOK.get(tok) if re.fullmatch("[0-9a-f]{32}", tok) else None
        if (
            not ent
            or ent[1] <= time.time()
            or not os.path.isfile(ent[0])
            or not _shareable(ent[0])
        ):
            self.send_json({"error": "Link expired"}, 404)
            return
        self.serve_ranged(ent[0], get_mime(ent[0]), "private, no-store")

    def serve_sub_window(self, window, ahead):
        stream = _vs_stream(window, ahead)
        try:
            try:
                first = next(stream)
            except BlockingIOError:
                self.send_json({"error": "The server is busy.", "retry": True}, 503)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            self.connection.settimeout(8)
            self.wfile.write(first)
            self.wfile.flush()
            for chunk in stream:
                self.wfile.write(chunk)
                self.wfile.flush()
        except (OSError, StopIteration):
            self.close_connection = True
        finally:
            stream.close()

    def serve_audio_stream(self, full, n, token, qs):
        def fail(reason, status):
            _as_reason(token, reason)
            self.send_json({"error": reason}, status)

        exe = _ffmpeg_exe()
        if not exe:
            fail("FFmpeg is unavailable on the server.", 501)
            return
        info = media_info(full)
        track = next((a for a in info.get("audio", ()) if a["n"] == n), None)
        if not track:
            fail("The selected audio track is unavailable.", 404)
            return
        music = os.path.splitext(full)[1].lower() in _MUSIC_EXTS and not info.get(
            "moving_video"
        )
        mode = qs.get("mode", [""])[0]
        try:
            if mode not in _as_modes(track, music, _track_caps(exe)):
                fail(
                    "This audio conversion is unavailable for the selected track.", 415
                )
                return
            pos = float(qs.get("start", ["0"])[0])
            if not 0 <= pos < float("inf") or (
                info.get("duration") and pos > info["duration"]
            ):
                raise ValueError()
        except (ValueError, OverflowError):
            fail("Invalid audio playback position or unavailable codec.", 400)
            return
        except (OSError, subprocess.TimeoutExpired):
            fail("FFmpeg could not report its audio capabilities.", 503)
            return
        with _VS_LOCK:
            pressure = _vs_pressure()
        level = (
            3
            if not music
            or pressure
            or len(_AS_LIVE) >= 2
            or (track["channels"] or 0) > 2
            else 5
        )
        opus = mode in ("opus", "copy-opus")
        flac_out = "flac" in mode
        quick = (not music) and info.get("container", "").startswith(
            ("matroska", "mov,mp4", "avi", "flv")
        )
        cmd = _as_command(
            exe, full, track, mode, pos, level, None if opus else 4, quick
        )
        sid = proc = watchdog = reader = None
        stopped = threading.Event()
        sent = False
        errors = bytearray()
        timed_out = threading.Event()
        writing = [0.0]
        try:
            sid, proc = _as_start(cmd, token)
            if not proc:
                fail("The server is busy streaming other audio tracks.", 503)
                return
            with _AS_LOCK:
                entry = _AS_LIVE.get(sid)
            if not entry:
                return
            stamp_ready = threading.Event()
            packet_offset = []

            def drain():
                unit = 0
                try:
                    while line := proc.stderr.readline(4096):
                        if mode.startswith("copy-") and line.startswith(b"#tb"):
                            m = re.search(rb"(\d+)/(\d+)", line)
                            if m and int(m[2]):
                                unit = int(m[1]) / int(m[2])
                        elif unit and line.startswith(b"0,"):
                            packet_offset.append(int(line.split(b",")[2]) * unit)
                            stamp_ready.set()
                        elif not line.startswith(b"#"):
                            errors.extend(line[: max(0, 8192 - len(errors))])
                except (ValueError, IndexError, OSError):
                    pass
                finally:
                    stamp_ready.set()

            def watch():
                import select

                while not stopped.wait(2):
                    now = time.monotonic()
                    if writing[0]:
                        feedback = entry["clock"]
                        stuck = now - writing[0] > (
                            900 if feedback and now - feedback[0] <= 90 else 90
                        )
                    else:
                        stuck = now - last_progress > (45 if sent else 20)
                    if stuck:
                        timed_out.set()
                        _as_kill(proc)
                        try:
                            self.connection.shutdown(socket.SHUT_RDWR)
                        except OSError:
                            pass
                        return
                    if not isinstance(self.connection, ssl.SSLSocket):
                        try:
                            readable, _, _ = select.select([self.connection], [], [], 0)
                            if readable and not self.connection.recv(
                                1, socket.MSG_PEEK
                            ):
                                _as_kill(proc)
                                return
                        except OSError:
                            _as_kill(proc)
                            return

            reader = threading.Thread(target=drain, daemon=True)
            reader.start()
            last_progress = time.monotonic()
            watchdog = threading.Thread(target=watch, daemon=True)
            watchdog.start()
            self.connection.settimeout(20 if opus else None)
            try:
                self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except OSError:
                pass
            self.connection.setsockopt(
                socket.SOL_SOCKET,
                socket.SO_SNDBUF,
                1048576 if flac_out else 65536 if opus else 262144,
            )
            if opus:
                chunks = _as_pages(proc.stdout)
            elif flac_out:
                chunks = _as_blocks(proc.stdout)
            else:
                chunks = ((b, 0) for b in iter(lambda: proc.stdout.read(65536), b""))
            started = time.monotonic()
            for chunk, seconds in chunks:
                last_progress = time.monotonic()
                if not sent and mode in ("copy-opus-webm", "copy-opus-mp4"):
                    marker = b"dOps" if mode.endswith("mp4") else b"OpusHead"
                    while (
                        chunk.find(marker) < 0 or len(chunk) < chunk.find(marker) + 12
                    ) and len(chunk) < 65536:
                        more = proc.stdout.read(8192)
                        if not more:
                            break
                        chunk += more
                if not sent:
                    if mode.startswith("copy-") and token:
                        if not stamp_ready.wait(4) or not packet_offset:
                            fail("FFmpeg could not establish the audio timestamp.", 502)
                            return
                        skip = 0
                        if mode.startswith("copy-opus"):
                            mp4 = mode.endswith("mp4")
                            at = chunk.find(b"dOps" if mp4 else b"OpusHead")
                            if at >= 0:
                                offset = at + (6 if mp4 else 10)
                                skip = (
                                    int.from_bytes(
                                        chunk[offset : offset + 2],
                                        "big" if mp4 else "little",
                                    )
                                    / 48000
                                )
                        with _AS_LOCK:
                            _AS_ORIGINS[token] = max(0, pos + packet_offset[0] + skip)
                            if len(_AS_ORIGINS) > 256:
                                _AS_ORIGINS.popitem(last=False)
                    self.protocol_version = "HTTP/1.1"
                    self.close_connection = True
                    self.send_response(200)
                    self.send_header("Connection", "close")
                    self.send_header("Content-Type", _AS_OUTPUT[mode][1])
                    self.send_header("Cache-Control", "private, no-store")
                    self.send_header("Accept-Ranges", "none")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    sent = True
                while opus and seconds > 0 and proc.poll() is None:
                    now = last_progress = time.monotonic()
                    feedback = entry["clock"]
                    if feedback:
                        stamp, played, rate, health = feedback
                        if now - stamp > (900 if not rate else 300):
                            raise TimeoutError("Audio client stopped responding.")
                        lead = (10 if _VS_PRESSURE else 16 if health < 4 else 12) * max(
                            1, rate
                        )
                        ahead = seconds - played - min(now - stamp, 120) * rate - lead
                    else:
                        ahead = seconds - (now - started) * 4 - 12
                    if ahead <= 0:
                        break
                    entry["wake"].wait(min(ahead, 1))
                    entry["wake"].clear()
                writing[0] = time.monotonic()
                self.wfile.write(
                    b"".join((f"{len(chunk):x}\r\n".encode(), chunk, b"\r\n"))
                )
                writing[0] = 0.0
                last_progress = time.monotonic()
            proc.wait()
            reader.join()
            if timed_out.is_set() or proc.returncode or not sent:
                reason = (
                    "Audio loading timed out."
                    if timed_out.is_set()
                    else _track_failure(errors.decode("utf8", "replace"))
                )
                _as_reason(token, reason)
                if not sent:
                    fail(reason, 502)
                self.close_connection = True
            else:
                self.wfile.write(b"0\r\n\r\n")
        except TimeoutError:
            self.close_connection = True
            if sent:
                _as_reason(token, "Audio loading timed out.")
            else:
                fail("Audio loading timed out.", 503)
        except ValueError:
            self.close_connection = True
            if sent:
                _as_reason(token, "The track contains invalid or corrupted data.")
            else:
                fail("Audio streaming could not start.", 503)
        except OSError:
            self.close_connection = True
            if not sent:
                fail("Audio streaming could not start.", 503)
        finally:
            stopped.set()
            if watchdog:
                watchdog.join()
            if proc:
                _as_kill(proc)
                proc.wait()
                if reader:
                    reader.join()
                proc.stdout.close()
                proc.stderr.close()
                _as_unregister(sid)

    def do_GET(self):
        key = None
        fg = bg = False
        try:
            _pr = urlparse(self.path)
            _pp = unquote(_pr.path)
            if _pp.startswith("/s/"):
                _ent = _STREAM_TOK.get(
                    _pp.split("/", 3)[2] if _pp.count("/") >= 2 else ""
                )
                if _ent:
                    key = _busy_key(_ent[0])
            elif _pp in _BUSY_ROUTES:
                _q = parse_qs(_pr.query)
                _full = safe_path(
                    _q.get("path", [""])[0],
                    _context_for(
                        self.headers.get("X-Leo-Drive") or _q.get("drive", [""])[0]
                    ),
                )
                if _full:
                    key = _busy_key(_full)
                if _pp == "/api/view":
                    fg = os.path.splitext(_full or "")[1].lower() in _FG_EXTS
                elif _pp == "/api/preview":
                    fg = self.headers.get("X-Leo-Preview-Intent") != "neighbor"
                elif _pp == "/api/thumb":
                    bg = True
                elif _pp == "/api/cover":
                    bg = _q.get("w", ["0"])[0].isdigit() and 0 < int(_q["w"][0]) <= 300
        except Exception:
            key = None
        owner = self.client_address[0] if self.client_address else None
        if key and _pp == "/api/download":
            owner = _DL
        elif key and _pp.startswith("/s/"):
            owner = _STREAM
            self._rq_prog = time.monotonic()
        if bg and not _bg_wait(self.connection):
            self.close_connection = True
            return
        if key:
            _busy_add(key, 1, owner, self)
        if fg:
            _fg_enter()
        try:
            self._do_GET()
        finally:
            if fg:
                _fg_leave()
            if key:
                _busy_add(key, -1, owner, self)

    def _pin(self, parsed):
        label = self.headers.get("X-Leo-Drive") or ""
        if not label:
            try:
                label = parse_qs(parsed.query).get("drive", [""])[0]
            except Exception:
                label = ""
        return _context_for(label)

    def _do_GET(self):
        parsed = urlparse(self.path)
        context = self._pin(parsed)
        p = unquote(parsed.path)

        if p.startswith(("/core/", "/credentials/")):
            self.send_json({"error": "Not found"}, 404)
            return
        if p == "/login" or p == "/login.html":
            if _AUTH.valid(self.get_token(), self.client_address[0]):
                self.send_response(302)
                self.send_header("Location", "/")
                self.send_header("Content-Length", "0")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                return
            self.serve_login()
            return

        if p.startswith("/assets/"):
            self.serve_asset(p[len("/assets/") :])
            return
        if p == "/favicon.ico":
            self.serve_asset("logos/favicon.ico")
            return
        if p == "/manifest.webmanifest":
            self.serve_manifest()
            return

        if p in ("/app.css", "/login.css"):
            self.serve_static("app.css", "text/css; charset=utf-8")
            return
        if p == "/viewer.css":
            self.serve_static("viewer.css", "text/css; charset=utf-8")
            return

        if p.startswith("/s/"):
            self.serve_stream_link(p)
            return

        token = self.get_token()
        ip = self.client_address[0]
        if not _AUTH.valid(token, ip):
            if not p.startswith("/api/") and p not in ("/app.js", "/viewer.js"):
                self.serve_login()
                return
            self.send_json({"error": "Unauthorized", "auth": False}, 401)
            return

        if p == "/" or p == "/index.html":
            self.serve_static("index.html", "text/html; charset=utf-8")
            return
        if p == "/app.js":
            self.serve_static("app.js", "application/javascript; charset=utf-8")
            return
        if p == "/viewer.js":
            self.serve_static("viewer.js", "application/javascript; charset=utf-8")
            return

        if p == "/api/viewing":
            q = parse_qs(parsed.query)
            full = safe_path(q.get("path", [""])[0], context)
            if full:
                _view_lease(full, self.client_address[0], q.get("end") != ["1"])
            self.send_json({})
            return
        if p == "/api/ping":
            self.send_json({"ok": True, "boot": _BOOT, "ip": self.client_address[0]})
            return
        if p == "/api/zipstatus":
            did = parse_qs(parsed.query).get("id", [""])[0][:40]
            job = _ZIP_JOBS.get(did)
            if not job:
                self.send_json({"state": "unknown"})
                return
            job["poll"] = time.time()
            if job["state"] == "ready" and job.get("drop_at"):
                job["drop_at"] = max(job["drop_at"], time.time() + 120)
            self.send_json(
                {
                    "state": job["state"],
                    "files": job["files"],
                    "files_done": job["files_done"],
                    "bytes_total": job["bytes_total"],
                    "bytes_done": job["bytes_done"],
                    "size": job["size"],
                    "name": job["name"],
                    "cur": job["cur"],
                    "skipped": job["skipped"],
                    "error": job["error"],
                    "ahead": _ZIP_GOV.ahead(job) if job["state"] == "queued" else 0,
                    "reading": len(job.get("readers", ())),
                    "paused": bool(job.get("paused")),
                }
            )
            return

        if p == "/api/myip":
            self.send_json({"ip": self.client_address[0]})
            return

        if p == "/api/info":
            disk = {"total": 0, "used": 0, "free": 0}
            try:
                import shutil as _sh

                du = _sh.disk_usage(context.root)
                disk = {"total": du.total, "used": du.used, "free": du.free}
            except:
                pass
            local_ip = self.connection.getsockname()[0]
            if local_ip.startswith("::ffff:"):
                local_ip = local_ip[7:]
            if local_ip in ("::1", "0.0.0.0", ""):
                local_ip = "127.0.0.1"
            is_local = local_ip.startswith("127.")
            self.send_json(
                {
                    "hostname": socket.gethostname(),
                    "ip": local_ip,
                    "network": "This PC" if is_local else get_net_label(local_ip),
                    "port": PORT,
                    "drive": context.drive,
                    "root": context.root,
                    "disk": disk,
                    "ffmpeg": bool(_ffmpeg_exe()),
                }
            )
            return

        if p == "/api/drives":
            self.send_json({"drives": get_drives(context=context)})
            return

        if p == "/api/propsstatus":
            self.send_json(props_status(parse_qs(parsed.query).get("job", [""])[0]))
            return

        if p == "/api/files":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            if full is None:
                self.send_json({"error": "Access denied"}, 403)
                return
            try:
                if parse_qs(parsed.query).get("fresh"):
                    _known_folders(refresh=True)
                items = []
                source_refs = []
                _names = sorted(os.listdir(full))
                if len(_DIR_CACHE) > 200:
                    _DIR_CACHE.clear()
                _DIR_CACHE[full] = (
                    time.time(),
                    {name.lower(): name for name in _names},
                )
                for name in _names:
                    if name.lower().endswith(".leopart"):
                        with _UP_LOCK:
                            if _upload_key(os.path.join(full, name)) not in _UP_ACTIVE:
                                _sweep_dir(full, (name,))
                for name in _names:
                    if name.lower().endswith(".leopart"):
                        continue
                    fp = os.path.join(full, name)
                    if not _shareable(fp):
                        continue
                    try:
                        st = os.stat(fp)
                        isd = stat.S_ISDIR(st.st_mode)
                        if not isd:
                            source = _cache_owner(fp, st)
                            if source:
                                source_refs.append(source)
                        pi = _protect_info(fp, context, directory=isd)
                        items.append(
                            {
                                "name": name,
                                "is_dir": isd,
                                "size": 0 if isd else st.st_size,
                                "modified": st.st_mtime,
                                "prot": pi[0] if pi else "",
                                "ver": "%x-%x-%x-%x-%x"
                                % (
                                    st.st_dev,
                                    st.st_ino,
                                    st.st_mtime_ns,
                                    st.st_ctime_ns,
                                    st.st_size,
                                ),
                            }
                        )
                    except:
                        pass
                _MEDIA.source_versions(source_refs, verify=False)
                self.send_json(
                    {"path": rel, "items": items, "locked": _write_block(full, context)}
                )
            except Exception as e:
                self.send_json(
                    {"error": _list_reason(e, full, context)},
                    403 if isinstance(e, PermissionError) else 500,
                )
            return

        if p == "/api/audiometa":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            if full is None or not os.path.isfile(full):
                self.send_json({"error": "Not found"}, 404)
                return
            self.send_json(audio_meta(full, fresh=True))
            return

        if p == "/api/lyrics":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            if full is None or not os.path.isfile(full):
                self.send_json({"error": "Not found"}, 404)
                return
            self.send_json(audio_lyrics(full))
            return

        if p == "/api/cover":
            qs = parse_qs(parsed.query)
            full = safe_path(qs.get("path", [""])[0], context)
            if full is None or not os.path.isfile(full):
                self.send_json({"error": "Not found"}, 404)
                return
            if not audio_support(full)["ok"]:
                self.send_json({"error": "Unsupported audio"}, 404)
                return
            try:
                w = max(0, min(2400, int(qs.get("w", ["0"])[0])))
            except ValueError:
                w = 0
            want_orig = qs.get("full", ["0"])[0] == "1"
            want_raw = qs.get("raw", ["0"])[0] == "1"
            if want_orig and not want_raw:
                w = _COV_WEB_MAX if w <= 0 else min(w, _COV_WEB_MAX)
            etag = cover_etag(full, -1 if want_raw else w, want_orig or want_raw)
            if etag and self.headers.get("If-None-Match") == etag:
                self.send_response(304)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", "private, no-cache")
                self.end_headers()
                return
            try:
                cov = (
                    audio_cover_raw(full)
                    if want_raw
                    else audio_cover(full, w, orig=want_orig)
                )
            except _CoverBusy:
                body = b'{"error": "Artwork is busy, retry"}'
                self.send_response(503)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Retry-After", "2")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                try:
                    self.wfile.write(body)
                except Exception:
                    pass
                return
            if not cov:
                self.send_json({"error": "No cover"}, 404)
                return
            self.send_response(200)
            image_type = (
                cov[0]
                if cov[0]
                in ("image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp")
                else "application/octet-stream"
            )
            self.send_header("Content-Type", image_type)
            self.send_header("Content-Length", str(len(cov[1])))
            if etag:
                self.send_header("ETag", etag)
            self.send_header("Cache-Control", "private, no-cache")
            self.end_headers()
            try:
                self.wfile.write(cov[1])
                self.wfile.flush()
            except Exception:
                pass
            return

        if p == "/speedtest":
            body = SPEEDTEST_HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                self.wfile.write(body)
            except Exception:
                pass
            return

        if p == "/api/speedtest":
            try:
                mb = max(
                    1, min(1000, int(parse_qs(parsed.query).get("mb", ["100"])[0]))
                )
            except ValueError:
                mb = 100
            block = os.urandom(1 << 20)
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(mb << 20))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                for _ in range(mb):
                    self.wfile.write(block)
            except Exception:
                pass
            return

        if p == "/api/preview":
            qs = parse_qs(parsed.query)
            full = safe_path(qs.get("path", [""])[0], context)
            if (
                full is None
                or not os.path.isfile(full)
                or os.path.splitext(full)[1].lower() not in PREVIEW_EXTS
            ):
                self.send_json({"error": "Not found"}, 404)
                return
            try:
                w = max(512, min(4096, int(qs.get("w", ["2048"])[0])))
            except ValueError:
                w = 2048
            speculative = self.headers.get("X-Leo-Preview-Intent") == "neighbor"
            if speculative:
                reason = _optional_preview_reason(self.headers.get("X-Leo-Link"))
                if reason != "allow":
                    _defer_preview(self, reason)
                    return
                if not _NEIGHBOR_SLOT.acquire(blocking=False):
                    _defer_preview(self, "neighbor-in-progress")
                    return
            try:
                res = image_preview(full, w, speculative=speculative)
            except Exception:
                res = None
            finally:
                if speculative:
                    _NEIGHBOR_SLOT.release()
            if res is None:
                self.send_json({"error": "no preview"}, 501)
                return
            if res[0] == "defer":
                _defer_preview(self, "media-workers-busy")
                return
            if res[0] == "orig":
                try:
                    f = open(full, "rb")
                except OSError:
                    self.send_json({"error": "Not found"}, 404)
                    return
                with f:
                    size = os.fstat(f.fileno()).st_size
                    self.send_response(200)
                    self.send_header("Content-Length", str(size))
                    self.send_header("Content-Type", get_mime(full))
                    self.send_header("X-Orig-Width", str(res[1]))
                    self.send_header("X-Orig-Height", str(res[2]))
                    self.send_header("Cache-Control", "private, max-age=3600")
                    self.end_headers()
                    _stream_range(self, f, size, 524288)
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(res[1])))
            self.send_header("X-Orig-Width", str(res[2]))
            self.send_header("X-Orig-Height", str(res[3]))
            self.send_header("Cache-Control", "private, max-age=3600")
            self.end_headers()
            try:
                self.wfile.write(res[1])
                self.wfile.flush()
            except Exception:
                pass
            return

        if p == "/api/thumb":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            if full is None or not os.path.isfile(full):
                self.send_json({"error": "Not found"}, 404)
                return
            ext = full.rsplit(".", 1)[-1].lower()
            if ext in _VID_THUMB_EXTS:
                q = parse_qs(parsed.query)
                if "chapters" in q:
                    self.send_json({"chapters": video_chapters(full)})
                    return
                try:
                    at = float(q["at"][0]) if "at" in q else None
                    if at is not None and not 0 <= at < 1e6:
                        at = None
                    body = video_thumb(full, at=at)
                except FileNotFoundError:
                    self.send_json({"error": "ffmpeg not installed"}, 501)
                    return
                except Exception as e:
                    self.send_json({"error": "Operation failed"}, 500)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "private, max-age=604800")
                self.end_headers()
                try:
                    self.wfile.write(body)
                    self.wfile.flush()
                except Exception:
                    pass
                return
            if ext not in ["jpg", "jpeg", "png", "gif", "webp", "bmp"]:
                self.send_json({"error": "Not an image"}, 400)
                return
            try:
                body = grid_thumb(full, conn=self.connection)
                if body is None:
                    self.close_connection = True
                    return
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "private, max-age=604800")
                self.end_headers()
                try:
                    self.wfile.write(body)
                    self.wfile.flush()
                except:
                    pass
            except ImportError:
                warn_once("pil", PIL_HINT)
                try:
                    f = open(full, "rb")
                except OSError:
                    self.send_json({"error": "Not found"}, 404)
                    return
                with f:
                    size = os.fstat(f.fileno()).st_size
                    self.send_response(200)
                    self.send_header("Content-Length", str(size))
                    self.send_header("Content-Type", get_mime(full))
                    self.send_header("Cache-Control", "private, max-age=86400")
                    self.end_headers()
                    _stream_range(self, f, size, 65536)
            except Exception as e:
                self.send_json({"error": "Operation failed"}, 500)
            return

        if p in (
            "/api/vtracks",
            "/api/vsub",
            "/api/vsubprep",
            "/api/vastream",
            "/api/vdiag",
            "/api/streamlink",
        ):
            qs = parse_qs(parsed.query)
            full = safe_path(qs.get("path", [""])[0], context)
            if full is None or not os.path.isfile(full):
                self.send_json({"error": "Not found"}, 404)
                return
            try:
                n = int(qs.get("n", ["0"])[0])
            except ValueError:
                n = -1
            if p == "/api/vtracks":
                snapshot = _cache_owner(full)
                mi = media_info(full)
                music = os.path.splitext(full)[1].lower() in _MUSIC_EXTS and not mi.get(
                    "moving_video"
                )
                policy = [audio_policy(a, music) for a in mi.get("audio", [])]
                audio = [
                    {
                        "n": a["n"],
                        "lang": a["lang"],
                        "title": a["title"],
                        "codec": a["codec"],
                        "profile": a["profile"],
                        "channels": a["channels"],
                        "layout": a["layout"],
                        "rate": a["rate"],
                        "default": a["default"],
                        "supported": pol["ok"],
                        "label": pol["label"],
                        "short": "" if pol["ok"] else pol["short"],
                        "why": "" if pol["ok"] else pol["why"],
                        "native": pol["ok"]
                        and pol["native_ok"]
                        and (
                            a["codec"] in _AUD_NATIVE or a["codec"].startswith("pcm_")
                        ),
                        "uncompressed": pol["uncompressed"],
                        "bits": pol["bits"] or 0,
                        "downmix": pol["downmix"],
                    }
                    for a, pol in zip(mi.get("audio", []), policy)
                ]
                if self.headers.get("X-Leo-Audio-Probe"):
                    for track, source in zip(audio, mi.get("audio", [])):
                        track["deliveryAdvice"] = _audio_decision(
                            full, mi.get("container", ""), source, self.headers
                        )
                try:
                    caps = _track_caps(_ffmpeg_exe()) if audio else {}
                except (OSError, ValueError, subprocess.TimeoutExpired):
                    caps = {k: set() for k in ("encoders", "muxers", "decoders")}
                for a, track, pol in zip(audio, mi.get("audio", []), policy):
                    a["modes"] = _as_modes(track, music, caps, pol)
                    a["lossless"] = pol["family"] == "lossless"
                ext_list = [] if music else ext_subs(full)
                subs = [
                    {
                        k: s[k]
                        for k in (
                            "n",
                            "lang",
                            "title",
                            "codec",
                            "text",
                            "default",
                            "forced",
                        )
                    }
                    for s in mi.get("subs", [])
                ]
                version = _cache_owner(full)
                if not version or version != snapshot:
                    self.send_json(
                        {"error": "The source file changed while reading tracks."}, 409
                    )
                    return
                response = {
                    "duration": mi.get("duration", 0),
                    "container": mi.get("container", ""),
                    "ffmpeg": bool(_ffmpeg_exe() and _ffprobe_exe()),
                    "audio": audio,
                    "subs": subs,
                    "ext": ext_list,
                    "version": version[1] if version else "",
                    "window": _SUB_WINDOW,
                }
                if self.headers.get("X-Leo-Audio-Probe"):
                    feature = {"0": False, "1": True}
                    response["browserReported"] = {
                        "mediaSourceAPI": feature.get(self.headers.get("X-Leo-MSE")),
                        "textTrackAPI": feature.get(
                            self.headers.get("X-Leo-TextTracks")
                        ),
                        "vttCueAPI": feature.get(self.headers.get("X-Leo-VTT-Cue")),
                    }
                    reference = {
                        ".webm": 'video/webm; codecs="vp8"',
                        ".mp4": 'video/mp4; codecs="avc1.42E01E"',
                        ".m4v": 'video/mp4; codecs="avc1.42E01E"',
                    }.get(os.path.splitext(full)[1].lower())
                    if reference:
                        response["browserReported"]["videoReference"] = {
                            "type": reference,
                            "native": {
                                "p": "probably",
                                "m": "maybe",
                                "n": "unsupported",
                            }.get(self.headers.get("X-Leo-Video-Probe")),
                            "mse": feature.get(self.headers.get("X-Leo-MSE-Type")),
                        }
                self.send_json(response)
                return
            if p in ("/api/vsub", "/api/vsubprep"):
                if "start" not in qs:
                    self.send_json(
                        {"error": "Refresh the viewer to use progressive subtitles."},
                        409,
                    )
                    return
                try:
                    start = int(qs["start"][0])
                    if start < 0 or start > 2**31 or start % _SUB_WINDOW:
                        raise ValueError("Invalid subtitle position.")
                    window = _SubtitleWindow(
                        full,
                        qs.get("file", [""])[0],
                        n,
                        start,
                        qs.get("media", [""])[0],
                        qs.get("side", [""])[0],
                    )
                    if "check" in qs:
                        self.send_json(
                            window.coverage()
                            if qs["check"] == ["coverage"]
                            else {"valid": True}
                        )
                    else:
                        self.serve_sub_window(window, qs.get("ahead") == ["1"])
                except (FileNotFoundError, PermissionError):
                    self.send_json(
                        {"error": "The source file is missing or inaccessible."}, 404
                    )
                except ValueError as exc:
                    self.send_json({"error": str(exc)}, 409)
                return

            if p == "/api/vastream":
                stream_id = qs.get("stream", [""])[0]
                token = (
                    (full, n, stream_id)
                    if re.fullmatch(r"[a-f0-9]{16,40}", stream_id)
                    else None
                )
                owner = _cache_owner(full)
                if "media" in qs and (not owner or qs["media"][0] != owner[1]):
                    self.send_json(
                        {"error": "The source file has changed. Reopen the video."}, 409
                    )
                    return
                if qs.get("failure") == ["1"]:
                    reason = _as_reason(token)
                    self.send_json(
                        {
                            "error": reason,
                            "retry": reason
                            in (
                                "Audio loading timed out.",
                                "The server has insufficient resources.",
                                "The server is busy streaming other audio tracks.",
                                "The track contains invalid or corrupted data.",
                                "FFmpeg could not process this track.",
                            ),
                        }
                    )
                    return
                if qs.get("timing") == ["1"]:
                    with _AS_LOCK:
                        origin = _AS_ORIGINS.get(token)
                    self.send_json({"origin": origin})
                    return
                if qs.get("control") in (["stop"], ["clock"]):
                    _as_control(token, qs)
                    self.send_json({})
                    return
                self.serve_audio_stream(full, n, token, qs)
                return
            if p == "/api/vdiag":
                self.send_json(video_diag(full))
                return
            if p == "/api/streamlink":
                tok = make_stream_token(full)
                scheme = (
                    "https" if isinstance(self.connection, ssl.SSLSocket) else "http"
                )
                self.send_json(
                    {
                        "url": f"{scheme}://{_lan_host(self.headers.get('Host', ''))}/s/{tok}/{quote(os.path.basename(full))}"
                    }
                )
                return

        if p == "/api/view":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            if full is None or not os.path.isfile(full):
                self.send_json({"error": "Not found"}, 404)
                return
            mime = get_mime(full)
            alias = parse_qs(parsed.query).get("leo_mime", [""])[0]
            if alias and alias in _MEDIA_MIME_ALIASES.get(
                os.path.splitext(full)[1].lower(), ()
            ):
                mime = alias
            cc = (
                "private, max-age=86400"
                if mime.startswith("image/")
                else "private, max-age=3600"
            )
            self.serve_ranged(full, mime, cc, viewer=True)
            return

        if p == "/api/zipget":
            did = parse_qs(parsed.query).get("id", [""])[0][:40]
            with _ZIP_READERS:
                job = _ZIP_JOBS.get(did)
                if job and job["state"] == "ready" and job.get("tmp"):
                    job.setdefault("readers", set()).add(self.connection)
                    job.pop("drop_at", None)
                else:
                    job = None
            if not job:
                self.send_json({"error": "Unknown or expired download"}, 404)
                return
            delivered = False
            _keepalive(self.connection)
            try:
                self.connection.settimeout(120)
            except Exception:
                pass
            try:
                try:
                    f = open(job["tmp"], "rb")
                except (OSError, TypeError):
                    self.send_json({"error": "Unknown or expired download"}, 404)
                    return
                with f:
                    size = os.fstat(f.fileno()).st_size
                    zetag = '"leozip-%s-%x"' % (did, size)
                    status, start, length = self._range_response(size, etag=zetag)
                    if status == 416:
                        self.end_headers()
                        return
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("ETag", zetag)
                    self.send_header(
                        "Last-Modified",
                        self.date_time_string(job.get("t") or time.time()),
                    )
                    self.send_header("Content-Disposition", _content_disp(job["name"]))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    f.seek(start)
                    ok = _stream_range(self, f, length)
                self.wfile.flush()
                delivered = bool(ok and start + length >= size)
            except OSError:
                self.close_connection = True
            finally:
                with _ZIP_READERS:
                    if delivered:
                        job["delivered"] = True
                    job["readers"].discard(self.connection)
                    retire = not job["readers"] and (
                        job.get("delivered") or job.get("cancel")
                    )
                    if retire:
                        _ZIP_JOBS.pop(did, None)
                    elif not job["readers"]:
                        job["drop_at"] = time.time() + _ZIP_RESUME_GRACE
                if retire:
                    _zip_drop_tmp(job)
            return

        if p == "/api/download":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            if full is None:
                self.send_json({"error": "Not found"}, 404)
                return
            if os.path.isfile(full):
                self.serve_ranged(full, get_mime(full), "no-store", attachment=True)
            elif os.path.isdir(full):
                folder_name = os.path.basename(full) or "folder"
                try:
                    tf, zsize = build_zip(zip_entries([full]), [full])
                except (OSError, RuntimeError):
                    self.send_json({"error": "Could not finish the ZIP download"}, 500)
                    return
                self.send_fileobj(tf, zsize, "application/zip", folder_name + ".zip")
            else:
                self.send_json({"error": "Not found"}, 404)
            return

        self.send_json({"error": "Not found"}, 404)

    def _upload_chunk(self, dest_path, fname, clen):
        def bad(msg, code):
            _upload_conflict(self, dest_path, message=msg, code=code)

        try:
            offset = int(self.headers.get("X-Upload-Offset", "0"))
            total = int(self.headers.get("X-Upload-Total", ""))
        except ValueError:
            bad("Invalid upload request", 400)
            return
        if (
            offset < 0
            or total < 0
            or offset + clen > total
            or (clen == 0 and (total != 0 or offset != 0))
        ):
            bad("Invalid upload request", 400)
            return
        uid = self.headers.get("X-Upload-Id", "")[:64]
        session = _tkey(self.get_token())
        logical = dest_path + ".leopart"
        key = _upload_key(logical)
        destination = _upload_key(dest_path)
        fresh, verdict, st = False, "ok", None
        with _UP_LOCK, _UP_ADMISSION:
            st = _UP_ACTIVE.get(key)
            if st is None:
                if offset != 0:
                    verdict = "gone"
                else:
                    claimed = (key, destination)
                    if offset == 0 and os.path.lexists(logical) and logical in _JSET:
                        _rm_file(logical, tries=3)
                    with _PENDING_LOCK:
                        pending = any(_upload_key(p) in claimed for p in _PENDING_RM)
                    if (
                        destination in _UP_ACTIVE
                        or pending
                        or any(o["destination"] in claimed for o in _UP_ACTIVE.values())
                        or os.path.lexists(dest_path)
                        or os.path.lexists(logical)
                    ):
                        verdict = "conflict"
                    else:
                        st = {
                            "cancel": False,
                            "abort": False,
                            "done": threading.Event(),
                            "waiters": 0,
                            "chunked": True,
                            "lock": threading.Lock(),
                            "session": session,
                            "destination": destination,
                            "part": logical,
                            "uid": uid,
                            "received": 0,
                            "total": total,
                            "last": time.monotonic(),
                            "conn": None,
                            "ip": self.client_address[0],
                        }
                        _UP_ACTIVE[key] = st
                        fresh = True
            elif (
                st.get("chunked")
                and st["session"] == session
                and st["uid"] == uid
                and st.get("ip") not in (None, self.client_address[0])
            ):
                verdict = "moved"
            elif (
                not st.get("chunked")
                or st["session"] != session
                or st["uid"] != uid
                or st["total"] != total
            ):
                verdict = "conflict" if offset == 0 else "gone"
        if verdict == "conflict":
            _upload_conflict(self, dest_path)
            return
        if verdict == "gone":
            bad("Upload expired - start it again", 410)
            return
        if verdict == "moved":
            if st["lock"].acquire(False):
                try:
                    with _UP_LOCK:
                        if _UP_ACTIVE.get(key) is st and not st["waiters"]:
                            _up_chunk_drop(key, st)
                finally:
                    st["lock"].release()
            bad(
                "Network address changed - upload stopped and the partial file removed",
                403,
            )
            return
        if not st["lock"].acquire(False):
            st["abort"] = True
            _up_drop_conn(st)
            if not st["lock"].acquire(timeout=8):
                bad("The previous part of this upload is still busy - retrying", 503)
                return
        with _UP_LOCK:
            registered = _UP_ACTIVE.get(key) is st
        if not registered or st["done"].is_set():
            st["lock"].release()
            bad("Upload expired - start it again", 410)
            return
        ok = finished = fatal = False
        try:
            if st["cancel"]:
                raise ConnectionError("upload cancelled - incomplete file discarded")
            st["abort"] = False
            st["conn"] = self.connection
            st["last"] = time.monotonic()
            _keepalive(self.connection)
            try:
                self.connection.settimeout(60)
            except Exception:
                pass
            part = st["part"]
            if fresh:
                os.makedirs(os.path.dirname(dest_path), exist_ok=True)
                try:
                    free = shutil.disk_usage(os.path.dirname(dest_path)).free
                except OSError:
                    free = None
                if free is not None and total > free:
                    raise _UploadNoSpace(
                        "not enough free space in the destination drive"
                    )
                _journal_add(part)
            if offset > st["received"]:
                raise _UploadOffset("offset ahead of the data received")
            with open(part, "xb" if fresh else "r+b", buffering=1 << 20) as f:
                if not fresh:
                    f.truncate(offset)
                    f.seek(offset)
                rem = _write_upload_body(self.rfile, f, clen, st)
            if st["cancel"]:
                raise ConnectionError("upload cancelled - incomplete file discarded")
            if rem != 0:
                raise ConnectionError("upload interrupted")
            st["received"] = offset + clen
            if st["received"] == total:
                with _UP_LOCK:
                    if st["cancel"]:
                        raise ConnectionError(
                            "upload cancelled - incomplete file discarded"
                        )
                    if os.name == "nt":
                        os.rename(part, dest_path)
                    else:
                        os.link(part, dest_path)
                        _rm_or_queue(part)
                    finished = True
            ok = True
            nm = "Upload · " + _short(os.path.basename(dest_path))
            self._rq_note = (
                "ok",
                nm,
                "uploaded"
                if finished
                else "part saved %d%%" % (100 * st["received"] // max(1, total)),
            )
            if not finished and self.request_version == "HTTP/1.1":
                options = (
                    ",".join(self.headers.get_all("Connection", [])).lower().split(",")
                )
                if all(option.strip() != "close" for option in options):
                    self.protocol_version = "HTTP/1.1"
                    self.close_connection = False
            self.send_json(
                {
                    "success": True,
                    "received": st["received"],
                    "complete": finished,
                    "file": fname,
                }
            )
        except _UploadNoSpace as e:
            fatal = True
            _log(
                f"  \033[93m⚠ Upload refused ({os.path.basename(dest_path)}): {e}\033[0m"
            )
            _upload_conflict(
                self,
                dest_path,
                message="Not enough free space on the destination drive",
                code=507,
            )
        except _UploadOffset:
            try:
                self.send_json(
                    {"error": "Upload out of sync", "received": st["received"]}, 409
                )
            except Exception:
                pass
        except FileExistsError:
            fatal = True
            _upload_conflict(self, dest_path, drain=False)
        except Exception as e:
            nm = "Upload · " + _short(os.path.basename(dest_path))
            gone = isinstance(e, (ConnectionError, TimeoutError)) or st["abort"]
            if st["cancel"]:
                fatal = True
                self._rq_note = ("cancel", nm, "cancelled · partial file removed")
            elif gone:
                self._rq_note = (
                    "cancel",
                    nm,
                    "interrupted · continues from the saved part",
                )
            else:
                self._rq_note = (
                    "error",
                    nm,
                    "failed · " + (str(e) or e.__class__.__name__)[:60],
                )
            try:
                self.send_json(
                    {"error": "Upload interrupted - retrying"}
                    if gone
                    else {"error": "Operation failed"},
                    503 if gone else 500,
                )
            except Exception:
                pass
        finally:
            self.__dict__.pop("protocol_version", None)
            if self._rq_cancel:
                self.close_connection = True
            try:
                self.connection.settimeout(self.timeout)
            except Exception:
                pass
            st["conn"] = None
            st["last"] = time.monotonic()
            try:
                if (
                    finished
                    or fatal
                    or st["cancel"]
                    or (not ok and st["received"] == 0 and not st["abort"])
                ):
                    with _UP_LOCK:
                        _up_chunk_drop(key, st, remove=not finished)
            finally:
                st["lock"].release()

    def do_POST(self):
        parsed = urlparse(self.path)
        context = self._pin(parsed)
        p = unquote(parsed.path)

        if p in _AUTH_PATHS:
            self._auth_request(p)
            return

        if not self.auth_check():
            return

        if p == "/api/props" or p == "/api/propscancel":
            try:
                n = int(self.headers.get("Content-Length", 0))
                body = json.loads(
                    self.rfile.read(min(n, 8 << 20)).decode("utf-8") or "{}"
                )
            except Exception:
                self.send_json({"error": "bad request"}, 400)
                return
            if p == "/api/propscancel":
                props_cancel(str(body.get("job", "")))
                self.send_json({"success": True})
                return
            try:
                self.send_json(
                    props_start(
                        [str(x) for x in (body.get("items") or [])][:50000], context
                    )
                )
            except Exception as e:
                self.send_json({"error": "Operation failed"}, 500)
            return

        if p == "/api/audiometa":
            try:
                n = int(self.headers.get("Content-Length", 0))
                body = json.loads(
                    self.rfile.read(min(n, 1 << 20)).decode("utf-8") or "{}"
                )
                paths = [str(x) for x in (body.get("paths") or [])][:60]
            except Exception:
                self.send_json({"error": "bad request"}, 400)
                return
            out = {}
            seen = set()
            fulls = [
                f
                for f in (safe_path(r, context) for r in paths)
                if f and os.path.isfile(f)
            ]
            if len(fulls) > 1 and _ffprobe_exe():
                from concurrent.futures import ThreadPoolExecutor

                with ThreadPoolExecutor(max_workers=4) as pool:
                    list(pool.map(audio_support, fulls))
            for rel in paths:
                full = safe_path(rel, context)
                if full and os.path.isfile(full):
                    d = os.path.dirname(full)
                    out[rel] = audio_meta(full, fresh=d not in seen)
                    seen.add(d)
            self.send_json({"meta": out})
            return

        if p == "/api/upload":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full_dir = safe_path(rel, context)
            if full_dir is None:
                self.send_json({"error": "Access denied"}, 403)
                return
            clen = int(self.headers.get("Content-Length", 0))
            fname = unquote(self.headers.get("X-Filename", "upload.bin"))
            dest_path = os.path.normpath(
                os.path.join(full_dir, fname.replace("/", os.sep).replace("\\", os.sep))
            )
            if (
                not _safe_parts(fname)
                or not fname
                or not context.contains(dest_path)
                or not _shareable(dest_path)
            ):
                self.send_json({"error": "Access denied"}, 403)
                return
            why = _write_block(os.path.dirname(dest_path), context)
            if why:
                self.send_json({"error": why}, 403)
                return
            if self.headers.get("X-Upload-Total") is not None:
                self._upload_chunk(dest_path, fname, clen)
                return
            part_path = dest_path + ".leopart"
            key = _upload_key(part_path)
            destination = _upload_key(dest_path)
            done = False
            up_st = {
                "cancel": False,
                "done": threading.Event(),
                "waiters": 0,
                "session": _tkey(self.get_token()),
                "destination": destination,
                "part": part_path,
                "conn": self.connection,
                "uid": self.headers.get("X-Upload-Id", "")[:64],
            }
            with _UP_LOCK, _UP_ADMISSION:
                claimed = (key, destination)
                with _PENDING_LOCK:
                    pending = any(_upload_key(p) in claimed for p in _PENDING_RM)
                conflict = (
                    key in _UP_ACTIVE
                    or destination in _UP_ACTIVE
                    or pending
                    or any(
                        owner["destination"] in claimed for owner in _UP_ACTIVE.values()
                    )
                    or os.path.lexists(dest_path)
                    or os.path.lexists(part_path)
                )
                if not conflict:
                    _UP_ACTIVE[key] = up_st
            if conflict:
                _upload_conflict(self, dest_path)
                return
            _journal_add(part_path)
            created = False
            try:
                os.makedirs(os.path.dirname(dest_path), exist_ok=True)
                try:
                    free = shutil.disk_usage(os.path.dirname(dest_path)).free
                except OSError:
                    free = None
                if free is not None and clen > free:
                    raise _UploadNoSpace(
                        "not enough free space in the destination drive"
                    )
                _keepalive(self.connection)
                try:
                    self.connection.settimeout(120)
                except Exception:
                    pass
                with open(part_path, "xb", buffering=1 << 20) as f:
                    created = True
                    rem = _write_upload_body(self.rfile, f, clen, up_st)
                if up_st["cancel"]:
                    raise ConnectionError(
                        "upload cancelled - incomplete file discarded"
                    )
                if rem != 0:
                    raise ConnectionError(
                        "upload interrupted - incomplete file discarded"
                    )
                with _UP_LOCK:
                    if up_st["cancel"]:
                        raise ConnectionError(
                            "upload cancelled - incomplete file discarded"
                        )
                    if os.name == "nt":
                        os.rename(part_path, dest_path)
                    else:
                        os.link(part_path, dest_path)
                        _rm_or_queue(part_path)
                    done = True
                self.send_json({"success": True, "file": fname})
            except _UploadNoSpace as e:
                _log(
                    f"  \033[93m⚠ Upload refused ({os.path.basename(dest_path)}): {e}\033[0m"
                )
                _upload_conflict(
                    self,
                    dest_path,
                    message="Not enough free space on the destination drive",
                    code=507,
                )
            except FileExistsError:
                _upload_conflict(self, dest_path, drain=False)
            except Exception as e:
                _log(
                    f"  \033[93m⚠ Upload not completed ({os.path.basename(dest_path)}): {e} - partial file removed\033[0m"
                )
                try:
                    self.send_json({"error": "Operation failed"}, 500)
                except Exception:
                    pass
            finally:
                try:
                    self.connection.settimeout(None)
                except Exception:
                    pass
                with _UP_LOCK:
                    if created and not done:
                        _rm_or_queue(part_path)
                    if not os.path.lexists(part_path):
                        _journal_del(part_path)
                    up_st["done"].set()
                    if not up_st["waiters"]:
                        _UP_ACTIVE.pop(key, None)
            return

        if p == "/api/upkeep":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full_dir = safe_path(rel, context)
            fname = unquote(self.headers.get("X-Filename", ""))
            alive = False
            if full_dir is not None and fname and _safe_parts(fname):
                dest_path = os.path.normpath(
                    os.path.join(
                        full_dir, fname.replace("/", os.sep).replace("\\", os.sep)
                    )
                )
                key = _upload_key(dest_path + ".leopart")
                uid = self.headers.get("X-Upload-Id", "")[:64]
                with _UP_LOCK:
                    st = _UP_ACTIVE.get(key)
                    if (
                        st is not None
                        and st.get("chunked")
                        and st["session"] == _tkey(self.get_token())
                        and st.get("uid") == uid
                        and st.get("ip") in (None, self.client_address[0])
                    ):
                        st["last"] = time.monotonic()
                        alive = True
            ev = parse_qs(parsed.query).get("ev", [""])[0]
            if alive and ev in ("pause", "resume") and fname:
                _evt(
                    self.client_address[0],
                    "POST",
                    "Upload · " + _short(os.path.basename(fname)),
                    "cancel" if ev == "pause" else "ok",
                    "paused by you · partial file kept" if ev == "pause" else "resumed",
                )
            self.send_json({"alive": alive})
            return

        if p == "/api/zippause":
            q = parse_qs(parsed.query)
            job = _ZIP_JOBS.get(q.get("id", [""])[0][:40])
            if job and job["state"] in ("queued", "scanning", "zipping"):
                on = q.get("on", ["1"])[0] == "1"
                if on != bool(job.get("paused")):
                    _zip_evt(
                        job,
                        "cancel" if on else "ok",
                        "paused by you" if on else "resumed",
                    )
                job["paused"] = on
                job["poll"] = time.time()
            self.send_json(
                {"success": bool(job), "paused": bool(job and job.get("paused"))}
            )
            return

        if p == "/api/upcancel":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full_dir = safe_path(rel, context)
            if full_dir is None:
                self.send_json({"error": "Access denied"}, 403)
                return
            fname = unquote(self.headers.get("X-Filename", ""))
            dest_path = os.path.normpath(
                os.path.join(full_dir, fname.replace("/", os.sep).replace("\\", os.sep))
            )
            if (
                not _safe_parts(fname)
                or not fname
                or not context.contains(dest_path)
                or not _shareable(dest_path)
            ):
                self.send_json({"error": "Access denied"}, 403)
                return
            part_path = dest_path + ".leopart"
            key = _upload_key(part_path)
            destination = _upload_key(dest_path)
            uid = self.headers.get("X-Upload-Id", "")[:64]
            self._rq_note = (
                "cancel",
                "Upload · " + _short(os.path.basename(dest_path)),
                "cancelled · partial file removed",
            )
            foreign = False
            chunk_st = chunk_key = None
            with _UP_LOCK:
                st = _UP_ACTIVE.get(key)
                if st is None:
                    for owner_key, owner in _UP_ACTIVE.items():
                        if owner["destination"] == destination:
                            key, st = owner_key, owner
                            break
                if st is None:
                    _rm_or_queue(part_path)
                    if not os.path.exists(part_path):
                        _journal_del(part_path)
                elif st["session"] == _tkey(self.get_token()) and (
                    not uid or st.get("uid") == uid
                ):
                    part_path = st["part"]
                    if st.get("chunked"):
                        chunk_st, chunk_key, st = st, key, None
                    else:
                        st["waiters"] += 1
                        st["cancel"] = True
                        _up_drop_conn(st)
                else:
                    st = None
                    foreign = True
                removed = (
                    True
                    if foreign
                    else (not os.path.exists(part_path) and key not in _UP_ACTIVE)
                )
            if chunk_st is not None:
                removed = _up_chunk_discard(chunk_key, chunk_st)
            elif st:
                st["done"].wait(8)
                with _UP_LOCK:
                    _rm_or_queue(part_path)
                    removed = not os.path.exists(part_path)
                    if removed:
                        _journal_del(part_path)
                    st["waiters"] -= 1
                    if st["done"].is_set() and not st["waiters"]:
                        _UP_ACTIVE.pop(key, None)
            self.send_json({"success": True, "removed": removed})
            return

        if p == "/api/zipprep":
            try:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                data = json.loads(body.decode())
                valid = []
                for rel in data.get("items", []):
                    full = safe_path(rel, context)
                    if full and os.path.exists(full):
                        valid.append((rel, full))
                if not valid:
                    self.send_json({"error": "No valid items"}, 400)
                    return
                did = secrets.token_hex(8)
                nm = (
                    "".join(
                        ch
                        for ch in str(data.get("name", "download"))
                        if ch not in '"\\/\r\n:*?<>|'
                    )
                    or "download"
                )
                job = {
                    "valid": valid,
                    "name": nm + ".zip",
                    "t": time.time(),
                    "poll": time.time(),
                    "cancel": False,
                    "state": "queued",
                    "files": 0,
                    "files_done": 0,
                    "bytes_total": 0,
                    "bytes_done": 0,
                    "size": 0,
                    "skipped": 0,
                    "cur": "",
                    "error": "",
                    "tmp": None,
                    "ip": self.client_address[0],
                }
                _ZIP_JOBS[did] = job
                _zip_evt(
                    job,
                    "ok",
                    "queued · %d item%s" % (len(valid), "" if len(valid) == 1 else "s"),
                )
                threading.Thread(
                    target=_zip_worker, args=(did, job), daemon=True
                ).start()
                self.send_json({"id": did, "name": nm + ".zip"})
            except Exception as e:
                try:
                    self.send_json({"error": "Operation failed"}, 500)
                except Exception:
                    pass
            return

        if p == "/api/dlcancel":
            did = parse_qs(parsed.query).get("id", [""])[0]
            job = _ZIP_JOBS.get(did)
            if job:
                if job["state"] not in ("cancelled", "failed"):
                    _zip_evt(job, "cancel", "cancelled · temp folder removed")
                with _ZIP_READERS:
                    job["cancel"] = True
                    readers = tuple(job.get("readers", ()))
                    retire = not readers and job["state"] in ("ready", "failed")
                    if job["state"] in ("ready", "failed"):
                        job["state"] = "cancelled"
                        job["t"] = time.time()
                for conn in readers:
                    try:
                        conn.shutdown(socket.SHUT_RDWR)
                    except OSError:
                        pass
                if retire:
                    _zip_drop_tmp(job)
            self.send_json({"success": True})
            return

        if p == "/api/zip":
            try:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                data = json.loads(body.decode())
                items = data.get("items", [])
                zip_name = data.get("name", "download") + ".zip"

                valid = []
                for rel in items:
                    full = safe_path(rel, context)
                    if full and os.path.exists(full):
                        valid.append((rel, full))

                if not valid:
                    self.send_json({"error": "No valid items"}, 400)
                    return

                tf, zsize = build_zip(
                    zip_entries([full for _rel, full in valid]),
                    [full for _rel, full in valid],
                )
                self.send_fileobj(tf, zsize, "application/zip", zip_name)

            except Exception as e:
                try:
                    self.send_json({"error": "Operation failed"}, 500)
                except:
                    pass
            return

        if p == "/api/mkdir":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            if full is None:
                self.send_json({"error": "Access denied"}, 403)
                return
            why = _write_block(os.path.dirname(full), context)
            if why:
                self.send_json({"error": why}, 403)
                return
            try:
                os.makedirs(full, exist_ok=True)
                self.send_json({"success": True})
            except Exception as e:
                self.send_json({"error": _move_reason(e)}, 500)
            return

        if p == "/api/move":
            try:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                data = json.loads(body.decode())
                owner = self.client_address[0]
                items = data.get("items", [])
                dest_rel = data.get("dest", "")
                dest_full = safe_path(dest_rel, context)
                if not dest_full or not os.path.isdir(dest_full):
                    self.send_json({"error": "Invalid destination"}, 400)
                    return
                why = _write_block(dest_full, context)
                if why:
                    self.send_json({"error": "Can\u2019t move here. " + why}, 403)
                    return
                dest_key = os.path.normcase(os.path.abspath(dest_full))
                moved, already, errors, reasons = 0, [], [], {}
                pending = []
                for rel in items:
                    src = safe_path(rel, context)
                    why = _block_reason(src, context, owner=owner)
                    if not why and _release_own(src, owner):
                        why = _block_reason(src, context, owner=owner)
                    if why:
                        errors.append(rel)
                        reasons[rel] = why
                        continue
                    if not os.path.exists(src):
                        errors.append(rel)
                        reasons[rel] = "Item not found (moved or deleted already)"
                        continue
                    src_key = os.path.normcase(os.path.abspath(src))
                    if os.path.isdir(src):
                        try:
                            if os.path.commonpath((dest_key, src_key)) == src_key:
                                self.send_json(
                                    {
                                        "error": "The destination folder is a subfolder of the source folder."
                                    },
                                    400,
                                )
                                return
                        except ValueError:
                            pass
                    if (
                        os.path.normcase(os.path.abspath(os.path.dirname(src)))
                        == dest_key
                    ):
                        already.append(rel)
                        continue
                    dst = os.path.join(dest_full, os.path.basename(src))
                    if os.path.lexists(dst):
                        errors.append(rel)
                        reasons[rel] = "Same name already exists in the destination"
                        continue
                    if not _shareable(dst):
                        errors.append(rel)
                        reasons[rel] = "This name or type is not allowed here"
                        continue
                    pending.append((rel, src, dst))
                moved_items, done, failed_run, rolled_back = [], [], False, 0
                for rel, src, dst in pending:
                    try:
                        _move_item(src, dst, owner)
                    except Exception as e:
                        errors.append(rel)
                        reasons[rel] = _move_reason(e, src)
                        failed_run = True
                        break
                    else:
                        done.append((rel, src, dst))
                if failed_run:
                    for rel, src, dst in reversed(done):
                        try:
                            os.rename(dst, src)
                            rolled_back += 1
                        except Exception as e:
                            errors.append(rel)
                            reasons[rel] = (
                                "Moved, but could not be put back: " + _move_reason(e)
                            )
                            moved_items.append(rel)
                    skipped = [r for r, _s, _d in pending[len(done) + 1 :]]
                    for rel in skipped:
                        errors.append(rel)
                        reasons[rel] = "Not moved (an earlier item failed)"
                else:
                    moved_items = [r for r, _s, _d in done]
                moved = len(moved_items)
                self.send_json(
                    {
                        "success": True,
                        "moved": moved,
                        "moved_items": moved_items,
                        "already": len(already),
                        "already_items": already,
                        "errors": errors,
                        "error_reasons": reasons,
                        "rolled_back": rolled_back,
                    }
                )
            except Exception as e:
                self.send_json({"error": _move_reason(e)}, 500)
            return

        if p == "/api/delete_bulk":
            try:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                data = json.loads(body.decode())
                items = data.get("items", [])
                owner = self.client_address[0]
                deleted, errors, reasons = 0, [], {}
                for rel in items:
                    full = safe_path(rel, context)
                    why = _block_reason(full, context, owner=owner)
                    if not why and _release_own(full, owner):
                        why = _block_reason(full, context, owner=owner)
                    if why:
                        errors.append(rel)
                        reasons[rel] = why
                        continue
                    if not os.path.lexists(full):
                        errors.append(rel)
                        reasons[rel] = "Item not found (moved or deleted already)"
                        continue
                    try:
                        _delete_for(full, owner)
                        deleted += 1
                    except Exception as e:
                        errors.append(rel)
                        reasons[rel] = _move_reason(e, full)
                self.send_json(
                    {
                        "success": True,
                        "deleted": deleted,
                        "errors": errors,
                        "error_reasons": reasons,
                    }
                )
            except Exception as e:
                self.send_json({"error": _move_reason(e)}, 500)
            return

        if p == "/api/guard":
            try:
                body = self.rfile.read(
                    min(int(self.headers.get("Content-Length", 0)), 1 << 20)
                )
                data = json.loads(body.decode())
                blocked = {}
                t0 = time.monotonic()
                for rel in [str(x) for x in (data.get("items") or [])][:500]:
                    target = safe_path(rel, context)
                    why = _block_reason(
                        target,
                        context,
                        owner=self.client_address[0],
                        deep=time.monotonic() - t0 < 2.5,
                    )
                    if not why and data.get("op") == "rename":
                        why = _rename_lock(target)
                    if why:
                        blocked[rel] = why
                self.send_json({"blocked": blocked})
            except Exception as e:
                self.send_json({"blocked": {}})
            return

        if p == "/api/setdrive":
            try:
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                data = json.loads(body.decode())
                drive = data.get("drive", "").strip()
                if not ALLOW_DRIVE_SWITCH:
                    self.send_json({"error": "Drive switching is turned off"}, 403)
                    return
                if not re.fullmatch("[A-Za-z]:", drive):
                    self.send_json({"error": "No drive specified"}, 400)
                    return
                drive_path = drive.rstrip("/\\") + "\\"
                if not os.path.exists(drive_path):
                    self.send_json({"error": f"Drive {drive} not found"}, 404)
                    return
                context = set_root(drive)
                disk = {"total": 0, "used": 0, "free": 0}
                try:
                    du = shutil.disk_usage(context.root)
                    disk = {"total": du.total, "used": du.used, "free": du.free}
                except:
                    pass
                self.send_json({"success": True, "drive": context.drive, "disk": disk})
            except Exception as e:
                self.send_json({"error": "Operation failed"}, 500)
            return

        self.send_json({"error": "Not found"}, 404)

    def do_PATCH(self):
        parsed = urlparse(self.path)
        context = self._pin(parsed)
        p = unquote(parsed.path)
        if not self.auth_check():
            return
        if p == "/api/rename":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            new_name = unquote(self.headers.get("X-New-Name", ""))
            full = safe_path(rel, context)
            owner = self.client_address[0]
            why = _block_reason(full, context, owner=owner)
            if not why and _release_own(full, owner):
                why = _block_reason(full, context, owner=owner)
            if why:
                self.send_json({"error": why}, 403)
                return
            if (
                not _safe_parts(new_name)
                or os.path.basename(new_name) != new_name
                or not new_name
            ):
                self.send_json({"error": _name_problem(new_name)}, 400)
                return
            lock = _rename_lock(full, new_name)
            if lock:
                self.send_json({"error": lock}, 409)
                return
            if not os.path.lexists(full):
                self.send_json(
                    {"error": "Item not found (moved or deleted already)"}, 404
                )
                return
            new_full = os.path.join(os.path.dirname(full), new_name)
            if os.path.lexists(new_full) and os.path.normcase(
                os.path.abspath(full)
            ) != os.path.normcase(os.path.abspath(new_full)):
                self.send_json({"error": "Same name already exists here"}, 409)
                return
            if not _shareable(new_full):
                self.send_json({"error": "This name or type is not allowed here"}, 409)
                return
            try:
                _move_item(full, new_full, owner)
                self.send_json({"success": True})
            except Exception as e:
                self.send_json({"error": _move_reason(e, full)}, 500)
            return
        self.send_json({"error": "Not found"}, 404)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        context = self._pin(parsed)
        p = unquote(parsed.path)
        if not self.auth_check():
            return
        if p == "/api/delete":
            rel = parse_qs(parsed.query).get("path", [""])[0]
            full = safe_path(rel, context)
            owner = self.client_address[0]
            why = _block_reason(full, context, owner=owner)
            if not why and _release_own(full, owner):
                why = _block_reason(full, context, owner=owner)
            if why:
                self.send_json({"error": why}, 403)
                return
            try:
                _delete_for(full, owner)
                self.send_json({"success": True})
            except Exception as e:
                self.send_json({"error": _move_reason(e, full)}, 500)
            return
        self.send_json({"error": "Not found"}, 404)


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    request_queue_size = 128
    allow_reuse_address = not hasattr(socket, "SO_EXCLUSIVEADDRUSE")

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def get_ip():
    try:
        addresses = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
        return next(
            (
                address[4][0]
                for address in addresses
                if not address[4][0].startswith("127.")
            ),
            "127.0.0.1",
        )
    except OSError:
        return "127.0.0.1"


_LAN_CACHE = {"t": 0.0, "v": None}
_LAN_LOCK = threading.Lock()


def get_lan_ips(max_age=3.0):
    with _LAN_LOCK:
        now = time.monotonic()
        if _LAN_CACHE["v"] is not None and now - _LAN_CACHE["t"] < max_age:
            return list(_LAN_CACHE["v"])
        value = _get_lan_ips_raw()
        _LAN_CACHE["v"], _LAN_CACHE["t"] = list(value), time.monotonic()
        return value


def _get_lan_ips_raw():
    if _LOCAL_ONLY:
        return [("127.0.0.1", "This PC")]
    import re, ipaddress

    main = get_ip()
    found = []
    out = ""
    if sys.platform == "win32":
        try:
            out = subprocess.run(
                ["ipconfig"],
                capture_output=True,
                text=True,
                errors="ignore",
                timeout=4,
                creationflags=0x08000000,
            ).stdout
        except Exception:
            out = ""
        virtual = re.compile(
            r"virtualbox|vmware|vethernet|wsl|hyper-v|bluetooth|loopback|\btap\b|tailscale|zerotier|docker|vpn",
            re.I,
        )
        name = ""
        for line in out.splitlines():
            if line and not line[0].isspace() and line.rstrip().endswith(":"):
                name = line.strip().rstrip(":")
            elif "IPv4" in line and not virtual.search(name):
                m = re.search(r"(\d{1,3}(?:\.\d{1,3}){3})", line)
                if not m:
                    continue
                ip = m.group(1)
                try:
                    a = ipaddress.ip_address(ip)
                except ValueError:
                    continue
                if not a.is_private or a.is_loopback or a.is_link_local:
                    continue
                low = name.lower()
                label = (
                    "Hotspot"
                    if "local area connection*" in low
                    else "Wi-Fi"
                    if ("wi-fi" in low or "wireless" in low or "wlan" in low)
                    else "Ethernet"
                    if "ethernet" in low
                    else name
                )
                if ip not in [f[0] for f in found]:
                    found.append((ip, label))
    result = []
    if sys.platform == "win32" and out.strip():
        if main in dict(found):
            result.append((main, dict(found)[main]))
        result += [f for f in found if f[0] != main]
        return result or [("127.0.0.1", "")]
    if main != "127.0.0.1":
        result.append((main, dict(found).get(main, "")))
    result += [f for f in found if f[0] != main]
    return result or [(main, "")]


_NET_CACHE = {"t": 0, "map": {}}


def get_net_label(ip):
    now = time.time()
    if now - _NET_CACHE["t"] > 30:
        try:
            _NET_CACHE["map"] = dict(get_lan_ips())
        except Exception:
            _NET_CACHE["map"] = {}
        _NET_CACHE["t"] = now
    return _NET_CACHE["map"].get(ip, "")


def _network_watcher():
    def snap():
        try:
            return tuple(ip for ip, _l in get_lan_ips() if ip != "127.0.0.1")
        except Exception:
            return None

    start = snap() or ()
    last = start
    _NET_STATE["down"] = not start
    while True:
        time.sleep(4)
        cur = snap()
        if cur is None or cur == last:
            continue
        if not cur:
            _NET_STATE["down"] = True
            _LOGQ.put(
                f"  {RED}{BOLD}✗ Network lost{RESET} {MUTED}- Wi-Fi / LAN / hotspot disconnected. Leo is still running and waiting for a network.{RESET}"
            )
            _LOGQ.put(f"  {AMBER}{BOLD}Q{RESET} {MUTED}= press Q to quit Leo{RESET}")
        else:
            _NET_STATE["down"] = False
            labs = dict(get_lan_ips())
            _COPY_LINKS[:] = [(labs.get(ip, ""), f"http://{ip}:{PORT}") for ip in cur]
            links = "   ".join(f"http://{ip}:{PORT}" for ip in cur)
            if start and set(start) <= set(cur):
                _LOGQ.put(
                    f"  {GREEN}{BOLD}✓ Network is back{RESET} {MUTED}- same address{RESET} {TEXT}{BOLD}{links}{RESET} {MUTED}(the QR code above still works){RESET}"
                )
            else:
                head = "Network connected" if not start else "Network changed"
                _LOGQ.put(
                    f"  {GREEN}{BOLD}✓ {head}{RESET} {MUTED}- new address:{RESET} {TEXT}{BOLD}{links}{RESET} {MUTED}(new QR code below){RESET}"
                )
                try:
                    import qr

                    for ip in cur:
                        _LOGQ.put(
                            f"  {AMBER}{BOLD}{labs.get(ip) or 'Network'}  {ip}{RESET}"
                        )
                        for ln in qr.qr_terminal(
                            f"http://{ip}:{PORT}", border=2, indent="  "
                        ):
                            _LOGQ.put(ln)
                except Exception:
                    pass
                start = cur
        last = cur


def check_network_first():
    while True:
        ips = get_lan_ips()
        if ips and ips[0][0] != "127.0.0.1":
            return
        print(f"\n  {RED}{BOLD}✗ No network connection{RESET}")
        print(
            f"  {MUTED}This PC is not connected to any network (Wi-Fi, LAN cable, router, hotspot...)."
        )
        print(
            f"  Leo needs a local network so your phone and other devices can open it.{RESET}\n"
        )
        print(f"  {GREEN}{BOLD}ℹ Internet is NOT needed.{RESET}")
        print(
            f"  {MUTED}Leo uses the internet only for its setup and update checks (at start)."
        )
        print(
            f"  Day to day any local network works (Wi-Fi, LAN cable, router, hotspot...),"
        )
        print(f"  even one that has no internet.{RESET}\n")
        print(
            f"  {AMBER}{BOLD}R{RESET} {MUTED}= retry    {RESET}{AMBER}{BOLD}C{RESET} {MUTED}= continue on this PC only    {RESET}{AMBER}{BOLD}Q{RESET} {MUTED}= quit{RESET}"
        )
        try:
            k = (
                _startup_input(
                    f"  {MUTED}Type R, C or Q, then press Enter{RESET}  {AMBER}›{RESET} ",
                    letters=True,
                    net=False,
                )
                .strip()
                .lower()[:1]
            )
        except EOFError:
            return
        if k == "c":
            _OFFLINE_OK["on"] = True
            return
        if k == "q":
            sys.exit(0)


_BEACON_PORT = 47801
_BEACON = {"sock": None}


def _beacon_bind():
    sk = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            sk.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sk.bind(("0.0.0.0", _BEACON_PORT))
        return sk
    except OSError:
        sk.close()
        return None


def _beacon_targets():
    out = ["127.0.0.1"]
    if not _LOCAL_ONLY:
        out.append("255.255.255.255")
        try:
            for ip, _lab in get_lan_ips():
                parts = ip.split(".")
                if len(parts) == 4 and ip != "127.0.0.1":
                    out.append(".".join(parts[:3] + ["255"]))
        except Exception:
            pass
    return list(dict.fromkeys(out))


def _find_other_leo(wait=1.3):
    sk = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sk.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for t in _beacon_targets():
            try:
                sk.sendto(b"LEO-WHO?", (t, _BEACON_PORT))
            except OSError:
                pass
        end = time.monotonic() + wait
        while True:
            left = end - time.monotonic()
            if left <= 0:
                return None
            sk.settimeout(left)
            try:
                data, addr = sk.recvfrom(512)
            except (socket.timeout, OSError):
                return None
            if data.startswith(b"LEO-HERE|"):
                bits = data.decode("utf-8", "replace").split("|")
                if len(bits) >= 4:
                    return bits[1], bits[2], bits[3]
    finally:
        sk.close()


def _beacon_serve(sk):
    host = socket.gethostname()
    while True:
        try:
            data, addr = sk.recvfrom(256)
        except OSError:
            return
        if not data.startswith(b"LEO-WHO?"):
            continue
        try:
            probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                probe.connect((addr[0], 9))
                mine = probe.getsockname()[0]
            finally:
                probe.close()
        except OSError:
            mine = "127.0.0.1"
        try:
            sk.sendto(f"LEO-HERE|{host}|{mine}|{PORT}".encode("utf-8", "replace"), addr)
        except OSError:
            pass


def _single_leo_guard():
    sk = _beacon_bind()
    other = None
    if sk is None:
        other = _find_other_leo(1.5) or _find_other_leo(1.5)
        if other is None:
            return
    else:
        other = _find_other_leo()
    if other is None:
        _BEACON["sock"] = sk
        _beacon_start()
        return
    if sk is not None:
        sk.close()
    host, ip, port = other
    here = ip in ("127.0.0.1",) or host == socket.gethostname()
    rule = f"  {LINE}{'─' * 60}{RESET}"
    print(f"\n{rule}\n  {GOLD}{BOLD}Project Leo  ·  Already running{RESET}\n{rule}\n")
    print(
        f"  {RED}{BOLD}✗ Leo is already running {'on this PC' if here else 'on this network'}{RESET}"
    )
    print(
        f"  {MUTED}Only one Leo can run at a time. This copy was stopped before it started.{RESET}\n"
    )
    if not here:
        print(
            f"  {AMBER}◆{RESET}  {MUTED}Running on  {RESET}{TEXT}{host} ({ip}){RESET}"
        )
    if port != "?":
        print(
            f"  {AMBER}◆{RESET}  {MUTED}Open it at  {RESET}{TEXT}{BOLD}http://{'localhost' if here else ip}:{port}{RESET}"
        )
    print(
        f"\n  {MUTED}To start this copy instead, close the other Leo window first,{RESET}"
    )
    print(f"  {MUTED}then run {TEXT}Start-Leo.bat{MUTED} again.{RESET}\n")
    try:
        if os.name == "nt":
            import msvcrt

            print(
                f"  {MUTED}Press any key to close this window...{RESET}",
                end="",
                flush=True,
            )
            msvcrt.getch()
    except Exception:
        pass
    sys.exit(7)


def _beacon_start():
    sk = _BEACON.get("sock")
    if sk is not None:
        t = threading.Thread(target=_beacon_serve, args=(sk,), daemon=True)
        _HOUSEKEEPING.add(t)
        t.start()


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Project Leo local sharing server")
    parser.add_argument(
        "--local-only", action="store_true", help="bind only to IPv4 loopback"
    )
    parser.add_argument(
        "--share",
        metavar="DIRECTORY",
        help="share only this directory and disable drive switching",
    )
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument(
        "--reset-login",
        action="store_true",
        help="replace the local account and revoke its devices",
    )
    parser.add_argument("--startup-owner", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("Port must be between 1 and 65535")
    PORT, _LOCAL_ONLY = args.port, args.local_only
    if args.share:
        chosen = os.path.abspath(args.share)
        if not os.path.isdir(chosen) or not _shareable(chosen):
            parser.error("Choose an accessible shared directory outside Leo")
        ROOT_FOLDER = chosen
        _ROOT_AUTO = ALLOW_DRIVE_SWITCH = False
        _DRIVE = _drive_context(chosen, os.path.splitdrive(chosen)[0] or chosen)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")
    if sys.platform == "win32":
        os.system("color")
        try:
            import ctypes

            ctypes.windll.kernel32.SetConsoleMode(
                ctypes.windll.kernel32.GetStdHandle(-11), 7
            )
        except:
            pass
    _single_leo_guard()
    _migrate_old_cache()
    _scan_core()
    _startup_begin()
    if _LOCAL_ONLY:
        _OFFLINE_OK["on"] = True
    else:
        check_network_first()
    _cache_phase()
    print("  Starting Project Leo...", flush=True)
    setup_credentials()
    choose_drive_at_start()
    check_runtime()
    worker = threading.Thread(target=_log_worker, daemon=True)
    _HOUSEKEEPING.add(worker)
    worker.start()
    try:
        _directory(CACHE_DIR, create=True)
        _directory(TMP_DIR, create=True)
    except OSError as exc:
        print(f"  Cache directory unavailable: {exc}")
    _zip_cleanup_leftovers()
    try:
        _n = _journal_sweep()
        if _n:
            print(
                f"  \033[92m✓ Removed {_n} unfinished upload file(s) left by the last run\033[0m"
            )
    except Exception:
        pass
    worker = threading.Thread(target=_zip_janitor, daemon=True)
    _HOUSEKEEPING.add(worker)
    worker.start()
    _install_exit_hooks()
    _start_tmp_watchdog()
    banner()
    print(f"  Media cache: {CACHE_DIR}")
    worker = threading.Thread(target=_network_watcher, daemon=True)
    _HOUSEKEEPING.add(worker)
    worker.start()
    try:
        for _try in range(8):
            try:
                server = ThreadedHTTPServer(
                    ("127.0.0.1" if _LOCAL_ONLY else "0.0.0.0", PORT), LeoHandler
                )
                break
            except OSError:
                if _try == 7:
                    raise
                time.sleep(0.5)
    except OSError as exc:
        print(f"\n  {RED}{BOLD}✗ Leo cannot use port {PORT}{RESET}")
        print(
            f"  {MUTED}Another Leo (or another program) is already using it. Only one Leo can run at a time.{RESET}"
        )
        print(
            f"  {MUTED}Close the other Leo window, then run Start-Leo.bat again.  ({exc}){RESET}\n"
        )
        try:
            _leo_exit_cleanup()
        except Exception:
            pass
        sys.exit(7)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        _CTRLC[0] = True
        try:
            server.server_close()
        except Exception:
            pass
        try:
            _up_abort_all()
        except Exception:
            pass
        try:
            _exit_with_progress()
        except BaseException:
            pass
        print(f"\n  {AMBER}{BOLD}◆ Project Leo — Bye! 🦁{RESET}\n", flush=True)
