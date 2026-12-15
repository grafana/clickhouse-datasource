#!/usr/bin/env python3
"""Every-major check for the Renovate gate.

Decides, without a model, whether a Renovate PR moves a direct Go or npm
dependency to a new major version. Such a PR always goes to a human, so the
Claude gate never sees it.

Usage:
  renovate_direct_majors.py --repo OWNER/NAME --base BASE_SHA --head HEAD_SHA

It compares every go.mod and package.json the PR touches, as whole files, at
the merge base and at HEAD_SHA (read with `gh api`, so GH_TOKEN must be set).
It prints exactly one JSON object and exits 0:

  {"status": "pass",  "reason": "..."}  no direct major; Claude decides
  {"status": "refer", "reason": "..."}  a human must decide
  {"status": "retry", "reason": "..."}  could not tell this time; try again

It refers whenever it cannot establish the answer (an unreadable manifest, a
version spec it does not understand, a renamed alias), so a parse gap sends a
PR to a human rather than to Claude.

What counts as a major:
  go.mod        a require of a direct (not `// indirect`) module whose major
                version changes, including a move to a new /vN module path.
  package.json  a change in which majors a direct dependency (dependencies,
                devDependencies, peerDependencies, optionalDependencies)
                admits, plus `overrides`, `resolutions` and `packageManager`.
                Overrides and resolutions are not direct dependencies, but
                they decide what ships in the plugin bundle.
Lockfiles, indirect Go modules and Actions pins are not checked.
"""
import argparse
import json
import math
import re
import subprocess
import sys
import urllib.parse

INF = math.inf
MAX_FILES = 300  # the compare API lists at most 300 files
DIRECT_SECTIONS = ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")
MANIFESTS = {"go.mod": "gomod", "package.json": "npm"}
SAFE = re.compile(r"[^A-Za-z0-9@/._+~^<>=|*:(),;' -]")
# The reason may also hold the backticks lit() adds; PR-derived text never
# carries its own, so it always renders literally (no @mentions or links).
SAFE_REASON = re.compile(r"[^A-Za-z0-9@/._+~^<>=|*:(),;'` -]")


class Refer(Exception):
    """The answer can't be established: a human must decide."""


class Retry(Exception):
    """A transient failure: decide again on the next sweep."""


def clean(s, limit=80, safe=SAFE):
    s = safe.sub("", str(s))
    return s if len(s) <= limit else s[: limit - 3] + "..."


def lit(s, limit=80):
    """PR-derived text for the referral comment, as an inline code span."""
    return "`" + clean(s, limit) + "`"


# ---------------------------------------------------------------- GitHub I/O


def run_gh(args):
    """Run `gh` with an argument list. Returns (exit code, stdout bytes, stderr)."""
    p = subprocess.run(["gh", *args], capture_output=True)
    return p.returncode, p.stdout, p.stderr.decode("utf-8", "replace")


def as_text(out, what):
    """Decode a response that arrived; undecodable content is not transient."""
    if isinstance(out, str):
        return out
    try:
        return out.decode("utf-8")
    except UnicodeDecodeError:
        raise Refer("{} is not valid UTF-8".format(what))


def fetch_file(gh, repo, path, ref):
    api = "repos/{}/contents/{}?ref={}".format(
        repo, "/".join(urllib.parse.quote(seg, safe="") for seg in path.split("/")), ref
    )
    code, out, err = gh(["api", "-H", "Accept: application/vnd.github.raw", api])
    if code == 0:
        return as_text(out, lit(path))
    if "(HTTP 404)" in err:
        raise Refer("{} is missing at {}".format(lit(path), ref[:12]))
    raise Retry("could not read {} at {}: {}".format(clean(path), ref[:12], clean(err.strip(), 120)))


