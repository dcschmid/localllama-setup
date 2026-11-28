#!/usr/bin/env python3
"""The folder knowledge dialog lists the image styles as a fixed choice. This keeps that list equal to the backend templates."""
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
import creative_studio_visual as visual  # noqa: E402


class StyleChoices(unittest.TestCase):
    def test_dialog_styles_match_backend_templates(self):
        source = (ROOT / "packages/creative-studio/web/src/lib/knowledge-ui.ts").read_text(encoding="utf-8")
        block = source[source.index("export const styleTemplates"):source.index("const ratios")]
        listed = dict(re.findall(r"\['([a-z-]+)', '([^']+)'\]", block))
        self.assertLessEqual(set(listed), set(visual.TEMPLATES), "the dialog never offers a style the backend does not know")
        # "music-editorial" is an article style, not a folder default for stories and games.
        self.assertEqual(set(visual.TEMPLATES) - set(listed) - {"music-editorial"}, set())
        for key, name in listed.items():
            self.assertEqual(name, visual.TEMPLATES[key][0], key)

    def test_ratios_are_offered_by_the_catalog_defaults(self):
        source = (ROOT / "packages/creative-studio/web/src/lib/knowledge-ui.ts").read_text(encoding="utf-8")
        ratios = re.search(r"const ratios = \[([^\]]+)\]", source).group(1)
        self.assertEqual(re.findall(r"'([0-9]+:[0-9]+)'", ratios), ["16:9", "1:1", "4:3", "3:4", "9:16", "3:2", "2:3"])
        self.assertIn("16:9", ratios.split(",")[0])


if __name__ == "__main__":
    unittest.main()
