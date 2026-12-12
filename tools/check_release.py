"""Release guard for bedside. Run before publishing (also installed as the git pre-commit hook).

Fails (exit 1) if the files that would be published:
  - include a file type that isn't on the allow-list (audio, video, images other than PNG, archives, documents...)
  - include private paths, or a data file other than the model's own files
  - contain any string from .private/never-publish.txt (one per line; that file is never committed, and must not be empty)
  - contain a personal folder path (C:\\Users\\..., /Users/..., /home/...) or an e-mail address other than GitHub's noreply ones
  - let the app or its test pages reference an outside address (in any letter case), or use innerHTML / eval-like calls
  - carry a Content Security Policy with any directive or source not on the allow-list below, or load anything before it
  - carry frames, plug-ins, forms, a base address, refresh redirects, link pings, prefetch hints or script addresses,
    or lack the no-referrer tag
  - leave an app file out of the service worker's offline list, list a file that isn't there, or let its cache
    version drift from the app version
  - change an app file without bumping the version (installed phones would never see the change)
  - change a file in vendor/ or model/ without updating its SHA-256 in tools/third_party_sha256.txt
  - hold a text file that isn't UTF-8 (UTF-16 would hide personal strings from the checks)
With --staged (the pre-commit hook), staged files are checked as staged, not as they are on disk.
With --commit-msg FILE (the commit-msg hook), only the commit message is checked for personal strings.
Hooks: python tools/install_hooks.py
Usage: python tools/check_release.py [--staged | --commit-msg FILE]
"""
from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALLOWED_EXT = {".html", ".js", ".css", ".md", ".py", ".json", ".webmanifest", ".png", ".bin", ".txt", ".csv"}
ALLOWED_NAMES = {".gitignore", ".gitattributes", ".nojekyll"}
ALLOWED_DATA = {"model/yamnet/yamnet_class_map.csv", "model/yamnet/model.json", "manifest.webmanifest"}
BINARY_EXT = {".png", ".bin"}
CODE_BAN = [r"\.innerHTML\b", r"\.outerHTML\b", r"insertAdjacentHTML", r"document\.write", r"\beval\s*\(", r"new\s+Function\s*\(",
            # added 12/12 (Fable's hardening pass): other ways to turn text into code or HTML ...
            r"(?<![\w.])Function\s*\(", r"\[\s*['\"]innerHTML", r"setHTMLUnsafe", r"\bsrcdoc\b", r"\bDOMParser\b", r"createContextualFragment",
            r"\bimport\s*\(", r"set(?:Timeout|Interval)\s*\(\s*['\"`]",
            # ... and ways data could leave that the Content Security Policy doesn't cover (navigation, WebRTC, beacons)
            r"\bRTCPeerConnection\b", r"\bsendBeacon\b", r"\bWebSocket\b", r"\bEventSource\b", r"\bwindow\.open\s*\(",
            r"\blocation\.(?:assign|replace)\s*\(", r"\blocation(?:\.href)?\s*=(?!=)",
            # added 12/12 (ported from vn-cards): elements that load or send something, made from script
            r"(?i)(?:createElement(?:NS)?\s*\([^)]*?|\bh\s*\(\s*)['\"](?:i?frame|frameset|object|embed|applet|form|base|portal)['\"]",
            r"(?i)javascript\s*:"]
# Markup no page may carry (case-insensitive): frames, plug-ins, forms, a base address, a refresh redirect,
# hints that make the browser contact another site, link pings, script addresses
HTML_BAN = [r"<\s*(?:i?frame|frameset|object|embed|applet|form|base|portal)\b", r"http-equiv\s*=\s*['\"]?refresh",
            r"\brel\s*=\s*['\"]?[^'\">]*\b(?:dns-prefetch|preconnect|prefetch|prerender)\b", r"\sping\s*=", r"javascript\s*:"]
