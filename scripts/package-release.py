#!/usr/bin/env python3
"""Build a shareable ZIP of the project.

    python3 scripts/package-release.py [output.zip]

EXCLUDES (never shipped): .env and .env.* (except .env.example), generated config.js files (they carry the project
URL + key), node_modules, .git, dist/, logs, caches.
Then: scans every included text file for secret-looking strings, and verifies the finished ZIP (CRC test, no excluded
file inside, expected files present). Exits non-zero on any problem and prints nothing that resembles a secret value.
"""
import pathlib, re, sys, zipfile

root = pathlib.Path(__file__).resolve().parent.parent
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else root.parent / (root.name + "-modified.zip")

EXCLUDE_DIRS = {".git", "node_modules", "dist", "__pycache__", ".supabase", ".cache", "backup"}
EXCLUDE_ROOT_DIRS = {"frontend"}
def excluded(rel: pathlib.PurePosixPath) -> bool:
    parts = rel.parts
    if parts and parts[0] in EXCLUDE_ROOT_DIRS: return True
    if any(p in EXCLUDE_DIRS for p in parts): return True
    name = parts[-1]
    if name == ".env" or (name.startswith(".env.") and name != ".env.example"): return True
    if name == "config.js" and "assets" in parts and "js" in parts: return True      # generated from .env
    if name.endswith(".log") or name == ".DS_Store": return True
    return False

SECRET_PATTERNS = [
    (re.compile(r"sb_secret_[A-Za-z0-9_\-]{10,}"), "sb_secret_ key"),
    (re.compile(r"eyJ[A-Za-z0-9_\-]{15,}\.[A-Za-z0-9_\-]{15,}\.[A-Za-z0-9_\-]{10,}"), "JWT-like token"),
    (re.compile(r"sb_publishable_(?!MOCK|\.\.\.|xxxx|<)[A-Za-z0-9_\-]{20,}"), "real-looking publishable key"),
    (re.compile(r"SUPABASE_SERVICE_ROLE_KEY\s*=\s*[A-Za-z0-9_\-\.]{20,}"), "service-role key assignment"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"), "private key"),
]
TEXT_EXT = {".js", ".html", ".css", ".md", ".json", ".py", ".sh", ".sql", ".ts", ".txt", ".yml", ".yaml", ".example", ".old", ".toml", ".k6"}

files, problems = [], []
for p in sorted(root.rglob("*")):
    if not p.is_file(): continue
    rel = pathlib.PurePosixPath(p.relative_to(root).as_posix())
    if excluded(rel): continue
    files.append((p, rel))
    if p.suffix.lower() in TEXT_EXT or p.name in {".gitignore", ".env.example"}:
        try: text = p.read_text(encoding="utf-8", errors="ignore")
        except Exception: continue
        for rx, label in SECRET_PATTERNS:
            if rx.search(text): problems.append(f"{rel}: contains a {label}")
if problems:
    print("REFUSING TO PACKAGE:\n  " + "\n  ".join(problems)); sys.exit(1)

if out.exists(): out.unlink()
prefix = root.name
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for p, rel in files: z.write(p, f"{prefix}/{rel}")

# ---- verify ----
with zipfile.ZipFile(out) as z:
    bad = z.testzip()
    if bad: print("CORRUPT ENTRY:", bad); sys.exit(1)
    names = z.namelist()
    leaked = [n for n in names if excluded(pathlib.PurePosixPath(n[len(prefix) + 1:]))]
    if leaked: print("EXCLUDED FILE PRESENT:", leaked); sys.exit(1)
    needed = [
        "docs/project_requirements.md",
        "docs/architecture.md",
        "docs/tech_stack.md",
        "docs/implementation_plan.md",
        "docs/design.md",
        "docs/memory.md",
        "partner-ui/gcettb1/index.html",
        "partner-ui/gcettb1/assets/js/tf-bridge.js",
        "partner-ui/gcettb1/assets/js/store.js",
    ]
    missing = [n for n in needed if f"{prefix}/{n}" not in names]
    if missing: print("MISSING:", missing); sys.exit(1)
    print(f"OK  {out}  ({out.stat().st_size:,} bytes, {len(names)} entries, CRC verified, no .env / config.js / node_modules / .git)")
