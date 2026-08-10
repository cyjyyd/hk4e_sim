#!/usr/bin/env python3
"""Read-only probe: find every place a player UID appears across hk4e MySQL databases.

Usage:
  python3 tools/probe_uid_refs.py --uid 10005
  python3 tools/probe_uid_refs.py --uid 10005 --host 127.0.0.1 --user work --password ... --port 3306

By default, MySQL credentials are parsed from dispatch/conf/dispatch.xml.
This script never modifies data.
"""

import argparse
import json
import re
import struct
import sys
from pathlib import Path

import pymysql


def load_mysql_conf(path):
    text = Path(path).read_text(encoding="utf-8")
    m = re.search(
        r'<Db [^>]*host="([^"]+)"[^>]*port="([^"]+)"[^>]*user="([^"]+)"[^>]*pwd="([^"]+)"',
        text,
    )
    if not m:
        raise SystemExit(f"cannot parse MySQL config from {path}")
    return m.group(1), int(m.group(2)), m.group(3), m.group(4)


def uid_patterns(uid):
    value = int(uid)
    varint = bytearray()
    v = value
    while v >= 0x80:
        varint.append((v & 0x7F) | 0x80)
        v >>= 7
    varint.append(v)
    return {
        "le32": struct.pack("<I", value),
        "be32": struct.pack(">I", value),
        "varint": bytes(varint),
        "ascii": str(uid).encode("utf-8"),
    }


