import contextlib
import io
import json
import unittest
from unittest.mock import patch

import monitor


class MonitorTest(unittest.TestCase):
    @patch("monitor.time.time", return_value=0)
    @patch("monitor.http.client.HTTPSConnection")
    def test_public_origin(self, connect, clock):
        conn = connect.return_value
        conn.sock.getpeercert.return_value = {"notAfter": "Jan 10 00:00:00 1970 GMT"}
        response = conn.getresponse.return_value
        response.status = 200
        response.getheader.return_value = "a" * 64
        problems = []
        monitor.check_caddy("notes.example.org", {"sync": {}}, problems)
        self.assertEqual(problems, ["sync: public TLS renewal due within 10 days"])
        response.getheader.return_value = ""
        monitor.check_caddy("notes.example.org", {"sync": {}}, problems)
        self.assertIn("sync: unexpected public web response", problems)
        conn.connect.side_effect = OSError()
        monitor.check_caddy("notes.example.org", {"sync": {}}, problems)
        self.assertIn("sync: public HTTPS check failed", problems)

    def test_tls_expiry_threshold(self):
        for remaining in (45 * 86400 + 1, 45 * 86400, 0):
            with self.subTest(seconds=remaining):
                report, alerts = {"sync": {}}, []
                with patch.object(monitor, "docker", return_value=json.dumps({"seconds_remaining": remaining})):
                    monitor.check_tls("test", report, alerts)
                self.assertEqual(report["sync"]["tls_days_remaining"], remaining // 86400)
                self.assertEqual(bool(alerts), remaining <= 45 * 86400)

    def test_alerts_are_aggregated_without_log_content(self):
        def docker(*args):
            if args[0] == "ps":
                return args[-1].split("=")[-1]
            if args[0] == "inspect":
                return "healthy 3" if args[-1] == "sync" else "healthy 0"
            if args[0] == "logs":
                return '{"level":"ERROR","msg":"private diagnostic"}'
            if args[2] == "df":
                return "volume 10000 9500 500 95% /"
            if args[2] == "psql":
                return "1234"
            if args[2] == "find":
                raise OSError("private path")
            return ""

        out = io.StringIO()
        with patch.object(monitor, "docker", docker), contextlib.redirect_stdout(out):
            self.assertEqual(monitor.monitor("test"), 1)
        self.assertNotIn("private", out.getvalue())
        report = json.loads(out.getvalue())
        self.assertEqual(report["db"]["cluster_bytes"], 1234)
        self.assertEqual(report["sync"]["recent_errors"], 1)
        self.assertIn("backup: probe failed", report["alerts"])
        self.assertIn("postgres_volume: low disk space", report["alerts"])
        self.assertIn("sync: TLS listener or identity check failed", report["alerts"])
        self.assertIn("sync: repeated restarts", report["alerts"])
        self.assertIn("sync: recent error logs", report["alerts"])


if __name__ == "__main__":
    unittest.main()
