_ECC_M = {
    1: (10, [(1, 16)]),
    2: (16, [(1, 28)]),
    3: (26, [(1, 44)]),
    4: (18, [(2, 32)]),
    5: (24, [(2, 43)]),
    6: (16, [(4, 27)]),
    7: (18, [(4, 31)]),
    8: (22, [(2, 38), (2, 39)]),
    9: (22, [(3, 36), (2, 37)]),
    10: (26, [(4, 43), (1, 44)]),
}
_ALIGN = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
}

_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]


def _gmul(a, b):
    return 0 if a == 0 or b == 0 else _EXP[_LOG[a] + _LOG[b]]


def _rs_generator(n):
    g = [1]
    for i in range(n):
        ng = [0] * (len(g) + 1)
        for j, c in enumerate(g):
            ng[j] ^= c
            ng[j + 1] ^= _gmul(c, _EXP[i])
        g = ng
    return g


def _rs_remainder(data, n):
    g = _rs_generator(n)
    rem = [0] * n
    for b in data:
        f = b ^ rem[0]
        rem = rem[1:] + [0]
        if f:
            for i in range(n):
                rem[i] ^= _gmul(g[i + 1], f)
    return rem


def _pick_version(nbytes):
    for ver, (_, groups) in _ECC_M.items():
        cc = 8 if ver < 10 else 16
        if 4 + cc + 8 * nbytes <= 8 * sum(n * d for n, d in groups):
            return ver
    raise ValueError("Text too long for the built-in QR generator")


def _codewords(data, ver):
    ecc_len, groups = _ECC_M[ver]
    cap = 8 * sum(n * d for n, d in groups)
    bits = []

    def put(val, n):
        bits.extend((val >> (n - 1 - i)) & 1 for i in range(n))

    put(0b0100, 4)
    put(len(data), 8 if ver < 10 else 16)
    for b in data:
        put(b, 8)
    put(0, min(4, cap - len(bits)))
    while len(bits) % 8:
        bits.append(0)
    i = 0
    while len(bits) < cap:
        put((0xEC, 0x11)[i & 1], 8)
        i += 1
    cw = [int("".join(map(str, bits[k : k + 8])), 2) for k in range(0, len(bits), 8)]

    blocks, pos = [], 0
    for n, d in groups:
        for _ in range(n):
            blk = cw[pos : pos + d]
            pos += d
            blocks.append((blk, _rs_remainder(blk, ecc_len)))
    out = []
    for i in range(max(len(b[0]) for b in blocks)):
        for blk, _ in blocks:
            if i < len(blk):
                out.append(blk[i])
    for i in range(ecc_len):
        for _, ecc in blocks:
            out.append(ecc[i])
    return out


class _Matrix:
    def __init__(self, ver):
        self.ver = ver
        self.size = ver * 4 + 17
        s = self.size
        self.mod = [[False] * s for _ in range(s)]
        self.fn = [[False] * s for _ in range(s)]
        self._function_patterns()

    def _set(self, x, y, dark):
        self.mod[y][x] = bool(dark)
        self.fn[y][x] = True

    def _function_patterns(self):
        s = self.size
        for i in range(8, s - 8):
            self._set(i, 6, i % 2 == 0)
            self._set(6, i, i % 2 == 0)
        for cx, cy in ((0, 0), (s - 7, 0), (0, s - 7)):
            for dy in range(-1, 8):
                for dx in range(-1, 8):
                    x, y = cx + dx, cy + dy
                    if 0 <= x < s and 0 <= y < s:
                        ring = (
                            0 <= dx <= 6
                            and 0 <= dy <= 6
                            and (
                                dx in (0, 6)
                                or dy in (0, 6)
                                or (2 <= dx <= 4 and 2 <= dy <= 4)
                            )
                        )
                        self._set(x, y, ring)
        pos = _ALIGN[self.ver]
        last = len(pos) - 1
        for i, cy in enumerate(pos):
            for j, cx in enumerate(pos):
                if (
                    (i == 0 and j == 0)
                    or (i == 0 and j == last)
                    or (i == last and j == 0)
                ):
                    continue
                for dy in range(-2, 3):
                    for dx in range(-2, 3):
                        self._set(cx + dx, cy + dy, max(abs(dx), abs(dy)) != 1)
        self.draw_format(0)
        if self.ver >= 7:
            rem = self.ver
            for _ in range(12):
                rem = (rem << 1) ^ ((rem >> 11) * 0x1F25)
            bits = self.ver << 12 | rem
            for i in range(18):
                a, b = s - 11 + i % 3, i // 3
                self._set(a, b, (bits >> i) & 1)
                self._set(b, a, (bits >> i) & 1)

    def draw_format(self, mask):
        s = self.size
        data = (0 << 3) | mask
        rem = data
        for _ in range(10):
            rem = (rem << 1) ^ ((rem >> 9) * 0x537)
        bits = (data << 10 | rem) ^ 0x5412
        g = lambda i: (bits >> i) & 1
        for i in range(0, 6):
            self._set(8, i, g(i))
        self._set(8, 7, g(6))
        self._set(8, 8, g(7))
        self._set(7, 8, g(8))
        for i in range(9, 15):
            self._set(14 - i, 8, g(i))
        for i in range(0, 8):
            self._set(s - 1 - i, 8, g(i))
        for i in range(8, 15):
            self._set(8, s - 15 + i, g(i))
        self._set(8, s - 8, True)

    def place_data(self, cws):
        s = self.size
        i = 0
        total = len(cws) * 8
        right = s - 1
        while right >= 1:
            if right == 6:
                right = 5
            upward = ((right + 1) & 2) == 0
            for vert in range(s):
                y = s - 1 - vert if upward else vert
                for j in range(2):
                    x = right - j
                    if not self.fn[y][x] and i < total:
                        self.mod[y][x] = bool((cws[i >> 3] >> (7 - (i & 7))) & 1)
                        i += 1
            right -= 2

    def apply_mask(self, mask):
        f = _MASKS[mask]
        for y in range(self.size):
            for x in range(self.size):
                if not self.fn[y][x] and f(x, y):
                    self.mod[y][x] = not self.mod[y][x]


