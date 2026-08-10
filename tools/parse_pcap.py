#!/usr/bin/env python3
"""Extract HTTP requests/responses from pcap files (Ethernet/IPv4/IPv6/TCP)."""

import argparse
import gzip
import json
import struct
import sys


def read_pcap(path):
    with open(path, "rb") as f:
        data = f.read()
    if len(data) < 24:
        raise ValueError("not a pcap file")
    magic = struct.unpack("<I", data[:4])[0]
    if magic == 0xA1B2C3D4:
        endian = "<"
    elif magic == 0xD4C3B2A1:
        endian = "<"
    else:
        raise ValueError(f"unsupported pcap magic {magic:#x}")
    version_major, version_minor, _, _, snaplen, network = struct.unpack(
        endian + "HHIIII", data[4:24]
    )
    packets = []
    off = 24
    while off + 16 <= len(data):
        ts_sec, ts_usec, incl_len, orig_len = struct.unpack(
            endian + "IIII", data[off : off + 16]
        )
        off += 16
        frame = data[off : off + incl_len]
        off += incl_len
        packets.append(
            {
                "time": ts_sec + ts_usec / 1_000_000,
                "frame": frame,
                "orig_len": orig_len,
            }
        )
    return {"linktype": network, "snaplen": snaplen, "packets": packets}


def parse_ethernet(frame):
    if len(frame) < 14:
        return None
    ethertype = struct.unpack(">H", frame[12:14])[0]
    return ethertype, frame[14:]


def parse_ipv4(payload):
    if len(payload) < 20:
        return None
    ihl = (payload[0] & 0x0F) * 4
    protocol = payload[9]
    src = ".".join(str(b) for b in payload[12:16])
    dst = ".".join(str(b) for b in payload[16:20])
    return {"protocol": protocol, "src": src, "dst": dst, "payload": payload[ihl:]}


def parse_ipv6(payload):
    if len(payload) < 40:
        return None
    next_header = payload[6]
    src = ":".join(
        f"{int.from_bytes(payload[8 + i : 10 + i], 'big'):x}"
        for i in range(0, 16, 2)
    )
    dst = ":".join(
        f"{int.from_bytes(payload[24 + i : 26 + i], 'big'):x}"
        for i in range(0, 16, 2)
    )
    return {"protocol": next_header, "src": src, "dst": dst, "payload": payload[40:]}


def parse_tcp(payload):
    if len(payload) < 20:
        return None
    src_port, dst_port, seq, ack = struct.unpack(">HHII", payload[:12])
    data_offset = (payload[12] >> 4) * 4
    flags = payload[13]
    body = payload[data_offset:]
    return {
        "src_port": src_port,
        "dst_port": dst_port,
        "seq": seq,
        "ack": ack,
        "flags": flags,
        "body": body,
    }


def extract_tcp_streams(pcap):
    streams = {}
    for packet in pcap["packets"]:
        frame = packet["frame"]
        if pcap["linktype"] == 1:  # Ethernet
            parsed = parse_ethernet(frame)
            if not parsed:
                continue
            ethertype, ip_payload = parsed
            if ethertype == 0x0800:
                ip = parse_ipv4(ip_payload)
            elif ethertype == 0x86DD:
                ip = parse_ipv6(ip_payload)
            else:
                continue
        elif pcap["linktype"] in (0, 101):  # loopback / raw
            ip = parse_ipv4(frame[4:]) if len(frame) > 4 else None
        else:
            continue
        if not ip or ip["protocol"] != 6:
            continue
        tcp = parse_tcp(ip["payload"])
        if not tcp or not tcp["body"]:
            continue
        key = (
            ip["src"],
            ip["dst"],
            tcp["src_port"],
            tcp["dst_port"],
        )
        stream = streams.setdefault(
            key, {"src": ip["src"], "dst": ip["dst"], "src_port": tcp["src_port"], "dst_port": tcp["dst_port"], "data": b"", "next_seq": tcp["seq"]}
        )
        if tcp["seq"] == stream["next_seq"]:
            stream["data"] += tcp["body"]
            stream["next_seq"] += len(tcp["body"])
        elif tcp["seq"] + len(tcp["body"]) > stream["next_seq"]:
            # Handle simple overlap/retransmission.
            offset = stream["next_seq"] - tcp["seq"]
            if offset > 0:
                stream["data"] += tcp["body"][offset:]
                stream["next_seq"] += len(tcp["body"]) - offset
    return streams