def manifest_pairs(gh, repo, base, head):
    """Yield (kind, display path, old text or None, new text or None)."""
    code, out, err = gh(["api", "repos/{}/compare/{}...{}".format(repo, base, head)])
    if code != 0:
        raise Retry("could not compare {} and {}: {}".format(base[:12], head[:12], clean(err.strip(), 120)))
    try:
        cmp = json.loads(as_text(out, "the compare response"))
    except ValueError:
        raise Refer("the compare response was not JSON")
    if not isinstance(cmp, dict):
        raise Refer("the compare response was not an object")
    mb = (cmp.get("merge_base_commit") or {}).get("sha") if isinstance(cmp.get("merge_base_commit"), dict) else None
    files = cmp.get("files")
    if not (isinstance(mb, str) and re.fullmatch(r"[0-9a-f]{40}", mb)) or not isinstance(files, list):
        raise Refer("the compare response had no merge base or file list")
    if len(files) >= MAX_FILES:
        raise Refer("the PR changes too many files to check")
    for f in files:
        if not (isinstance(f, dict) and isinstance(f.get("filename"), str) and isinstance(f.get("status"), str)):
            raise Refer("the compare response had a malformed file entry")
        status, new_path = f["status"], f["filename"]
        old_path = new_path
        if status == "renamed":
            old_path = f.get("previous_filename")
            if not (isinstance(old_path, str) and old_path):
                raise Refer("a renamed file in the PR has no previous name")
        old_kind = MANIFESTS.get(old_path.rsplit("/", 1)[-1])
        new_kind = MANIFESTS.get(new_path.rsplit("/", 1)[-1])
        if status in ("added", "copied"):
            old_kind = None
        if status == "removed":
            new_kind = None
        if not old_kind and not new_kind:
            continue
        if old_kind and new_kind and old_kind != new_kind:
            raise Refer("{} was renamed to {}".format(lit(old_path), lit(new_path)))
        old = fetch_file(gh, repo, old_path, mb) if old_kind else None
        new = fetch_file(gh, repo, new_path, head) if new_kind else None
        yield old_kind or new_kind, new_path if new_kind else old_path, old, new


# ---------------------------------------------------------------------- Go

GO_REQ = re.compile(r"^(\S+)\s+(\S+)$")
GO_VER = re.compile(r"^v(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")


def parse_gomod(text, path):
    """Return {module path: (version, indirect)} for every require directive."""
    reqs, block = {}, None  # block: the directive whose ( ... ) we are inside
    for n, raw in enumerate(text.splitlines(), 1):
        line = raw.split("//", 1)[0].strip()
        comment = raw.split("//", 1)[1] if "//" in raw else ""
        if block is not None:
            if line == ")":
                block = None
                continue
            if block != "require" or not line:
                continue
            body = line
        else:
            m = re.match(r"^(\w+)\s*(\(?)\s*(.*)$", line)
            if not m:
                continue
            if m.group(2):
                if m.group(3):
                    raise Refer("{} line {} is not a block this check can read".format(lit(path), n))
                block = m.group(1)
                continue
            if m.group(1) != "require":
                continue
            body = m.group(3)
        m = GO_REQ.match(body)
        mod = m.group(1) if m else ""
        if mod.startswith('"') and mod.endswith('"') and len(mod) > 1:
            try:
                mod = json.loads(mod)
            except ValueError:
                mod = ""
        if not m or not mod or mod[0] in "\"`" or not GO_VER.match(m.group(2)):
            raise Refer("{} line {} is not a require this check can read".format(lit(path), n))
        # Go's own rule (modfile isIndirect): the comment's only word is
        # "indirect", or its first word is "indirect;" and more words follow.
        words = comment.split()
        indirect = words == ["indirect"] or (len(words) > 1 and words[0] == "indirect;")
        reqs[mod] = (m.group(2), indirect)
    if block is not None:
        raise Refer("{} has an unterminated block".format(lit(path)))
    return reqs


def go_major(version):
    return int(GO_VER.match(version).group(1))


def go_family(mod):
    """(family, major from the path or None)."""
    m = re.match(r"^(gopkg\.in/.+)\.v(\d+)(?:-unstable)?$", mod)
    if m:
        return m.group(1), int(m.group(2))
    m = re.match(r"^(.+)/v(\d+)$", mod)
    if m and int(m.group(2)) >= 2:
        return m.group(1), int(m.group(2))
    return mod, None


