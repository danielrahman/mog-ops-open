from pathlib import Path
import sqlite3
import tempfile
import unittest
from zipfile import ZipFile
from import_health import snapshot


class AppleArchive(unittest.TestCase):
    def test_complete_replay_and_invalid_replacement(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp) / "private"
            src = Path(temp) / "export.zip"
            with ZipFile(src, "w") as z:
                z.writestr("apple_health_export/export_cda.xml", "<ClinicalDocument/>")
                z.writestr("apple_health_export/export.xml", """<HealthData locale="cs_CZ">
                  <Me HKCharacteristicTypeIdentifierDateOfBirth="2000-01-01"/>
                  <Record type="steps" sourceName="Watch" startDate="2026-03-01 09:00:00 +0100" value="0"/>
                  <Workout workoutActivityType="run"><MetadataEntry key="k" value="v"/></Workout>
                  <UnknownType new="yes"/>
                </HealthData>""")
                z.writestr("apple_health_export/workout-routes/route.gpx", "<gpx/>")
            info = snapshot(src, home)
            self.assertEqual((info["records"], info["files"]), (4,3))
            self.assertEqual(snapshot(src, home), info)
            current = home / "current"
            self.assertEqual((current / "original.zip").read_bytes(), src.read_bytes())
            with ZipFile(src, "w") as z:
                z.writestr("export.xml", "<HealthData><Record>")
            with self.assertRaises(Exception):
                snapshot(src, home)
            conn = sqlite3.connect(current / "health.sqlite")
            try:
                self.assertEqual(conn.execute("SELECT count(*) FROM records").fetchone()[0], 4)
                self.assertIn("MetadataEntry",conn.execute("SELECT children FROM records WHERE type='run'").fetchone()[0])
                self.assertEqual(conn.execute("SELECT value FROM records WHERE type='steps'").fetchone()[0], "0")
            finally:
                conn.close()
