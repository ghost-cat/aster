import json
import tempfile
import unittest

from site_files import SiteFiles, parse_output, preview_document

INDEX = (
    '<!doctype html><html><head><title>Demo</title>'
    '<link rel="stylesheet" href="styles/base.css"></head>'
    '<body><script src="scripts/app/main.js"></script></body></html>'
)
FILES = {"index.html": INDEX, "styles/base.css": "body{color:red}", "scripts/app/main.js": "console.log(42)"}


class SiteFilesTest(unittest.TestCase):
    def test_patch_preserves_other_files_and_persists_nested_tree(self):
        patch = {"files": {"styles/base.css": "body{color:blue}"}, "remove": ["scripts/obsolete.js"]}
        previous = {**FILES, "scripts/obsolete.js": "", **{f"scripts/more/file-{i}.js": "" for i in range(110)}}
        updated = parse_output(json.dumps(patch), previous)
        self.assertEqual(len(updated), 113)
        self.assertEqual(updated["scripts/app/main.js"], FILES["scripts/app/main.js"])
        self.assertNotIn("scripts/obsolete.js", updated)
        self.assertIn("<style>body{color:blue}</style>", preview_document(updated))
        with tempfile.TemporaryDirectory() as directory:
            store = SiteFiles(directory)
            project, version = "a" * 32, "b" * 32
            store.write(project, version, updated)
            self.assertEqual(store.load(project, version), updated)
            folders = {item["name"]: item for item in store.tree(project, version)}
            self.assertEqual(folders["scripts"]["children"][0]["children"][0]["path"], "scripts/app/main.js")
            with self.assertRaises(ValueError):
                store.read(project, version, "../outside.js")
            with self.assertRaises(OSError):
                store.write(project, version, updated)

    def test_inline_model_output_is_split(self):
        raw = '<html><head><title>Example</title><style>body{color:red}</style></head><body><script>let a=1</script></body></html>'
        files = parse_output(raw, {})
        self.assertEqual(len(files), 3)
        self.assertNotIn("let a=1", files["index.html"])
        self.assertIn('<script>let a=1</script>', preview_document(files))
        with self.assertRaises(ValueError):
            parse_output(raw, FILES)

    def test_rejects_missing_resources_and_unsafe_paths(self):
        with self.assertRaises(ValueError):
            preview_document({key: value for key, value in FILES.items() if key != "styles/base.css"})
        with self.assertRaises(ValueError):
            parse_output(json.dumps({"files": {"styles/../private.css": "body{}"}}), FILES)