def go_majors(old_text, new_text, path):
    old = parse_gomod(old_text, path) if old_text is not None else {}
    new = parse_gomod(new_text, path) if new_text is not None else {}
    d_old = {p for p, (_, ind) in old.items() if not ind}
    d_new = {p for p, (_, ind) in new.items() if not ind}
    found = []
    # Same module path, now direct: compare the version's major.
    for p in sorted(d_new):
        if p in old and go_major(old[p][0]) != go_major(new[p][0]):
            found.append((p, old[p][0], new[p][0]))

    def fam_major(p, version):
        f, m = go_family(p)
        return f, m if m is not None else go_major(version)

    # A direct requirement that moved to another major path of the same module.
    left, entered = {}, {}
    for p in d_old - d_new:
        f, m = fam_major(p, old[p][0])
        left.setdefault(f, []).append((m, p, old[p][0]))
    for p in d_new - d_old:
        f, m = fam_major(p, new[p][0])
        entered.setdefault(f, []).append((m, p, new[p][0]))
    for f in sorted(set(left) & set(entered)):
        if {m for m, _, _ in left[f]} != {m for m, _, _ in entered[f]}:
            lo, hi = sorted(left[f])[0], sorted(entered[f])[-1]
            found.append((f, "{} {}".format(lo[1], lo[2]), "{} {}".format(hi[1], hi[2])))
    return found


# --------------------------------------------------------------------- npm

IDS = r"[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*"
VER = r"v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(-" + IDS + r")?(\+" + IDS + r")?"
VER_RE = re.compile("^" + VER + "$")
OPS = r"(\^|~|>=|<=|>|<|=)"
ZERO, TOP = (0, 0, 0), (INF, 0, 0)


class Unsupported(Exception):
    pass


def parse_ver(s):
    """([major, minor, patch] with None for a wildcard or missing part, prerelease)."""
    m = VER_RE.match(s)
    if not m:
        raise Unsupported(s)
    parts = [None if g is None or g in "xX*" else int(g) for g in m.group(1, 2, 3)]
    if (m.group(4) or m.group(5)) and None in parts:
        # A suffix only follows a full major.minor.patch: "2-beta" is an npm
        # dist-tag, which can point at any major.
        raise Unsupported(s)
    for i in (1, 2):  # after a wildcard, every later part is one too
        if parts[i - 1] is None:
            parts[i] = None
    return parts, m.group(4)


def floor_of(parts):
    """The lowest version a partial version matches."""
    return tuple(0 if p is None else p for p in parts)


def above(parts):
    """The first version above every version a partial version matches."""
    x, y, z = parts
    if x is None:
        return TOP
    if y is None:
        return (x + 1, 0, 0)
    if z is None:
        return (x, y + 1, 0)
    return (x, y, z + 1)


def comparator(tok):
    """Versions one comparator admits, as a half-open interval [lo, hi)."""
    m = re.match("^" + OPS + r"?\s*(.+)$", tok)
    op, ver = m.group(1) or "", m.group(2)
    parts, pre = parse_ver(ver)
    if pre and op in (">", ">=", "<", "<="):
        # npm's prerelease rules make bound comparators admit prereleases of
        # the bound's own version; this check does not model them.
        raise Unsupported(tok)
    x, y, z = parts
    if x is None:
        if op in ("", "=", "^", "~", ">=", "<="):
            return ZERO, TOP
        raise Unsupported(tok)
    lo = floor_of(parts)
    if op in ("", "="):
        return lo, above(parts)
    if op == "^":
        if x > 0 or y is None:
            return lo, (x + 1, 0, 0)
        if y > 0 or z is None:
            return lo, (0, y + 1, 0)
        return lo, (0, 0, z + 1)
    if op == "~":
        return lo, (x + 1, 0, 0) if y is None else (x, y + 1, 0)
    if op == ">=":
        return lo, TOP
    if op == ">":
        return above(parts), TOP
    if op == "<":
        return ZERO, lo
    return ZERO, above(parts)  # "<="


