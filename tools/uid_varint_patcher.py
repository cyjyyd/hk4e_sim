#!/usr/bin/env python3
"""Protobuf-aware varint value patcher used for player UID migration.

Replaces every varint VALUE equal to OLD_UID with NEW_UID inside a protobuf
message, and updates length prefixes when nested message sizes change.

Safety:
- Original blob must round-trip through the parser (parse+re-encode == original).
- Length-delimited sub-payloads are only recursed into when they round-trip AND
  contain the old varint byte sequence.
- Wire types 3/4 (groups) are rejected to avoid corrupting unknown data.

Usage:
  python3 tools/uid_varint_patcher.py --in player.bin --out player_new.bin \
      --old 10005 --new 999999999
"""

import argparse
import struct
import sys
import zlib


def encode_varint(value):
    out = bytearray()
    v = value
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v)
    return bytes(out)


def read_varint(buf, off):
    result = 0
    shift = 0
    start = off
    while True:
        if off >= len(buf):
            raise ValueError("truncated varint")
        b = buf[off]
        off += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, start, off
        shift += 7
        if shift > 63:
            raise ValueError("varint too long")


def old_pattern(old_uid):
    return encode_varint(old_uid)


def roundtrip_ok(buf):
    try:
        out, _ = patch_message(buf, None, None)
        return out == buf
    except Exception:
        return False


def try_packed_varint_patch(buf, old_uid, new_uid):
    """Patch a packed repeated varint payload (protobuf wire type 2 of varints)."""
    out = bytearray()
    off = 0
    changed = False
    while off < len(buf):
        try:
            value, vstart, off = read_varint(buf, off)
        except ValueError:
            return None
        if old_uid is not None and value == old_uid:
            out += encode_varint(new_uid)
            changed = True
        else:
            out += buf[vstart:off]
    if off != len(buf):
        return None
    return bytes(out), changed


def patch_fields(buf, old_uid, new_uid, stop_field=None):
    out = bytearray()
    off = 0
    changed = False
    pattern = old_pattern(old_uid) if old_uid is not None else b""

    while off < len(buf):
        start = off
        tag, _, off = read_varint(buf, off)
        field = tag >> 3
        wire = tag & 7

        if wire == 4:
            if stop_field is None or field != stop_field:
                raise ValueError("unexpected/mismatched end group")
            out += buf[start:off]
            return bytes(out), changed, off

        if wire == 3:
            body, sub_changed, off = patch_fields(buf, old_uid, new_uid, stop_field=field)
            out += encode_varint(tag) + body
            changed = changed or sub_changed
            continue

        if wire == 0:
            value, vstart, off = read_varint(buf, off)
            if old_uid is not None and value == old_uid:
                out += encode_varint(tag) + encode_varint(new_uid)
                changed = True
            else:
                out += buf[start:off]
        elif wire == 2:
            length, lstart, off = read_varint(buf, off)
            payload = buf[off : off + length]
            if len(payload) != length:
                raise ValueError("length-delimited field out of bounds")
            off += length
            if old_uid is not None and pattern in payload:
                if roundtrip_ok(payload):
                    sub, sub_changed, _ = patch_fields(payload, old_uid, new_uid)
                    if sub_changed and roundtrip_ok(sub):
                        out += encode_varint(tag) + encode_varint(len(sub)) + sub
                        changed = True
                        continue
                packed = try_packed_varint_patch(payload, old_uid, new_uid)
                if packed and packed[1]:
                    sub, sub_changed = packed
                    out += encode_varint(tag) + encode_varint(len(sub)) + sub
                    changed = True
                    continue
            out += buf[start:off]
        elif wire == 1:
            if off + 8 > len(buf):
                raise ValueError("fixed64 out of bounds")
            out += buf[start:off]
            out += buf[off : off + 8]
            off += 8
        elif wire == 5:
            if off + 4 > len(buf):
                raise ValueError("fixed32 out of bounds")
            out += buf[start:off]
            out += buf[off : off + 4]
            off += 4
        else:
            raise ValueError(f"unsupported wire type {wire} at field {field}")

    if stop_field is not None:
        raise ValueError("missing end group")
    return bytes(out), changed, off


