import base64
import os
import struct

_MAX_TAG = 40 * 1024 * 1024


def _u32(b):
    return struct.unpack(">I", b)[0]


def _synchsafe(b):
    return (b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]


def _fix_mojibake(s):
    if any(0x80 <= ord(c) <= 0xFF for c in s):
        try:
            fixed = s.encode("latin-1").decode("utf-8")
            if fixed != s:
                return fixed
        except (UnicodeEncodeError, UnicodeDecodeError):
            pass
    return s


def _clean(s):
    return (s or "").replace("\x00", "/").strip(" \t\r\n/")


def _sniff_image(data, mime=None):
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"GIF8":
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:2] == b"BM":
        return "image/bmp"
    if mime and mime.startswith("image/"):
        return mime
    return None


def _decode_text(enc, raw):
    try:
        if enc == 0:
            return _fix_mojibake(raw.decode("latin-1"))
        if enc == 1:
            return raw.decode("utf-16")
        if enc == 2:
            return raw.decode("utf-16-be")
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("latin-1", "replace")


def _split_term(enc, raw):
    if enc in (1, 2):
        i = 0
        while i + 1 < len(raw):
            if raw[i] == 0 and raw[i + 1] == 0:
                return raw[:i], raw[i + 2:]
            i += 2
        return raw, b""
    i = raw.find(b"\x00")
    return (raw, b"") if i < 0 else (raw[:i], raw[i + 1:])


def _deunsync(b):
    return b.replace(b"\xff\x00", b"\xff")


def _parse_id3v2_meta(f, out, major, flags, size):
    idlen, hlen = (3, 6) if major == 2 else (4, 10)
    pos = 0
    if flags & 0x40 and major >= 3 and size >= 4:
        ext = f.read(4)
        if len(ext) < 4:
            return 10 + size + (10 if flags & 0x10 and major == 4 else 0)
        pos = min(_synchsafe(ext) if major == 4 else _u32(ext) + 4, size)
        f.seek(10 + pos)
    while pos + hlen <= size:
        head = f.read(hlen)
        if len(head) < hlen or head[:1] == b"\x00":
            break
        fid = head[:idlen]
        if major == 2:
            fsize = (head[3] << 16) | (head[4] << 8) | head[5]
            fflags = 0
        else:
            fsize = _synchsafe(head[4:8]) if major == 4 else _u32(head[4:8])
            fflags = (head[8] << 8) | head[9]
        pos += hlen
        if fsize > size - pos:
            break
        fid = fid.decode("latin-1")
        if fid in ("TIT2", "TT2", "TPE1", "TP1", "TALB", "TAL", "TPE2", "TP2", "TDRC", "TYER", "TYE") and fsize <= 65536:
            body = f.read(fsize)
            if major == 4 and fflags & 0x0001 and len(body) >= 4:
                body = body[4:]
            if major == 4 and fflags & 0x0002:
                body = _deunsync(body)
            if body:
                text = _clean(_decode_text(body[0], body[1:]))
                key = {"TIT2": "title", "TT2": "title", "TPE1": "artist", "TP1": "artist",
                       "TALB": "album", "TAL": "album", "TPE2": "albumartist", "TP2": "albumartist",
                       "TDRC": "year", "TYER": "year", "TYE": "year"}[fid]
                if text and not out.get(key):
                    out[key] = text[:4] if key == "year" else text
        else:
            if fid in ("APIC", "PIC") and fsize:
                out["cover"] = True
            f.seek(fsize, os.SEEK_CUR)
        pos += fsize
    return 10 + size + (10 if flags & 0x10 and major == 4 else 0)