def admitted_intervals(spec):
    """Versions a range admits, as a list of half-open intervals."""
    spec = spec.strip()
    if spec in ("", "*", "x", "X"):
        return [(ZERO, TOP)]
    out = []
    for alt in spec.split("||"):
        alt = alt.strip()
        if not alt:
            raise Unsupported(spec)
        hy = re.match(r"^(\S+)\s+-\s+(\S+)$", alt)
        if hy:
            (pa, prea), (pb, preb) = parse_ver(hy.group(1)), parse_ver(hy.group(2))
            if prea or preb:
                raise Unsupported(spec)
            lo, hi = floor_of(pa), above(pb)
        else:
            # Join "op ver" written with a space ("> 1.2") before splitting.
            lo, hi = ZERO, TOP
            toks = re.sub(OPS + r"\s+", r"\1", alt).split()
            if len(toks) > 1 and any("-" in t or "+" in t for t in toks):
                # npm only lets a prerelease match a set whose comparators
                # name that same major.minor.patch; not modelled here.
                raise Unsupported(spec)
            for t in toks:
                a, b = comparator(t)
                lo, hi = max(lo, a), min(hi, b)
        if lo < hi:
            out.append((lo, hi))
    return out


def merge_majors(spans):
    """Sorted, merged (first, last) major ranges; adjacent ranges join."""
    out = []
    for a, b in sorted(spans):
        if out and a <= out[-1][1] + 1:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return tuple(out)


def admitted_majors(spec):
    """Majors a range admits, as merged (first, last) ranges; last may be INF."""
    spans = []
    for lo, hi in admitted_intervals(spec):
        last = INF if hi[0] == INF else (hi[0] if hi[1:] != (0, 0) else hi[0] - 1)
        if last >= lo[0]:
            spans.append((lo[0], last))
    return merge_majors(spans)


def npm_identity(name, spec):
    """(identity, version spec) for a dependency value; raises Unsupported."""
    if spec.startswith("npm:"):
        target = spec[4:]
        at = target.rfind("@")
        if at <= 0:
            return target, "*"
        return target[:at], target[at + 1:]
    return name, spec


def describe(spec):
    return clean(spec, 40)


def npm_entries(doc, path):
    """{name: [(section, identity, spec)]} for direct sections, plus the extras."""
    if not isinstance(doc, dict):
        raise Refer("{} is not a JSON object".format(lit(path)))
    direct, extra = {}, {}
    for sec in DIRECT_SECTIONS:
        if sec not in doc:
            continue
        val = doc[sec]
        if not isinstance(val, dict) or not all(isinstance(v, str) for v in val.values()):
            raise Refer("{} has a {} that is not a map of strings".format(lit(path), sec))
        for name, spec in val.items():
            ident, vspec = npm_identity(name, spec)
            direct.setdefault(name, []).append((sec, ident, vspec, spec))

    def walk(prefix, obj, sec):
        if isinstance(obj, str):
            ident, vspec = npm_identity(prefix.rsplit(">", 1)[-1], obj)
            extra[sec + ":" + prefix] = (ident, vspec, obj)
        elif isinstance(obj, dict):
            for k, v in obj.items():
                walk(k if not prefix else prefix + ">" + k, v, sec)
        else:
            raise Refer("{} has a {} entry that is not a string or map".format(lit(path), sec))

    for sec in ("overrides", "resolutions"):
        if sec in doc:
            val = doc[sec]
            if not isinstance(val, dict):
                raise Refer("{} has a {} that is not a map".format(lit(path), sec))
            walk("", val, sec)
    if "packageManager" in doc:
        pm = doc["packageManager"]
        if not isinstance(pm, str) or "@" not in pm.lstrip("@"):
            raise Refer("{} has a packageManager this check can't read".format(lit(path)))
        at = pm.rfind("@")
        extra["packageManager"] = (pm[:at], pm[at + 1:].split("+", 1)[0], pm)
    return direct, extra


def majors_of(spec, what, path):
    try:
        return admitted_majors(spec)
    except Unsupported:
        raise Refer("{} in {} has a version spec this check can't read: {}".format(
            lit(what), lit(path), lit(spec, 40)))


