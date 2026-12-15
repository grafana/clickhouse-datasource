#!/usr/bin/env python3
"""Tests for renovate_direct_majors.py and renovate_flag_for_human.sh.

Run: python3 -m unittest discover -s .github/scripts -p 'test_*.py' -v
"""
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import textwrap
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import renovate_direct_majors as m  # noqa: E402

BASE = "a" * 40
HEAD = "b" * 40
MB = "c" * 40


def gomod(direct=(), indirect=(), extra=""):
    lines = ["module example.com/plugin", "", "go 1.27.4", ""]
    if direct:
        lines += ["require ("] + ["\t{} {}".format(p, v) for p, v in direct] + [")", ""]
    if indirect:
        lines += ["require ("] + ["\t{} {} // indirect".format(p, v) for p, v in indirect] + [")", ""]
    return "\n".join(lines) + extra


def pj(**sections):
    return json.dumps(dict({"name": "plugin", "version": "1.0.0"}, **sections), indent=2)


class GoTest(unittest.TestCase):
    def majors(self, old, new):
        return [n for n, _, _ in m.go_majors(old, new, "go.mod")]

    def test_minor_passes(self):
        self.assertEqual(self.majors(gomod([("x.io/a", "v1.2.0")]), gomod([("x.io/a", "v1.3.0")])), [])

    def test_direct_major_same_path(self):
        self.assertEqual(self.majors(gomod([("x.io/a", "v0.9.0")]), gomod([("x.io/a", "v1.0.0")])), ["x.io/a"])

    def test_incompatible_major(self):
        old = gomod([("x.io/a", "v2.1.0+incompatible")])
        new = gomod([("x.io/a", "v3.0.0+incompatible")])
        self.assertEqual(self.majors(old, new), ["x.io/a"])

    def test_indirect_only_major_passes(self):
        self.assertEqual(self.majors(gomod(indirect=[("x.io/a", "v1.0.0")]), gomod(indirect=[("x.io/a", "v2.0.0")])), [])

    def test_single_line_require(self):
        old = "module m\n\nrequire x.io/a v1.0.0\n"
        new = "module m\n\nrequire x.io/a v2.0.0\n"
        self.assertEqual(self.majors(old, new), ["x.io/a"])

    def test_path_major_migration(self):
        old = gomod([("x.io/a/v2", "v2.5.0")])
        new = gomod([("x.io/a/v3", "v3.0.0")])
        self.assertEqual(self.majors(old, new), ["x.io/a"])

    def test_bare_to_v2(self):
        self.assertEqual(self.majors(gomod([("x.io/a", "v1.5.0")]), gomod([("x.io/a/v2", "v2.0.0")])), ["x.io/a"])

    def test_migration_leaving_old_major_indirect(self):
        old = gomod([("x.io/a/v2", "v2.5.0")])
        new = gomod([("x.io/a/v3", "v3.0.0")], [("x.io/a/v2", "v2.5.0")])
        self.assertEqual(self.majors(old, new), ["x.io/a"])

    def test_swap_direct_and_indirect_is_blocked(self):
        old = gomod([("x.io/a/v2", "v2.5.0")], [("x.io/a/v3", "v3.0.0")])
        new = gomod([("x.io/a/v3", "v3.0.0")], [("x.io/a/v2", "v2.5.0")])
        self.assertEqual(self.majors(old, new), ["x.io/a"])

    def test_additional_major_alongside_passes(self):
        old = gomod([("x.io/a/v2", "v2.5.0")])
        new = gomod([("x.io/a/v2", "v2.5.0"), ("x.io/a/v3", "v3.0.0")])
        self.assertEqual(self.majors(old, new), [])

    def test_coexisting_indirect_majors_pass(self):
        old = gomod(indirect=[("x.io/b/v4", "v4.3.0"), ("x.io/b/v5", "v5.0.2")])
        new = gomod(indirect=[("x.io/b/v4", "v4.3.0"), ("x.io/b/v5", "v5.0.3")])
        self.assertEqual(self.majors(old, new), [])

    def test_gopkg_in(self):
        self.assertEqual(self.majors(gomod([("gopkg.in/yaml.v2", "v2.4.0")]), gomod([("gopkg.in/yaml.v3", "v3.0.1")])),
                         ["gopkg.in/yaml"])

    def test_gopkg_in_unstable(self):
        old = gomod([("gopkg.in/foo.v2-unstable", "v2.0.0")])
        new = gomod([("gopkg.in/foo.v3-unstable", "v3.0.0")])
        self.assertEqual(self.majors(old, new), ["gopkg.in/foo"])

    def test_replace_and_exclude_ignored(self):
        extra = "replace (\n\tx.io/a v1.0.0 => x.io/a v9.0.0\n)\nexclude x.io/a v8.0.0\nreplace x.io/z => ../z\n"
        old = gomod([("x.io/a", "v1.0.0")], extra=extra)
        new = gomod([("x.io/a", "v1.1.0")], extra=extra.replace("v9", "v10"))
        self.assertEqual(self.majors(old, new), [])

    def test_new_direct_module_passes(self):
        self.assertEqual(self.majors(gomod([("x.io/a", "v1.0.0")]), gomod([("x.io/a", "v1.0.0"), ("x.io/n", "v4.0.0")])), [])

    def test_go_and_toolchain_ignored(self):
        old = gomod([("x.io/a", "v1.0.0")]).replace("go 1.27.4", "go 1.27.4\ntoolchain go1.27.4")
        new = gomod([("x.io/a", "v1.0.0")]).replace("go 1.27.4", "go 1.28.0\ntoolchain go1.28.0")
        self.assertEqual(self.majors(old, new), [])

    def test_pseudo_version(self):
        old = gomod([("x.io/a", "v0.0.0-20250101000000-abcdefabcdef")])
        new = gomod([("x.io/a", "v0.0.0-20260101000000-abcdefabcdef")])
        self.assertEqual(self.majors(old, new), [])

    def test_indirect_marker_follows_go_rules(self):
        old = "module m\nrequire x.io/a v0.2.0\n"
        new = "module m\nrequire x.io/a v1.0.0 // previously indirect\n"
        self.assertEqual(self.majors(old, new), ["x.io/a"])
        new = "module m\nrequire x.io/a v1.0.0 // indirect; keep\n"
        self.assertEqual(self.majors(old, new), [])
        for direct in ("indirect;", "indirect;keep", "indirectly"):
            with self.subTest(comment=direct):
                new = "module m\nrequire x.io/a v1.0.0 // {}\n".format(direct)
                self.assertEqual(self.majors(old, new), ["x.io/a"])

    def test_quoted_path_matches(self):
        old = "module m\nrequire x.io/a v1.0.0\n"
        new = 'module m\nrequire "x.io/a" v2.0.0\n'
        self.assertEqual(self.majors(old, new), ["x.io/a"])

    def test_malformed_version_refers(self):
        with self.assertRaises(m.Refer):
            m.go_majors(gomod([("x.io/a", "v1.0.0")]), gomod([("x.io/a", "v1.2.3oops")]), "go.mod")
        with self.assertRaises(m.Refer):
            m.go_majors(gomod([("x.io/a", "v1.0.0")]), "module m\nrequire `x.io/a` v1.0.0\n", "go.mod")

    def test_unreadable_require_refers(self):
        with self.assertRaises(m.Refer):
            m.go_majors(gomod([("x.io/a", "v1.0.0")]), "module m\nrequire (\n\tx.io/a\n)\n", "go.mod")

    def test_unterminated_block_refers(self):
        with self.assertRaises(m.Refer):
            m.go_majors(gomod([("x.io/a", "v1.0.0")]), "module m\nrequire (\n\tx.io/a v1.0.0\n", "go.mod")

    def test_real_go_mod_parses(self):
        path = os.path.join(HERE, "..", "..", "go.mod")
        if os.path.exists(path):
            with open(path) as f:
                text = f.read()
            self.assertGreater(len(m.parse_gomod(text, "go.mod")), 10)
            self.assertEqual(m.go_majors(text, text, "go.mod"), [])


