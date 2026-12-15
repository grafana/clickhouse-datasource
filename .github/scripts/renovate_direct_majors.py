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


class Refer(Exception):
    """The answer can't be established: a human must decide."""


class Retry(Exception):
    """A transient failure: decide again on the next sweep."""


def clean(s, limit=80):
    s = SAFE.sub("", str(s))
    return s if len(s) <= limit else s[: limit - 3] + "..."


# ---------------------------------------------------------------- GitHub I/O


def run_gh(args):
    """Run `gh` with an argument list. Returns (exit code, stdout, stderr)."""
    p = subprocess.run(["gh", *args], capture_output=True, text=True)
    return p.returncode, p.stdout, p.stderr


def fetch_file(gh, repo, path, ref):
    api = "repos/{}/contents/{}?ref={}".format(
        repo, "/".join(urllib.parse.quote(seg, safe="") for seg in path.split("/")), ref
    )
    code, out, err = gh(["api", "-H", "Accept: application/vnd.github.raw", api])
    if code == 0:
        return out
    if "(HTTP 404)" in err:
        raise Refer("{} is missing at {}".format(clean(path), ref[:12]))
    raise Retry("could not read {} at {}: {}".format(clean(path), ref[:12], clean(err.strip(), 120)))


def manifest_pairs(gh, repo, base, head):
    """Yield (kind, display path, old text or None, new text or None)."""
    code, out, err = gh(["api", "repos/{}/compare/{}...{}".format(repo, base, head)])
    if code != 0:
        raise Retry("could not compare {} and {}: {}".format(base[:12], head[:12], clean(err.strip(), 120)))
    try:
        cmp = json.loads(out)
    except ValueError:
        raise Retry("the compare response was not JSON")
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
            raise Refer("{} was renamed to {}".format(clean(old_path), clean(new_path)))
        old = fetch_file(gh, repo, old_path, mb) if old_kind else None
        new = fetch_file(gh, repo, new_path, head) if new_kind else None
        yield old_kind or new_kind, new_path if new_kind else old_path, old, new


# ---------------------------------------------------------------------- Go

GO_REQ = re.compile(r"^(\S+)\s+(v\S+)$")
GO_VER = re.compile(r"^v(\d+)\.\d+\.\d+")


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
                    raise Refer("{} line {} is not a block this check can read".format(clean(path), n))
                block = m.group(1)
                continue
            if m.group(1) != "require":
                continue
            body = m.group(3)
        m = GO_REQ.match(body)
        if not m or not GO_VER.match(m.group(2)):
            raise Refer("{} line {} is not a require this check can read".format(clean(path), n))
        reqs[m.group(1)] = (m.group(2), "indirect" in comment)
    if block is not None:
        raise Refer("{} has an unterminated block".format(clean(path)))
    return reqs


def go_major(version):
    return int(GO_VER.match(version).group(1))


def go_family(mod):
    """(family, major from the path or None)."""
    m = re.match(r"^(gopkg\.in/.+)\.v(\d+)$", mod)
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

VER = r"v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?"
VER_RE = re.compile("^" + VER + "$")


class Unsupported(Exception):
    pass


def parse_ver(s):
    m = VER_RE.match(s)
    if not m:
        raise Unsupported(s)
    parts = []
    for g in m.group(1, 2, 3):
        parts.append(None if g is None or g in "xX*" else int(g))
    # After a wildcard every later part is a wildcard too.
    for i in range(1, 3):
        if parts[i - 1] is None:
            parts[i] = None
    return parts, m.group(4)


def comparator_interval(tok):
    """Majors admitted by one comparator, as (lo, hi) inclusive; hi may be INF."""
    m = re.match(r"^(\^|~|>=|<=|>|<|=)?\s*(.+)$", tok)
    op, ver = m.group(1) or "", m.group(2)
    (x, y, z), pre = parse_ver(ver)
    if pre and op in (">", ">=", "<", "<="):
        # npm's prerelease rules make bound comparators admit prereleases of
        # the bound's own version; this check does not model them.
        raise Unsupported(tok)
    if x is None:
        if op in ("", "=", "^", "~", ">=", "<="):
            return (0, INF)
        raise Unsupported(tok)
    if op in ("", "=", "^", "~"):
        return (x, x)
    if op == ">=":
        return (x, INF)
    if op == ">":
        # `>1` means `>=2.0.0`; `>1.2` and `>1.2.3` still admit major 1.
        return (x + 1 if y is None else x, INF)
    if op == "<=":
        return (0, x)
    # op == "<": `<X.0.0` admits nothing in major X.
    return (0, x if (y or 0) > 0 or (z or 0) > 0 else x - 1)


