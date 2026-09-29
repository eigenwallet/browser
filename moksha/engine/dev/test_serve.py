import unittest

from serve import strip_mount_path


class StripMountPathTest(unittest.TestCase):
    def test_maps_mount_root_to_document_root(self):
        self.assertEqual(strip_mount_path("/demo", "/demo"), "/")
        self.assertEqual(strip_mount_path("/demo/", "/demo"), "/")

    def test_maps_files_below_mount_root(self):
        self.assertEqual(
            strip_mount_path("/demo/assets/app.js?release=1", "/demo"),
            "/assets/app.js",
        )

    def test_does_not_match_a_shared_prefix(self):
        self.assertEqual(
            strip_mount_path("/demo-mainnet/app.js", "/demo"),
            "/demo-mainnet/app.js",
        )


if __name__ == "__main__":
    unittest.main()