def _parse_id3v2(f, out, include_cover=True):
    head = f.read(10)
    if len(head) < 10 or head[:3] != b"ID3":
        return 0
    major, flags = head[3], head[5]
    size = _synchsafe(head[6:10])
    end = 10 + size + (10 if flags & 0x10 and major == 4 else 0)
    if size > _MAX_TAG:
        return end
    if not include_cover and not (flags & 0x80 and major < 4):
        return _parse_id3v2_meta(f, out, major, flags, size)
    data = f.read(size)
    if flags & 0x80 and major < 4:
        data = _deunsync(data)
    pos = 0
    if flags & 0x40 and major >= 3 and len(data) >= 4:
        ext = _synchsafe(data[:4]) if major == 4 else _u32(data[:4]) + 4
        pos = min(ext, len(data))
    idlen, hlen = (3, 6) if major == 2 else (4, 10)
    pics = []
    while pos + hlen <= len(data):
        fid = data[pos:pos + idlen]
        if fid[0:1] == b"\x00":
            break
        if major == 2:
            fsize = (data[pos + 3] << 16) | (data[pos + 4] << 8) | data[pos + 5]
            fflags = 0
        else:
            fsize = _synchsafe(data[pos + 4:pos + 8]) if major == 4 else _u32(data[pos + 4:pos + 8])
            fflags = (data[pos + 8] << 8) | data[pos + 9]
        body = data[pos + hlen:pos + hlen + fsize]
        pos += hlen + fsize
        if major == 4:
            if fflags & 0x0001 and len(body) >= 4:
                body = body[4:]
            if fflags & 0x0002:
                body = _deunsync(body)
        if not body:
            continue
        fid = fid.decode("latin-1")
        if fid in ("TIT2", "TT2", "TPE1", "TP1", "TALB", "TAL", "TPE2", "TP2", "TDRC", "TYER", "TYE"):
            text = _clean(_decode_text(body[0], body[1:]))
            key = {"TIT2": "title", "TT2": "title", "TPE1": "artist", "TP1": "artist",
                   "TALB": "album", "TAL": "album", "TPE2": "albumartist", "TP2": "albumartist",
                   "TDRC": "year", "TYER": "year", "TYE": "year"}[fid]
            if text and not out.get(key):
                out[key] = text[:4] if key == "year" else text
        elif fid in ("APIC", "PIC"):
            try:
                enc = body[0]
                if fid == "PIC":
                    mime = "image/" + body[1:4].decode("latin-1").lower().replace("jpg", "jpeg")
                    rest = body[4:]
                else:
                    mt, rest = _split_term(0, body[1:])
                    mime = mt.decode("latin-1").lower()
                ptype = rest[0]
                _desc, img = _split_term(enc, rest[1:])
                pics.append((ptype, mime, img))
            except Exception:
                pass
    if pics and not out.get("cover"):
        pics.sort(key=lambda p: 0 if p[0] == 3 else 1)
        for _t, mime, img in pics:
            m = _sniff_image(img, mime)
            if m and img:
                out["cover"] = (m, img)
                break
    return end


def _parse_id3v1(path, out):
    try:
        with open(path, "rb") as f:
            f.seek(-128, os.SEEK_END)
            b = f.read(128)
    except OSError:
        return
    if b[:3] != b"TAG":
        return
    def s(x):
        return _clean(_fix_mojibake(x.split(b"\x00")[0].decode("latin-1")))
    for key, val in (("title", s(b[3:33])), ("artist", s(b[33:63])), ("album", s(b[63:93]))):
        if val and not out.get(key):
            out[key] = val


def _parse_vorbis_comment(b, out, include_cover=True):
    try:
        vlen = struct.unpack("<I", b[:4])[0]
        pos = 4 + vlen
        n = struct.unpack("<I", b[pos:pos + 4])[0]
        pos += 4
        for _ in range(n):
            ln = struct.unpack("<I", b[pos:pos + 4])[0]
            pos += 4
            item = b[pos:pos + ln].decode("utf-8", "replace")
            pos += ln
            if "=" not in item:
                continue
            k, v = item.split("=", 1)
            k = k.upper()
            v = v.strip()
            if k == "TITLE" and v and not out.get("title"):
                out["title"] = v
            elif k == "ARTIST" and v and not out.get("artist"):
                out["artist"] = v
            elif k == "ALBUMARTIST" and v and not out.get("albumartist"):
                out["albumartist"] = v
            elif k == "ALBUM" and v and not out.get("album"):
                out["album"] = v
            elif k in ("DATE", "YEAR") and v and not out.get("year"):
                out["year"] = v[:4]
            elif k == "METADATA_BLOCK_PICTURE" and not out.get("cover"):
                if not include_cover:
                    out["cover"] = True
                    continue
                try:
                    _parse_flac_picture(base64.b64decode(v), out)
                except Exception:
                    pass
    except Exception:
        pass


def _parse_flac_picture(b, out):
    ptype = _u32(b[0:4])
    ml = _u32(b[4:8])
    mime = b[8:8 + ml].decode("latin-1").lower()
    p = 8 + ml
    dl = _u32(b[p:p + 4])
    p += 4 + dl + 16
    il = _u32(b[p:p + 4])
    img = b[p + 4:p + 4 + il]
    m = _sniff_image(img, mime)
    if m and img and (ptype == 3 or not out.get("cover")):
        out["cover"] = (m, img)


def _parse_flac(f, out, include_cover=True):
    if f.read(4) != b"fLaC":
        return
    last = False
    while not last:
        h = f.read(4)
        if len(h) < 4:
            return
        last = bool(h[0] & 0x80)
        btype = h[0] & 0x7F
        ln = (h[1] << 16) | (h[2] << 8) | h[3]
        if btype == 6 and not include_cover:
            if ln:
                out["cover"] = True
            f.seek(ln, os.SEEK_CUR)
        elif btype in (4, 6) and ln <= _MAX_TAG:
            blk = f.read(ln)
            if btype == 4:
                _parse_vorbis_comment(blk, out, include_cover)
            else:
                try:
                    _parse_flac_picture(blk, out)
                except Exception:
                    pass
        else:
            f.seek(ln, os.SEEK_CUR)