def admitted_majors(spec):
    """Set of admitted majors as a frozenset of (lo, hi) intervals."""
    spec = spec.strip()
    if spec in ("", "*", "x", "X"):
        return frozenset([(0, INF)])
    out = set()
    for alt in spec.split("||"):
        alt = alt.strip()
        if not alt:
            raise Unsupported(spec)
        hy = re.match(r"^(\S+)\s+-\s+(\S+)$", alt)
        if hy:
            (a, _, _), pa = parse_ver(hy.group(1))
            (b, _, _), pb = parse_ver(hy.group(2))
            if pa or pb or a is None:
                raise Unsupported(spec)
            out.add((a, INF if b is None else b))
            continue
        # Join "op ver" written with a space ("> 1.2") before splitting.
        toks = re.sub(r"(\^|~|>=|<=|>|<|=)\s+", r"\1", alt).split()
        lo, hi = 0, INF
        for t in toks:
            a, b = comparator_interval(t)
            lo, hi = max(lo, a), min(hi, b)
        if lo <= hi:
            out.add((lo, hi))
    return frozenset(out)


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
        raise Refer("{} is not a JSON object".format(clean(path)))
    direct, extra = {}, {}
    for sec in DIRECT_SECTIONS:
        val = doc.get(sec)
        if val is None:
            continue
        if not isinstance(val, dict) or not all(isinstance(v, str) for v in val.values()):
            raise Refer("{} has a {} that is not a map of strings".format(clean(path), sec))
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
            raise Refer("{} has a {} entry that is not a string or map".format(clean(path), sec))

    for sec in ("overrides", "resolutions"):
        val = doc.get(sec)
        if val is not None:
            if not isinstance(val, dict):
                raise Refer("{} has a {} that is not a map".format(clean(path), sec))
            walk("", val, sec)
    pm = doc.get("packageManager")
    if pm is not None:
        if not isinstance(pm, str) or "@" not in pm.lstrip("@"):
            raise Refer("{} has a packageManager this check can't read".format(clean(path)))
        at = pm.rfind("@")
        extra["packageManager"] = (pm[:at], pm[at + 1:].split("+", 1)[0], pm)
    return direct, extra


def majors_of(spec, what, path):
    try:
        return admitted_majors(spec)
    except Unsupported:
        raise Refer("{} in {} has a version spec this check can't read ({})".format(
            clean(what), clean(path), describe(spec)))


def npm_majors(old_text, new_text, path):
    def load(t):
        if t is None:
            return {}, {}
        try:
            doc = json.loads(t)
        except ValueError:
            raise Refer("{} is not valid JSON".format(clean(path)))
        return npm_entries(doc, path)

    (od, oe), (nd, ne) = load(old_text), load(new_text)
    found = []

    def union(decls):
        s = set()
        for _, _, vspec, raw in decls:
            s |= majors_of(vspec, raw, path)
        return s

    for name in sorted(set(od) & set(nd)):
        old_d, new_d = list(od[name]), list(nd[name])
        # Declarations that didn't change pair with themselves.
        for d in list(old_d):
            if d in new_d:
                old_d.remove(d)
                new_d.remove(d)
        if not old_d and not new_d:
            continue
        if not old_d or not new_d:
            # A declaration was only added or only dropped (say a new peer
            # range): compare everything declared for the name.
            if union(od[name]) != union(nd[name]):
                found.append((name, " ".join(describe(r) for _, _, _, r in od[name]),
                              " ".join(describe(r) for _, _, _, r in nd[name])))
            continue
        if {i for _, i, _, _ in old_d} != {i for _, i, _, _ in new_d}:
            raise Refer("{} in {} now points at a different package".format(clean(name), clean(path)))
        if union(old_d) != union(new_d):
            found.append((name, " ".join(describe(r) for _, _, _, r in old_d),
                          " ".join(describe(r) for _, _, _, r in new_d)))
    for key in sorted(set(oe) & set(ne)):
        (oi, ov, oraw), (ni, nv, nraw) = oe[key], ne[key]
        if oraw == nraw:
            continue
        if oi != ni:
            raise Refer("{} in {} now points at a different package".format(clean(key), clean(path)))
        if majors_of(ov, key, path) != majors_of(nv, key, path):
            found.append((key, describe(oraw), describe(nraw)))
    return found


# -------------------------------------------------------------------- main


def check(gh, repo, base, head):
    majors = []
    for kind, path, old, new in manifest_pairs(gh, repo, base, head):
        fn = go_majors if kind == "gomod" else npm_majors
        for name, a, b in fn(old, new, path):
            majors.append("{} {} -> {}".format(clean(name), clean(a, 60), clean(b, 60)))
    if majors:
        shown = "; ".join(majors[:3]) + ("; and {} more".format(len(majors) - 3) if len(majors) > 3 else "")
        raise Refer("a direct dependency moves to a new major version, which always needs a human: " + shown)
    return "no direct dependency changes major version"


def result(status, reason):
    reason = clean(reason, 400)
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