def patch_message(buf, old_uid, new_uid):
    out, changed, off = patch_fields(buf, old_uid, new_uid)
    if off != len(buf):
        raise ValueError("trailing bytes after message")
    return out, changed


ZLIBX_MAGIC = b"ZLIBx"


def is_zlibx(buf):
    return buf[:5] == ZLIBX_MAGIC


def decode_zlibx(buf):
    if not is_zlibx(buf):
        raise ValueError("not a ZLIBx blob")
    d = zlib.decompressobj(-15)
    inner = d.decompress(buf[6:])
    tail = d.unused_data
    if len(tail) != 4:
        raise ValueError(f"ZLIBx trailing bytes = {len(tail)}, expected 4")
    expected = struct.unpack(">I", tail)[0]
    actual = zlib.adler32(inner)
    if expected != actual:
        raise ValueError(f"ZLIBx adler32 mismatch: stored {expected:#x}, actual {actual:#x}")
    return inner


def encode_zlibx(inner, flag_byte=0x9C, level=6):
    co = zlib.compressobj(level=level, wbits=-15)
    compressed = co.compress(inner) + co.flush()
    return (
        ZLIBX_MAGIC
        + bytes([flag_byte])
        + compressed
        + struct.pack(">I", zlib.adler32(inner))
    )


def patch_blob(buf, old_uid, new_uid):
    """Patch a stored blob: ZLIBx container or plain protobuf."""
    if is_zlibx(buf):
        inner = decode_zlibx(buf)
        patched_inner, changed = patch_message(inner, old_uid, new_uid)
        if not changed:
            return buf, False
        return encode_zlibx(patched_inner, flag_byte=buf[5]), True
    patched, changed = patch_message(buf, old_uid, new_uid)
    return patched, changed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--in", dest="src", required=True)
    parser.add_argument("--out", dest="dst", required=True)
    parser.add_argument("--old", type=int, required=True)
    parser.add_argument("--new", type=int, required=True)
    args = parser.parse_args()

    data = open(args.src, "rb").read()
    if is_zlibx(data):
        try:
            decode_zlibx(data)
        except Exception as e:
            print(f"ERROR: {e}", file=sys.stderr)
            sys.exit(2)
    elif not roundtrip_ok(data):
        print("ERROR: original blob does not round-trip; refusing to patch", file=sys.stderr)
        sys.exit(2)

    patched, changed = patch_blob(data, args.old, args.new)
    if not changed:
        print("WARNING: no occurrences of old UID found", file=sys.stderr)
    if is_zlibx(patched):
        try:
            decode_zlibx(patched)
        except Exception as e:
            print(f"ERROR: patched ZLIBx invalid: {e}", file=sys.stderr)
            sys.exit(2)
    elif not roundtrip_ok(patched):
        print("ERROR: patched blob does not round-trip", file=sys.stderr)
        sys.exit(2)

    with open(args.dst, "wb") as f:
        f.write(patched)
    def count_hits(blob):
        if is_zlibx(blob):
            try:
                blob = decode_zlibx(blob)
            except Exception:
                return 0, 0
        return blob.count(encode_varint(args.old)), blob.count(encode_varint(args.new))

    old_hits, new_hits = count_hits(data)
    old_hits_new, new_hits_new = count_hits(patched)
    print(
        f"ok: {args.src} -> {args.dst} "
        f"len {len(data)} -> {len(patched)} "
        f"old_varint_hits {old_hits} -> {old_hits_new} "
        f"new_varint_hits {new_hits} -> {new_hits_new}"
    )


if __name__ == "__main__":
    main()