def _parse_ogg(f, out, include_cover=True):
    packets, cur, total = [], b"", 0
    while len(packets) < 2 and total < _MAX_TAG:
        h = f.read(27)
        if len(h) < 27 or h[:4] != b"OggS":
            break
        nseg = h[26]
        segs = f.read(nseg)
        body = f.read(sum(segs))
        total += len(body)
        p = 0
        for s in segs:
            cur += body[p:p + s]
            p += s
            if s < 255:
                packets.append(cur)
                cur = b""
    if len(packets) < 2:
        return
    pk = packets[1]
    if pk[:8] == b"OpusTags":
        _parse_vorbis_comment(pk[8:], out, include_cover)
    elif pk[:7] == b"\x03vorbis":
        _parse_vorbis_comment(pk[7:], out, include_cover)


def _atoms(f, start, end):
    pos = start
    while pos + 8 <= end:
        f.seek(pos)
        h = f.read(8)
        if len(h) < 8:
            return
        size = _u32(h[:4])
        typ = h[4:8]
        hdr = 8
        if size == 1:
            ext = f.read(8)
            if len(ext) < 8:
                return
            size = struct.unpack(">Q", ext)[0]
            hdr = 16
        elif size == 0:
            size = end - pos
        if size < hdr:
            return
        yield typ, pos + hdr, min(pos + size, end)
        pos += size


def _mp4_find(f, start, end, path):
    for typ, s, e in _atoms(f, start, end):
        if typ == path[0]:
            if len(path) == 1:
                return s, e
            if typ == b"meta":
                s += 4
            r = _mp4_find(f, s, e, path[1:])
            if r:
                return r
    return None


def _parse_mp4(f, out, size, include_cover=True):
    moov = _mp4_find(f, 0, size, [b"moov"])
    if not moov:
        return
    ilst = (_mp4_find(f, moov[0], moov[1], [b"udta", b"meta", b"ilst"]) or
            _mp4_find(f, moov[0], moov[1], [b"meta", b"ilst"]))
    if not ilst:
        return
    for typ, s, e in _atoms(f, ilst[0], ilst[1]):
        if typ not in (b"\xa9nam", b"\xa9ART", b"aART", b"\xa9alb", b"\xa9day", b"covr"):
            continue
        if typ == b"covr" and not include_cover:
            out["cover"] = True
            continue
        for t2, s2, e2 in _atoms(f, s, e):
            if t2 != b"data" or e2 - s2 < 8 or e2 - s2 > _MAX_TAG:
                continue
            f.seek(s2)
            blob = f.read(e2 - s2)
            flags = _u32(blob[:4]) & 0xFFFFFF
            payload = blob[8:]
            if typ == b"covr":
                m = _sniff_image(payload, {13: "image/jpeg", 14: "image/png"}.get(flags))
                if m and not out.get("cover"):
                    out["cover"] = (m, payload)
            else:
                text = _clean(payload.decode("utf-8", "replace"))
                key = {b"\xa9nam": "title", b"\xa9ART": "artist", b"aART": "albumartist",
                       b"\xa9alb": "album", b"\xa9day": "year"}[typ]
                if text and not out.get(key):
                    out[key] = text[:4] if key == "year" else text
            break


def _parse_riff_aiff(f, out, size, include_cover=True):
    """WAV ('id3 ' chunk) and AIFF ('ID3 ' chunk): read the ID3v2 tag directly, so the big uncompressed files
    never need ffmpeg just to find their artwork."""
    head = f.read(12)
    if len(head) < 12:
        return
    little = head[:4] in (b"RIFF", b"RF64")
    if not (little or head[:4] == b"FORM"):
        return
    pos = 12
    while pos + 8 <= size:
        f.seek(pos)
        h = f.read(8)
        if len(h) < 8:
            return
        ln = struct.unpack("<I" if little else ">I", h[4:8])[0]
        if h[:4].lower() == b"id3 ":
            f.seek(pos + 8)
            _parse_id3v2(f, out, include_cover)
            return
        pos += 8 + ln + (ln & 1)


def read_tags(path, include_cover=True):
    out = {"title": "", "artist": "", "album": "", "year": "", "cover": None}
    try:
        size = os.path.getsize(path)
        with open(path, "rb") as f:
            magic = f.read(12)
            f.seek(0)
            if magic[:3] == b"ID3":
                after = _parse_id3v2(f, out, include_cover)
                f.seek(after)
                if f.read(4) == b"fLaC":
                    f.seek(after)
                    _parse_flac(f, out, include_cover)
            elif magic[:4] == b"fLaC":
                _parse_flac(f, out, include_cover)
            elif magic[:4] == b"OggS":
                _parse_ogg(f, out, include_cover)
            elif magic[4:8] == b"ftyp":
                _parse_mp4(f, out, size, include_cover)
            elif magic[:4] in (b"RIFF", b"RF64", b"FORM"):
                _parse_riff_aiff(f, out, size, include_cover)
        if not out["title"] and not out["artist"]:
            _parse_id3v1(path, out)
    except Exception:
        out["_err"] = True
    if not out["artist"] and out.get("albumartist"):
        out["artist"] = out["albumartist"]
    return out