import copy
import csv
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import stat
import subprocess
import tempfile
import threading
import time
from pathlib import Path

WEEK = 7 * 86400
SESSION = 12 * 3600
REMEMBER = 10 * 365 * 86400
ROUNDS = 600_000
HEX = re.compile(r"[0-9a-f]{64}\Z")
MIN_LEN = 6


class StoreError(Exception):
    pass


def digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def valid_user(name):
    return (
        isinstance(name, str)
        and 3 <= len(name) <= 128
        and name == name.strip()
        and name.isprintable()
    )


def valid_secret(text):
    return (
        isinstance(text, str)
        and 0 < len(text) <= 256
        and not any(0xD800 <= ord(c) <= 0xDFFF for c in text)
    )


def good_password(user, text):
    return valid_secret(text) and len(text) >= MIN_LEN


def derive(password, salt):
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt), ROUNDS
    ).hex()


def regular(path):
    st = path.lstat()
    if (
        not stat.S_ISREG(st.st_mode)
        or st.st_nlink != 1
        or getattr(st, "st_file_attributes", 0) & 1024
    ):
        raise StoreError("Unsafe session file. Preserve it and check the installation.")
    return st


def read_json(path):
    if regular(path).st_size > 8 * 1024 * 1024:
        raise StoreError("Session file exceeds the supported size.")
    with path.open("rb") as f:
        raw = f.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        raise StoreError("Session file exceeds the supported size.")
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def protect_dir(path):
    for component in (*reversed(path.parents), path):
        if component == path:
            component.mkdir(mode=0o700, exist_ok=True)
        st = component.lstat()
        if not stat.S_ISDIR(st.st_mode) or getattr(st, "st_file_attributes", 0) & 1024:
            raise StoreError("Unsafe session directory.")
    if os.name != "nt":
        os.chmod(path, 0o700)
        existing = path / "account.json"
        try:
            regular(existing)
        except FileNotFoundError:
            return
        os.chmod(existing, 0o600)
        return
    system = Path(os.environ["SystemRoot"]) / "System32"
    who = subprocess.check_output(
        [str(system / "whoami.exe"), "/user", "/fo", "csv", "/nh"],
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    sid = next(csv.reader([who.decode("ascii", "replace").strip()]))[-1]
    if not re.fullmatch(r"S-1-[0-9-]+", sid):
        raise StoreError("Cannot identify the session-store owner.")
    import ctypes
    from ctypes import wintypes as w

    adv = ctypes.WinDLL("advapi32", use_last_error=True)
    desc = w.LPVOID()
    sddl = f"D:P(A;OICI;FA;;;{sid})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
    if not adv.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        w.LPCWSTR(sddl), 1, ctypes.byref(desc), None
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        for target in (path, path / "account.json"):
            if target != path:
                try:
                    regular(target)
                except FileNotFoundError:
                    continue
            if not adv.SetFileSecurityW(
                w.LPCWSTR(str(target)), w.DWORD(0x80000004), desc
            ):
                raise ctypes.WinError(ctypes.get_last_error())
    finally:
        ctypes.windll.kernel32.LocalFree(desc)


class LoginLimiter:
    def __init__(self):
        self.lock = threading.Lock()
        self.buckets = {}
        self.active = threading.BoundedSemaphore(2)

    def enter(self, peer):
        now = time.monotonic()
        with self.lock:
            for key in [k for k, (_, t) in self.buckets.items() if now - t >= 120]:
                del self.buckets[key]
            if peer not in self.buckets and len(self.buckets) >= 1025:
                return False
            updates = {}
            for key, maximum, seconds in ((None, 30, 1), (peer, 6, 5)):
                tokens, last = self.buckets.get(key, (maximum, now))
                tokens = min(maximum, tokens + (now - last) / seconds)
                if tokens < 1:
                    return False
                updates[key] = (tokens - 1, now)
            if not self.active.acquire(False):
                return False
            self.buckets.update(updates)
            return True


class Auth:
    def __init__(self, core, cache, clock=time.time):
        self.directory = Path(core) / "credentials"
        self.path = self.directory / "account.json"
        self.legacy = ()
        self.now = clock
        self.lock = threading.RLock()
        self.live = {}
        self.state = None
        self.checksum = None
        self.next_sweep = 0
        self.limiter = LoginLimiter()

    def open(self):
        protect_dir(self.directory)
        try:
            data, checksum = read_json(self.path)
        except FileNotFoundError:
            return
        if (
            not isinstance(data, dict)
            or data.get("version") != 1
            or not valid_user(data.get("user"))
            or not re.fullmatch("[0-9a-f]{32}", str(data.get("salt")))
            or not HEX.fullmatch(str(data.get("verifier")))
            or not isinstance(data.get("devices"), dict)
            or not isinstance(data.get("imports"), list)
            or not all(isinstance(k, str) and HEX.fullmatch(k) for k in data["imports"])
        ):
            raise StoreError(
                "Invalid session database. Preserve it for offline recovery."
            )
        for key, row in data["devices"].items():
            if (
                not HEX.fullmatch(key)
                or not isinstance(row, dict)
                or not HEX.fullmatch(str(row.get("family")))
                or type(row.get("legacy")) != bool
                or type(row.get("until")) not in (float, int)
                or not math.isfinite(row["until"])
                or not isinstance(row.get("ip", ""), str)
            ):
                raise StoreError("Invalid remembered-device record.")
        self.state, self.checksum = data, checksum
        self.sweep()

    def _commit(self, data):
        try:
            _, current = read_json(self.path)
        except FileNotFoundError:
            current = None
        except (ValueError, UnicodeError) as exc:
            raise StoreError(
                "Session database changed or became corrupt; original retained."
            ) from exc
        if current != self.checksum:
            raise StoreError("Session database changed on disk; original retained.")
        fd, name = tempfile.mkstemp(
            prefix=".account-", suffix=".tmp", dir=self.directory
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=True, allow_nan=False)
                f.flush()
                os.fsync(f.fileno())
            staged, checksum = read_json(Path(name))
            if staged != data:
                raise StoreError("Could not verify staged session data.")
            os.replace(name, self.path)
            self.state, self.checksum = data, checksum
            if os.name != "nt":
                directory = os.open(self.directory, os.O_RDONLY)
                try:
                    os.fsync(directory)
                finally:
                    os.close(directory)
        finally:
            try:
                os.unlink(name)
            except FileNotFoundError:
                pass

    def configure(self, user, password, reset=False):
        if not valid_user(user) or not valid_secret(password):
            raise ValueError("Use a valid user ID and password.")
        with self.lock:
            imports = []
            for path in self.legacy:
                try:
                    doc, checksum = read_json(path)
                except FileNotFoundError:
                    continue
                imports.append((path, doc, checksum))
            if self.state and not reset and not self.verify(user, password):
                raise ValueError("Credentials do not match the current account.")
            prior = self.state or {}
            pending = [
                item for item in imports if item[2] not in prior.get("imports", [])
            ]
            legacy_fp = digest("leo-sess|" + user + "|" + digest(password))
            for _, doc, _ in pending:
                if (
                    not isinstance(doc, dict)
                    or doc.get("fp") != legacy_fp
                    or not isinstance(doc.get("sessions"), dict)
                ):
                    raise StoreError(
                        "Legacy credentials or file format do not match. Original retained."
                    )
            if not prior or reset:
                if not pending:
                    if len(user) < MIN_LEN:
                        raise ValueError(
                            f"Username must be at least {MIN_LEN} characters."
                        )
                    if not good_password(user, password):
                        raise ValueError(
                            f"Password must be at least {MIN_LEN} characters."
                        )
                salt = secrets.token_hex(16)
                data = dict(
                    version=1,
                    user=user,
                    salt=salt,
                    verifier=derive(password, salt),
                    devices={},
                    imports=list(prior.get("imports", [])),
                )
            else:
                data = copy.deepcopy(prior)
            for _, doc, checksum in pending:
                for key, row in doc["sessions"].items():
                    if (
                        not HEX.fullmatch(key)
                        or not isinstance(row, dict)
                        or row.get("remember") is not True
                        or type(row.get("expires")) not in (int, float)
                        or not math.isfinite(row["expires"])
                    ):
                        raise StoreError(
                            "Malformed legacy device record. Original retained."
                        )
                    until = min(self.now() + WEEK, row["expires"] - 30 * 86400 + WEEK)
                    if until > self.now():
                        data["devices"][key] = dict(
                            family=key, until=until, legacy=True
                        )
                data["imports"].append(checksum)
            self._commit(data)
            if read_json(self.path)[0] != data:
                raise StoreError(
                    "Session migration readback failed. Original retained."
                )
            if reset:
                self.live.clear()
            for path, _, checksum in imports:
                if read_json(path)[1] != checksum:
                    raise StoreError(
                        "Legacy file changed during migration. Original retained."
                    )
                path.unlink()

    def verify(self, user, pw):
        data = self.state
        check = derive(pw, data["salt"])
        return hmac.compare_digest(check, data["verifier"]) & hmac.compare_digest(
            user.encode(), data["user"].encode()
        )

    def sweep(self):
        with self.lock:
            now = self.now()
            if now < self.next_sweep:
                return
            expired = [k for k, v in self.state["devices"].items() if v["until"] <= now]
            if expired:
                data = copy.deepcopy(self.state)
                for k in expired:
                    del data["devices"][k]
                self._commit(data)
            self.live = {k: v for k, v in self.live.items() if v[0] > now}
            self.next_sweep = now + 60

    def _device(self, device, old):
        for value, legacy in ((device, False), (old, True)):
            if HEX.fullmatch(value):
                key = digest(value)
                row = self.state["devices"].get(key)
                if row and row["legacy"] == legacy and row["until"] > self.now():
                    return key, row
        return None, None

    def remembered(self, device, old):
        with self.lock:
            self.sweep()
            _, row = self._device(device, old)
            return (
                {"user": self.state["user"], "expires": row["until"]}
                if row
                else {"user": None}
            )

    def _forget_live(self, key, families):
        self.live = {
            k: v for k, v in self.live.items() if k != key and v[1] not in families
        }

    def issue(self, device, old, remember, resume=False):
        with self.lock:
            self.sweep()
            now = self.now()
            key, row = self._device(device, old)
            if resume and not row:
                return None
            oldkey = digest(old)
            families = {
                r
                for r in (row and row["family"], self.live.get(oldkey, (0, None))[1])
                if r
            }
            data = copy.deepcopy(self.state) if remember or families else None
            family = None
            raw = None
            until = now + SESSION
            if data is not None:
                data["devices"] = {
                    k: v
                    for k, v in data["devices"].items()
                    if v["family"] not in families
                }
                if remember:
                    if len(data["devices"]) >= 4096:
                        raise StoreError("Device limit reached.")
                    family = row["family"] if resume else secrets.token_hex(32)
                    raw = secrets.token_hex(32)
                    end = row["until"] if resume else now + WEEK
                    data["devices"][digest(raw)] = dict(
                        family=family, until=end, legacy=False
                    )
                    until = min(until, end)
                self._commit(data)
            self._forget_live(oldkey, families)
            if len(self.live) >= 4096:
                self.live.pop(next(iter(self.live)))
            session = secrets.token_hex(32)
            self.live[digest(session)] = (until, family)
            return session, raw, max(0, int(end - now)) if raw else 0

    def login(self, old, ip):
        ip = str(ip)[:64]
        with self.lock:
            self.sweep()
            now = self.now()
            data = copy.deepcopy(self.state)
            devices = data["devices"]
            oldkey = digest(old) if HEX.fullmatch(old or "") else None
            if oldkey:
                devices.pop(oldkey, None)
            same = sorted(
                (k for k, v in devices.items() if v.get("ip") == ip),
                key=lambda k: devices[k]["until"],
            )
            for k in same[:-7]:
                devices.pop(k, None)
            while len(devices) >= 4096:
                devices.pop(min(devices, key=lambda k: devices[k]["until"]))
            token = secrets.token_hex(32)
            family = secrets.token_hex(32)
            until = now + REMEMBER
            devices[digest(token)] = dict(
                family=family, until=until, legacy=False, ip=ip
            )
            self._commit(data)
            if oldkey:
                self.live.pop(oldkey, None)
            self.live[digest(token)] = (until, family, ip)
            return token, REMEMBER

    def valid(self, token, ip=""):
        if not HEX.fullmatch(token):
            return False
        with self.lock:
            key = digest(token)
            now = self.now()
            row = self.live.get(key)
            if row is None and self.state:
                saved = self.state["devices"].get(key)
                if saved and not saved["legacy"] and saved["until"] > now:
                    row = (saved["until"], saved["family"], saved.get("ip", ""))
                    self.live[key] = row
            if row is None:
                return False
            if row[0] <= now:
                self.live.pop(key, None)
                return False
            bound = row[2] if len(row) > 2 else ""
            return not bound or not ip or bound == ip

    def logout(self, token, device, everywhere=False):
        with self.lock:
            key = digest(token)
            _, row = self._device(device, token)
            saved = self.state["devices"].get(key)
            families = {
                f
                for f in (
                    row and row["family"],
                    saved and saved["family"],
                    self.live.get(key, (0, None))[1],
                )
                if f
            }
            if everywhere or families:
                data = copy.deepcopy(self.state)
                data["devices"] = {
                    k: v
                    for k, v in data["devices"].items()
                    if not everywhere and k != key and v["family"] not in families
                }
                self._commit(data)
            if everywhere:
                self.live.clear()
            else:
                self._forget_live(key, families)