def column_kind(col_type):
    t = col_type.lower()
    if "int" in t or "float" in t or "double" in t or "decimal" in t:
        return "num"
    if "blob" in t or "binary" in t:
        return "blob"
    return "text"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--uid", default="10005")
    parser.add_argument("--host", default=None)
    parser.add_argument("--port", type=int, default=3306)
    parser.add_argument("--user", default=None)
    parser.add_argument("--password", default=None)
    parser.add_argument(
        "--conf",
        default=str(Path(__file__).resolve().parents[2] / "dispatch/conf/dispatch.xml"),
    )
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    if args.user is None:
        host, port, user, password = load_mysql_conf(args.conf)
        args.host = host
        args.port = port
        args.user = user
        args.password = password

    patterns = uid_patterns(args.uid)
    conn = pymysql.connect(
        host=args.host,
        port=args.port,
        user=args.user,
        password=args.password,
        connect_timeout=5,
    )
    cur = conn.cursor()

    databases = [
        "db_hk4e_user_gio",
        "db_hk4e_order_gio",
        "db_hk4e_config_gio",
        "db_hk4e_deploy_config_gio",
    ]
    report = {"uid": args.uid, "databases": {}}

    for db in databases:
        cur.execute("USE " + db)
        cur.execute("SHOW TABLES")
        tables = [row[0] for row in cur.fetchall()]
        db_report = []

        for table in tables:
            cur.execute(f"DESCRIBE `{table}`")
            columns = cur.fetchall()
            table_report = {"table": table, "columns": [], "blob_hits": []}

            uid_cols = []
            text_cols = []
            blob_cols = []
            for col in columns:
                name, col_type = col[0], col[1]
                entry = {"name": name, "type": col_type, "kind": column_kind(col_type)}
                table_report["columns"].append(entry)
                if "uid" in name.lower() or name.lower() in (
                    "account_uid",
                    "online_id",
                    "psn_id",
                    "player_id",
                ):
                    uid_cols.append((name, col_type))
                elif column_kind(col_type) == "text":
                    text_cols.append((name, col_type))
                elif column_kind(col_type) == "blob":
                    blob_cols.append((name, col_type))

            total = 0
            try:
                cur.execute(f"SELECT COUNT(*) FROM `{table}`")
                total = cur.fetchone()[0]
            except Exception:
                pass
            table_report["total_rows"] = total

            # Exact hits on uid-like columns.
            for name, col_type in uid_cols:
                kind = column_kind(col_type)
                try:
                    if kind == "num":
                        cur.execute(f"SELECT COUNT(*) FROM `{table}` WHERE `{name}` = %s", (int(args.uid),))
                    else:
                        cur.execute(f"SELECT COUNT(*) FROM `{table}` WHERE `{name}` = %s", (args.uid,))
                    count = cur.fetchone()[0]
                    if count:
                        table_report["columns"].append(
                            {"name": name, "type": col_type, "exact_hits": count}
                        )
                except Exception as e:
                    table_report["columns"].append({"name": name, "error": str(e)})

            # Substring hits in text columns (LIKE).
            for name, col_type in text_cols:
                try:
                    cur.execute(
                        f"SELECT COUNT(*) FROM `{table}` WHERE `{name}` LIKE %s",
                        (f"%{args.uid}%",),
                    )
                    count = cur.fetchone()[0]
                    if count:
                        table_report["columns"].append(
                            {"name": name, "type": col_type, "like_hits": count}
                        )
                except Exception:
                    pass

            # Binary patterns inside blob columns.
            if blob_cols:
                select = ", ".join(f"`{name}`" for name, _ in blob_cols)
                try:
                    cur.execute(f"SELECT {select} FROM `{table}`")
                    for row in cur.fetchall():
                        for name, data in zip([n for n, _ in blob_cols], row):
                            if not data:
                                continue
                            hits = {
                                pat: data.count(p)
                                for pat, p in patterns.items()
                                if data.count(p)
                            }
                            if hits:
                                table_report["blob_hits"].append(
                                    {
                                        "column": name,
                                        "patterns": hits,
                                        "blob_len": len(data),
                                    }
                                )
                except Exception as e:
                    table_report["blob_error"] = str(e)

            if (
                table_report["columns"]
                or table_report["blob_hits"]
                or table_report.get("blob_error")
            ):
                db_report.append(table_report)

        report["databases"][db] = db_report

    # Extra: t_player_uid row + auto_increment.
    cur.execute("USE db_hk4e_user_gio")
    try:
        cur.execute("SHOW CREATE TABLE t_player_uid")
        ddl = cur.fetchone()[1]
        m = re.search(r"AUTO_INCREMENT=(\d+)", ddl)
        report["t_player_uid_auto_increment"] = int(m.group(1)) if m else None
    except Exception:
        pass
    try:
        cur.execute("SELECT * FROM t_player_uid WHERE uid = %s", (int(args.uid),))
        cols = [d[0] for d in cur.description]
        report["t_player_uid_row"] = dict(zip(cols, cur.fetchone() or ()))
    except Exception:
        pass
    try:
        cur.execute(
            "SELECT uid, nickname, level, exp, vip_point, data_version, create_time, last_save_time, is_delete, "
            "LENGTH(bin_data) AS bin_len, LENGTH(extra_bin_data) AS extra_len, LENGTH(before_login_bin_data) AS before_len "
            "FROM t_player_data_%s WHERE uid = %s"
            % (int(args.uid) % 10, int(args.uid))
        )
        cols = [d[0] for d in cur.description]
        report["t_player_data_row"] = dict(zip(cols, cur.fetchone() or ()))
    except Exception as e:
        report["t_player_data_error"] = str(e)

    conn.close()

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2, default=str))
    else:
        print(f"=== UID probe: {args.uid} ===")
        print(f"t_player_uid AUTO_INCREMENT: {report.get('t_player_uid_auto_increment')}")
        print(f"t_player_uid row: {report.get('t_player_uid_row')}")
        print(f"t_player_data row: {report.get('t_player_data_row')}")
        for db, tables in report["databases"].items():
            if not tables:
                continue
            print(f"\n--- {db} ---")
            for t in tables:
                print(f"\n[{t['table']}] rows={t['total_rows']}")
                for col in t["columns"]:
                    if "hits" in col or "error" in col:
                        print("  col:", col)
                for hit in t["blob_hits"]:
                    print("  blob:", hit)
                if t.get("blob_error"):
                    print("  blob_error:", t["blob_error"])


if __name__ == "__main__":
    main()
