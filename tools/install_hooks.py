"""Install bedside's git hooks (a fresh clone has none): the release guard on the staged files before each commit,
and on each commit message, which is published too. Run once per clone: python tools/install_hooks.py"""
from pathlib import Path

HOOKS = {
    "pre-commit": "#!/bin/sh\npython -X utf8 tools/check_release.py --staged\n",
    "commit-msg": "#!/bin/sh\npython -X utf8 tools/check_release.py --commit-msg \"$1\"\n",
}

if __name__ == "__main__":
    folder = Path(__file__).resolve().parent.parent / ".git" / "hooks"
    for name, body in HOOKS.items():
        (folder / name).write_text(body, encoding="utf-8", newline="\n")
        print("installed", name)
