"""Private, offline Apple Health ZIP snapshots. Never unpacks attachment paths."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
from xml.etree import ElementTree as ET
import zipfile

HOME = Path.home() / "Library/Application Support/MOG OPS/Health"
SCHEMA = """
CREATE TABLE files (name TEXT, bytes INTEGER, crc INTEGER);
CREATE TABLE records (
  id INTEGER PRIMARY KEY, kind TEXT, type TEXT, source TEXT,
  start TEXT, end TEXT, unit TEXT, value TEXT, attributes TEXT, children TEXT
);
"""


def rows(stream):
    # One row per direct child, including all metadata, embedded samples and
    # future Apple types. Drop each processed branch to bound memory use.
    parser = ET.iterparse(stream, events=("start", "end"))
    _, root = next(parser)
    if root.tag != "HealthData":
        raise ValueError("Chybí kořen HealthData")
    depth = 0
    for event, elem in parser:
        if event == "start":
            depth += 1
            continue
        if depth == 1:
            a = elem.attrib
            yield (
                elem.tag, a.get("type") or a.get("workoutActivityType") or elem.tag,
                a.get("sourceName"), a.get("startDate") or a.get("dateComponents"),
                a.get("endDate"), a.get("unit"), a.get("value"),
                json.dumps(a, ensure_ascii=False, separators=(",", ":")),
                "".join(ET.tostring(child, encoding="unicode") for child in elem) or None,
            )
            root.remove(elem)
        depth -= 1


def health_xml(z):
    for entry in sorted(z.infolist(), key=lambda e: -e.file_size):
        if entry.filename.lower().endswith(".xml"):
            with z.open(entry) as src:
                try:
                    if next(ET.iterparse(src, events=("start",)))[1].tag == "HealthData":
                        return entry
                except (ET.ParseError, StopIteration):
                    continue
    raise ValueError("V ZIPu není XML export Apple Zdraví.")


def build(archive, db_path):
    db = sqlite3.connect(db_path)
    try:
        db.execute("PRAGMA temp_store=MEMORY")
        db.executescript(SCHEMA)
        with zipfile.ZipFile(archive) as z:
            main = health_xml(z)
            for e in z.infolist():
                if e.is_dir():
                    continue
                db.execute("INSERT INTO files VALUES (?,?,?)", (e.filename, e.file_size, e.CRC))
                if e != main:
                    # Check CRC for routes, ECGs, clinical data and any future formats too.
                    with z.open(e) as fp:
                        while fp.read(1024 * 1024):
                            pass
            with z.open(main) as src:
                db.executemany("INSERT INTO records VALUES (NULL,?,?,?,?,?,?,?,?,?)", rows(src))
        db.executescript("""
          CREATE INDEX by_type ON records(type,start);
          CREATE INDEX by_date ON records(start);
          CREATE VIEW inventory AS
            SELECT kind,type,unit,count(*) AS samples,min(start) AS first_at,max(start) AS last_at
            FROM records GROUP BY kind,type,unit;
        """)
        db.commit()
        if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("Kontrola SQLite selhala")
        return dict(zip(("records", "types", "first", "last"), db.execute(
            "SELECT count(*),count(DISTINCT type),min(start),max(start) FROM records"
        ).fetchone()), files=db.execute("SELECT count(*) FROM files").fetchone()[0])
    finally:
        db.close()


def snapshot(src, home=HOME):
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=home) as tmp:
        stage = Path(tmp) / "snapshot"
        stage.mkdir(mode=0o700)
        archive = stage / "original.zip"
        digest = hashlib.sha256()
        with src.open("rb") as source, archive.open("xb") as target:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
                target.write(block)
        dest = home / digest.hexdigest()
        if not dest.exists():
            info = build(archive, stage / "health.sqlite")
            info["sha256"] = digest.hexdigest()
            (stage / "summary.json").write_text(json.dumps(info, indent=2) + "\n")
            for p in stage.iterdir():
                p.chmod(0o600)
            stage.rename(dest)
        else:
            info = json.loads((dest / "summary.json").read_text())
        # Publish only a complete snapshot. Overlapping exports are never summed.
        link = Path(tmp) / "current"
        link.symlink_to(dest.name, target_is_directory=True)
        os.replace(link, home / "current")
        return info


if __name__ == "__main__":
    os.umask(0o077)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("zip", type=Path)
    print(json.dumps(snapshot(cli.parse_args().zip), indent=2))