def parse_http_messages(stream):
    messages = []
    buf = stream["data"]
    while True:
        header_end = buf.find(b"\r\n\r\n")
        if header_end < 0:
            break
        head = buf[:header_end].decode("utf-8", "replace")
        lines = head.split("\r\n")
        start_line = lines[0]
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        body_start = header_end + 4
        content_length = int(headers.get("content-length", "0"))
        if len(buf) < body_start + content_length:
            break
        body = buf[body_start : body_start + content_length]
        buf = buf[body_start + content_length :]
        messages.append(
            {
                "start_line": start_line,
                "headers": headers,
                "body": body,
            }
        )
        if not content_length and not buf.startswith(b"\r\n"):
            # Usually request without body is followed by next request header.
            continue
    return messages


def body_to_text(body):
    if body[:2] == b"\x1f\x8b":
        try:
            body = gzip.decompress(body)
        except OSError:
            pass
    try:
        text = body.decode("utf-8")
        if all(c.isprintable() or c in "\r\n\t" for c in text):
            return text
    except UnicodeDecodeError:
        pass
    return "<binary len=%d base64=%s>" % (len(body), body[:64].hex())


def main():
    parser = argparse.ArgumentParser(description="Extract HTTP messages from pcap")
    parser.add_argument("pcap", help="path to pcap file")
    parser.add_argument("--port", type=int, default=None, help="only show streams on this port")
    parser.add_argument("--json", action="store_true", help="output JSON")
    args = parser.parse_args()

    pcap = read_pcap(args.pcap)
    streams = extract_tcp_streams(pcap)
    output = []
    for key, stream in sorted(streams.items()):
        if args.port and stream["dst_port"] != args.port and stream["src_port"] != args.port:
            continue
        messages = parse_http_messages(stream)
        if not messages:
            continue
        entry = {
            "stream": f"{stream['src']}:{stream['src_port']} -> {stream['dst']}:{stream['dst_port']}",
            "messages": [],
        }
        for msg in messages:
            entry["messages"].append(
                {
                    "start_line": msg["start_line"],
                    "headers": msg["headers"],
                    "body": body_to_text(msg["body"]),
                }
            )
        output.append(entry)

    # Pair requests with responses on the same connection.
    pairs = []
    for key, req_stream in sorted(streams.items()):
        if args.port and not (req_stream["src_port"] == args.port or req_stream["dst_port"] == args.port):
            continue
        req_messages = parse_http_messages(req_stream)
        if not req_messages:
            continue
        is_request = req_messages[0]["start_line"].startswith(("GET ", "POST ", "PUT ", "PATCH ", "DELETE "))
        if not is_request:
            continue
        rev_key = (
            req_stream["dst"],
            req_stream["src"],
            req_stream["dst_port"],
            req_stream["src_port"],
        )
        resp_stream = streams.get(rev_key)
        if not resp_stream:
            continue
        resp_messages = parse_http_messages(resp_stream)
        for i, req in enumerate(req_messages):
            resp = resp_messages[i] if i < len(resp_messages) else None
            pairs.append(
                {
                    "request": req["start_line"],
                    "request_body": body_to_text(req["body"]),
                    "response": resp["start_line"] if resp else None,
                    "response_headers": resp["headers"] if resp else {},
                    "response_body": body_to_text(resp["body"]) if resp and resp["body"] else "",
                }
            )

    if args.json:
        print(json.dumps({"streams": output, "pairs": pairs}, ensure_ascii=False, indent=2))
    else:
        for pair in pairs:
            print("=" * 80)
            print("REQUEST ", pair["request"])
            if pair["request_body"]:
                print("  body:", pair["request_body"])
            print("RESPONSE", pair["response"])
            if pair["response_body"]:
                print("  body:", pair["response_body"])
            if pair["response"] and not pair["response_body"]:
                print("  headers:", pair["response_headers"])
        print("#" * 80)
        for entry in output:
            print("=" * 80)
            print("STREAM", entry["stream"])
            for msg in entry["messages"]:
                print("-" * 70)
                print(msg["start_line"])
                for k, v in msg["headers"].items():
                    print(f"{k}: {v}")
                if msg["body"]:
                    print()
                    print(msg["body"])


if __name__ == "__main__":
    main()