REFERRER = re.compile(r'<meta\s+name="referrer"\s+content="no-referrer"\s*/?>')
PINS = ROOT / "tools" / "third_party_sha256.txt"
HOME_PATH = re.compile(r"(?:[A-Za-z]:)?[\\/]+(?:Users|home)[\\/]+[A-Za-z0-9._ -]+[\\/]", re.I)
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
OK_EMAIL = lambda m: m.endswith("@users.noreply.github.com") or m == "noreply@anthropic.com"
# Every CSP directive and source the pages may use (same list as the unit test in tests/tests.js).
CSP_ALLOWED = {
    "default-src": {"'none'"}, "script-src": {"'self'"}, "style-src": {"'self'"}, "img-src": {"'self'"},
    "media-src": {"'self'", "blob:"}, "connect-src": {"'self'"}, "worker-src": {"'self'"}, "manifest-src": {"'self'"},
    "base-uri": {"'none'"}, "form-action": {"'none'"}, "object-src": {"'none'"},
}
CSP_REQUIRED = {"default-src", "script-src", "connect-src", "base-uri", "form-action", "object-src"}
OK_URLS = {"http://www.w3.org/2000/svg"}


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout


def published_files(staged: bool) -> tuple[list[str], set[str]]:
    """The files that would be published, and which of them should be read from the index (staged) rather than disk."""
    if staged:
        changed = set(git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n")) - {""}
        files = set(git("ls-files").split("\n")) - {""}
        files |= changed
        return sorted(files), changed
    files = set(git("ls-files", "--cached", "--others", "--exclude-standard").split("\n")) - {""}
    return sorted(f for f in files if (ROOT / f).is_file()), set()


def read_bytes(f: str, from_index: bool) -> bytes:
    if from_index:
        return subprocess.run(["git", "show", f":{f}"], cwd=ROOT, capture_output=True, check=True).stdout
    return (ROOT / f).read_bytes()


def check_csp(html_name: str, t: str, errors: list[str]) -> None:
    m = re.search(r'Content-Security-Policy" content="([^"]+)"', t)
    if not m:
        errors.append(f"no Content Security Policy in {html_name}")
        return
    seen = set()
    for part in [p.strip() for p in m.group(1).split(";") if p.strip()]:
        name, *srcs = part.split()
        if name not in CSP_ALLOWED:
            errors.append(f"CSP in {html_name}: directive not on the allow-list: {name}")
            continue
        seen.add(name)
        for s in srcs:
            if s not in CSP_ALLOWED[name]:
                errors.append(f"CSP in {html_name}: source not allowed in {name}: {s}")
    for d in CSP_REQUIRED - seen:
        errors.append(f"CSP in {html_name}: missing {d}")
    first_load = min([i for i in (t.find("<script"), t.find("<link")) if i >= 0] or [len(t)])
    if t.find("Content-Security-Policy") > first_load:
        errors.append(f"CSP in {html_name} comes after a script or stylesheet")
    if re.search(r"<script(?![^>]*\bsrc=)[^>]*>", t):
        errors.append(f"inline script in {html_name}")
    if re.search(r"\son[a-z]+=", t, re.I):
        errors.append(f"inline event handler in {html_name}")
    for pat in HTML_BAN:
        if re.search(pat, t, re.I):
            errors.append(f"banned markup {pat} in {html_name}")
    if not REFERRER.search(t):
        errors.append(f'no <meta name="referrer" content="no-referrer"> in {html_name}')


def load_never(errors: list[str]) -> list[str]:
    np_file = ROOT / ".private" / "never-publish.txt"
    never = []
    if np_file.exists():
        never = [ln.strip() for ln in np_file.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.startswith("#")]
    if not never:
        errors.append(".private/never-publish.txt is missing or empty (the list of personal strings to block)")
    return never


def has_personal(text: str, never: list[str]) -> bool:
    return any(re.search(r"(?<![A-Za-z0-9])" + re.escape(s) + r"(?![A-Za-z0-9])", text, re.I) for s in never)


def report(errors: list[str], passed: str) -> int:
    if errors:
        print("RELEASE CHECK FAILED:")
        for e in sorted(set(errors)):
            print("  -", e)
        return 1
    print(passed)
    return 0


def check_message(path: str) -> int:
    """The commit-msg hook: a commit message is published too, so it gets the same personal-string checks."""
    errors: list[str] = []
    text = "\n".join(ln for ln in Path(path).read_text(encoding="utf-8", errors="replace").splitlines() if not ln.startswith("#"))
    if has_personal(text, load_never(errors)):
        errors.append("blocked personal string in the commit message")
    if HOME_PATH.search(text):
        errors.append("personal folder path in the commit message")
    for m in EMAIL.findall(text):
        if not OK_EMAIL(m):
            errors.append(f"e-mail address in the commit message: {m}")
    return report(errors, "commit message check passed")


def main() -> int:
    if "--commit-msg" in sys.argv:
        return check_message(sys.argv[sys.argv.index("--commit-msg") + 1])
    staged = "--staged" in sys.argv
    files, from_index = published_files(staged)
    errors: list[str] = []
    texts: dict[str, str] = {}
    digests: dict[str, str] = {}

    for f in files:
        p = Path(f)
        if f.startswith(".private/") or "/.private/" in f or f.startswith(".claude/") or "/.claude/" in f:
            errors.append(f"private path would be published: {f}")
        ext = p.suffix.lower()
        if p.name not in ALLOWED_NAMES and ext not in ALLOWED_EXT:
            errors.append(f"file type not on the allow-list: {f}")
        if ext in {".csv", ".json"} and f not in ALLOWED_DATA:
            errors.append(f"data file not on the allow-list: {f}")
        if ext == ".bin" and not f.startswith("model/"):
            errors.append(f".bin file outside model/: {f}")
        try:
            data = read_bytes(f, f in from_index)
        except (OSError, subprocess.CalledProcessError):
            continue  # deleted in the index
        if len(data) > 5 * 1024 * 1024:
            errors.append(f"file over 5 MB: {f}")
        digests[f] = hashlib.sha256(data).hexdigest()
        if ext not in BINARY_EXT:
            # UTF-16 (what a Windows shell can write) puts a zero byte between letters, so no pattern below would match
            if b"\x00" in data or data.startswith((b"\xff\xfe", b"\xfe\xff")):
                errors.append(f"text file is not UTF-8 (UTF-16 or zero bytes), so it can't be checked: {f}")
            texts[f] = data.decode("utf-8", errors="replace")

    never = load_never(errors)
    for f in files:  # file names are published too
        if has_personal(f, never):
            errors.append(f"blocked personal string in a file name: {f}")
        if HOME_PATH.search("/" + f) or EMAIL.search(f):
            errors.append(f"personal path or e-mail address in a file name: {f}")
    for f, t in texts.items():
        if has_personal(t, never):  # every text file, vendor and model included
            errors.append(f"blocked personal string in {f}")
        if f.startswith(("vendor/", "LICENSES/")):
            continue  # third-party text: checked for personal strings only
        if HOME_PATH.search(t):
            errors.append(f"personal folder path in {f}")
        for m in EMAIL.findall(t):
            if not OK_EMAIL(m):
                errors.append(f"e-mail address in {f}: {m}")

    # every page, script and stylesheet outside vendor/, wherever it sits (not just the folders that exist today)
    pages = [f for f in texts if f.endswith((".html", ".js", ".css", ".webmanifest")) and not f.startswith("vendor/")]
    for f in pages:
        t = texts[f]
        for u in re.findall(r"(?:https?|wss?|ftp)://[^\s'\"`)]+", t, re.I):  # browsers accept HTTPS:// too
            if u not in OK_URLS:
                errors.append(f"outside address in {f}: {u}")
        if re.search(r"""(?:src=|href=|url\(|['"`])\s*//[A-Za-z0-9]""", t):
            errors.append(f"protocol-relative (//host) address in {f}")
        if f.endswith(".js"):
            for pat in CODE_BAN:
                if re.search(pat, t):
                    errors.append(f"banned call {pat} in {f}")

    for f in [f for f in texts if f.endswith(".html")]:
        check_csp(f, texts[f], errors)

    # the offline list must name exactly the app's files: one missing breaks offline use; one that no longer exists
    # makes the update fail to install, silently, so installed phones stay on the old version
    sw = texts.get("sw.js", "")
    m = re.search(r"const FILES = \[(.*?)\];", sw, re.S)
    listed = set(re.findall(r"'([^']+)'", m.group(1))) - {"./"} if m else set()
    if not m:
        errors.append("sw.js: the FILES list was not found")
    app_files = {f for f in files if f != "sw.js" and not f.startswith(("tests/", "tools/", "LICENSES/"))
                 and not f.endswith(".md") and not Path(f).name.startswith(".")}
    for f in sorted(app_files - listed):
        errors.append(f"service worker does not cache {f}")
    for f in sorted(listed - app_files):
        errors.append(f"service worker lists a file that isn't published: {f}")
    swv = re.search(r"const VERSION = 'bedside-v([0-9.]+)'", sw)
    appv = re.search(r"export const VERSION = '([0-9.]+)'", texts.get("js/app.js", ""))
    if not swv or not appv or swv.group(1) != appv.group(1):
        errors.append("sw.js cache VERSION must be 'bedside-v' + the VERSION in js/app.js (bump both for every release)")

    # a changed app file needs a new version: otherwise sw.js is byte-for-byte the same, and phones never fetch the change
    head = subprocess.run(["git", "show", "HEAD:js/app.js"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
    hv = re.search(r"export const VERSION = '([0-9.]+)'", head.stdout) if head.returncode == 0 else None
    if hv and appv and hv.group(1) == appv.group(1):
        if staged:
            changed = set(git("diff", "--cached", "--name-only").split("\n"))
        else:
            changed = set(git("diff", "--name-only", "HEAD").split("\n")) | set(git("ls-files", "--others", "--exclude-standard").split("\n"))
        touched = sorted(f for f in changed - {""} if f in app_files or f in listed or f == "sw.js")
        if touched:
            errors.append(f"app files changed ({', '.join(touched[:3])}{' …' if len(touched) > 3 else ''}) but the version is still {appv.group(1)}: bump js/app.js and sw.js")

    # third-party code and the model are pinned by SHA-256, so a changed library can't slip in: updating one means editing the list
    pins: dict[str, str] = {}
    if PINS.exists():
        for ln in PINS.read_text(encoding="utf-8").splitlines():
            if ln.strip() and not ln.startswith("#"):
                digest, path = ln.split(None, 1)
                pins[path.strip()] = digest
    else:
        errors.append("tools/third_party_sha256.txt is missing")
    for f in files:
        if f.startswith(("vendor/", "model/")) and f in digests:
            if f not in pins:
                errors.append(f"third-party file not pinned in tools/third_party_sha256.txt: {f}")
            elif digests[f] != pins[f]:
                errors.append(f"third-party file changed (its SHA-256 differs from tools/third_party_sha256.txt): {f}")
    for f in sorted(set(pins) - set(files)):
        errors.append(f"pinned third-party file is missing: {f}")

    # the author actually used (it follows --author and GIT_AUTHOR_EMAIL, not just the config)
    ident = subprocess.run(["git", "var", "GIT_AUTHOR_IDENT"], cwd=ROOT, capture_output=True, text=True).stdout
    who = re.search(r"<([^>]*)>", ident)
    if not who or not who.group(1).endswith("@users.noreply.github.com"):
        errors.append("git author e-mail is not a GitHub noreply address")

    return report(errors, f"release check passed ({len(files)} files)")


if __name__ == "__main__":
    sys.exit(main())