class RangeTest(unittest.TestCase):
    def s(self, spec):
        return m.admitted_majors(spec)

    def test_forms(self):
        inf = m.INF
        cases = {
            "1.2.3": {(1, 1)}, "^1.2.3": {(1, 1)}, "~1.2.3": {(1, 1)}, "1.x": {(1, 1)}, "1": {(1, 1)},
            "^0.2.3": {(0, 0)}, "*": {(0, inf)}, "": {(0, inf)}, ">=1.2.0": {(1, inf)}, ">1": {(2, inf)},
            ">1.2": {(1, inf)}, "<2.0.0": {(0, 1)}, "<2.1.0": {(0, 2)}, "<=2": {(0, 2)},
            ">=1.0.0 <3.0.0": {(1, 2)}, ">= 1.0.0 < 3": {(1, 2)}, "^1 || ^2": {(1, 2)}, "^1 || ^3": {(1, 1), (3, 3)},
            "^0.0": {(0, 0)}, "^0": {(0, 0)}, "~1": {(1, 1)}, "<=1.2": {(0, 1)}, ">=2.7 <2.6": set(),
            "1.0.0 - 2.3.4": {(1, 2)}, "1.0.0-beta.1": {(1, 1)}, "^2.0.0-rc.1": {(2, 2)},
            "1.2.3+build.5": {(1, 1)}, "v1.2.3": {(1, 1)},
        }
        for spec, want in cases.items():
            with self.subTest(spec=spec):
                self.assertEqual(set(self.s(spec)), want)

    def test_intersection_at_version_precision(self):
        self.assertNotEqual(self.s("^1 || >=2.7 <2.6"), self.s("^1 || >=2.4 <2.6"))
        self.assertEqual(self.s("1 || 2"), self.s(">=1 <3"))

    def test_unsupported(self):
        for spec in ("latest", "file:../x", "workspace:*", "git+https://x/y.git", "github:a/b", "link:../x",
                     "https://x/y.tgz", "<2.0.0-beta.2", ">=1.0.0-rc.1", "^1 ||", "a.b.c", "2-beta", "1.2-rc.1",
                     "^1 || 2.0.0-beta >=2.0.0", "1.0.0-"):
            with self.subTest(spec=spec):
                with self.assertRaises(m.Unsupported):
                    self.s(spec)


