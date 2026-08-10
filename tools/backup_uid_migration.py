#!/usr/bin/env python3
"""Backup all tables/files touched by a player UID migration (read-only for source).

Usage:
  python3 tools/backup_uid_migration.py --uid 10005 --out ./backups/uid_migration_<ts>

Backs up:
  - db_hk4e_user_gio: t_player_uid, t_player_data_{old_shard,new_shard},
    t_home_data_{old_shard,new_shard}, t_block_data_{old_shard,new_shard},
    t_player_online_id_data, t_player_psn_online_id_data
  - grasscutter Mongo: accounts + counters
  - sdkserver-prototype/data/accounts.json
"""

import argparse
import base64
import datetime
import json
import os
import re
import shutil
from pathlib import Path

import pymysql
from pymongo import MongoClient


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


def dump_table(cur, db, table, out_path):
    cur.execute(f"USE `{db}`")
    cur.execute(f"DESCRIBE `{table}`")
    columns = [row[0] for row in cur.fetchall()]
    cur.execute(f"SELECT * FROM `{table}`")
    rows = [[encode_value(v) for v in row] for row in cur.fetchall()]
    payload = {
        "db": db,
        "table": table,
        "columns": columns,
        "rows": rows,
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    return len(rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--uid", default="10005")
    parser.add_argument("--new-uid", default="999999999")
    parser.add_argument("--out", required=True)
    parser.add_argument(
        "--conf",
        default=str(Path(__file__).resolve().parents[2] / "dispatch/conf/dispatch.xml"),
    )
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=False)

    host, port, user, password = load_mysql_conf(args.conf)
    conn = pymysql.connect(host=host, port=port, user=user, password=password)
    cur = conn.cursor()

    old_shard = int(args.uid) % 10
    new_shard = int(args.new_uid) % 10

    db = "db_hk4e_user_gio"
    tables = [
        "t_player_uid",
        "t_player_online_id_data",
        "t_player_psn_online_id_data",
    ]
    for shard in {old_shard, new_shard}:
        tables += [
            f"t_player_data_{shard}",
            f"t_home_data_{shard}",
            f"t_block_data_{shard}",
        ]
    # Also back up the cross-reference owner (player 10006) whose blob may be patched.
    tables += ["t_player_data_6"]

    total = 0
    for table in tables:
        path = out_dir / f"{db}__{table}.json"
        try:
            count = dump_table(cur, db, table, path)
            total += count
            print(f"mysql {table}: {count} rows -> {path}")
        except Exception as e:
            print(f"mysql {table}: SKIP ({e})")

    conn.close()

    mongo = MongoClient("mongodb://localhost:27017", serverSelectionTimeoutMS=5000)
    g = mongo["grasscutter"]
    mongo_payload = {
        "accounts": list(g["accounts"].find()),
        "counters": list(g["counters"].find()),
    }
    mongo_path = out_dir / "mongo_grasscutter.json"
    with open(mongo_path, "w", encoding="utf-8") as f:
        json.dump(mongo_payload, f, ensure_ascii=False, indent=2, default=str)
    print(f"mongo accounts={len(mongo_payload['accounts'])} counters={len(mongo_payload['counters'])} -> {mongo_path}")

    proto_accounts = Path(__file__).resolve().parents[1] / "data/accounts.json"
    if proto_accounts.exists():
        shutil.copy2(proto_accounts, out_dir / "prototype_accounts.json")
        print(f"prototype accounts -> {out_dir / 'prototype_accounts.json'}")

    print(f"backup complete: {out_dir} (mysql rows={total})")


if __name__ == "__main__":
    main()
