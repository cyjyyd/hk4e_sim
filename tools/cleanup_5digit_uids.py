#!/usr/bin/env python3
"""Clean up 5-digit player UIDs (10000-99999) from MySQL + SDK account stores.

Usage:
  python3 tools/cleanup_5digit_uids.py                       # dry run
  python3 tools/cleanup_5digit_uids.py --apply               # execute

The script:
1. Scans t_player_uid for all 5-digit uids.
2. Backs up affected rows to backups/cleanup_5digit_<ts>/.
3. Scans all blob shards for dangling references to those uids.
4. Deletes rows from t_player_uid, shard tables, online/psn tables.
5. Removes 5-digit SDK accounts from Mongo grasscutter.accounts and
   sdkserver-prototype/data/accounts.json.
"""

import argparse
import base64
import datetime
import json
import re
import shutil
import sys
from pathlib import Path

import pymysql
from pymongo import MongoClient

sys.path.insert(0, str(Path(__file__).resolve().parent))
from uid_varint_patcher import encode_varint, is_zlibx, decode_zlibx


def load_mysql_conf(path):
    text = Path(path).read_text(encoding="utf-8")
    m = re.search(
        r'<Db [^>]*host="([^"]+)"[^>]*port="([^"]+)"[^>]*user="([^"]+)"[^>]*pwd="([^"]+)"',
        text,
    )
    if not m:
        raise SystemExit(f"cannot parse MySQL config from {path}")
    return m.group(1), int(m.group(2)), m.group(3), m.group(4)


def encode_value(value):
    if isinstance(value, (bytes, bytearray)):
        return {"__blob__": base64.b64encode(bytes(value)).decode("ascii")}
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    if isinstance(value, (int, float, str, bool)) or value is None:
        return value
    return str(value)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    parser.add_argument(
        "--conf",
        default=str(Path(__file__).resolve().parents[2] / "dispatch/conf/dispatch.xml"),
    )
    args = parser.parse_args()

    host, port, user, password = load_mysql_conf(args.conf)
    conn = pymysql.connect(host=host, port=port, user=user, password=password)
    cur = conn.cursor()
    cur.execute("USE db_hk4e_user_gio")

    # 1. Collect 5-digit uids from t_player_uid.
    cur.execute("SELECT uid, account_uid FROM t_player_uid WHERE uid BETWEEN 10000 AND 99999 ORDER BY uid")
    uids = cur.fetchall()
    if not uids:
        print("no 5-digit uids found in t_player_uid")
        conn.close()
        return
    print("5-digit uids to clean:", uids)
    uid_numbers = [row[0] for row in uids]
    patterns = {uid: encode_varint(uid) for uid in uid_numbers}

    # 2. Backup affected rows.
    backup_dir = None
    if args.apply:
        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_dir = Path(__file__).resolve().parents[2] / "backups" / f"cleanup_5digit_{ts}"
        backup_dir.mkdir(parents=True, exist_ok=False)

    def dump_rows(table, rows, columns):
        payload = {"table": table, "columns": columns, "rows": [[encode_value(v) for v in r] for r in rows]}
        path = backup_dir / f"db_hk4e_user_gio__{table}.json"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)

    # 3. Scan dangling blob references.
    print("--- dangling blob references to 5-digit uids ---")
    dangling = []
    for table in ["t_player_data", "t_home_data", "t_block_data"]:
        for shard in range(10):
            name = f"{table}_{shard}"
            try:
                cur.execute(f"DESCRIBE `{name}`")
            except Exception:
                continue
            cols = [r[0] for r in cur.fetchall()]
            blob_cols = [c for c in cols if "bin_data" in c]
            if not blob_cols:
                continue
            cur.execute(f"SELECT * FROM `{name}`")
            for row in cur.fetchall():
                rec = dict(zip(cols, row))
                for bc in blob_cols:
                    blob = rec.get(bc)
                    if not blob:
                        continue
                    try:
                        data = decode_zlibx(blob) if is_zlibx(blob) else blob
                    except Exception:
                        continue
                    for uid, pat in patterns.items():
                        n = data.count(pat)
                        if n:
                            dangling.append((name, rec.get("uid"), bc, uid, n))
                            print(f"  {name} uid={rec.get('uid')} {bc}: refs uid {uid} x{n}")

    # Backup + delete.
    shard_tables = []
    for table in ["t_player_data", "t_home_data", "t_block_data"]:
        for shard in range(10):
            shard_tables.append(f"{table}_{shard}")
    extra_tables = ["t_player_uid", "t_player_online_id_data", "t_player_psn_online_id_data"]
    all_tables = shard_tables + extra_tables

    for table in all_tables:
        try:
            cur.execute(f"SELECT * FROM `{table}` WHERE uid BETWEEN 10000 AND 99999")
        except Exception:
            continue
        cols = [d[0] for d in cur.description]
        rows = cur.fetchall()
        if not rows:
            continue
        if args.apply:
            dump_rows(table, rows, cols)
        print(f"delete {table}: {len(rows)} rows")
        if args.apply:
            cur.execute(f"DELETE FROM `{table}` WHERE uid BETWEEN 10000 AND 99999")

    if args.apply:
        conn.commit()
        print(f"mysql committed; backup -> {backup_dir}")
    else:
        conn.rollback()
        print("dry-run: no changes written")
    conn.close()

    # SDK account stores.
    mongo = MongoClient("mongodb://localhost:27017", serverSelectionTimeoutMS=5000)
    accounts = mongo["grasscutter"]["accounts"]
    mongo_hits = list(accounts.find({"_id": {"$regex": "^[0-9]{5}$"}}))
    print("mongo 5-digit accounts:", [d.get("_id") for d in mongo_hits])
    if args.apply and mongo_hits:
        accounts.delete_many({"_id": {"$regex": "^[0-9]{5}$"}})

    proto_path = Path(__file__).resolve().parents[1] / "data/accounts.json"
    data = json.loads(proto_path.read_text(encoding="utf-8"))
    proto_hits = [k for k in data if re.fullmatch(r"[0-9]{5}", k)]
    print("prototype 5-digit accounts:", proto_hits)
    if args.apply and proto_hits:
        for k in proto_hits:
            data.pop(k)
        proto_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"dangling reference count: {len(dangling)}")
    if not args.apply:
        print("re-run with --apply to execute")


if __name__ == "__main__":
    main()