class NpmTest(unittest.TestCase):
    def majors(self, old, new):
        return [n for n, _, _ in m.npm_majors(old, new, "package.json")]

    def test_minor_passes(self):
        self.assertEqual(self.majors(pj(dependencies={"a": "^1.2.0"}), pj(dependencies={"a": "^1.3.0"})), [])

    def test_each_direct_section(self):
        for sec in m.DIRECT_SECTIONS:
            with self.subTest(sec=sec):
                self.assertEqual(self.majors(pj(**{sec: {"a": "1.2.0"}}), pj(**{sec: {"a": "2.0.0"}})), ["a"])

    def test_tilde_and_exact(self):
        self.assertEqual(self.majors(pj(devDependencies={"a": "~1.2.0"}), pj(devDependencies={"a": "~2.0.0"})), ["a"])

    def test_or_widening(self):
        self.assertEqual(self.majors(pj(peerDependencies={"a": "^1 || ^2"}), pj(peerDependencies={"a": "^1 || ^2 || ^3"})), ["a"])

    def test_upper_bound_widening(self):
        self.assertEqual(self.majors(pj(dependencies={"a": ">=1 <3"}), pj(dependencies={"a": ">=1 <=3"})), ["a"])

    def test_lower_bound_raise(self):
        self.assertEqual(self.majors(pj(dependencies={"a": ">=1.0.0"}), pj(dependencies={"a": ">=2.0.0"})), ["a"])

    def test_prerelease_pin(self):
        self.assertEqual(self.majors(pj(dependencies={"a": "1.9.0"}), pj(dependencies={"a": "2.0.0-beta.1"})), ["a"])
        self.assertEqual(self.majors(pj(dependencies={"a": "2.0.0-beta.1"}), pj(dependencies={"a": "2.0.0"})), [])

    def test_prerelease_bound_refers(self):
        with self.assertRaises(m.Refer):
            self.majors(pj(dependencies={"a": "<2.0.0"}), pj(dependencies={"a": "<2.0.0-beta.2"}))

    def test_scripts_and_engines_ignored(self):
        old = pj(scripts={"build": "webpack 5"}, engines={"node": ">=22"})
        new = pj(scripts={"build": "webpack 6"}, engines={"node": ">=24"})
        self.assertEqual(self.majors(old, new), [])

    def test_section_move_with_major(self):
        old = pj(peerDependencies={"a": "*"}, devDependencies={"a": "^1"})
        new = pj(peerDependencies={"a": "*"}, dependencies={"a": "^2"})
        self.assertEqual(self.majors(old, new), ["a"])

    def test_swap_between_sections(self):
        old = pj(devDependencies={"a": "^1"}, peerDependencies={"a": "^2"})
        new = pj(devDependencies={"a": "^2"}, peerDependencies={"a": "^1"})
        self.assertEqual(self.majors(old, new), ["a", "a"])  # one per section

    def test_alias_swap_between_sections_refers(self):
        old = pj(devDependencies={"a": "npm:x@^1"}, peerDependencies={"a": "npm:y@^1"})
        new = pj(devDependencies={"a": "npm:y@^1"}, peerDependencies={"a": "npm:x@^1"})
        with self.assertRaises(m.Refer):
            self.majors(old, new)

    def test_alias_targets_moved_and_bumped(self):
        old = pj(devDependencies={"a": "npm:x@^1"}, peerDependencies={"a": "npm:y@^2"})
        new = pj(dependencies={"a": "npm:x@^2"}, optionalDependencies={"a": "npm:y@^1"})
        self.assertEqual(self.majors(old, new), ["a", "a"])  # one per target

    def test_prerelease_in_comparator_set_refers(self):
        with self.assertRaises(m.Refer):
            self.majors(pj(dependencies={"a": "^1 || 2.0.0-beta >=2.0.0"}), pj(dependencies={"a": "^1 || 2.0.0 >=2.0.0"}))

    def test_dist_tag_refers(self):
        with self.assertRaises(m.Refer):
            self.majors(pj(dependencies={"a": "2.0.0"}), pj(dependencies={"a": "2-beta"}))

    def test_section_move_same_major_passes(self):
        self.assertEqual(self.majors(pj(devDependencies={"a": "^1.2"}), pj(dependencies={"a": "^1.2"})), [])

    def test_added_peer_range(self):
        old = pj(devDependencies={"a": "^1.2"})
        new = pj(devDependencies={"a": "^1.2"}, peerDependencies={"a": "^2"})
        self.assertEqual(self.majors(old, new), ["a"])

    def test_new_dependency_passes(self):
        self.assertEqual(self.majors(pj(dependencies={}), pj(dependencies={"n": "^9.0.0"})), [])

    def test_alias(self):
        old = pj(dependencies={"r": "npm:@scope/react@^17.0.0"})
        new = pj(dependencies={"r": "npm:@scope/react@^18.0.0"})
        self.assertEqual(self.majors(old, new), ["r"])

    def test_alias_target_change_refers(self):
        with self.assertRaises(m.Refer):
            self.majors(pj(dependencies={"r": "npm:@scope/react@^17.0.0"}), pj(dependencies={"r": "npm:@other/react@^17.0.0"}))

    def test_unsupported_change_refers(self):
        with self.assertRaises(m.Refer):
            self.majors(pj(dependencies={"a": "file:../vendor1/a"}), pj(dependencies={"a": "file:../vendor2/a"}))

    def test_unsupported_unchanged_passes(self):
        doc = {"dependencies": {"a": "workspace:*"}, "devDependencies": {"b": "^1.0.0"}}
        new = dict(doc, devDependencies={"b": "^1.1.0"})
        self.assertEqual(self.majors(pj(**doc), pj(**new)), [])

    def test_package_manager(self):
        self.assertEqual(self.majors(pj(packageManager="npm@11.6.0"), pj(packageManager="npm@12.2.3")), ["packageManager"])
        self.assertEqual(self.majors(pj(packageManager="npm@12.2.3"), pj(packageManager="npm@12.3.0+sha512.abc")), [])
        with self.assertRaises(m.Refer):
            self.majors(pj(packageManager="npm@12.2.3"), pj(packageManager="pnpm@12.2.3"))

    def test_overrides(self):
        self.assertEqual(self.majors(pj(overrides={"moment": "2.31.0"}), pj(overrides={"moment": "3.0.0"})), ["overrides:moment"])
        old = pj(overrides={"a": {"b": "1.0.0"}})
        new = pj(overrides={"a": {"b": "2.0.0"}})
        self.assertEqual(self.majors(old, new), ["overrides:a>b"])

    def test_resolutions(self):
        self.assertEqual(self.majors(pj(resolutions={"x": "^4"}), pj(resolutions={"x": "^5"})), ["resolutions:x"])

    def test_invalid_json_refers(self):
        for bad in ("{", "[]", json.dumps({"dependencies": []}), json.dumps({"dependencies": {"a": 1}}),
                    json.dumps({"dependencies": None}), json.dumps({"overrides": None}), json.dumps({"packageManager": None})):
            with self.subTest(bad=bad):
                with self.assertRaises(m.Refer):
                    self.majors(pj(), bad)

    def test_real_package_json_parses(self):
        path = os.path.join(HERE, "..", "..", "package.json")
        if os.path.exists(path):
            with open(path) as f:
                text = f.read()
            self.assertEqual(m.npm_majors(text, text, "package.json"), [])