_MASKS = [
    lambda x, y: (x + y) % 2 == 0,
    lambda x, y: y % 2 == 0,
    lambda x, y: x % 3 == 0,
    lambda x, y: (x + y) % 3 == 0,
    lambda x, y: (x // 3 + y // 2) % 2 == 0,
    lambda x, y: (x * y) % 2 + (x * y) % 3 == 0,
    lambda x, y: ((x * y) % 2 + (x * y) % 3) % 2 == 0,
    lambda x, y: ((x + y) % 2 + (x * y) % 3) % 2 == 0,
]


def _penalty(g):
    n = len(g)
    p = 0
    for line in g + [list(c) for c in zip(*g)]:
        run = 1
        for i in range(1, n):
            if line[i] == line[i - 1]:
                run += 1
            else:
                if run >= 5:
                    p += run - 2
                run = 1
        if run >= 5:
            p += run - 2
        s = "".join("1" if v else "0" for v in line)
        p += 40 * (s.count("10111010000") + s.count("00001011101"))
    for y in range(n - 1):
        for x in range(n - 1):
            if g[y][x] == g[y][x + 1] == g[y + 1][x] == g[y + 1][x + 1]:
                p += 3
    dark = sum(map(sum, g))
    total = n * n
    p += ((abs(dark * 20 - total * 10) + total - 1) // total - 1) * 10
    return p


def encode(text):
    data = text.encode("utf-8")
    ver = _pick_version(len(data))
    cws = _codewords(data, ver)
    best, best_pen = None, None
    for mask in range(8):
        m = _Matrix(ver)
        m.place_data(cws)
        m.apply_mask(mask)
        m.draw_format(mask)
        pen = _penalty(m.mod)
        if best_pen is None or pen < best_pen:
            best, best_pen = m.mod, pen
    return best


def qr_terminal(text, border=3, indent="  "):
    grid = encode(text)
    n = len(grid)
    size = n + 2 * border

    def light(x, y):
        gx, gy = x - border, y - border
        if 0 <= gx < n and 0 <= gy < n:
            return not grid[gy][gx]
        return True

    lines = []
    for y in range(0, size, 2):
        row = []
        for x in range(size):
            top, bot = light(x, y), light(x, y + 1)
            row.append("█" if top and bot else "▀" if top else "▄" if bot else " ")
        lines.append(
            indent + "\033[38;2;255;255;255;48;2;0;0;0m" + "".join(row) + "\033[0m"
        )
    return lines


def _demo_url():
    import socket

    sk = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sk.connect(("8.8.8.8", 80))
        ip = sk.getsockname()[0]
    except OSError:
        ip = "127.0.0.1"
    finally:
        sk.close()
    return f"http://{ip}:8000"


if __name__ == "__main__":
    import sys

    for ln in qr_terminal(sys.argv[1] if len(sys.argv) > 1 else _demo_url()):
        print(ln)