def npm_majors(old_text, new_text, path):
    def load(t):
        if t is None:
            return {}, {}
        try:
            doc = json.loads(t)
        except ValueError:
            raise Refer("{} is not valid JSON".format(lit(path)))
        return npm_entries(doc, path)

    (od, oe), (nd, ne) = load(old_text), load(new_text)
    found = []

    def union(decls):
        return merge_majors([r for _, _, vspec, raw in decls for r in majors_of(vspec, raw, path)])

    def show(decls):
        return " ".join("{} {}".format(sec, describe(raw)) for sec, _, _, raw in decls)

    for name in sorted(set(od) & set(nd)):
        if {i for _, i, _, _ in od[name]} != {i for _, i, _, _ in nd[name]}:
            raise Refer("{} in {} now points at a different package".format(lit(name), lit(path)))
        old_d, new_d = list(od[name]), list(nd[name])
        # Declarations that didn't change pair with themselves.
        for d in list(old_d):
            if d in new_d:
                old_d.remove(d)
                new_d.remove(d)
        if not old_d and not new_d:
            continue
        # Then the same section on both sides (a key appears once per section).
        old_by, new_by = {d[0]: d for d in old_d}, {d[0]: d for d in new_d}
        for sec in sorted(set(old_by) & set(new_by)):
            o, n = old_by[sec], new_by[sec]
            if o[1] != n[1]:
                raise Refer("{} in {} now points at a different package".format(lit(name), lit(path)))
            if union([o]) != union([n]):
                found.append((name, describe(o[3]), describe(n[3])))
        # What is left moved between sections, or was added or dropped.
        rest_old = [d for s, d in old_by.items() if s not in new_by]
        rest_new = [d for s, d in new_by.items() if s not in old_by]
        if not (rest_old or rest_new):
            continue
        # Compare per target package (an npm: alias names its own).
        for ident in sorted({d[1] for d in od[name]}):
            o_all = [d for d in od[name] if d[1] == ident]
            n_all = [d for d in nd[name] if d[1] == ident]
            o_rest = [d for d in rest_old if d[1] == ident]
            n_rest = [d for d in rest_new if d[1] == ident]
            if not (o_rest or n_rest):
                continue
            if union(o_all) != union(n_all) or (o_rest and n_rest and union(o_rest) != union(n_rest)):
                found.append((name, show(o_rest or o_all), show(n_rest or n_all)))
    for key in sorted(set(oe) & set(ne)):
        (oi, ov, oraw), (ni, nv, nraw) = oe[key], ne[key]
        if oraw == nraw:
            continue
        if oi != ni:
            raise Refer("{} in {} now points at a different package".format(lit(key), lit(path)))
        if majors_of(ov, key, path) != majors_of(nv, key, path):
            found.append((key, describe(oraw), describe(nraw)))
    return found


# -------------------------------------------------------------------- main


MAX_REASON = 400
MAJORS_PREFIX = "a direct dependency moves to a new major version, which always needs a human: "


def check(gh, repo, base, head):
    majors = []
    for kind, path, old, new in manifest_pairs(gh, repo, base, head):
        fn = go_majors if kind == "gomod" else npm_majors
        for name, a, b in fn(old, new, path):
            majors.append(lit("{} {} -> {}".format(clean(name), clean(a, 60), clean(b, 60)), 200))
    if majors:
        # Whole code spans only: cutting one open would let the rest of the
        # comment render PR-derived text as Markdown.
        shown, budget = [], MAX_REASON - len(MAJORS_PREFIX) - len("; and 999 more")
        for entry in majors:
            if len("; ".join(shown + [entry])) > budget:
                break
            shown.append(entry)
        rest = len(majors) - len(shown)
        raise Refer(MAJORS_PREFIX + "; ".join(shown) + ("; and {} more".format(rest) if rest else ""))
    return "no direct dependency changes major version"


def result(status, reason):
    reason = clean(reason, len(reason) + 1, SAFE_REASON)
    if len(reason) > MAX_REASON or reason.count("`") % 2:
        print("full reason: " + reason, file=sys.stderr)
        reason = "the major-version check's reason was too long to show; see the Renovate approve workflow log"
    return {"status": status, "reason": reason}


def main(argv=None, gh=run_gh):
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--base", required=True)
    ap.add_argument("--head", required=True)
    a = ap.parse_args(argv)
    for sha in (a.base, a.head):
        if not re.fullmatch(r"[0-9a-f]{40}", sha):
            ap.error("base and head must be full commit SHAs")
    try:
        out = result("pass", check(gh, a.repo, a.base, a.head))
    except Refer as e:
        out = result("refer", str(e))
    except Retry as e:
        out = result("retry", str(e))
    print(json.dumps(out, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