class FakeGh:
    """Serves the compare API and file contents; records calls."""

    def __init__(self, files, blobs, compare_override=None, fail=None):
        self.files, self.blobs, self.calls = files, blobs, []
        self.compare_override, self.fail = compare_override, fail or {}

    def __call__(self, args):
        self.calls.append(args)
        api = args[-1]
        for key, (code, err) in self.fail.items():
            if key in api:
                return code, "", err
        if "/compare/" in api:
            if self.compare_override is not None:
                return 0, self.compare_override, ""
            return 0, json.dumps({"merge_base_commit": {"sha": MB}, "files": self.files}), ""
        path, ref = api.split("/contents/", 1)[1].split("?ref=")
        key = (path, ref)
        if key in self.blobs:
            return 0, self.blobs[key], ""
        return 1, "", "gh: Not Found (HTTP 404)"


def run_main(gh):
    buf = io.StringIO()
    with redirect_stdout(buf):
        code = m.main(["--repo", "o/r", "--base", BASE, "--head", HEAD], gh=gh)
    out = buf.getvalue().strip().splitlines()
    assert code == 0 and len(out) == 1, (code, out)
    return json.loads(out[0])


class FetchTest(unittest.TestCase):
    def test_pass(self):
        gh = FakeGh([{"filename": "package.json", "status": "modified"}, {"filename": "package-lock.json", "status": "modified"}],
                    {("package.json", MB): pj(dependencies={"a": "^1.0.0"}), ("package.json", HEAD): pj(dependencies={"a": "^1.1.0"})})
        self.assertEqual(run_main(gh)["status"], "pass")
        self.assertEqual(len(gh.calls), 3)  # compare + two blobs, lockfile not fetched

    def test_major_refers_with_names(self):
        gh = FakeGh([{"filename": "go.mod", "status": "modified"}],
                    {("go.mod", MB): gomod([("x.io/a", "v1.0.0")]), ("go.mod", HEAD): gomod([("x.io/a", "v2.0.0")])})
        r = run_main(gh)
        self.assertEqual(r["status"], "refer")
        self.assertIn("`x.io/a v1.0.0 -> v2.0.0`", r["reason"])

    def test_nested_path_encoded(self):
        gh = FakeGh([{"filename": "pkg/sub dir/package.json", "status": "modified"}],
                    {("pkg/sub%20dir/package.json", MB): pj(dependencies={"a": "1.0.0"}),
                     ("pkg/sub%20dir/package.json", HEAD): pj(dependencies={"a": "1.0.1"})})
        self.assertEqual(run_main(gh)["status"], "pass")

    def test_required_side_404_refers(self):
        gh = FakeGh([{"filename": "package.json", "status": "modified"}], {("package.json", HEAD): pj()})
        r = run_main(gh)
        self.assertEqual(r["status"], "refer")
        self.assertIn("missing", r["reason"])

    def test_added_and_removed(self):
        gh = FakeGh([{"filename": "a/package.json", "status": "added"}, {"filename": "b/go.mod", "status": "removed"}],
                    {("a/package.json", HEAD): pj(dependencies={"a": "9.0.0"}), ("b/go.mod", MB): gomod([("x.io/a", "v1.0.0")])})
        self.assertEqual(run_main(gh)["status"], "pass")

    def test_rename(self):
        gh = FakeGh([{"filename": "new/package.json", "status": "renamed", "previous_filename": "old/package.json"}],
                    {("old/package.json", MB): pj(dependencies={"a": "1.0.0"}), ("new/package.json", HEAD): pj(dependencies={"a": "2.0.0"})})
        self.assertEqual(run_main(gh)["status"], "refer")

    def test_rename_without_previous_refers(self):
        gh = FakeGh([{"filename": "archive.json", "status": "renamed"}], {})
        self.assertEqual(run_main(gh)["status"], "refer")

    def test_rename_out_of_manifest_scope(self):
        gh = FakeGh([{"filename": "archive.json", "status": "renamed", "previous_filename": "package.json"}],
                    {("package.json", MB): pj()})
        self.assertEqual(run_main(gh)["status"], "pass")

    def test_rename_across_kinds_refers(self):
        gh = FakeGh([{"filename": "go.mod", "status": "renamed", "previous_filename": "package.json"}], {})
        self.assertEqual(run_main(gh)["status"], "refer")

    def test_truncated_compare_refers(self):
        files = [{"filename": "f{}.txt".format(i), "status": "modified"} for i in range(300)]
        self.assertEqual(run_main(FakeGh(files, {}))["status"], "refer")

    def test_invalid_compare_refers(self):
        for body in (json.dumps({"files": []}), json.dumps({"merge_base_commit": {"sha": MB}}), json.dumps([]),
                     json.dumps({"merge_base_commit": {"sha": MB}, "files": [{"status": "modified"}]})):
            with self.subTest(body=body):
                self.assertEqual(run_main(FakeGh([], {}, compare_override=body))["status"], "refer")

    def test_non_json_compare_refers(self):
        self.assertEqual(run_main(FakeGh([], {}, compare_override="<html>"))["status"], "refer")

    def test_invalid_utf8_manifest_refers(self):
        gh = FakeGh([{"filename": "package.json", "status": "modified"}],
                    {("package.json", MB): pj(), ("package.json", HEAD): b"\xff\xfe{}"})
        r = run_main(gh)
        self.assertEqual(r["status"], "refer")
        self.assertIn("UTF-8", r["reason"])

    def test_compare_failure_retries(self):
        gh = FakeGh([], {}, fail={"/compare/": (1, "gh: Server Error (HTTP 502)")})
        self.assertEqual(run_main(gh)["status"], "retry")

    def test_blob_failure_retries(self):
        gh = FakeGh([{"filename": "package.json", "status": "modified"}], {},
                    fail={"/contents/": (1, "gh: API rate limit exceeded (HTTP 403)")})
        self.assertEqual(run_main(gh)["status"], "retry")

    def test_reason_is_sanitised(self):
        gh = FakeGh([{"filename": "package.json", "status": "modified"}],
                    {("package.json", MB): pj(dependencies={"<!-- x -->\n": "1.0.0"}),
                     ("package.json", HEAD): pj(dependencies={"<!-- x -->\n": "2.0.0"})})
        r = run_main(gh)
        self.assertEqual(r["status"], "refer")
        self.assertNotIn("<!--", r["reason"])
        self.assertNotIn("\n", r["reason"])
        self.assertLessEqual(len(r["reason"]), 400)

    def test_scoped_name_rendered_as_code(self):
        gh = FakeGh([{"filename": "package.json", "status": "modified"}],
                    {("package.json", MB): pj(dependencies={"@org/team": "1.0.0", "`x": "1.0.0"}),
                     ("package.json", HEAD): pj(dependencies={"@org/team": "2.0.0", "`x": "2.0.0"})})
        r = run_main(gh)["reason"]
        self.assertIn("`@org/team 1.0.0 -> 2.0.0`", r)
        self.assertIn("`x 1.0.0 -> 2.0.0`", r)  # the name's own backtick is dropped
        self.assertEqual(r.count("`"), 4)

    def test_long_reason_keeps_spans_closed(self):
        old = {"@scope/team-{}".format(i) + "x" * 40: "1.0.0-canary.{}".format("9" * 30) for i in range(6)}
        new = {k: "2.0.0-canary.{}".format("9" * 30) for k in old}
        gh = FakeGh([{"filename": "package.json", "status": "modified"}],
                    {("package.json", MB): pj(dependencies=old), ("package.json", HEAD): pj(dependencies=new)})
        r = run_main(gh)
        self.assertEqual(r["status"], "refer")
        self.assertLessEqual(len(r["reason"]), 400)
        self.assertEqual(r["reason"].count("`") % 2, 0)
        outside = r["reason"].split("`")[0::2]
        self.assertFalse(any("@scope" in part for part in outside))
        self.assertIn("more", r["reason"])

    def test_bad_sha_rejected(self):
        with self.assertRaises(SystemExit):
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                m.main(["--repo", "o/r", "--base", "main", "--head", HEAD], gh=FakeGh([], {}))


