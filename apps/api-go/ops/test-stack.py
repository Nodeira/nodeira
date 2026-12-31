"""Check the unmodified Vigara input before the loopback test overrides it."""
import json
import os
from pathlib import Path
import subprocess
import unittest


class StackTest(unittest.TestCase):
    def render(self, omit=None, **overrides):
        # Never interpolate a developer's deployment environment or .env file.
        env = {"PATH": os.environ["PATH"], "NODEIRA_LISTEN_TLS": "100.97.88.55:8443",
               "NODEIRA_IMAGE": "example.invalid/nodeira@sha256:" + "1" * 64,
               "POSTGRES_PASSWORD": "1" * 64, "NODEIRA_APP_PASSWORD": "2" * 64,
               "NODEIRA_SYNC_TOKEN": "3" * 64, "NODEIRA_DOWNLOAD_TOKEN": "4" * 64}
        env.update(overrides)
        if omit:
            del env[omit]
        result = subprocess.run(
            ["docker", "compose", "--env-file", "/dev/null", "-f", "compose.vigara.yaml",
             "config", "--format", "json"], env=env, cwd=Path(__file__).resolve().parents[1],
            capture_output=True, text=True, check=False)
        if omit:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(omit, result.stderr)
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        config = json.loads(result.stdout)
        self.assertEqual(config["name"], "nodeira-native")
        self.assertEqual(set(config["configs"]), {"init", "backup-script"})
        return config["services"]

    def test_required_inputs(self):
        for key in ("POSTGRES_PASSWORD", "NODEIRA_APP_PASSWORD", "NODEIRA_SYNC_TOKEN",
                    "NODEIRA_DOWNLOAD_TOKEN", "NODEIRA_LISTEN_TLS", "NODEIRA_IMAGE"):
            with self.subTest(omit=key):
                self.render(omit=key)

    def test_production_defaults(self):
        services = self.render()
        self.assertEqual(set(services), {"db", "sync", "identity", "backup", "export-directory"})
        sync = services["sync"]
        env = sync["environment"]
        self.assertEqual(env["NODEIRA_LOCAL_ADDR"], "127.0.0.1:27451")
        self.assertEqual(env["NODEIRA_INDIVIDUAL_DEVICES"], "1")
        self.assertEqual(env["NODEIRA_LISTEN_TLS"], "100.97.88.55:8443")
        self.assertEqual(env["NODEIRA_LISTEN_TLS"], services["identity"]["environment"]["NODEIRA_LISTEN_TLS"])
        self.assertEqual(sync["image"], services["identity"]["image"])
        self.assertEqual(env["NODEIRA_EXPORT_ROOT"], "/output/exports")
        self.assertEqual(env["NODEIRA_EXPORT_DB"], "nodeira")
        self.assertEqual(env["NODEIRA_DOWNLOAD_TOKEN"], "4" * 64)
        self.assertEqual(env["NODEIRA_SYNC_TOKEN"], "3" * 64)
        port, = services["db"]["ports"]
        self.assertEqual((port["host_ip"], str(port["published"]), port["target"]), ("127.0.0.1", "27452", 5432))
        self.assertIn("@127.0.0.1:27452/nodeira?", env["NODEIRA_DATABASE_URL"])
        for name, service in services.items():
            if name != "db":
                self.assertFalse(service.get("ports"))
            if name != "sync":
                self.assertNotIn("NODEIRA_DOWNLOAD_TOKEN", service.get("environment", {}))
            for mount in service.get("volumes", []):
                if mount["type"] == "bind":
                    self.assertEqual(mount["source"], "/mnt/data/nodeira-native")
        for name in ("backup", "export-directory", "sync"):
            mount, = [item for item in services[name]["volumes"] if item["target"] == "/output"]
            self.assertEqual(mount["type"], "bind")
            self.assertEqual(mount.get("read_only", False), name == "sync")

    def test_restore_switch(self):
        services = self.render(NODEIRA_DATABASE_NAME="recovered")
        env = services["sync"]["environment"]
        self.assertIn("/recovered?", env["NODEIRA_DATABASE_URL"])
        self.assertEqual(env["NODEIRA_EXPORT_DB"], "recovered")
        self.assertEqual(services["backup"]["environment"]["SOURCE_DB"], "recovered")


if __name__ == "__main__":
    unittest.main()
