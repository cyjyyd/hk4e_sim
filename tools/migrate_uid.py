#!/usr/bin/env python3
"""Migrate a player UID (game-side + SDK account) with binary-safe patching.

Steps:
1. Update t_player_uid mapping (uid + account_uid).
2. Move player/home/block rows from old shard to new shard, patching blobs.
3. Patch cross-player blob references in all shard tables.
4. Update Mongo grasscutter accounts (_id + clear sessions).
5. Update sdkserver-prototype/data/accounts.json.

Usage:
  python3 tools/migrate_uid.py --old 10005 --new 999999999            # dry run
  python3 tools/migrate_uid.py --old 10005 --new 999999999 --apply    # execute
"""

import argparse
import json
import sys
from pathlib import Path

import pymysql
from pymongo import MongoClient

from uid_varint_patcher import encode_varint, is_zlibx, patch_blob


def load_mysql_conf(path):
    import re

    text = Path(path).read_text(encoding="utf-8")
    m = re.search(
        r'<Db [^>]*host="([^"]+)"[^>]*port="([^"]+)"[^>]*user="([^"]+)"[^>]*pwd="([^"]+)"',
        text,
    )
    if not m:
        raise SystemExit(f"cannot parse MySQL config from {path}")
    return m.group(1), int(m.group(2)), m.group(3), m.group(4)


def contains_old(blob, old_pat):
    if not blob:
        return False
    try:
        if is_zlibx(blob):
            import zlib

            d = zlib.decompressobj(-15)
            inner = d.decompress(blob[6:])
            return old_pat in inner
        return old_pat in blob
    except Exception:
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--old", type=int, required=True)
    parser.add_argument("--new", type=int, required=True)
    parser.add_argument("--apply", action="store_true", help="execute writes (default is dry-run)")
    parser.add_argument(
        "--conf",
        default=str(Path(__file__).resolve().parents[2] / "dispatch/conf/dispatch.xml"),
    )
    args = parser.parse_args()

    old, new = args.old, args.new
    old_shard, new_shard = old % 10, new % 10
    old_pat = encode_varint(old)
    print(f"plan: uid {old} (shard {old_shard}) -> {new} (shard {new_shard})")
    if not args.apply:
        print("DRY-RUN: no writes performed; re-run with --apply to execute")

    host, port, user, password = load_mysql_conf(args.conf)
    conn = pymysql.connect(host=host, port=port, user=user, password=password)
    cur = conn.cursor()
    cur.execute("USE db_hk4e_user_gio")

    # 1. t_player_uid
    cur.execute("SELECT uid, account_uid FROM t_player_uid WHERE uid=%s", (old,))
    mapping = cur.fetchone()
    old_account_uid = None
    if not mapping:
        print(f"WARNING: t_player_uid has no row for uid {old}")
    else:
        old_account_uid = mapping[1]
        print(f"t_player_uid: {mapping} -> uid={new}, account_uid={new}")
        if args.apply:
            cur.execute(
                "UPDATE t_player_uid SET uid=%s, account_uid=%s WHERE uid=%s",
                (new, str(new), old),
            )

    # 2. Move + patch own rows, 3. patch cross-references in all shards.
    shard_tables = {
        "t_player_data": ["bin_data", "extra_bin_data", "before_login_bin_data"],
        "t_home_data": ["bin_data"],
        "t_block_data": ["bin_data"],
    }
    for table, blob_cols in shard_tables.items():
        for shard in range(10):
            src = f"{table}_{shard}"
            cur.execute(f"DESCRIBE `{src}`")
            columns = [row[0] for row in cur.fetchall()]
            cur.execute(f"SELECT * FROM `{src}`")
            rows = cur.fetchall()
            for row in rows:
                record = dict(zip(columns, row))
                uid = record.get("uid")
                if uid == old:
                    print(f"{src}: move uid {old} -> {new}")
                    new_record = dict(record)
                    new_record["uid"] = new
                    for col in blob_cols:
                        if record.get(col):
                            patched, changed = patch_blob(record[col], old, new)
                            if changed:
                                print(f"  patch {src}.{col} (own row)")
                                new_record[col] = patched
                    if args.apply:
                        dst = f"{table}_{new_shard}"
                        cols = ", ".join(f"`{c}`" for c in columns)
                        marks = ", ".join(["%s"] * len(columns))
                        cur.execute(
                            f"INSERT INTO `{dst}` ({cols}) VALUES ({marks})",
                            [new_record[c] for c in columns],
                        )
                        if table == "t_block_data":
                            cur.execute(
                                f"DELETE FROM `{src}` WHERE uid=%s AND block_id=%s",
                                (old, record.get("block_id")),
                            )
                        else:
                            cur.execute(f"DELETE FROM `{src}` WHERE uid=%s", (old,))
                elif any(contains_old(record.get(c), old_pat) for c in blob_cols):
                    print(f"{src}: patch cross-reference in uid {uid}")
                    if args.apply:
                        for col in blob_cols:
                            if record.get(col):
                                patched, changed = patch_blob(record[col], old, new)
                                if changed:
                                    cur.execute(
                                        f"UPDATE `{src}` SET `{col}`=%s WHERE uid=%s",
                                        (patched, uid),
                                    )

    if args.apply:
        conn.commit()
        print("mysql: committed")
    else:
        conn.rollback()
    conn.close()

    # 4. Mongo accounts
    mongo = MongoClient("mongodb://localhost:27017", serverSelectionTimeoutMS=5000)
    accounts = mongo["grasscutter"]["accounts"]
    mongo_old_id = str(old_account_uid) if old_account_uid is not None else str(old)
    old_doc = accounts.find_one({"_id": mongo_old_id})
    if old_doc:
        print(f"mongo: account {mongo_old_id} -> {new}, clearing sessions")
        if args.apply:
            new_doc = dict(old_doc)
            new_doc["_id"] = str(new)
            new_doc["sessionKey"] = None
            new_doc["token"] = None
            accounts.insert_one(new_doc)
            accounts.delete_one({"_id": mongo_old_id})
            accounts.update_many({}, {"$set": {"sessionKey": None, "token": None}})
    else:
        print(f"mongo: account {mongo_old_id} not found")

    # 5. Prototype accounts file
    proto_path = Path(__file__).resolve().parents[1] / "data/accounts.json"
    if proto_path.exists():
        data = json.loads(proto_path.read_text(encoding="utf-8"))
        proto_old_id = str(old_account_uid) if old_account_uid is not None else str(old)
        if proto_old_id in data:
            print(f"prototype: account {proto_old_id} -> {new}")
            if args.apply:
                account = data.pop(proto_old_id)
                account["id"] = str(new)
                account["sessionKey"] = None
                account["token"] = None
                data[str(new)] = account
                proto_path.write_text(
                    json.dumps(data, ensure_ascii=False, indent=2) + "\n",
                    encoding="utf-8",
                )

    if args.apply:
        print("migration applied")
    else:
        print("dry-run finished; no changes written")


if __name__ == "__main__":
    main()