class FlagForHumanTest(unittest.TestCase):
    """renovate_flag_for_human.sh against a stub `gh` on PATH."""

    SCRIPT = os.path.join(HERE, "renovate_flag_for_human.sh")

    def run_script(self, head, label_fails=False):
        with tempfile.TemporaryDirectory() as d:
            log = os.path.join(d, "log")
            stub = os.path.join(d, "gh")
            with open(stub, "w") as f:
                f.write(textwrap.dedent("""\
                    #!/usr/bin/env bash
                    printf '%s\\n' "$*" >> "$STUB_LOG"
                    case "$1 $2" in
                      "pr view") echo "$STUB_HEAD" ;;
                      "pr edit") [ "$STUB_LABEL_FAILS" = 1 ] && exit 1 ; exit 0 ;;
                      "pr comment") printf 'BODY@@%s@@END\\n' "${@: -1}" >> "$STUB_LOG" ;;
                    esac
                    """))
            os.chmod(stub, os.stat(stub).st_mode | stat.S_IEXEC)
            env = dict(os.environ, PATH=d + os.pathsep + os.environ["PATH"], STUB_LOG=log, STUB_HEAD=head,
                       STUB_LABEL_FAILS="1" if label_fails else "0", GITHUB_REPOSITORY="o/r", PR_NUMBER="7",
                       HEAD_SHA=HEAD, REASON="a direct dependency moves to a new major version")
            p = subprocess.run(["bash", self.SCRIPT], env=env, capture_output=True, text=True)
            calls = ""
            if os.path.exists(log):
                with open(log) as f:
                    calls = f.read()
            return p.returncode, calls

    def test_moved_head_writes_nothing(self):
        code, calls = self.run_script("d" * 40)
        self.assertEqual(code, 0)
        self.assertNotIn("pr edit", calls)
        self.assertNotIn("pr comment", calls)

    def test_label_failure_posts_no_marker(self):
        code, calls = self.run_script(HEAD, label_fails=True)
        self.assertNotEqual(code, 0)
        self.assertNotIn("pr comment", calls)

    def test_label_then_marker(self):
        code, calls = self.run_script(HEAD)
        self.assertEqual(code, 0)
        self.assertLess(calls.index("pr edit"), calls.index("pr comment"))
        body = calls.split("BODY@@", 1)[1].split("@@END", 1)[0]
        last = [l for l in body.splitlines() if l.strip()][-1]
        self.assertEqual(last, "<!-- renovate-approve: judged {} -->".format(HEAD))


if __name__ == "__main__":
    unittest.main()
